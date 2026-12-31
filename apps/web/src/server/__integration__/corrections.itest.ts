/**
 * [PLAN]: Finance Hardening Plan P9-07. Expense reversal, voucher reversal and manual journals through the real services on
 *   real Postgres: request, decision by another person, posting, budget, subledger and the database guard.
 */
import { randomBytes } from 'node:crypto'
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000, hookTimeout: 600_000 })

const holder = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))

vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get(_target, prop) {
      if (!holder.current) throw new Error('A service used the global Prisma client outside a test database.')
      const value = holder.current[prop as string]
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(holder.current) : value
    },
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance-evidence' },
  assertUploadAllowed: vi.fn(),
  uploadFile: vi.fn(async () => ({ fileId: 'itest/slip.pdf' })),
  getSignedDownloadUrl: vi.fn(async () => 'https://example.test/slip'),
  deleteFile: vi.fn(),
}))
vi.mock('@/server/services/settingsService', async () => {
  const { FINANCE_V2_MODULES, SETTING_KEYS } = await import('@shared/types/settings')
  return {
    isFinanceV2: vi.fn(async () => true),
    getFinanceV2Flags: vi.fn(async () => Object.fromEntries(FINANCE_V2_MODULES.map((m) => [m, true]))),
    getCurrentPeriod: vi.fn(async () => ({ term: 1, academicYear: '2026/2027' })),
    getTermDates: vi.fn(async () => ({ term1: {}, term2: {}, term3: {} })),
    get: vi.fn(async (key: string) => (key === SETTING_KEYS.FINANCE_EXPENSE_EVIDENCE_THRESHOLD ? 1_000_000_000 : 0)),
  }
})

import * as accounts from '../services/financialAccountService'
import { generatePeriods } from '../services/financialPeriodService'
import { approveExpense } from '../services/expenseApprovalService'
import { recordExpensePayment, approveExpensePayment } from '../services/expensePaymentService'
import * as corrections from '../services/financeCorrectionService'
import { peekIntegrity } from '../services/integrityMonitorService'
import { todayInSchool } from '@shared/utils/assignment'

const FINANCE = { uid: 'itest-corr-finance', role: 'finance' as const }
const HIGH = { uid: 'itest-corr-high', role: 'high_rank' as const }

describe.skipIf(!integrationEnabled())('corrections (P9-07)', () => {
  let db: TestDb
  let bankId = ''
  let bankCode = ''
  let budgetId = ''
  let expenseId = ''
  let voucherId = ''

  const balance = async (code: string) =>
    (await db.prisma.chartOfAccount.findUniqueOrThrow({ where: { code } })).balance.toFixed(2)
  const spent = async () => (await db.prisma.budget.findUniqueOrThrow({ where: { id: budgetId } })).spent.toFixed(2)

  beforeAll(async () => {
    process.env.FINANCE_DATA_KEY = randomBytes(32).toString('hex')
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    for (const who of [FINANCE, HIGH]) {
      await db.prisma.staffProfile.create({
        data: {
          uid: who.uid, employeeNo: who.uid, firstName: who.role, lastName: 'Person', email: `${who.uid}@example.test`,
          role: who.role, department: 'Admin', jobTitle: 'Officer', dateJoined: new Date('2020-01-01'),
        },
      })
    }
    const draft = await accounts.createAccount({
      category: 'BANK', displayName: 'Expense Bank', providerName: 'FDH Bank', registeredName: 'Example School Trust',
      accountNumber: '1002345679', supportedMethods: ['BANK_TRANSFER'], allowedUses: ['PAY_EXPENSES'], ledger: { mode: 'create' },
    } as never, FINANCE.uid)
    await accounts.submitAccount(draft.id, FINANCE.uid)
    await accounts.decideDraft(draft.id, 'APPROVE', null, HIGH.uid)
    bankId = draft.id
    bankCode = (await db.prisma.financialAccount.findUniqueOrThrow({
      where: { id: bankId }, include: { ledgerAccount: true },
    })).ledgerAccount.code
    const month = new Date().getUTCMonth()
    await generatePeriods({ fiscalYear: month >= 8 ? new Date().getUTCFullYear() : new Date().getUTCFullYear() - 1 } as never, FINANCE.uid)
    budgetId = (await db.prisma.budget.create({
      data: {
        academicYear: '2026/2027', term: 1, department: 'Administration', category: 'PROCUREMENT', allocated: 10000,
        createdByUid: FINANCE.uid, approvalStatus: 'APPROVED',
      },
    })).id
    expenseId = (await db.prisma.expense.create({
      data: {
        category: 'PROCUREMENT', description: 'Chalk', amount: 800, academicYear: '2026/2027', term: 1,
        recordedByUid: FINANCE.uid, incurredAt: new Date(), payeeName: 'Mr Banda',
      },
    })).id
    await approveExpense(expenseId, HIGH.uid, HIGH.role)
    const voucher = await recordExpensePayment(
      expenseId,
      { amount: 800, method: 'BANK_TRANSFER', financialAccountId: bankId, reference: 'TT-900', paidAt: new Date().toISOString(), evidenceKind: 'BANK_SLIP' } as never,
      { buffer: Buffer.from('slip'), originalname: 'slip.pdf', mimetype: 'application/pdf' },
      FINANCE.uid, FINANCE.role,
    )
    voucherId = voucher.id
    await approveExpensePayment(voucherId, HIGH.uid, HIGH.role)
  })
  afterAll(async () => {
    delete process.env.FINANCE_DATA_KEY
    await db?.teardown()
  })

  it('refuses to reverse an expense while its voucher is live', async () => {
    expect(await spent()).toBe('800.00')
    await expect(corrections.requestExpenseReversal(expenseId, 'Recorded twice', FINANCE)).rejects.toThrow('voucher first')
  })

  it('reverses a voucher once, decided by someone else, and the expense is owed again', async () => {
    const before = await balance(bankCode)
    const { id } = await corrections.requestVoucherReversal(voucherId, 'Bank returned the transfer', FINANCE)
    await expect(corrections.requestVoucherReversal(voucherId, 'Asked again', FINANCE)).rejects.toThrow('already open')
    await expect(corrections.approveCorrection(id, FINANCE)).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await corrections.approveCorrection(id, HIGH)
    await expect(corrections.approveCorrection(id, HIGH)).rejects.toThrow('already approved')

    const expense = await db.prisma.expense.findUniqueOrThrow({ where: { id: expenseId } })
    expect([expense.paymentStatus, expense.paidTotal.toFixed(2)]).toEqual(['UNPAID', '0.00'])
    expect((await db.prisma.expensePayment.findUniqueOrThrow({ where: { id: voucherId } })).status).toBe('REVERSED')
    expect(Number(await balance(bankCode)) - Number(before)).toBe(800)
    expect(await balance('2000')).toBe('800.00')
  })

  it('reverses the expense: ledger mirrored, budget given back, books tie', async () => {
    const { id } = await corrections.requestExpenseReversal(expenseId, 'Recorded twice', FINANCE)
    await corrections.approveCorrection(id, HIGH)
    expect((await db.prisma.expense.findUniqueOrThrow({ where: { id: expenseId } })).status).toBe('REVERSED')
    expect(await spent()).toBe('0.00')
    expect(await balance('2000')).toBe('0.00')
    await expect(corrections.requestExpenseReversal(expenseId, 'Once more', FINANCE)).rejects.toThrow()
  })

  it('posts a manual journal only once approved, keeps control accounts closed, and reverses it', async () => {
    const day = todayInSchool()
    const journal = (debit: string, credit: string, a = 500, b = 500) => ({
      entryDate: day, description: 'Donation from the old pupils', reason: 'No module records donations',
      lines: [{ accountCode: debit, debit: a, credit: 0 }, { accountCode: credit, debit: 0, credit: b }],
    })
    await expect(corrections.requestManualJournal(journal(bankCode, '1100'), FINANCE)).rejects.toThrow('takes no manual entries')
    await expect(corrections.requestManualJournal(journal(bankCode, '4000', 500, 400), FINANCE)).rejects.toThrow('does not balance')
    expect((await corrections.journalAccounts()).map((a) => a.code)).not.toContain('1100')

    const before = Number(await balance(bankCode))
    const { id } = await corrections.requestManualJournal(journal(bankCode, '4000'), FINANCE)
    expect(Number(await balance(bankCode))).toBe(before)
    await corrections.approveCorrection(id, HIGH)
    expect(Number(await balance(bankCode))).toBe(before + 500)
    const entry = await db.prisma.journalEntry.findFirstOrThrow({ where: { sourceType: 'MANUAL_JOURNAL', sourceId: id } })
    expect([entry.entryKind, entry.status, entry.createdByUid, entry.postedByUid]).toEqual(['MANUAL', 'POSTED', FINANCE.uid, HIGH.uid])

    const reversal = await corrections.requestJournalReversal(id, 'Entered twice', FINANCE)
    await corrections.approveCorrection(reversal.id, HIGH)
    expect(Number(await balance(bankCode))).toBe(before)
    const views = await corrections.listCorrections()
    expect(views.find((v) => v.id === id)?.canRequestReversal).toBe(false)
  })

  it('a decided request is never edited or deleted, and the integrity checks stay clean', async () => {
    const row = await db.prisma.financeCorrection.findFirstOrThrow({ where: { status: 'APPROVED' } })
    await expect(db.prisma.financeCorrection.update({ where: { id: row.id }, data: { decisionNotes: 'x' } })).rejects.toBeTruthy()
    await expect(db.prisma.financeCorrection.delete({ where: { id: row.id } })).rejects.toBeTruthy()
    const peek = await peekIntegrity()
    expect(peek.failed).toEqual([])
    expect(peek.findings.filter((f) => f.found > 0 && f.severity !== 'WARNING' && f.severity !== 'INFO')).toEqual([])
    expect(peek.findings.find((f) => f.id === 'INV-05.budget-spent')?.found ?? 0).toBe(0)
  })
})
