// @vitest-environment node
/**
 * paymentV2Service.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-03 (T-01, T-02, T-07, T-08 variants; PR-03; INV-03; UQ-07, UQ-08).
 *
 * The splitting of a payment, the reference rules and the ledger plan are tested as pure functions. The transaction
 * around them is tested with Prisma and the register mocked: what is written, what is booked, and what is refused
 * before anything is written. That two connections cannot both use one reference (the unique index) and that two
 * cashiers on one invoice take turns (the row lock) are proven in the integration suite, which is not run here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(),
    create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    $queryRaw: vi.fn(),
    invoice: model(), invoiceLineItem: model(), financialAccount: model(), payment: model(), paymentAllocation: model(),
    studentCredit: model(), student: model(), financialEvidence: model(),
    installmentPlan: model(), installment: model(), installmentAllocation: model(), // [P3-09]
  }
  prisma.$transaction = vi.fn()
  return {
    prisma, recordAndPost: vi.fn(), audit: vi.fn(), assertDateOpen: vi.fn(), nextNumber: vi.fn(), get: vi.fn(),
    updateInvoice: vi.fn(), getFileMetadata: vi.fn(), streamFile: vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/algoliaService', () => ({ updateInvoice: h.updateInvoice }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen: h.assertDateOpen }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: h.nextNumber }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true), get: h.get, getMany: vi.fn() }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance_evidence' },
  getFileMetadata: h.getFileMetadata,
  streamFile: h.streamFile,
}))
vi.mock('@/server/services/accountMappingService', async () => {
  const actual = await vi.importActual<typeof import('../accountMappingService')>('../accountMappingService')
  const { defaultCodeFor } = await import('@shared/constants/chartOfAccounts')
  return {
    ...actual,
    createMappingResolver: () => ({
      code: async (k: string) => defaultCodeFor(k as never),
      codes: async (keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, defaultCodeFor(k as never)])),
    }),
  }
})

import {
  daysBefore, formatPaymentNumber, normaliseReference, paidAtInstant, paymentPlan, planAllocations, recordPaymentV2,
  referenceNamespaceFor,
} from '../paymentV2Service'
import { FinancialError } from '../../lib/financialUnitOfWork'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'
import { RecordPaymentV2Schema } from '@shared/schemas/finance'

const dec = (v: string | number) => new Decimal(v)
const AR = defaultCodeFor('AR.STUDENT')
const CREDIT = defaultCodeFor('LIAB.STUDENT_CREDIT')
const REVENUE = defaultCodeFor('REVENUE.FEE.TUITION')

// ─────────────────────────────────────────────────────────────────────────────
describe('references', () => {
  it('normalises: trimmed, upper-case, separators and spaces removed', () => {
    expect(normaliseReference('  nb-783 476/292.362 ')).toBe('NB783476292362')
    expect(normaliseReference('mp_2611.07:AB')).toBe('MP261107AB')
    expect(normaliseReference('   ')).toBeNull()
    expect(normaliseReference(undefined)).toBeNull()
  })

  it('the same slip typed two ways is the same reference', () => {
    expect(normaliseReference('NB-783476')).toBe(normaliseReference('nb 783476'))
  })

  it('namespaces: bank per account, mobile money per provider, cheque per drawer bank', () => {
    expect(referenceNamespaceFor({ method: 'BANK_TRANSFER', financialAccountId: 'fa1' })).toBe('BANK:fa1')
    expect(referenceNamespaceFor({ method: 'BANK_TRANSFER', financialAccountId: 'fa2' })).toBe('BANK:fa2')
    expect(referenceNamespaceFor({ method: 'AIRTEL_MONEY', financialAccountId: 'fa3' })).toBe('MOBILE:AIRTEL')
    expect(referenceNamespaceFor({ method: 'AIRTEL_MONEY', financialAccountId: 'fa9' })).toBe('MOBILE:AIRTEL')
    expect(referenceNamespaceFor({ method: 'TNM_MPAMBA', financialAccountId: 'fa4' })).toBe('MOBILE:TNM')
    expect(referenceNamespaceFor({ method: 'CHEQUE', financialAccountId: 'fa5', methodDetails: { drawerBank: 'nbm' } })).toBe('CHEQUE:NBM')
    expect(referenceNamespaceFor({ method: 'CHEQUE', financialAccountId: 'fa5' })).toBe('CHEQUE:UNKNOWN')
    expect(referenceNamespaceFor({ method: 'POS_CARD', financialAccountId: 'fa6' })).toBe('POS:fa6')
    expect(referenceNamespaceFor({ method: 'CASH', financialAccountId: 'fa7' })).toBe('CASH:fa7')
  })

  it('numbers are PMT-YYYY-000000', () => {
    expect(formatPaymentNumber(2026, 7)).toBe('PMT-2026-000007')
    expect(formatPaymentNumber(2027, 123456)).toBe('PMT-2027-123456')
  })
})

describe('the payment date', () => {
  const now = new Date('2026-12-07T15:30:00.000Z')
  it('today keeps the real time; another day is noon in school time', () => {
    expect(paidAtInstant(undefined, now)).toBe(now)
    expect(paidAtInstant('2026-12-07', now)).toBe(now)
    expect(paidAtInstant('2026-12-01', now).toISOString()).toBe('2026-12-01T10:00:00.000Z')
  })
  it('counts whole days back', () => {
    expect(daysBefore('2026-12-07', '2026-12-07')).toBe(0)
    expect(daysBefore('2026-12-07', '2026-11-07')).toBe(30)
    expect(daysBefore('2026-12-07', '2026-11-06')).toBe(31)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('planAllocations', () => {
  const lines = [
    { id: 'l1', feeName: 'Tuition', balance: dec(100000) },
    { id: 'l2', feeName: 'Transport', balance: dec(20000) },
  ]

  it('pays exactly what was asked, with no credit', () => {
    const r = planAllocations({
      amount: 120000, invoiceBalance: 120000, lines,
      requests: [{ lineItemId: 'l1', amount: 100000 }, { lineItemId: 'l2', amount: 20000 }],
    })
    expect(r.applied.toString()).toBe('120000')
    expect(r.creditAmount.toString()).toBe('0')
    expect(r.overpayments).toEqual([])
  })

  it('more than a fee owes: the excess on that fee is credit', () => {
    const r = planAllocations({
      amount: 30000, invoiceBalance: 120000, lines, requests: [{ lineItemId: 'l2', amount: 30000 }],
    })
    expect(r.rows[0]).toMatchObject({ lineItemId: 'l2' })
    expect(r.rows[0]!.applied.toString()).toBe('20000')
    expect(r.rows[0]!.excess.toString()).toBe('10000')
    expect(r.creditAmount.toString()).toBe('10000')
    expect(r.overpayments).toEqual([{ lineItemId: 'l2', feeName: 'Transport', excess: 10000 }])
  })

  it('money not allocated to any fee is credit too', () => {
    const r = planAllocations({
      amount: 50000, invoiceBalance: 120000, lines, requests: [{ lineItemId: 'l1', amount: 30000 }],
    })
    expect(r.applied.toString()).toBe('30000')
    expect(r.creditAmount.toString()).toBe('20000')
    expect(r.overpayments.at(-1)).toEqual({ lineItemId: '', feeName: 'Unallocated', excess: 20000 })
  })

  it('no allocations: the fees are paid in order, each up to its balance', () => {
    const r = planAllocations({ amount: 110000, invoiceBalance: 120000, lines })
    expect(r.rows.map((x) => [x.lineItemId, x.applied.toString()])).toEqual([['l1', '100000'], ['l2', '10000']])
    expect(r.creditAmount.toString()).toBe('0')
  })

  it('no allocations and more than the invoice owes: the rest is credit', () => {
    const r = planAllocations({ amount: 150000, invoiceBalance: 120000, lines })
    expect(r.applied.toString()).toBe('120000')
    expect(r.creditAmount.toString()).toBe('30000')
  })

  it('a credit note on the invoice lowers what the invoice can take (fees with a negative balance take nothing)', () => {
    const withCreditNote = [...lines, { id: 'cn', feeName: 'Credit note', balance: dec(-30000) }]
    const r = planAllocations({
      amount: 120000, invoiceBalance: 90000, lines: withCreditNote,
      requests: [{ lineItemId: 'l1', amount: 100000 }, { lineItemId: 'l2', amount: 20000 }],
    })
    expect(r.applied.toString()).toBe('90000')
    expect(r.creditAmount.toString()).toBe('30000')
    expect(r.rows.find((x) => x.lineItemId === 'cn')).toBeUndefined()
  })

  it('refuses a fee from another invoice, a fee twice, and more than the payment', () => {
    expect(() => planAllocations({ amount: 10, invoiceBalance: 10, lines, requests: [{ lineItemId: 'zz', amount: 10 }] }))
      .toThrow(/do not belong/)
    expect(() => planAllocations({
      amount: 10, invoiceBalance: 10, lines, requests: [{ lineItemId: 'l1', amount: 5 }, { lineItemId: 'l1', amount: 5 }],
    })).toThrow(/only once/)
    expect(() => planAllocations({ amount: 10, invoiceBalance: 10, lines, requests: [{ lineItemId: 'l1', amount: 11 }] }))
      .toThrow(/more than the payment/)
  })

  it('INV-03: amount = Σ applied + credit, over 300 random payments', () => {
    let seed = 7
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
    for (let i = 0; i < 300; i += 1) {
      const n = 1 + Math.floor(rnd() * 4)
      const ls = Array.from({ length: n }, (_, k) => ({ id: `l${k}`, feeName: `F${k}`, balance: dec((rnd() * 90000).toFixed(2)) }))
      const owed = ls.reduce((a, l) => a.plus(l.balance), dec(0))
      const amount = dec((rnd() * 200000 + 0.01).toFixed(2))
      const requests = rnd() < 0.5
        ? undefined
        : ls.map((l) => ({ lineItemId: l.id, amount: l.balance.times(rnd() * 1.5).toDecimalPlaces(2) }))
      const asked = requests?.reduce((a, r) => a.plus(r.amount), dec(0)) ?? dec(0)
      if (requests && asked.gt(amount)) continue
      const r = planAllocations({ amount, invoiceBalance: owed, lines: ls, requests })
      expect(r.applied.plus(r.creditAmount).toString()).toBe(amount.toString())
      expect(r.applied.lte(owed)).toBe(true)
      for (const row of r.rows) {
        expect(row.applied.plus(row.excess).toString()).toBe(row.requested.toString())
        expect(row.applied.gte(0) && row.excess.gte(0)).toBe(true)
      }
    }
  })
})

describe('paymentPlan (PR-03)', () => {
  const base = {
    accountLedgerCode: '1010', appliedCreditCode: AR, studentCreditCode: CREDIT, studentId: 'stu-1',
    reference: 'PMT-2026-000001', description: 'Fee payment',
  }
  const totals = (lines: Array<{ debit?: number; credit?: number }>) => ({
    debit: lines.reduce((a, l) => a + (l.debit ?? 0), 0), credit: lines.reduce((a, l) => a + (l.credit ?? 0), 0),
  })

  it('Dr the account, Cr the receivable for what was applied, Cr student credit for the rest', () => {
    const p = paymentPlan({ ...base, amount: 150000, applied: 120000, creditAmount: 30000 })
    expect(p.lines.map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])).toEqual([
      ['1010', 150000, 0], [AR, 0, 120000], [CREDIT, 0, 30000],
    ])
    expect(totals(p.lines).debit).toBe(totals(p.lines).credit)
    expect(p.lines.filter((l) => l.partyType === 'STUDENT').length).toBe(2)
  })

  it('no credit: no credit line', () => {
    const p = paymentPlan({ ...base, amount: 5000, applied: 5000, creditAmount: 0 })
    expect(p.lines.map((l) => l.accountCode)).toEqual(['1010', AR])
  })

  it('all credit: no receivable line', () => {
    const p = paymentPlan({ ...base, amount: 5000, applied: 0, creditAmount: 5000 })
    expect(p.lines.map((l) => l.accountCode)).toEqual(['1010', CREDIT])
  })
})

describe('RecordPaymentV2Schema', () => {
  const ok = { invoiceId: 'i1', amount: 1000, method: 'BANK_TRANSFER', financialAccountId: 'fa1', reference: 'NB1234' }
  it('needs a reference unless the payment is cash', () => {
    expect(RecordPaymentV2Schema.safeParse({ ...ok, reference: undefined }).success).toBe(false)
    expect(RecordPaymentV2Schema.safeParse({ ...ok, method: 'CASH', reference: undefined }).success).toBe(true)
  })
  it('refuses the legacy mobile-money method, an account-less payment, three decimals, and a repeated fee', () => {
    expect(RecordPaymentV2Schema.safeParse({ ...ok, method: 'MOBILE_MONEY' }).success).toBe(false)
    expect(RecordPaymentV2Schema.safeParse({ ...ok, financialAccountId: '' }).success).toBe(false)
    expect(RecordPaymentV2Schema.safeParse({ ...ok, amount: 10.123 }).success).toBe(false)
    expect(RecordPaymentV2Schema.safeParse({
      ...ok, allocations: [{ lineItemId: 'a', amount: 1 }, { lineItemId: 'a', amount: 2 }],
    }).success).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('recordPaymentV2', () => {
  const now = new Date('2026-12-07T08:00:00.000Z')
  const account = {
    id: 'fa1', accountCode: 'FA-001', displayName: 'NBM Current', status: 'ACTIVE', currency: 'MWK',
    allowedUses: ['RECEIVE_STUDENT_PAYMENTS'], supportedMethods: ['BANK_TRANSFER', 'CASH'], ledgerAccount: { code: '1010' },
  }
  const invoice = (over: Record<string, unknown> = {}) => ({
    id: 'inv-1', invoiceNumber: 'INV-2026-000001', studentId: 'stu-1', status: 'UNPAID', recognitionStatus: 'POSTED',
    totalAmount: dec(120000), paidAmount: dec(0), balance: dec(120000),
    lineItems: [
      { id: 'l1', feeName: 'Tuition', amount: dec(100000), paidAmount: dec(0), balance: dec(100000) },
      { id: 'l2', feeName: 'Transport', amount: dec(20000), paidAmount: dec(0), balance: dec(20000) },
    ],
    ...over,
  })
  const body = (over: Record<string, unknown> = {}) => ({
    invoiceId: 'inv-1', amount: 120000, method: 'BANK_TRANSFER', financialAccountId: 'fa1', reference: 'NB-783476',
    confirmOverpayment: false, confirmPossibleDuplicate: false, ...over,
  }) as never
  const run = (over: Record<string, unknown> = {}, role = 'finance') => recordPaymentV2(body(over), 'uid-1', role, { now })
  const written = () =>
    h.prisma.payment.create.mock.calls.length + h.prisma.paymentAllocation.create.mock.calls.length +
    h.prisma.invoiceLineItem.update.mock.calls.length + h.prisma.invoice.update.mock.calls.length +
    h.prisma.studentCredit.create.mock.calls.length + h.recordAndPost.mock.calls.length

  beforeEach(() => {
    vi.resetAllMocks()
    h.get.mockImplementation(async (k: string) =>
      ({ 'finance.payment.maxAmount': 100_000_000, 'finance.payment.maxBackdateDays': 30 } as Record<string, number>)[k])
    h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
    h.prisma.$queryRaw.mockResolvedValue([])
    h.prisma.invoice.findUnique.mockResolvedValue(invoice())
    h.prisma.financialAccount.findUnique.mockResolvedValue(account)
    h.prisma.payment.findFirst.mockResolvedValue(null)
    h.prisma.payment.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'pay-1', ...data }))
    h.prisma.invoice.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'inv-1', ...data }))
    h.prisma.student.findUnique.mockResolvedValue({ firstName: 'Ada', lastName: 'Banda' })
    h.nextNumber.mockResolvedValue(7)
    h.assertDateOpen.mockResolvedValue(undefined)
    h.recordAndPost.mockResolvedValue({ transactionId: 'ft1', transactionNumber: 'TXN-1', journalEntryId: 'je1' })
  })

  it('records a full payment: numbered, on the account, allocated, balanced and booked (PR-03)', async () => {
    const r = await run()
    const created = h.prisma.payment.create.mock.calls[0]![0].data
    expect(created).toMatchObject({
      paymentNumber: 'PMT-2026-000007', financialAccountId: 'fa1', reference: 'NB-783476', referenceNormalized: 'NB783476',
      referenceNamespace: 'BANK:fa1', creditAmount: '0.00', amount: '120000.00', recordedByUid: 'uid-1',
    })
    expect(h.prisma.paymentAllocation.create.mock.calls.map((c: Array<{ data: Record<string, unknown> }>) => c[0]!.data))
      .toEqual([
        { paymentId: 'pay-1', lineItemId: 'l1', amount: '100000.00', appliedAmount: '100000.00', excessAmount: '0.00' },
        { paymentId: 'pay-1', lineItemId: 'l2', amount: '20000.00', appliedAmount: '20000.00', excessAmount: '0.00' },
      ])
    expect(h.prisma.invoice.update.mock.calls[0]![0].data).toMatchObject({ paidAmount: '120000.00', balance: '0.00', status: 'PAID' })
    expect(h.prisma.studentCredit.create).not.toHaveBeenCalled()

    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({
      type: 'STUDENT_PAYMENT', sourceType: 'PAYMENT', sourceId: 'pay-1', eventKey: 'RECEIPT', direction: 'IN',
      occurredAt: now, partyType: 'STUDENT', partyId: 'stu-1',
    })
    expect(plan.lines.map((l: { accountCode: string; debit?: number; credit?: number }) => [l.accountCode, l.debit ?? 0, l.credit ?? 0]))
      .toEqual([['1010', 120000, 0], [AR, 0, 120000]])
    expect(h.assertDateOpen).toHaveBeenCalledTimes(1)
    expect(h.audit).toHaveBeenCalledTimes(1)
    expect(r.payment.id).toBe('pay-1')
    expect(h.updateInvoice).toHaveBeenCalled()
  })

  it('P3-09: with an instalment plan, what went to the fees pays the earliest instalments', async () => {
    const due = (m: number) => new Date(2027, m, 1)
    h.prisma.installmentPlan.findUnique.mockResolvedValue({
      id: 'plan-1', invoiceId: 'inv-1',
      installments: [
        { id: 'i2', dueDate: due(2), amount: new Decimal('60000.00'), paidAmount: new Decimal('0'), status: 'PENDING' },
        { id: 'i1', dueDate: due(1), amount: new Decimal('60000.00'), paidAmount: new Decimal('0'), status: 'PENDING' },
        { id: 'i3', dueDate: due(3), amount: new Decimal('60000.00'), paidAmount: new Decimal('0'), status: 'PENDING' },
      ],
    })
    h.prisma.installment.updateMany.mockResolvedValue({ count: 1 })
    await run()
    const updates = h.prisma.installment.updateMany.mock.calls.map((c: Array<{ where: { id: string }; data: Record<string, unknown> }>) => [c[0]!.where.id, c[0]!.data.paidAmount, c[0]!.data.status])
    expect(updates).toEqual([['i1', '60000.00', 'PAID'], ['i2', '60000.00', 'PAID']])
    expect(h.prisma.installmentAllocation.create.mock.calls.map((c: Array<{ data: Record<string, unknown> }>) => [c[0]!.data.installmentId, c[0]!.data.paymentId, c[0]!.data.amount]))
      .toEqual([['i1', 'pay-1', '60000.00'], ['i2', 'pay-1', '60000.00']])
  })

  it('a reference already used on ANOTHER invoice is refused, naming the first receipt; nothing is written', async () => {
    h.prisma.payment.findFirst.mockResolvedValue({ id: 'pay-0', paymentNumber: 'PMT-2026-000003' })
    const err = await run().catch((e) => e)
    expect(err).toBeInstanceOf(FinancialError)
    expect(err).toMatchObject({ code: 'DUPLICATE_REFERENCE', status: 409, details: { paymentNumber: 'PMT-2026-000003' } })
    expect(err.message).toContain('PMT-2026-000003')
    // the lookup is by namespace + normalised reference, never by invoice
    expect(h.prisma.payment.findFirst.mock.calls[0]![0].where).toEqual({
      referenceNamespace: 'BANK:fa1', referenceNormalized: 'NB783476', status: 'RECORDED',
    })
    expect(written()).toBe(0)
  })

  it('two requests that race past the check: the unique index is the last word', async () => {
    h.prisma.payment.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    h.prisma.payment.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'pay-0', paymentNumber: 'PMT-2026-000003' })
    await expect(run()).rejects.toMatchObject({ code: 'DUPLICATE_REFERENCE', status: 409 })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('more than the invoice needs is not recorded until the cashier confirms; then the rest becomes student credit', async () => {
    await expect(run({ amount: 150000 })).rejects.toMatchObject({
      code: 'OVERPAYMENT_CONFIRMATION_REQUIRED', status: 409,
      details: { overpayments: [{ lineItemId: '', feeName: 'Unallocated', excess: 30000 }] },
    })
    expect(written()).toBe(0)

    await run({ amount: 150000, confirmOverpayment: true })
    expect(h.prisma.payment.create.mock.calls[0]![0].data).toMatchObject({ amount: '150000.00', creditAmount: '30000.00' })
    expect(h.prisma.studentCredit.create.mock.calls[0]![0].data).toMatchObject({
      studentId: 'stu-1', amount: '30000.00', originalAmount: '30000.00', sourcePaymentId: 'pay-1',
    })
    const plan = h.recordAndPost.mock.calls[0]![2]
    expect(plan.lines.map((l: { accountCode: string; debit?: number; credit?: number }) => [l.accountCode, l.debit ?? 0, l.credit ?? 0]))
      .toEqual([['1010', 150000, 0], [AR, 0, 120000], [CREDIT, 0, 30000]])
  })

  it('a partial payment leaves the invoice PARTIAL with the fee balances reduced (T-01)', async () => {
    await run({ amount: 60000, allocations: [{ lineItemId: 'l1', amount: 60000 }] })
    expect(h.prisma.invoiceLineItem.update.mock.calls).toHaveLength(1)
    expect(h.prisma.invoiceLineItem.update.mock.calls[0]![0].data).toMatchObject({ paidAmount: '60000.00', balance: '40000.00' })
    expect(h.prisma.invoice.update.mock.calls[0]![0].data).toMatchObject({ paidAmount: '60000.00', balance: '60000.00', status: 'PARTIAL' })
  })

  it('an overdue invoice stays overdue after a part payment (derived, never overwritten)', async () => {
    h.prisma.invoice.findUnique.mockResolvedValue(invoice({ status: 'OVERDUE' }))
    await run({ amount: 1000, allocations: [{ lineItemId: 'l1', amount: 1000 }] })
    expect(h.prisma.invoice.update.mock.calls[0]![0].data.status).toBe('OVERDUE')
  })

  it('an invoice raised before accrual posting credits fee revenue, not a receivable that was never debited', async () => {
    h.prisma.invoice.findUnique.mockResolvedValue(invoice({ recognitionStatus: 'NOT_POSTED' }))
    await run()
    const plan = h.recordAndPost.mock.calls[0]![2]
    expect(plan.lines.map((l: { accountCode: string }) => l.accountCode)).toEqual(['1010', REVENUE])
  })

  it('cash with no reference: a second identical payment within minutes needs confirmation', async () => {
    h.prisma.payment.findFirst.mockResolvedValue({ id: 'pay-0', paymentNumber: 'PMT-2026-000006' })
    await expect(run({ method: 'CASH', reference: undefined, amount: 5000 })).rejects.toMatchObject({
      code: 'POSSIBLE_DUPLICATE', status: 409, details: { paymentNumber: 'PMT-2026-000006' },
    })
    expect(written()).toBe(0)
    const where = h.prisma.payment.findFirst.mock.calls[0]![0].where
    expect(where).toMatchObject({ invoiceId: 'inv-1', method: 'CASH', amount: '5000.00', referenceNormalized: null })
    expect(where.recordedAt.gte).toEqual(new Date(now.getTime() - 10 * 60 * 1000))

    await run({ method: 'CASH', reference: undefined, amount: 5000, confirmPossibleDuplicate: true, allocations: [{ lineItemId: 'l1', amount: 5000 }] })
    expect(h.prisma.payment.create).toHaveBeenCalledTimes(1)
  })

  describe('the receiving account', () => {
    const refused = async (acc: Record<string, unknown> | null, code: string, status: number) => {
      h.prisma.financialAccount.findUnique.mockResolvedValue(acc)
      await expect(run()).rejects.toMatchObject({ code, status })
      expect(written()).toBe(0)
    }
    it('must exist', () => refused(null, 'NOT_FOUND', 404))
    it('must be ACTIVE', () => refused({ ...account, status: 'INACTIVE' }, 'ACCOUNT_INACTIVE', 422))
    it('must accept student payments', () => refused({ ...account, allowedUses: ['RECEIVE_FINES'] }, 'ACCOUNT_INCOMPATIBLE', 422))
    it('must be in MWK', () => refused({ ...account, currency: 'USD' }, 'ACCOUNT_INCOMPATIBLE', 422))
    it('must take the method', () => refused({ ...account, supportedMethods: ['CASH'] }, 'ACCOUNT_INCOMPATIBLE', 422))
  })

  describe('the invoice', () => {
    it('does not exist', async () => {
      h.prisma.invoice.findUnique.mockResolvedValue(null)
      await expect(run()).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    })
    it('a voided invoice takes no payment', async () => {
      h.prisma.invoice.findUnique.mockResolvedValue(invoice({ status: 'VOID' }))
      await expect(run()).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
      expect(written()).toBe(0)
    })
    it('is locked before it is read', async () => {
      await run()
      expect(h.prisma.$queryRaw).toHaveBeenCalled()
      const sql = (h.prisma.$queryRaw.mock.calls[0]![0] as TemplateStringsArray).join('?')
      expect(sql).toContain('FOR UPDATE')
    })
  })

  describe('limits and dates', () => {
    it('an amount over the setting is refused', async () => {
      await expect(run({ amount: 100_000_001 })).rejects.toMatchObject({ code: 'OVER_LIMIT', status: 422 })
      expect(h.prisma.$transaction).not.toHaveBeenCalled()
    })
    it('a future date is refused', async () => {
      await expect(run({ paidAt: '2026-12-08' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    })
    it('further back than the setting needs High Rank; High Rank may', async () => {
      await expect(run({ paidAt: '2026-10-01' }, 'finance')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
      await run({ paidAt: '2026-10-01' }, 'high_rank')
      const created = h.prisma.payment.create.mock.calls[0]![0].data
      expect(created.paidAt.toISOString()).toBe('2026-10-01T10:00:00.000Z')
      // the entry is dated by the business date
      expect(h.recordAndPost.mock.calls[0]![1].occurredAt.toISOString()).toBe('2026-10-01T10:00:00.000Z')
    })
    it('within the setting is fine for finance', async () => {
      await run({ paidAt: '2026-11-07' })
      expect(h.prisma.payment.create).toHaveBeenCalledTimes(1)
    })
    it('a closed financial period refuses the payment before anything is written', async () => {
      h.assertDateOpen.mockRejectedValue(new FinancialError('PERIOD_CLOSED', 422, 'The period of 2026-12-07 is closed.'))
      await expect(run()).rejects.toMatchObject({ code: 'PERIOD_CLOSED' })
      expect(written()).toBe(0)
      expect(h.prisma.payment.create).not.toHaveBeenCalled()
    })
  })

  describe('evidence', () => {
    it('keeps the file with its checksum, in the same transaction', async () => {
      h.getFileMetadata.mockResolvedValue({ name: 'slip.png', mimeType: 'image/png', sizeBytes: 3, createdAt: now })
      h.streamFile.mockResolvedValue({ buffer: new Uint8Array([1, 2, 3]).buffer, mimeType: 'image/png', filename: 'slip.png' })
      await run({ evidence: [{ fileId: 'finance_evidence_abc', kind: 'BANK_SLIP' }] })
      const row = h.prisma.financialEvidence.create.mock.calls[0]![0].data
      expect(row).toMatchObject({
        ownerType: 'PAYMENT', ownerId: 'pay-1', kind: 'BANK_SLIP', fileKey: 'finance_evidence_abc', fileName: 'slip.png', sizeBytes: 3,
      })
      expect(row.sha256).toMatch(/^[0-9a-f]{64}$/)
    })
    it('refuses a file from somewhere else, before the transaction', async () => {
      await expect(run({ evidence: [{ fileId: 'expense_receipt_abc', kind: 'RECEIPT' }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      expect(h.prisma.$transaction).not.toHaveBeenCalled()
    })
  })
})
