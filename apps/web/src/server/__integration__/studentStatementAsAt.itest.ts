/**
 * Historical Continuity HC-4.1, against a real Postgres: a statement as at a past day owes what the accounting
 * ledger says the student owed on that day. The events are made by the real finance services, each on its own date
 * (only the clock is faked).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
  /** The finance modules switched on; the old payment path is reached by switching 'receivables' off. */
  modules: new Set(['accountsRegistry', 'receivables']),
}))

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
vi.mock('@/lib/redis', () => ({ getRedis: () => null }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance-evidence' }, assertUploadAllowed: vi.fn(), uploadFile: vi.fn(), deleteFile: vi.fn(),
}))
vi.mock('@/server/services/algoliaService', () => ({ updateInvoice: vi.fn(), indexInvoice: vi.fn() }))
vi.mock('@/server/services/notificationFeedService', () => ({ pushToFeed: vi.fn() }))
vi.mock('@/server/services/settingsService', async () => {
  const { SETTING_KEYS } = await import('@shared/types/settings')
  const on = holder.modules
  const values: Record<string, unknown> = {
    [SETTING_KEYS.FINANCE_REVENUE_RECOGNITION_MODE]: 'TERM_START',
    [SETTING_KEYS.CURRENT_ACADEMIC_YEAR]: '2026/2027',
    [SETTING_KEYS.FINANCE_PAYMENT_MAX_AMOUNT]: 1_000_000,
    [SETTING_KEYS.FINANCE_PAYMENT_MAX_BACKDATE_DAYS]: 30,
  }
  const terms = {
    term1: { start: '2026-09-07', end: '2026-12-11' },
    term2: { start: '2027-01-11', end: '2027-03-26' },
    term3: { start: '2027-04-19', end: '2027-07-16' },
  }
  return {
    isFinanceV2: vi.fn(async (flag: string) => on.has(flag)),
    getFinanceV2Flags: vi.fn(async () => Object.fromEntries([...on].map((m) => [m, true]))),
    get: vi.fn(async (key: string) => values[key] ?? 0),
    getMany: vi.fn(async () => ({})),
    getTermDates: vi.fn(async () => terms),
    getCurrentPeriod: vi.fn(async () => ({ academicYear: '2026/2027', term: 2 })),
  }
})

import { statementDataAsAt } from '../services/history/statementAsAt'
import { statementData } from '../services/studentStatementService'
import { generateInvoiceV2 } from '../services/invoiceAccrualService'
import { addInvoiceLineV2 } from '../services/invoiceAdjustmentService'
import { recordPaymentV2 } from '../services/paymentV2Service'
import { recordPayment } from '../services/feeService'
import { applyCreditManually } from '../services/studentCreditService'
import {
  approveInvoiceAdjustment, approvePaymentReversal, requestCreditNote, requestInvoiceVoid, requestPaymentReversal,
} from '../services/receivablesReversalService'

const YEAR = '2026/2027'
const FINANCE = { uid: 'itest-asat-finance', role: 'finance' }
const HIGH = { uid: 'itest-asat-high', role: 'high_rank' }

/** Everything that follows happens at noon, school time, on this day. */
const onDay = (ymd: string) => vi.setSystemTime(new Date(`${ymd}T12:00:00+02:00`))

describe.skipIf(!integrationEnabled())('as-at statement against the ledger (HC-4.1)', () => {
  let db: TestDb
  const ids = { student: '', voided: '', oldWay: '' }
  /** What the ledger says each student owed at the end of each of these days. */
  const DAYS = [
    '2026-09-01', '2026-09-09', '2026-09-10', '2026-09-20', '2026-10-01', '2026-10-05', '2026-10-31', '2026-11-02',
    '2027-01-05', '2027-01-12',
  ]

  async function owedInLedger(studentId: string, ymd: string): Promise<number> {
    const [row] = await db.prisma.$queryRawUnsafe<Array<{ net: string }>>(
      `SELECT COALESCE(SUM(jl."debit") - SUM(jl."credit"), 0)::numeric(14,2)::text AS net
         FROM "financial_transactions" t
         JOIN "journal_lines" jl ON jl."journalEntryId" = t."journalEntryId"
         JOIN "chart_of_accounts" a ON a."id" = jl."accountId" AND a."code" = '1100'
        WHERE jl."partyId" = $1 AND t."occurredAt" <= ($2::timestamptz AT TIME ZONE 'UTC')`,
      studentId, `${ymd}T23:59:59.999+02:00`)
    return Number(row!.net)
  }

  async function newStudent(n: number) {
    return (await db.prisma.student.create({
      data: {
        registrationNo: `ITEST-ASAT-${n}`, firstName: 'Test', lastName: `AsAt${n}`, dateOfBirth: new Date('2010-01-01'),
        sex: 'FEMALE', district: 'Blantyre', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })).id
  }

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    vi.useFakeTimers({ toFake: ['Date'] })
    onDay('2026-09-01')

    ids.student = await newStudent(1)
    ids.voided = await newStudent(2)
    ids.oldWay = await newStudent(3)
    const ledger = await db.prisma.chartOfAccount.create({
      data: { code: '1009', name: 'Fees cash', type: 'ASSET', category: 'Current Assets' } as never,
    })
    await db.prisma.$executeRawUnsafe(
      `INSERT INTO financial_accounts (id, "accountCode", category, "displayName", "ledgerAccountId", "createdByUid", status,
                                       "approvedByUid", "approvedAt", "supportedMethods", "allowedUses", "updatedAt")
       VALUES ('fa-asat', 'FA-901', 'CASH', 'Fees cash', $1, 'maker', 'ACTIVE', 'checker', now(),
               ARRAY['CASH']::"PaymentMethod"[], ARRAY['RECEIVE_STUDENT_PAYMENTS']::"FinancialAccountUse"[], now())`,
      ledger.id)
    const fee = async (code: string, name: string, category: string, amount: number) => (await db.prisma.feeStructure.create({
      data: { code, name, category, amount, academicYear: YEAR } as never,
    })).id
    const tuition = await fee('TUI', 'Tuition', 'TUITION', 1000)
    const transport = await fee('TRA', 'Transport', 'TRANSPORT', 200)
    const bill = (studentId: string, term: number, feeStructureIds: string[]) => generateInvoiceV2(
      { studentId, academicYear: YEAR, term, feeStructureIds } as never, FINANCE.uid, FINANCE.role)
    const pay = (invoiceId: string, amount: number) => recordPaymentV2(
      { invoiceId, amount, method: 'CASH', financialAccountId: 'fa-asat', confirmOverpayment: true } as never, FINANCE.uid, FINANCE.role)

    const invoice = await bill(ids.student, 1, [tuition])
    const other = await bill(ids.voided, 1, [tuition])
    const old = await bill(ids.oldWay, 1, [tuition])

    onDay('2026-09-10')
    const first = await pay(invoice.id, 400)
    // Before the new receivables rules: 200 over, the credit naming its payment only in sourcePaymentId.
    const oldLine = await db.prisma.invoiceLineItem.findFirstOrThrow({ where: { invoiceId: old.id } })
    holder.modules.delete('receivables')
    await recordPayment(
      { invoiceId: old.id, amount: 1200, method: 'CASH', confirmOverpayment: true, allocations: [{ lineItemId: oldLine.id, amount: 1200 }] } as never,
      FINANCE.uid, FINANCE.role)
    holder.modules.add('receivables')

    onDay('2026-09-20')
    await addInvoiceLineV2({ invoiceId: invoice.id, feeStructureId: transport }, FINANCE.uid, FINANCE.role)
    const voiding = await requestInvoiceVoid({ invoiceId: other.id, reason: 'Billed in error' }, FINANCE.uid, FINANCE.role)
    await approveInvoiceAdjustment(voiding.id, HIGH.uid, HIGH.role)

    onDay('2026-10-01')
    const line = await db.prisma.invoiceLineItem.findFirstOrThrow({ where: { invoiceId: invoice.id, feeName: 'Tuition' } })
    const note = await requestCreditNote(
      { invoiceId: invoice.id, lineItemId: line.id, amount: 50, reason: 'Fee corrected' }, FINANCE.uid, FINANCE.role)
    await approveInvoiceAdjustment(note.id, HIGH.uid, HIGH.role)

    onDay('2026-10-05')
    await pay(invoice.id, 1000) // 750 owed: 250 becomes credit

    onDay('2026-11-02')
    const paymentId = (first as { payment: { id: string } }).payment.id
    const reversal = await requestPaymentReversal({ paymentId, reason: 'Cheque bounced' }, FINANCE.uid, FINANCE.role)
    await approvePaymentReversal(reversal.id, HIGH.uid, HIGH.role)

    onDay('2027-01-05')
    const second = await bill(ids.student, 2, [tuition])

    onDay('2027-01-12')
    await applyCreditManually({ invoiceId: second.id }, FINANCE.uid, FINANCE.role)

    onDay('2027-02-01')
  }, 600_000)

  afterAll(async () => {
    vi.useRealTimers()
    await db?.teardown()
  })

  /** The statement of the latest term billed by that day. */
  const read = (studentId: string, day: string) => statementDataAsAt(studentId, YEAR, day >= '2027-01-05' ? 2 : 1, day)

  it('owes on every day what the ledger owes on that day', async () => {
    const statement: Record<string, number> = {}
    const ledger: Record<string, number> = {}
    for (const day of DAYS) {
      statement[day] = (await read(ids.student, day)).closing
      ledger[day] = await owedInLedger(ids.student, day)
    }
    expect(statement).toEqual(ledger)
    // And the days really differ, so the comparison means something.
    expect(Object.values(ledger)).toEqual([1000, 1000, 600, 800, 750, 0, 0, 400, 1400, 1150])
  })

  it('agrees for a cancelled invoice, before and after the cancellation', async () => {
    for (const [day, owed] of [['2026-09-19', 1000], ['2026-09-20', 0]] as const) {
      expect((await statementDataAsAt(ids.voided, YEAR, 1, day)).closing).toBe(owed)
      expect(await owedInLedger(ids.voided, day)).toBe(owed)
    }
  })

  it('is the current statement when the day is today', async () => {
    for (const term of [1, 2]) {
      const now = await statementData(ids.student, YEAR, term)
      const asAt = await statementDataAsAt(ids.student, YEAR, term, '2027-02-01')
      expect(asAt.rows).toEqual(now.rows)
      expect(asAt.closing).toBe(now.closing)
      expect(asAt.broughtForward).toBe(now.broughtForward)
    }
  })

  it('takes off only what went to the invoice when an overpayment was recorded the old way', async () => {
    const credit = await db.prisma.studentCredit.findFirstOrThrow({ where: { studentId: ids.oldWay } })
    expect(credit.paymentId).toBeNull()
    expect((await statementDataAsAt(ids.oldWay, YEAR, 1, '2026-09-09')).closing).toBe(1000)
    expect((await statementDataAsAt(ids.oldWay, YEAR, 1, '2026-09-10')).closing).toBe(0)
  })

  it('has nothing for a term before it was billed', async () => {
    await expect(statementDataAsAt(ids.student, YEAR, 2, '2027-01-04')).rejects.toMatchObject({ status: 404 })
  })
})
