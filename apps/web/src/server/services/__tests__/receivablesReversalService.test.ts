// @vitest-environment node
/**
 * receivablesReversalService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-06 (SM-03, SoD-02; PR-06, PR-07, PR-09; INV-02; Part 4 §2.6, §3.2).
 *
 * The transaction runs against in-memory rows whose conditional `updateMany` behaves like the database's one-statement
 * update (changes the row only if the condition still holds, says how many it changed). That is what the "decided once" and
 * "reversed once" claims rely on. The real row lock, the partial unique indexes, the SoD CHECK and the register's own
 * "reverse once" are proven by the migration run and the integration suite, not here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({
  recordAndPost: vi.fn(), reverseAndPost: vi.fn(), audit: vi.fn(), runTx: vi.fn(), openRefund: vi.fn(), refundAccount: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost, reverseAndPost: h.reverseAndPost }))
// [P3-F1] The refund itself is tested in refundService.test.ts; here only that the reversal asks for it, once, in the same transaction.
vi.mock('@/server/services/refundService', async () => {
  const actual = await vi.importActual<typeof import('../refundService')>('../refundService')
  return { ...actual, openRefundForReversal: h.openRefund, assertRefundAccount: h.refundAccount }
})
vi.mock('@/server/services/algoliaService', () => ({ updateInvoice: vi.fn() }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen: vi.fn() }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(), nextInvoiceNumber: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true), get: vi.fn(), getMany: vi.fn() }))
vi.mock('@/server/lib/financialUnitOfWork', async () => {
  const actual = await vi.importActual<typeof import('../../lib/financialUnitOfWork')>('../../lib/financialUnitOfWork')
  return { ...actual, runFinancialTransaction: (_o: unknown, fn: (tx: unknown) => unknown) => h.runTx(fn) }
})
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
  approveInvoiceAdjustment, approvePaymentReversal, assertCreditNoteFits, cancelPaymentReversal, creditNoteLine,
  rejectInvoiceAdjustment, requestCreditNote, requestInvoiceVoid, requestPaymentReversal, reversalLinePlan, voidPlan,
} from '../receivablesReversalService'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'

const dec = (v: string | number) => new Decimal(v)
const AR = defaultCodeFor('AR.STUDENT')
const DEFERRED = defaultCodeFor('LIAB.DEFERRED_INCOME')
const REVENUE = defaultCodeFor('REVENUE.FEE.TUITION')
const NOW = new Date('2026-12-08T10:00:00.000Z')
const codes = {
  ar: AR, arSponsor: defaultCodeFor('AR.SPONSOR'), deferred: DEFERRED,
  revenue: (k: string) => defaultCodeFor(k as never),
}

interface Line {
  id: string; invoiceId: string; kind: string; feeName: string; feeCategory: string | null; feeStructureId: string | null
  amount: Decimal; paidAmount: Decimal; balance: Decimal; grossAmount: Decimal | null; sponsorFundedShare: Decimal
  recognisedAmount: Decimal; recognitionDate: Date | null; revenueMappingKey: string | null; version: number
}
interface Inv {
  id: string; invoiceNumber: string; studentId: string; status: string; recognitionStatus: string
  subtotal: Decimal; totalAmount: Decimal; paidAmount: Decimal; balance: Decimal; version: number
}
interface Pay {
  id: string; invoiceId: string; status: string; paymentNumber: string | null; amount: Decimal; creditAmount: Decimal
  financialAccountId: string | null; allocations: Array<{ lineItemId: string; appliedAmount: Decimal | null }>; studentCredits: Array<{ id: string; refundedAmount: Decimal }>
}
interface Req { id: string; paymentId?: string; invoiceId?: string; kind?: string; lineItemId?: string | null; amount?: Decimal | null; status: string; requestedByUid: string; reason: string }
interface World {
  inv: Inv; lines: Line[]; payments: Pay[]; payReq: Req[]; adjReq: Req[]
  creditClaim: number; used: Array<{ amount: Decimal; invoice: { invoiceNumber: string } }>; original: { id: string; journalEntryId: string | null; status: string } | null
  appCount: number; uniqueOnCreate?: boolean
  /** [P9-04] Where the receipt being reversed was credited. */
  credited: Array<{ credit: Decimal; account: { code: string } }>
  charge?: { id: string; sponsorId: string; status: string; paidAmount: Decimal } | null
  plan?: { id: string; totalAmount: Decimal; installments: Array<{ id: string; dueDate: Date; amount: Decimal; paidAmount: Decimal; status: string }> }
}

const line = (id: string, over: Partial<Line> = {}): Line => ({
  id, invoiceId: 'inv-1', kind: 'FEE', feeName: 'Tuition', feeCategory: 'TUITION', feeStructureId: 'fee-1',
  amount: dec(1000), paidAmount: dec(0), balance: dec(1000), grossAmount: dec(1000), sponsorFundedShare: dec(0),
  recognisedAmount: dec(1000), recognitionDate: new Date('2026-09-01T00:00:00Z'), revenueMappingKey: 'REVENUE.FEE.TUITION', version: 0, ...over,
})
const world = (over: Partial<World> = {}): World => ({
  inv: {
    id: 'inv-1', invoiceNumber: 'INV-2026-00001', studentId: 'stu-1', status: 'UNPAID', recognitionStatus: 'POSTED',
    subtotal: dec(1000), totalAmount: dec(1000), paidAmount: dec(0), balance: dec(1000), version: 0,
  },
  lines: [line('l1')], payments: [], payReq: [], adjReq: [], creditClaim: 1, used: [],
  original: { id: 'ft-orig', journalEntryId: 'je-orig', status: 'POSTED' }, appCount: 0,
  // Taken under accrual: the receipt credited the receivable, so reversing it needs nothing more.
  credited: [{ credit: dec(400), account: { code: AR } }], ...over,
})

function makeTx(w: World) {
  const inc = (cur: Decimal, v: unknown) => (v && typeof v === 'object' && 'increment' in (v as object) ? cur.plus(dec((v as { increment: string }).increment))
    : v && typeof v === 'object' && 'decrement' in (v as object) ? cur.minus(dec((v as { decrement: string }).decrement)) : dec(v as string))
  const reqRepo = (rows: Req[]) => ({
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
      const r = rows.find((x) => x.id === where.id)
      if (!r) return null
      return { ...r, payment: { id: r.paymentId, invoiceId: w.inv.id } }
    }),
    updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: Record<string, unknown> }) => {
      await Promise.resolve()
      const r = rows.find((x) => x.id === where.id && x.status === where.status)
      if (!r) return { count: 0 }
      Object.assign(r, data)
      return { count: 1 }
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      Object.assign(rows.find((x) => x.id === where.id)!, data)
      return {}
    }),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      if (w.uniqueOnCreate) throw Object.assign(new Error('unique'), { code: 'P2002' })
      const row = { id: `req-${rows.length + 1}`, status: 'REQUESTED', ...data } as unknown as Req
      rows.push(row)
      return row
    }),
  })
  const invView = () => ({ ...w.inv, lineItems: w.lines.map((l) => ({ ...l })) })
  return {
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => w.creditClaim),
    paymentReversalRequest: reqRepo(w.payReq),
    invoiceAdjustmentRequest: reqRepo(w.adjReq),
    payment: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => w.payments.find((p) => p.id === where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => w.payments.find((p) => p.id === where.id)!),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: Record<string, unknown> }) => {
        const p = w.payments.find((x) => x.id === where.id && x.status === where.status)
        if (!p) return { count: 0 }
        Object.assign(p, data)
        return { count: 1 }
      }),
    },
    invoice: {
      findUnique: vi.fn(async ({ where, include }: { where: { id: string }; include?: { lineItems?: { where?: { id?: string } } } }) => {
        if (where.id !== w.inv.id) return null
        const view = invView()
        const only = include?.lineItems?.where?.id
        return only ? { ...view, lineItems: view.lineItems.filter((l) => l.id === only) } : view
      }),
      findUniqueOrThrow: vi.fn(async () => invView()),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        w.inv.subtotal = inc(w.inv.subtotal, data.subtotal ?? { increment: '0' })
        w.inv.totalAmount = inc(w.inv.totalAmount, data.totalAmount ?? { increment: '0' })
        w.inv.paidAmount = data.paidAmount ? inc(w.inv.paidAmount, data.paidAmount) : w.inv.paidAmount
        w.inv.balance = inc(w.inv.balance, data.balance)
        if (data.status) w.inv.status = data.status as string
        return w.inv
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { status?: { not: string } }; data: Record<string, unknown> }) => {
        if (where.status?.not === w.inv.status) return { count: 0 }
        w.inv.status = data.status as string
        w.inv.balance = dec(data.balance as number)
        return { count: 1 }
      }),
    },
    invoiceLineItem: {
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const l = w.lines.find((x) => x.id === where.id)!
        l.paidAmount = inc(l.paidAmount, data.paidAmount)
        l.balance = inc(l.balance, data.balance)
        return l
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const l = { id: `new-${w.lines.length + 1}`, ...data } as unknown as Line
        l.amount = dec(l.amount as unknown as string); l.paidAmount = dec(0); l.balance = dec(l.balance as unknown as string)
        l.recognisedAmount = dec(l.recognisedAmount as unknown as string)
        w.lines.push(l)
        return l
      }),
      findMany: vi.fn(async () => w.lines.map((l) => ({ ...l }))),
    },
    creditApplication: { findMany: vi.fn(async () => w.used), count: vi.fn(async () => w.appCount) },
    financialTransaction: { findFirst: vi.fn(async () => w.original) },
    journalLine: { findMany: vi.fn(async () => w.credited) },
    installmentAllocation: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) }, // [P3-09] nothing allocated to instalments here
    installmentPlan: {
      // [P3-F2] An instalment plan only when the test gives the invoice one; it is re-sized when the invoice changes.
      findUnique: vi.fn(async () => (w.plan ? { ...w.plan, installments: w.plan.installments.map((i) => ({ ...i })) } : null)),
      update: vi.fn(async ({ data }: { data: { totalAmount: string } }) => { w.plan!.totalAmount = dec(data.totalAmount); return {} }),
    },
    installment: {
      updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: { amount: string; status?: string } }) => {
        const i = w.plan?.installments.find((x) => x.id === where.id)
        if (!i) return { count: 0 }
        i.amount = dec(data.amount); if (data.status) i.status = data.status
        return { count: 1 }
      }),
      deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => {
        const n = w.plan!.installments.length
        w.plan!.installments = w.plan!.installments.filter((x) => x.id !== where.id)
        return { count: n - w.plan!.installments.length }
      }),
      create: vi.fn(),
    },
    sponsorCharge: {
      findUnique: vi.fn(async () => (w.charge ? { ...w.charge } : null)),
      updateMany: vi.fn(async ({ where, data }: { where: { status: string }; data: Record<string, unknown> }) => {
        if (!w.charge || w.charge.status !== where.status) return { count: 0 }
        Object.assign(w.charge, data)
        return { count: 1 }
      }),
    },
  }
}

const reversalLines = () => (h.reverseAndPost.mock.calls[0]![1]) as { originalTransactionId: string; journalEntryId: string; reason: string; event: { type: string; eventKey: string } }
const posted = () => (h.recordAndPost.mock.calls[0]![2]) as { lines: Array<{ accountCode: string; debit?: number | string; credit?: number | string }> }
const net = (plan: { lines: Array<{ accountCode: string; debit?: number | string; credit?: number | string }> }, code: string) =>
  plan.lines.filter((l) => l.accountCode === code).reduce((s, l) => s + Number(l.debit ?? 0) - Number(l.credit ?? 0), 0)

beforeEach(() => {
  h.openRefund.mockReset(); h.refundAccount.mockReset().mockResolvedValue(undefined)
  vi.clearAllMocks()
  h.recordAndPost.mockResolvedValue({ transactionId: 'ft-new', transactionNumber: 'TXN-1', journalEntryId: 'je-new' })
  h.reverseAndPost.mockResolvedValue({ transactionId: 'ft-rev', transactionNumber: 'TXN-2', journalEntryId: 'je-rev' })
})

describe('pure helpers', () => {
  it('reversalLinePlan sums per fee and refuses legacy rows or a fee with too little paid', () => {
    const lines = [{ id: 'a', paidAmount: dec(500), feeName: 'Tuition' }, { id: 'b', paidAmount: dec(50), feeName: 'Lab' }]
    const plan = reversalLinePlan([{ lineItemId: 'a', appliedAmount: dec(300) }, { lineItemId: 'a', appliedAmount: dec(100) }, { lineItemId: 'b', appliedAmount: dec(0) }], lines)
    expect(plan.perLine).toHaveLength(1)
    expect(plan.total.toFixed(2)).toBe('400.00')
    expect(() => reversalLinePlan([{ lineItemId: 'a', appliedAmount: null }], lines)).toThrowError(/before payments were split/)
    expect(() => reversalLinePlan([{ lineItemId: 'b', appliedAmount: dec(60) }], lines)).toThrowError(/less paid/)
  })

  it('voidPlan mirrors the posting: receivable off, earned revenue back, unreleased deferred back, and it balances', () => {
    const lines = [
      { amount: dec(1000), sponsorFundedShare: dec(0), recognisedAmount: dec(1000), revenueMappingKey: 'REVENUE.FEE.TUITION', grossAmount: dec(1000) },
      { amount: dec(400), sponsorFundedShare: dec(100), recognisedAmount: dec(0), revenueMappingKey: 'REVENUE.FEE.TUITION', grossAmount: dec(500) },
      { amount: dec(90), sponsorFundedShare: dec(0), recognisedAmount: dec(0), revenueMappingKey: null, grossAmount: null },
    ]
    const plan = voidPlan(lines, { codes, studentId: 's', sponsorId: null }, 'INV', 'void')!
    expect(net(plan, AR)).toBe(-1400)
    expect(net(plan, defaultCodeFor('AR.SPONSOR'))).toBe(-100)
    expect(net(plan, REVENUE)).toBe(1000)
    expect(net(plan, DEFERRED)).toBe(500)
    const total = plan.lines.reduce((s, l) => s + Number(l.debit ?? 0) - Number(l.credit ?? 0), 0)
    expect(total).toBe(0)
    expect(voidPlan([lines[2]!], { codes, studentId: 's', sponsorId: null }, 'INV', 'void')).toBeNull()
  })

  it('creditNoteLine posts to revenue when the fee was earned in full and to deferred income when not', () => {
    const earned = creditNoteLine({ amount: dec(1000), sponsorFundedShare: dec(0), recognisedAmount: dec(1000), grossAmount: dec(1000) }, '200')
    expect(earned.amount.toFixed(2)).toBe('-200.00')
    expect(earned.recognisedAmount.toFixed(2)).toBe('-200.00')
    expect(earned.recognitionDay).toBeNull()
    const deferred = creditNoteLine({ amount: dec(1000), sponsorFundedShare: dec(0), recognisedAmount: dec(0), grossAmount: dec(1000) }, '200')
    expect(deferred.recognisedAmount.toFixed(2)).toBe('0.00')
    expect(deferred.recognitionDay).toBe('9999-12-31')
  })

  it('a credit note cannot take a fee or the invoice below what was paid', () => {
    const l = { feeName: 'Tuition', balance: dec(300), amount: dec(1000) }
    expect(() => assertCreditNoteFits('300', l, { balance: dec(900), invoiceNumber: 'I' })).not.toThrow()
    expect(() => assertCreditNoteFits('300.01', l, { balance: dec(900), invoiceNumber: 'I' })).toThrowError(/still to pay/)
    expect(() => assertCreditNoteFits('300', l, { balance: dec(200), invoiceNumber: 'I' })).toThrowError(/Invoice I only has/)
    expect(() => assertCreditNoteFits('1', { feeName: 'x', balance: dec(-5), amount: dec(-5) }, { balance: dec(10), invoiceNumber: 'I' })).toThrowError(/another credit note/)
  })
})

describe('requesting a payment reversal', () => {
  const pay = (over: Partial<Pay> = {}): Pay => ({
    id: 'p1', invoiceId: 'inv-1', status: 'RECORDED', paymentNumber: 'PMT-2026-000001', amount: dec(400), creditAmount: dec(0),
    financialAccountId: 'fa-1', allocations: [{ lineItemId: 'l1', appliedAmount: dec(400) }], studentCredits: [], ...over,
  })
  const run = (w: World) => h.runTx.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(makeTx(w)))

  it('records the request and the audit row', async () => {
    const w = world({ payments: [pay()] }); run(w)
    const r = await requestPaymentReversal({ paymentId: 'p1', reason: 'Bounced cheque' }, 'fin-1', 'finance')
    expect(r.status).toBe('REQUESTED')
    expect(w.payReq).toHaveLength(1)
    expect(h.audit).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a payment from before the new rules', { paymentNumber: null }, /before the new payment rules/],
    ['a payment already reversed', { status: 'REVERSED' }, /already been reversed/],
  ])('refuses %s', async (_n, over, msg) => {
    run(world({ payments: [pay(over as Partial<Pay>)] }))
    await expect(requestPaymentReversal({ paymentId: 'p1', reason: 'Bounced cheque' }, 'fin-1', 'finance')).rejects.toThrowError(msg)
  })

  it('refuses a missing payment, a short reason, and a second open request (unique index)', async () => {
    run(world())
    await expect(requestPaymentReversal({ paymentId: 'nope', reason: 'Bounced cheque' }, 'u', 'finance')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    run(world({ payments: [pay()] }))
    await expect(requestPaymentReversal({ paymentId: 'p1', reason: 'no' }, 'u', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    run(world({ payments: [pay()], uniqueOnCreate: true }))
    await expect(requestPaymentReversal({ paymentId: 'p1', reason: 'Bounced cheque' }, 'u', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('a reversal that asks for the money back (I-140)', () => {
  const payment = (): Pay => ({
    id: 'p1', invoiceId: 'inv-1', status: 'RECORDED', paymentNumber: 'PMT-2026-000001', amount: dec(400), creditAmount: dec(0),
    financialAccountId: 'fa-1', allocations: [{ lineItemId: 'l1', appliedAmount: dec(400) }], studentCredits: [],
  })
  const setup = (reqOver: Record<string, unknown> = {}) => {
    const w = world({
      inv: { ...world().inv, status: 'PARTIAL', paidAmount: dec(400), balance: dec(600) },
      lines: [line('l1', { paidAmount: dec(400), balance: dec(600) })],
      payments: [payment()],
      payReq: [{ id: 'rq1', paymentId: 'p1', status: 'REQUESTED', requestedByUid: 'fin-1', reason: 'Wrong student', ...reqOver } as Req],
    })
    h.runTx.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(makeTx(w)))
    return w
  }

  it('stores how and from where on the request, after checking the account can pay refunds', async () => {
    const w = setup(); w.payReq.length = 0
    await requestPaymentReversal({ paymentId: 'p1', reason: 'Wrong student', refund: { method: 'BANK_TRANSFER', financialAccountId: 'acc-9' } }, 'fin-1', 'finance')
    expect(h.refundAccount).toHaveBeenCalledWith(expect.anything(), 'acc-9', 'BANK_TRANSFER')
    expect(w.payReq[0]).toMatchObject({ refundMethod: 'BANK_TRANSFER', refundAccountId: 'acc-9' })
  })

  it('refuses a method that is not a refund method, before anything is stored', async () => {
    const w = setup(); w.payReq.length = 0
    await expect(requestPaymentReversal({ paymentId: 'p1', reason: 'Wrong student', refund: { method: 'BARTER', financialAccountId: 'a' } }, 'fin-1', 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(w.payReq).toHaveLength(0)
  })

  it('a request without it stores neither field', async () => {
    const w = setup(); w.payReq.length = 0
    await requestPaymentReversal({ paymentId: 'p1', reason: 'Wrong student' }, 'fin-1', 'finance')
    expect(w.payReq[0]).not.toHaveProperty('refundMethod')
    expect(h.refundAccount).not.toHaveBeenCalled()
  })

  it('approval opens the refund once, with the requester and approver kept apart', async () => {
    h.openRefund.mockResolvedValue({ refundId: 'rf-1', refundNumber: 'RFD-2026-00001', amount: dec(400) })
    setup({ refundMethod: 'CASH', refundAccountId: 'acc-1' })
    const out = await approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)
    expect(h.openRefund).toHaveBeenCalledTimes(1)
    const input = h.openRefund.mock.calls[0]![1]
    expect(input).toMatchObject({
      studentId: 'stu-1', method: 'CASH', refundAccountId: 'acc-1', requestedByUid: 'fin-1', approverUid: 'hr-1', now: NOW,
    })
    expect(input.payment).toMatchObject({ id: 'p1', financialAccountId: 'fa-1' })
    expect(out.refund).toEqual({ refundId: 'rf-1', refundNumber: 'RFD-2026-00001' })
  })

  it('approval without the option opens no refund', async () => {
    setup()
    const out = await approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)
    expect(h.openRefund).not.toHaveBeenCalled()
    expect(out.refund).toBeNull()
  })

  it('if the refund cannot be opened the whole approval fails', async () => {
    h.openRefund.mockRejectedValue(Object.assign(new Error('x'), { code: 'ACCOUNT_INCOMPATIBLE' }))
    setup({ refundMethod: 'CASH', refundAccountId: 'acc-1' })
    await expect(approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)).rejects.toMatchObject({ code: 'ACCOUNT_INCOMPATIBLE' })
  })
})

describe('approving a payment reversal (§3.2)', () => {
  const setup = (over: Partial<World> = {}, payOver: Partial<Pay> = {}) => {
    const w = world({
      inv: { ...world().inv, status: 'PARTIAL', paidAmount: dec(400), balance: dec(600) },
      lines: [line('l1', { paidAmount: dec(400), balance: dec(600) })],
      payments: [{
        id: 'p1', invoiceId: 'inv-1', status: 'RECORDED', paymentNumber: 'PMT-2026-000001', amount: dec(400), creditAmount: dec(0),
        financialAccountId: 'fa-1', allocations: [{ lineItemId: 'l1', appliedAmount: dec(400) }], studentCredits: [], ...payOver,
      }],
      payReq: [{ id: 'rq1', paymentId: 'p1', status: 'REQUESTED', requestedByUid: 'fin-1', reason: 'Bounced cheque' }],
      ...over,
    })
    h.runTx.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(makeTx(w)))
    return w
  }

  it('takes the payment off the fee and the invoice, reverses the ledger entry once and marks everything', async () => {
    const w = setup()
    const out = await approvePaymentReversal('rq1', 'hr-1', 'high_rank', 'ok', NOW)
    expect(w.payments[0]!.status).toBe('REVERSED')
    expect((w.payments[0] as unknown as { reversalApprovedByUid: string }).reversalApprovedByUid).toBe('hr-1')
    expect(w.payReq[0]!.status).toBe('APPROVED')
    expect(w.lines[0]!.paidAmount.toFixed(2)).toBe('0.00')
    expect(w.lines[0]!.balance.toFixed(2)).toBe('1000.00')
    expect(w.inv.paidAmount.toFixed(2)).toBe('0.00')
    expect(w.inv.balance.toFixed(2)).toBe('1000.00')
    expect(w.inv.status).toBe('UNPAID')
    expect(out.reversalTransactionId).toBe('ft-rev')
    const call = reversalLines()
    expect(call.originalTransactionId).toBe('ft-orig')
    expect(call.journalEntryId).toBe('je-orig')
    expect(call.event.type).toBe('STUDENT_PAYMENT_REVERSAL')
    expect(call.event.eventKey).toBe('REVERSAL')
    expect(h.audit).toHaveBeenCalledTimes(1)
  })

  it('a receipt that went to income before accrual puts the amount back on the receivable (P9-04)', async () => {
    setup({ credited: [{ credit: dec(400), account: { code: REVENUE } }] })
    await approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)
    const event = h.recordAndPost.mock.calls[0]![1] as { type: string; eventKey: string; sourceId: string; direction: string }
    expect(event).toMatchObject({ type: 'ACCRUAL_TRANSITION', sourceId: 'p1', eventKey: 'RESTATE', direction: 'NONE' })
    expect(net(posted(), AR)).toBe(400)
    expect(net(posted(), REVENUE)).toBe(-400)
  })

  it('a receipt taken under accrual needs nothing beyond the mirror (P9-04)', async () => {
    setup()
    await approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('refuses when the old entry cannot say where the money went (P9-04)', async () => {
    setup({ credited: [] })
    await expect(approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('a part reversal leaves the invoice PARTIAL', async () => {
    const w = setup({
      inv: { ...world().inv, status: 'PAID', paidAmount: dec(1000), balance: dec(0) },
      lines: [line('l1', { paidAmount: dec(1000), balance: dec(0) })],
    })
    await approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)
    expect(w.inv.paidAmount.toFixed(2)).toBe('600.00')
    expect(w.inv.status).toBe('PARTIAL')
  })

  it('refuses the person who asked, and changes nothing', async () => {
    const w = setup()
    await expect(approvePaymentReversal('rq1', 'fin-1', 'finance', undefined, NOW)).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(w.payments[0]!.status).toBe('RECORDED')
    expect(h.reverseAndPost).not.toHaveBeenCalled()
  })

  it('a request already decided, or a payment already reversed, is a 409', async () => {
    setup({ payReq: [{ id: 'rq1', paymentId: 'p1', status: 'APPROVED', requestedByUid: 'fin-1', reason: 'x' }] })
    await expect(approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    setup({}, { status: 'REVERSED' })
    await expect(approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)).rejects.toMatchObject({ code: 'ALREADY_REVERSED' })
    expect(h.reverseAndPost).not.toHaveBeenCalled()
  })

  it('two approvers at once: one wins, the other is refused', async () => {
    setup()
    const results = await Promise.allSettled([
      approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW),
      approvePaymentReversal('rq1', 'hr-2', 'high_rank', undefined, NOW),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(h.reverseAndPost).toHaveBeenCalledTimes(1)
  })

  it('blocks, naming the invoice, when the credit it made was used', async () => {
    setup(
      { creditClaim: 0, used: [{ amount: dec(150), invoice: { invoiceNumber: 'INV-2026-00009' } }] },
      { creditAmount: dec(200), studentCredits: [{ id: 'c1', refundedAmount: dec(0) }] },
    )
    await expect(approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW))
      .rejects.toThrowError(/MWK 150\.00 of it was used on invoice INV-2026-00009/)
    expect(h.reverseAndPost).not.toHaveBeenCalled()
  })

  it('blocks when part of the credit was refunded', async () => {
    setup({ creditClaim: 0 }, { creditAmount: dec(200), studentCredits: [{ id: 'c1', refundedAmount: dec(50) }] })
    await expect(approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)).rejects.toThrowError(/MWK 50\.00 of it was refunded/)
  })

  it('claims an untouched credit with one conditional update', async () => {
    const credited = [{ credit: dec(400), account: { code: AR } }, { credit: dec(200), account: { code: defaultCodeFor('LIAB.STUDENT_CREDIT') } }]
    const w = setup({ credited }, { creditAmount: dec(200), studentCredits: [{ id: 'c1', refundedAmount: dec(0) }] })
    await approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)
    expect(w.payments[0]!.status).toBe('REVERSED')
  })

  it('refuses a payment with no posted ledger entry', async () => {
    setup({ original: null })
    await expect(approvePaymentReversal('rq1', 'hr-1', 'high_rank', undefined, NOW)).rejects.toThrowError(/no posted ledger entry/)
  })
})

describe('rejecting and withdrawing', () => {
  const setup = () => {
    const w = world({ payReq: [{ id: 'rq1', paymentId: 'p1', status: 'REQUESTED', requestedByUid: 'fin-1', reason: 'x' }],
      adjReq: [{ id: 'ar1', invoiceId: 'inv-1', kind: 'VOID', status: 'REQUESTED', requestedByUid: 'fin-1', reason: 'x' }] })
    h.runTx.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(makeTx(w)))
    return w
  }
  it('only the asker can withdraw; only somebody else can reject, with a reason', async () => {
    const w = setup()
    await expect(cancelPaymentReversal('rq1', 'other', 'finance', NOW)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(rejectInvoiceAdjustment('ar1', 'fin-1', 'finance', 'no', NOW)).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await expect(rejectInvoiceAdjustment('ar1', 'hr-1', 'high_rank', '  ', NOW)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await rejectInvoiceAdjustment('ar1', 'hr-1', 'high_rank', 'Not agreed', NOW)
    expect(w.adjReq[0]!.status).toBe('REJECTED')
    await cancelPaymentReversal('rq1', 'fin-1', 'finance', NOW)
    expect(w.payReq[0]!.status).toBe('CANCELLED')
    await expect(cancelPaymentReversal('rq1', 'fin-1', 'finance', NOW)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('invoice void (§2.6, PR-07)', () => {
  const setup = (over: Partial<World> = {}) => {
    const w = world({ adjReq: [{ id: 'ar1', invoiceId: 'inv-1', kind: 'VOID', status: 'REQUESTED', requestedByUid: 'fin-1', reason: 'Raised in error' }], ...over })
    h.runTx.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(makeTx(w)))
    return w
  }

  it('is not requested while something is paid on the invoice', async () => {
    setup({ inv: { ...world().inv, paidAmount: dec(10), balance: dec(990), status: 'PARTIAL' } })
    await expect(requestInvoiceVoid({ invoiceId: 'inv-1', reason: 'Raised in error' }, 'fin-1', 'finance')).rejects.toThrowError(/Reverse those payments/)
  })

  it('voids: status VOID, balance 0, mirror posting, once', async () => {
    const w = setup({ lines: [line('l1'), line('l2', { amount: dec(200), balance: dec(200), grossAmount: dec(200), recognisedAmount: dec(0) })],
      inv: { ...world().inv, totalAmount: dec(1200), subtotal: dec(1200), balance: dec(1200) } })
    await approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)
    expect(w.inv.status).toBe('VOID')
    expect(w.inv.balance.toFixed(2)).toBe('0.00')
    expect(w.inv.totalAmount.toFixed(2)).toBe('1200.00')
    const plan = posted()
    expect(net(plan, AR)).toBe(-1200)
    expect(net(plan, REVENUE)).toBe(1000)
    expect(net(plan, DEFERRED)).toBe(200)
    const event = h.recordAndPost.mock.calls[0]![1] as { type: string; eventKey: string }
    expect(event.type).toBe('INVOICE_VOID')
    expect(event.eventKey).toBe('VOID')
  })

  it('its unpaid instalments go with it (I-159): deleted when nothing was ever allocated', async () => {
    const w = setup({
      plan: { id: 'pl1', totalAmount: dec(1000), installments: [
        { id: 'i1', dueDate: new Date('2026-12-15'), amount: dec(500), paidAmount: dec(0), status: 'PENDING' },
        { id: 'i2', dueDate: new Date('2027-01-15'), amount: dec(500), paidAmount: dec(0), status: 'PENDING' },
      ] },
    })
    await approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)
    expect(w.plan!.installments).toHaveLength(0)
    expect(w.plan!.totalAmount.toFixed(2)).toBe('0.00')
  })

  it('refuses when payments arrived after the request, and for the asker', async () => {
    setup({ inv: { ...world().inv, paidAmount: dec(10), balance: dec(990), status: 'PARTIAL' } })
    await expect(approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)).rejects.toThrowError(/now has payments or credit/)
    setup()
    await expect(approveInvoiceAdjustment('ar1', 'fin-1', 'finance', undefined, NOW)).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
  })

  it('voids the sponsor charge with the invoice and puts the sponsor on the receivable line', async () => {
    const w = setup({ charge: { id: 'sc-1', sponsorId: 'sp-1', status: 'OPEN', paidAmount: dec(0) },
      lines: [line('l1', { sponsorFundedShare: dec(400), amount: dec(600), balance: dec(600), recognisedAmount: dec(1000) })],
      inv: { ...world().inv, totalAmount: dec(600), subtotal: dec(1000), balance: dec(600) } })
    await approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)
    expect(w.charge?.status).toBe('VOID')
    const sponsorLine = posted().lines.find((l) => (l as { partyType?: string }).partyType === 'SPONSOR')
    expect(sponsorLine).toMatchObject({ accountCode: '1120', partyId: 'sp-1' })
  })

  it('cannot void an invoice whose sponsor has already paid on it', async () => {
    const w = setup({ charge: { id: 'sc-1', sponsorId: 'sp-1', status: 'PARTIAL', paidAmount: dec(100) } })
    await expect(approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)).rejects.toThrowError(/sponsor has already paid/)
    expect(w.charge?.status).toBe('PARTIAL')
  })

  it('refuses an invoice whose fee lines do not add up to its total, before anything is posted (P9-04)', async () => {
    setup({ inv: { ...world().inv, totalAmount: dec(1100), subtotal: dec(1100), balance: dec(1100) } })
    await expect(approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)).rejects.toMatchObject({ status: 409 })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('posts nothing for an invoice raised before accrual posting', async () => {
    const w = setup({ inv: { ...world().inv, recognitionStatus: 'NOT_POSTED' }, lines: [line('l1', { grossAmount: null })] })
    await approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)
    expect(w.inv.status).toBe('VOID')
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
})

describe('credit note (§2.6, PR-09)', () => {
  const setup = (target: Partial<Line> = {}, invOver: Partial<Inv> = {}) => {
    const w = world({
      lines: [line('l1', target)],
      adjReq: [{ id: 'ar1', invoiceId: 'inv-1', kind: 'CREDIT_NOTE', lineItemId: 'l1', amount: dec(250), status: 'REQUESTED', requestedByUid: 'fin-1', reason: 'Fee waived by board' }],
      inv: { ...world().inv, ...invOver },
    })
    h.runTx.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(makeTx(w)))
    return w
  }

  it('requests only within what is still owed', async () => {
    setup()
    await expect(requestCreditNote({ invoiceId: 'inv-1', lineItemId: 'l1', amount: '1000.01', reason: 'Fee waived by board' }, 'fin-1', 'finance')).rejects.toThrowError(/still to pay/)
    await expect(requestCreditNote({ invoiceId: 'inv-1', lineItemId: 'zz', amount: '5', reason: 'Fee waived by board' }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(requestCreditNote({ invoiceId: 'inv-1', lineItemId: 'l1', amount: '0', reason: 'Fee waived by board' }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const r = await requestCreditNote({ invoiceId: 'inv-1', lineItemId: 'l1', amount: '250', reason: 'Fee waived by board' }, 'fin-1', 'finance')
    expect(r.kind).toBe('CREDIT_NOTE')
  })

  it('an earned fee: negative line, totals down, receivable credited against revenue', async () => {
    const w = setup()
    const out = await approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)
    const neg = w.lines.find((l) => l.kind === 'ADJUSTMENT')!
    expect(neg.amount.toFixed(2)).toBe('-250.00')
    expect(neg.balance.toFixed(2)).toBe('-250.00')
    expect(neg.recognisedAmount.toFixed(2)).toBe('-250.00')
    expect(w.inv.totalAmount.toFixed(2)).toBe('750.00')
    expect(w.inv.balance.toFixed(2)).toBe('750.00')
    expect(w.inv.status).toBe('UNPAID')
    expect(out.kind).toBe('CREDIT_NOTE')
    const plan = posted()
    expect(net(plan, AR)).toBe(-250)
    expect(net(plan, REVENUE)).toBe(250)
    expect((h.recordAndPost.mock.calls[0]![1] as { type: string }).type).toBe('INVOICE_ADJUSTMENT')
  })

  it('the unpaid instalments shrink with the credit note, in proportion (I-159)', async () => {
    const w = setup({}, {})
    w.plan = { id: 'pl1', totalAmount: dec(1000), installments: [
      { id: 'i1', dueDate: new Date('2026-12-15'), amount: dec(500), paidAmount: dec(0), status: 'PENDING' },
      { id: 'i2', dueDate: new Date('2027-01-15'), amount: dec(500), paidAmount: dec(0), status: 'PENDING' },
    ] }
    await approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)
    expect(w.plan.installments.map((i) => i.amount.toFixed(2))).toEqual(['375.00', '375.00'])
    expect(w.plan.totalAmount.toFixed(2)).toBe('750.00')
  })

  it('a deferred fee: debits deferred income, the negative line waits for the release job', async () => {
    const w = setup({ recognisedAmount: dec(0), recognitionDate: new Date('2027-01-10T00:00:00Z') })
    await approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)
    const neg = w.lines.find((l) => l.kind === 'ADJUSTMENT')!
    expect(neg.recognisedAmount.toFixed(2)).toBe('0.00')
    expect(neg.recognitionDate).toEqual(new Date('2027-01-10T00:00:00Z'))
    const plan = posted()
    expect(net(plan, DEFERRED)).toBe(250)
    expect(net(plan, REVENUE)).toBe(0)
  })

  it('refuses at approval when the invoice no longer owes that much', async () => {
    setup({ paidAmount: dec(900), balance: dec(100) }, { paidAmount: dec(900), balance: dec(100), status: 'PARTIAL' })
    await expect(approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)).rejects.toThrowError(/still to pay/)
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('the invoice becomes PAID when the credit note clears what was left', async () => {
    const w = setup({ amount: dec(250), balance: dec(250), paidAmount: dec(0) }, { totalAmount: dec(250), subtotal: dec(250), balance: dec(250) })
    await approveInvoiceAdjustment('ar1', 'hr-1', 'high_rank', undefined, NOW)
    expect(w.inv.balance.toFixed(2)).toBe('0.00')
    expect(w.inv.status).toBe('PAID')
  })
})
