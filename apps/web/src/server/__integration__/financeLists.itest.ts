/**
 * financeLists.itest.ts
 *
 * On a REAL Postgres: the payments list finds a payment by student, receipt or reference and leaves reversed money out of
 * the total; the register shows a posted transfer with its journal entry; the accounts overview reads the books' balance.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration financeLists
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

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
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true), get: vi.fn(async () => 0) }))

import * as accounts from '../services/financialAccountService'
import * as transfers from '../services/accountTransferService'
import * as lists from '../services/financeListService'
import { auditTrail, auditTrailOptions } from '../services/controlCentreService'
import { schoolDayOf } from '@shared/utils/assignment'

const MAKER = 'itest-maker'
const CHECKER = 'itest-checker'

describe.skipIf(!integrationEnabled())('finance staff lists', () => {
  let db: TestDb
  let bankId = ''
  let walletId = ''
  let transferId = ''
  const today = schoolDayOf(new Date())

  async function liveAccount(input: Record<string, unknown>): Promise<string> {
    const draft = await accounts.createAccount(input as never, MAKER)
    await accounts.submitAccount(draft.id, MAKER)
    await accounts.decideDraft(draft.id, 'APPROVE', null, CHECKER)
    return draft.id
  }

  beforeAll(async () => {
    process.env.FINANCE_DATA_KEY = randomBytes(32).toString('hex')
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    bankId = await liveAccount({
      category: 'BANK', displayName: 'List Bank', providerName: 'FDH Bank', registeredName: 'Example School Trust',
      accountNumber: '1002345678', supportedMethods: ['BANK_TRANSFER'], allowedUses: ['TRANSFERS'], ledger: { mode: 'create' },
    })
    walletId = await liveAccount({
      category: 'MOBILE_MONEY', displayName: 'List Wallet', providerName: 'Airtel Money', registeredName: 'Example School Trust',
      accountNumber: '0991234567', supportedMethods: ['AIRTEL_MONEY'], allowedUses: ['RECEIVE_STUDENT_PAYMENTS', 'TRANSFERS'],
      ledger: { mode: 'create' },
    })
    const transfer = await transfers.createTransfer(
      { fromAccountId: walletId, toAccountId: bankId, amountSent: '10000.00', inTransit: false, expectedFeeAmount: '0' } as never,
      MAKER, 'finance',
    )
    transferId = transfer.id
    await transfers.approveTransfer(transfer.id, CHECKER, 'high_rank')
    await transfers.sendTransfer(transfer.id, { sentDate: today, amountReceived: '10000', sentReference: 'AMT-552211' } as never, MAKER, 'finance')

    const student = await db.prisma.student.create({
      data: {
        registrationNo: 'ITEST-LIST-1', firstName: 'Chikondi', lastName: 'Banda', dateOfBirth: new Date('2010-01-01'),
        sex: 'FEMALE', district: 'Blantyre', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
    const invoice = await db.prisma.invoice.create({
      data: {
        invoiceNumber: 'INV-LIST-1', studentId: student.id, academicYear: '2026/2027', term: 1,
        subtotal: 500, totalAmount: 500, balance: 200, paidAmount: 300, dueDate: new Date('2026-10-01'),
      },
    })
    const base = { invoiceId: invoice.id, method: 'AIRTEL_MONEY' as const, recordedByUid: MAKER, financialAccountId: walletId }
    await db.prisma.payment.create({ data: { ...base, amount: 300, reference: 'AM-777123', paidAt: new Date('2026-09-10') } })
    await db.prisma.payment.create({ data: { ...base, amount: 90, reference: 'AM-OLD', paidAt: new Date('2026-09-11'), status: 'REVERSED' } })
  }, 240_000)

  afterAll(async () => {
    holder.current = null
    delete process.env.FINANCE_DATA_KEY
    await db?.teardown()
  })

  const ask = { page: 1, pageSize: 25 }

  it('lists payments newest first and totals only money still received', async () => {
    const all = await lists.listPayments(ask)
    expect(all).toMatchObject({ total: 2, received: 300 })
    expect(all.rows.map((r) => r.reference)).toEqual(['AM-OLD', 'AM-777123'])
    expect(all.rows[1]).toMatchObject({ studentName: 'Chikondi Banda', invoiceNumber: 'INV-LIST-1', accountName: 'List Wallet', amount: 300 })
  })

  it('finds a payment by student name, registration number or reference, and by day', async () => {
    for (const q of ['chikondi banda', 'ITEST-LIST-1', '777123', 'INV-LIST']) {
      expect((await lists.listPayments({ ...ask, q })).total).toBeGreaterThan(0)
    }
    expect((await lists.listPayments({ ...ask, q: 'nobody at all' })).total).toBe(0)
    expect((await lists.listPayments({ ...ask, from: '2026-09-11', to: '2026-09-11' })).rows.map((r) => r.reference)).toEqual(['AM-OLD'])
    expect((await lists.listPayments({ ...ask, status: 'REVERSED' })).received).toBe(0)
  })

  it('shows the transfer in the register with its journal entry', async () => {
    const register = await lists.listRegister({ ...ask, type: 'ACCOUNT_TRANSFER', from: today, to: today })
    expect(register.total).toBe(1)
    expect(register.rows[0]).toMatchObject({ direction: 'INTERNAL', status: 'POSTED', amount: 10_000 })
    expect(register.rows[0]!.journalReference).toBeTruthy()
    expect((await lists.listRegister({ ...ask, q: register.rows[0]!.transactionNumber })).total).toBe(1)
    expect(transferId).toBeTruthy()
  })

  it('reads each account balance from the books and says none is reconciled yet', async () => {
    const overview = await lists.accountsOverview()
    const byId = new Map(overview.map((a) => [a.id, a]))
    expect(byId.get(bankId)).toMatchObject({ bookBalance: 10_000, reconciledThrough: null, statementBalance: null })
    expect(byId.get(walletId)).toMatchObject({ bookBalance: -10_000 })
  })

  it('finds a record on the audit trail by its printed number', async () => {
    const transfer = await db.prisma.accountTransfer.findUniqueOrThrow({ where: { id: transferId } })
    const trail = await auditTrail({ documentNumber: transfer.transferNumber.toLowerCase() })
    expect(trail.rows.length).toBeGreaterThan(0)
    expect(trail.rows.map((r) => r.entityId)).toContain(transferId)
    expect((await auditTrail({ documentNumber: 'NO-SUCH-1' })).rows).toEqual([])
    expect((await auditTrailOptions()).recordTypes).toContain('AccountTransfer')
  })

})

