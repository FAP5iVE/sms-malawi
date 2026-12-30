/**
 * accrualCutover.itest.ts
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-04 (Part 6 §5.3 RB-9; Part 5 §4.16; INV-09).
 *
 * On a REAL Postgres: a school on the old cash basis, with fees owed for a term that has started and one that has not,
 * fees paid in advance for the latter (partly in an earlier financial year), a settled invoice, a student credit, an unpaid library fine and a staff loan. The cutover is refused until the class A
 * and B repairs have nothing left to do, then previewed, approved and applied; the control accounts agree with their
 * records; a reversed cutover leaves nothing behind; and afterwards an old receipt can still be reversed.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration accrualCutover
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 })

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
  uploadFile: vi.fn(async (_prefix: string, _buffer: Buffer, name: string) => ({ fileId: `stored-${name}`, key: `stored-${name}` })),
  deleteFile: vi.fn(async () => undefined),
}))
vi.mock('@/server/services/algoliaService', () => ({ updateInvoice: vi.fn(), indexInvoice: vi.fn() }))
vi.mock('@/server/services/settingsService', () => {
  const on = new Set(['accountsRegistry', 'receivables', 'fines', 'payroll', 'loans'])
  const terms = {
    term1: { start: '2026-09-07', end: '2026-12-11' },
    term2: { start: '2027-01-11', end: '2027-03-26' },
    term3: { start: '2027-04-19', end: '2027-07-16' },
  }
  return {
    isFinanceV2: vi.fn(async (flag: string) => on.has(flag)),
    getFinanceV2Flags: vi.fn(async () => Object.fromEntries([...on].map((m) => [m, true]))),
    get: vi.fn(async (key: string) => (
      key === 'finance.revenueRecognitionMode' ? 'TERM_START' : key === 'current_academic_year' ? '2026/2027' : 1
    )),
    getMany: vi.fn(async () => ({})),
    getTermDates: vi.fn(async () => terms),
    getCurrentPeriod: vi.fn(async () => ({ academicYear: '2026/2027', term: 1 })),
  }
})

import { getCutoverStatus, prepareCutover } from '../services/accrualCutoverService'
import { controlAccountReport } from '../services/controlAccountService'
import { releaseDeferredRevenue } from '../services/invoiceAccrualService'
import { approvePaymentReversal, requestPaymentReversal } from '../services/receivablesReversalService'
import {
  applyRepairBatch, approveRepairBatch, cancelRepairBatch, getRepairBatch, prepareRepairBatch, reverseRepairBatch,
} from '../services/repairBatchService'
import { runRepairScan } from '../services/repairService'
import { SETTING_KEYS } from '@shared/types/settings'

const FINANCE = { uid: 'itest-cutover-finance', role: 'finance' }
const HIGH = { uid: 'itest-cutover-high', role: 'high_rank' }
const PAID_AT = new Date('2026-09-08T08:00:00Z')
const NOW = new Date('2026-12-01T10:00:00Z')
const CUTOVER = '2026-12-01'

describe.skipIf(!integrationEnabled())('accrual cutover end to end (P9-04)', () => {
  let db: TestDb
  let scanId = ''
  const ids = {} as Record<'student' | 'open' | 'later' | 'settled' | 'ahead' | 'payment' | 'aheadPayment' | 'fine' | 'staff', string>

  /** Debits less credits of one account, over every posted entry. */
  const net = async (code: string) => {
    const [row] = await db.prisma.$queryRawUnsafe<Array<{ net: string }>>(
      `SELECT COALESCE(SUM(jl."debit") - SUM(jl."credit"), 0)::numeric(14,2)::text AS net FROM "journal_lines" jl
       JOIN "journal_entries" je ON je."id" = jl."journalEntryId" AND je."isPosted"
       JOIN "chart_of_accounts" a ON a."id" = jl."accountId" WHERE a."code" = $1`, code)
    return row!.net
  }
  const balances = async () => Object.fromEntries(await Promise.all(
    ['1100', '1110', '1150', '2200', '2210', '3200', '4000'].map(async (code) => [code, await net(code)] as const),
  ))
  const ties = async () => Object.fromEntries((await controlAccountReport(NOW)).ties
    .filter((t) => ['1100', '1110', '1150', '2200', '2210'].includes(t.accountCode))
    .map((t) => [t.accountCode, [t.ledger, t.subLedgerTotal, t.status]]))
  const invoice = (id: string) => db.prisma.invoice.findUniqueOrThrow({ where: { id }, include: { lineItems: true } })

  const prepare = () => prepareCutover({ scanId, cutoverDate: CUTOVER }, FINANCE, NOW)

  async function student(n: number) {
    return db.prisma.student.create({
      data: {
        registrationNo: `ITEST-CO-${n}`, firstName: 'Test', lastName: `Cutover${n}`, dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE',
        district: 'Blantyre', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
  }

  async function legacyInvoice(number: string, studentId: string, term: number, amount: number, paid: number) {
    return db.prisma.invoice.create({
      data: {
        invoiceNumber: number, studentId, academicYear: '2026/2027', term, subtotal: amount, totalAmount: amount,
        paidAmount: paid, balance: amount - paid, status: paid === 0 ? 'UNPAID' : paid === amount ? 'PAID' : 'PARTIAL',
        dueDate: new Date('2027-01-31'),
        lineItems: {
          create: [{ id: `${number}-line`, feeName: 'Tuition', amount, paidAmount: paid, balance: amount - paid, feeCategory: 'TUITION', revenueMappingKey: 'REVENUE.FEE.TUITION' }],
        },
      },
    })
  }

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>

    const [first, second] = [await student(1), await student(2)]
    ids.student = first.id
    ids.open = (await legacyInvoice('INV-CO-1', first.id, 1, 1000, 400)).id
    ids.later = (await legacyInvoice('INV-CO-2', first.id, 2, 800, 0)).id
    ids.settled = (await legacyInvoice('INV-CO-3', second.id, 1, 500, 500)).id
    ids.ahead = (await legacyInvoice('INV-CO-4', second.id, 2, 700, 300)).id // paid ahead of term 2

    // Fee money from before accrual, never recorded in the ledger: the class B repair records it first.
    // The settings stand-in starts the financial year in January, so 200 of the advance came in the year before.
    for (const [invoiceId, line, amount, number, paidAt] of [
      [ids.open, 'INV-CO-1-line', 400, '2026-000001', PAID_AT], [ids.settled, 'INV-CO-3-line', 550, '2026-000002', PAID_AT],
      [ids.ahead, 'INV-CO-4-line', 200, '2025-000001', new Date('2025-11-20T08:00:00Z')], [ids.ahead, 'INV-CO-4-line', 100, '2026-000003', PAID_AT],
    ] as const) {
      const payment = await db.prisma.payment.create({
        data: {
          invoiceId, amount, method: 'CASH', paidAt, recordedByUid: 'old-app', paymentNumber: `PMT-${number}`,
          creditAmount: amount - Math.min(amount, 500), // as repair rule RA-1 records it
          allocations: {
            create: [{ lineItemId: line, amount, appliedAmount: Math.min(amount, 500), excessAmount: amount - Math.min(amount, 500) }],
          },
        },
      })
      if (invoiceId === ids.open) ids.payment = payment.id
      if (invoiceId === ids.ahead && amount === 100) ids.aheadPayment = payment.id
    }

    await db.prisma.studentCredit.create({ data: { studentId: second.id, amount: 150, originalAmount: 150, reason: 'Paid ahead before' } })
    // And 50 paid over on this year's receipt for INV-CO-3: it went to income with the rest of the receipt.
    const over = await db.prisma.payment.findFirstOrThrow({ where: { invoiceId: ids.settled } })
    await db.prisma.studentCredit.create({
      data: { studentId: second.id, amount: 50, originalAmount: 50, reason: 'Overpayment', sourcePaymentId: over.id },
    })
    ids.fine = (await db.prisma.libraryFine.create({
      data: { fineNumber: 'LFN-2026-9001', studentId: first.id, bookTitle: 'Atlas', reason: 'Late', amount: 300, markedByUid: 'librarian' },
    })).id
    ids.staff = (await db.prisma.staffProfile.create({
      data: {
        uid: 'itest-co-staff', employeeNo: 'ITEST-CO-S1', firstName: 'Staff', lastName: 'Borrower', email: 'co@example.test',
        role: 'lower_rank', department: 'Teaching', jobTitle: 'Teacher', dateJoined: new Date('2020-01-01'),
      },
    })).id
    await db.prisma.staffLoan.create({
      data: { staffId: ids.staff, amount: 600, monthlyDeduction: 100, balance: 600, reason: 'x', status: 'DISBURSED', disbursedAt: PAID_AT },
    })

    scanId = (await runRepairScan(FINANCE)).id
  })
  afterAll(async () => { await db?.teardown() })

  it('is refused while a repair that comes first still has something to do', async () => {
    // The settings stand-in answers these two keys by name.
    expect([SETTING_KEYS.FINANCE_REVENUE_RECOGNITION_MODE, SETTING_KEYS.CURRENT_ACADEMIC_YEAR])
      .toEqual(['finance.revenueRecognitionMode', 'current_academic_year'])
    const status = await getCutoverStatus(CUTOVER, NOW)
    expect(status.checks.filter((c) => !c.passed).map((c) => c.id)).toEqual(['repairs'])
    await expect(prepare()).rejects.toMatchObject({ code: 'STATE_CONFLICT' })

    const repair = await prepareRepairBatch({ scanId, repairClass: 'B', ruleIds: ['RB-1'] }, FINANCE)
    const link = await prepareRepairBatch({ scanId, repairClass: 'A', ruleIds: ['RA-2'] }, FINANCE) // the credit to its payment
    await approveRepairBatch(link.batchId!, 'checked', HIGH)
    await applyRepairBatch(link.batchId!, 'pre-P9-A', FINANCE, NOW)

    // A repair batch waiting for approval holds the cutover back as well.
    expect((await getCutoverStatus(CUTOVER, NOW)).checks.filter((c) => !c.passed).map((c) => c.id)).toEqual(['batches', 'repairs'])
    await approveRepairBatch(repair.batchId!, 'checked', HIGH)
    await applyRepairBatch(repair.batchId!, 'pre-P9-B', FINANCE, NOW) // the same clock as the cutover, which compares the two

    // The receipts just recorded now have revenue to sort (all tuition here, so nothing moves); that rule comes first too.
    const sorting = await prepareRepairBatch({ scanId, repairClass: 'B', ruleIds: ['RB-4'] }, FINANCE)
    await approveRepairBatch(sorting.batchId!, 'checked', HIGH)
    await applyRepairBatch(sorting.batchId!, 'pre-P9-B-2', FINANCE, NOW)

    const ready = await getCutoverStatus(CUTOVER, NOW)
    expect(ready.checks.filter((c) => !c.passed)).toEqual([])
    expect(ready).toMatchObject({ date: CUTOVER, blockerCount: 0, applied: null, openBatch: null })
    await expect(prepareCutover({ scanId, cutoverDate: '2026-12-02' }, FINANCE, NOW)).rejects.toThrowError(/after today/)
  })

  it('shows what it would do, and is not applied once the books have moved on', async () => {
    const before = await balances()
    const prepared = await prepare()
    const batch = await getRepairBatch(prepared.batchId!)
    expect(batch.items.map((i) => [i.sourceType, i.amount])).toEqual([
      ['INVOICE_SET', '0.00'], ['INVOICE', expect.any(String)], ['INVOICE', expect.any(String)], ['INVOICE', expect.any(String)],
      ['STUDENT_CREDIT_SET', '200.00'], ['LIBRARY_FINE', '300.00'], ['STAFF_LOAN_BOOK', '600.00'],
    ])
    expect(batch.items.filter((i) => i.sourceType === 'INVOICE').map((i) => i.amount).sort()).toEqual(['600.00', '700.00', '800.00'])
    const effect = Object.fromEntries(batch.cutoverEffect!.controlAccounts.map((a) => [a.code, [a.ledgerAfter, a.differenceAfter]]))
    expect(effect).toEqual({
      '1100': ['1800.00', '0.00'], '1110': ['300.00', '0.00'], '1150': ['600.00', '0.00'], '2200': ['200.00', '0.00'], '2210': ['1500.00', '0.00'],
    })
    expect(await balances()).toEqual(before) // previewing posts nothing
    await expect(prepare()).rejects.toMatchObject({ code: 'STATE_CONFLICT' })

    await approveRepairBatch(prepared.batchId!, 'checked', HIGH)
    const added = await db.prisma.libraryFine.create({
      data: { fineNumber: 'LFN-2026-9002', studentId: ids.student, bookTitle: 'Globe', reason: 'Late', amount: 50, markedByUid: 'librarian' },
    })
    await expect(applyRepairBatch(prepared.batchId!, 'pre-P9-04', FINANCE, NOW)).rejects.toThrowError(/books have changed/)
    expect(await balances()).toEqual(before)
    await cancelRepairBatch(prepared.batchId!, FINANCE)
    await db.prisma.$executeRaw`UPDATE "library_fines" SET "status" = 'CANCELLED', "cancelledAt" = now(), "cancelledByUid" = 'x', "cancelReason" = 'seed' WHERE "id" = ${added.id}`
  })

  it('applies as one step, after which the control accounts agree; reversing it leaves nothing behind', async () => {
    const before = await balances()
    const storedBefore = await invoice(ids.later)
    const prepared = await prepare()
    await approveRepairBatch(prepared.batchId!, 'checked', HIGH)
    const applied = await applyRepairBatch(prepared.batchId!, 'pre-P9-04', FINANCE, NOW)
    expect(applied.items.filter((i) => i.status !== 'APPLIED').map((i) => [i.sourceType, i.message])).toEqual([])
    expect(applied.verification).toMatchObject({ trialBalance: { balanced: true }, auditChain: { ok: true } })

    expect(await balances()).toMatchObject({
      '1100': '1800.00', '1110': '300.00', '1150': '600.00', '2200': '-200.00', '2210': '-1500.00',
      '3200': '-1150.00', // fees 600 + fine 300 + loan 600, less credit 150 and the 200 received last year
      '4000': (Number(before['4000']) + 150).toFixed(2), // not income: 100 paid ahead for term 2 and the 50 paid over
    })
    expect(await ties()).toEqual({
      '1100': ['1800.00', '1800.00', 'AGREES'], '1110': ['300.00', '300.00', 'AGREES'], '1150': ['600.00', '600.00', 'AGREES'],
      '2200': ['200.00', '200.00', 'AGREES'], '2210': ['1500.00', '1500.00', 'AGREES'],
    })
    expect(await invoice(ids.open)).toMatchObject({ recognitionStatus: 'POSTED' })
    expect(await invoice(ids.settled)).toMatchObject({ recognitionStatus: 'POSTED' })
    expect(await invoice(ids.later)).toMatchObject({ recognitionStatus: 'DEFERRED' })
    expect(await invoice(ids.ahead)).toMatchObject({ recognitionStatus: 'DEFERRED' })
    expect((await db.prisma.libraryFine.findUniqueOrThrow({ where: { id: ids.fine } })).accruedAt).not.toBeNull()
    expect((await getCutoverStatus(CUTOVER, NOW)).applied).toMatchObject({ cutoverDate: CUTOVER })
    await expect(prepare()).rejects.toMatchObject({ code: 'STATE_CONFLICT' })

    await reverseRepairBatch(prepared.batchId!, 'rehearsal', HIGH)
    expect(await balances()).toEqual(before)
    const restored = await invoice(ids.later)
    expect(restored.recognitionStatus).toBe('NOT_POSTED')
    expect(restored.lineItems[0]!.grossAmount).toBeNull()
    expect(restored.lineItems[0]!.recognisedAmount.toFixed(2)).toBe(storedBefore.lineItems[0]!.recognisedAmount.toFixed(2))
    expect((await db.prisma.libraryFine.findUniqueOrThrow({ where: { id: ids.fine } })).accruedAt).toBeNull()
  })

  it('afterwards: an old receipt can be reversed, deferred fees are released, and the cutover can no longer be undone', async () => {
    const prepared = await prepare()
    await approveRepairBatch(prepared.batchId!, 'checked', HIGH)
    await applyRepairBatch(prepared.batchId!, 'pre-P9-04-again', FINANCE, NOW)
    const income = await net('4000')

    // Lock: an earlier repair cannot be taken out from under the opening balances.
    const repair = await db.prisma.repairBatch.findFirstOrThrow({ where: { repairClass: 'B', status: 'APPLIED' } })
    await expect(reverseRepairBatch(repair.id, 'too late', HIGH)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })

    const request = await requestPaymentReversal({ paymentId: ids.payment, reason: 'Cheque bounced' }, FINANCE.uid, FINANCE.role)
    await approvePaymentReversal(request.id, HIGH.uid, HIGH.role)
    expect(await net('1100')).toBe('2200.00')
    // The mirror took 400 out of income; the restatement puts it back, since the fee was still earned.
    expect(await net('4000')).toBe(income)
    expect((await ties())['1100']).toEqual(['2200.00', '2200.00', 'AGREES'])

    // The same for money paid ahead: it is owed again, and what is deferred to term start does not change.
    const ahead = await requestPaymentReversal({ paymentId: ids.aheadPayment, reason: 'Cheque bounced' }, FINANCE.uid, FINANCE.role)
    await approvePaymentReversal(ahead.id, HIGH.uid, HIGH.role)
    expect(await net('1100')).toBe('2300.00')
    expect(await net('4000')).toBe(income)
    expect((await ties())['2210']).toEqual(['1500.00', '1500.00', 'AGREES'])

    await releaseDeferredRevenue(new Date('2027-01-11T06:00:00Z'))
    expect((await ties())['2210']).toEqual(['0.00', '0.00', 'AGREES'])
    // At term start the whole of term 2 (800 and 700) is income, once.
    expect(await net('4000')).toBe((Number(income) - 1500).toFixed(2))

    await expect(reverseRepairBatch(prepared.batchId!, 'too late', HIGH)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})
