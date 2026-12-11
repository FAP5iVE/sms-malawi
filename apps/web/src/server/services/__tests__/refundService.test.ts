// @vitest-environment node
/**
 * refundService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-07 (SM-15, SoD-03; PR-05; INV-04; X-19; Part 4 §4.2).
 *
 * The transaction runs against in-memory rows. The credit claim is a raw conditional UPDATE in the service; here the fake
 * `$executeRaw` applies the same condition (status OPEN and enough left) to the in-memory credit, so "claimed once" and
 * "cannot take more than is left" are exercised. The real statement, the SoD CHECKs and the delete trigger are proven by the
 * migration run, not here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({ recordAndPost: vi.fn(), audit: vi.fn(), runTx: vi.fn(), assertDateOpen: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen: h.assertDateOpen }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(async () => 7) }))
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
  approveRefund, cancelRefund, formatRefundNumber, openRefundForReversal, payRefund, refundApprovalPlan, refundPaymentPlan,
  rejectRefund, requestRefund, reversalRefundHoldPlan,
} from '../refundService'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'

const dec = (v: string | number) => new Decimal(v)
const CREDIT = defaultCodeFor('LIAB.STUDENT_CREDIT')
const PAYABLE = defaultCodeFor('LIAB.REFUNDS_PAYABLE')
const NOW = new Date('2026-12-08T10:00:00.000Z')

interface Credit { id: string; studentId: string; status: string; amount: Decimal; refundedAmount: Decimal }
interface Ref {
  id: string; refundNumber: string; studentId: string; source: string; studentCreditId: string | null; amount: Decimal; method: string
  financialAccountId: string; status: string; requestedByUid: string; approvedByUid: string | null; reason: string; reference?: string | null
}
interface Account {
  id: string; displayName: string; status: string; currency: string; allowedUses: string[]; supportedMethods: string[]
  ledgerAccount: { code: string } | null
}
interface World { credit: Credit; refunds: Ref[]; account: Account }

const account = (over: Partial<Account> = {}): Account => ({
  id: 'acc-1', displayName: 'Standard Bank', status: 'ACTIVE', currency: 'MWK', allowedUses: ['REFUNDS', 'RECEIVE_STUDENT_PAYMENTS'],
  supportedMethods: ['CASH', 'BANK_TRANSFER', 'CHEQUE'], ledgerAccount: { code: '1120' }, ...over,
})
const world = (over: Partial<World> = {}): World => ({
  credit: { id: 'cr-1', studentId: 'stu-1', status: 'OPEN', amount: dec(5000), refundedAmount: dec(0) },
  refunds: [], account: account(), ...over,
})
const refund = (over: Partial<Ref> = {}): Ref => ({
  id: 'rf-1', refundNumber: 'RFD-2026-00007', studentId: 'stu-1', source: 'CREDIT', studentCreditId: 'cr-1', amount: dec(2000),
  method: 'BANK_TRANSFER', financialAccountId: 'acc-1', status: 'REQUESTED', requestedByUid: 'fin-1', approvedByUid: null,
  reason: 'Student left the school', ...over,
})

function makeTx(w: World) {
  return {
    $executeRaw: vi.fn(async (_s: TemplateStringsArray, ...v: unknown[]) => {
      // values: amount (x3 in set), refund credit id, amount (condition)
      const amount = dec(String(v[0]))
      const id = String(v[3])
      if (w.credit.id !== id || w.credit.status !== 'OPEN' || w.credit.amount.lt(amount)) return 0
      w.credit.amount = w.credit.amount.minus(amount)
      w.credit.refundedAmount = w.credit.refundedAmount.plus(amount)
      if (w.credit.amount.isZero()) w.credit.status = 'REFUNDED'
      return 1
    }),
    studentCredit: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === w.credit.id ? { ...w.credit } : null)) },
    financialAccount: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === w.account.id ? w.account : null)) },
    refund: {
      aggregate: vi.fn(async () => ({
        _sum: { amount: w.refunds.filter((r) => r.status === 'REQUESTED').reduce((a, r) => a.plus(r.amount), dec(0)) },
      })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `rf-${w.refunds.length + 1}`, status: 'REQUESTED', approvedByUid: null, ...data } as unknown as Ref
        w.refunds.push(row)
        return row
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => w.refunds.find((r) => r.id === where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => w.refunds.find((r) => r.id === where.id)!),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: Record<string, unknown> }) => {
        const r = w.refunds.find((x) => x.id === where.id && x.status === where.status)
        if (!r) return { count: 0 }
        Object.assign(r, data)
        return { count: 1 }
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        Object.assign(w.refunds.find((x) => x.id === where.id)!, data)
        return {}
      }),
    },
  }
}

let w: World
beforeEach(() => {
  vi.clearAllMocks()
  w = world()
  h.runTx.mockImplementation((fn: (tx: unknown) => unknown) => fn(makeTx(w)))
  h.recordAndPost.mockResolvedValue({ transactionId: 'ft-1', transactionNumber: 'TXN-1', journalEntryId: 'je-1' })
  h.assertDateOpen.mockResolvedValue(undefined)
})

const request = (over: Record<string, unknown> = {}) =>
  requestRefund({
    studentCreditId: 'cr-1', amount: 2000, method: 'BANK_TRANSFER', financialAccountId: 'acc-1', reason: 'Student left the school', ...over,
  } as never, 'fin-1', 'finance', { now: NOW })

describe('numbers and plans', () => {
  it('formats RFD-YYYY-00000', () => {
    expect(formatRefundNumber(2026, 7)).toBe('RFD-2026-00007')
  })
  it('approval moves student credit to refunds payable and balances', () => {
    const plan = refundApprovalPlan({ studentCreditCode: CREDIT, refundsPayableCode: PAYABLE, amount: 2000, studentId: 's', reference: 'R', description: 'd' })
    const dr = plan.lines.filter((l) => l.accountCode === CREDIT).reduce((a, l) => a.plus(l.debit ?? 0), dec(0))
    const cr = plan.lines.filter((l) => l.accountCode === PAYABLE).reduce((a, l) => a.plus(l.credit ?? 0), dec(0))
    expect(dr.toNumber()).toBe(2000)
    expect(cr.toNumber()).toBe(2000)
  })
  it('payment moves refunds payable out of the paying account', () => {
    const plan = refundPaymentPlan({ refundsPayableCode: PAYABLE, accountLedgerCode: '1120', amount: 2000, studentId: 's', reference: 'R', description: 'd' })
    expect(plan.lines.find((l) => l.accountCode === PAYABLE)?.debit).toBeTruthy()
    expect(plan.lines.find((l) => l.accountCode === '1120')?.credit).toBeTruthy()
  })
})

describe('requestRefund', () => {
  it('creates a REQUESTED refund with its number and moves nothing', async () => {
    const r = await request()
    expect(r.refundNumber).toBe('RFD-2026-00007')
    expect(w.refunds[0]?.status).toBe('REQUESTED')
    expect(w.credit.amount.toNumber()).toBe(5000)
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
  it.each([
    [{ amount: 0 }, 'more than zero'],
    [{ amount: 6000 }, 'left'],
    [{ method: 'MOBILE_MONEY' }, 'how the refund'],
    [{ reason: 'no' }, 'reason'],
    [{ studentCreditId: 'nope' }, 'does not exist'],
  ])('refuses %j', async (over, text) => {
    await expect(request(over)).rejects.toThrow(new RegExp(text))
  })
  it('refuses a credit with nothing left', async () => {
    w.credit.status = 'EXHAUSTED'
    await expect(request()).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
  it('counts refunds already waiting against what is left', async () => {
    w.refunds.push(refund({ amount: dec(4000) }))
    await expect(request({ amount: 2000 })).rejects.toThrow(/already asked for/)
  })
  it.each([
    ['inactive', { status: 'SUSPENDED' }, 'ACCOUNT_INACTIVE'],
    ['not for refunds', { allowedUses: ['RECEIVE_STUDENT_PAYMENTS'] }, 'ACCOUNT_INCOMPATIBLE'],
    ['wrong currency', { currency: 'USD' }, 'ACCOUNT_INCOMPATIBLE'],
    ['wrong method', { supportedMethods: ['CASH'] }, 'ACCOUNT_INCOMPATIBLE'],
  ])('refuses an account that is %s', async (_n, over, code) => {
    w.account = account(over as Partial<Account>)
    await expect(request()).rejects.toMatchObject({ code })
  })
})

describe('approveRefund', () => {
  beforeEach(() => { w.refunds.push(refund()) })

  it('claims the credit, posts PR-05 first half and records the approver', async () => {
    const r = await approveRefund('rf-1', 'hr-1', 'high_rank', undefined, { now: NOW })
    expect(r.status).toBe('APPROVED')
    expect(w.credit.amount.toNumber()).toBe(3000)
    expect(w.credit.refundedAmount.toNumber()).toBe(2000)
    expect(w.credit.status).toBe('OPEN')
    const event = (h.recordAndPost.mock.calls[0] as unknown[])[1] as Record<string, unknown>
    expect(event).toMatchObject({ type: 'STUDENT_REFUND', sourceType: 'REFUND', eventKey: 'APPROVE', direction: 'NONE' })
    expect(w.refunds[0]?.approvedByUid).toBe('hr-1')
  })
  it('marks the credit REFUNDED when it takes the last of it', async () => {
    w.credit.amount = dec(2000)
    await approveRefund('rf-1', 'hr-1', 'high_rank', undefined, { now: NOW })
    expect(w.credit.status).toBe('REFUNDED')
  })
  it('does not let the requester approve', async () => {
    await expect(approveRefund('rf-1', 'fin-1', 'admin')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(w.credit.amount.toNumber()).toBe(5000)
  })
  it('stops when the credit was spent in the meantime', async () => {
    w.credit.amount = dec(1000)
    await expect(approveRefund('rf-1', 'hr-1', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
  it('stops when the credit is no longer open', async () => {
    w.credit.status = 'REVERSED'
    await expect(approveRefund('rf-1', 'hr-1', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
  it('only one of two approvals wins', async () => {
    const results = await Promise.allSettled([
      approveRefund('rf-1', 'hr-1', 'high_rank', undefined, { now: NOW }),
      approveRefund('rf-1', 'hr-2', 'high_rank', undefined, { now: NOW }),
    ])
    // The in-memory claim runs synchronously, so the second sees APPROVED.
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(w.credit.refundedAmount.toNumber()).toBe(2000)
  })
  it('refuses a refund that is not waiting', async () => {
    w.refunds[0]!.status = 'REJECTED'
    await expect(approveRefund('rf-1', 'hr-1', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('reject and withdraw', () => {
  beforeEach(() => { w.refunds.push(refund()) })
  it('rejects with a reason and leaves the credit alone', async () => {
    const r = await rejectRefund('rf-1', 'hr-1', 'high_rank', 'Not eligible', NOW)
    expect(r.status).toBe('REJECTED')
    expect(w.credit.amount.toNumber()).toBe(5000)
  })
  it('needs a reason to reject, and not the requester', async () => {
    await expect(rejectRefund('rf-1', 'hr-1', 'high_rank', ' ')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(rejectRefund('rf-1', 'fin-1', 'admin', 'x')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
  })
  it('lets only the requester withdraw', async () => {
    await expect(cancelRefund('rf-1', 'hr-1', 'high_rank')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await cancelRefund('rf-1', 'fin-1', 'finance', NOW)).status).toBe('CANCELLED')
  })
  it('cannot withdraw once approved', async () => {
    w.refunds[0]!.status = 'APPROVED'
    await expect(cancelRefund('rf-1', 'fin-1', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('payRefund', () => {
  beforeEach(() => { w.refunds.push(refund({ status: 'APPROVED', approvedByUid: 'hr-1' })) })
  const pay = (over: Record<string, unknown> = {}, uid = 'fin-2') =>
    payRefund({ refundId: 'rf-1', reference: 'TRF-889', ...over } as never, uid, 'finance', { now: NOW })

  it('pays from the account and posts PR-05 second half', async () => {
    const r = await pay()
    expect(r.status).toBe('PAID')
    const event = (h.recordAndPost.mock.calls[0] as unknown[])[1] as Record<string, unknown>
    expect(event).toMatchObject({ eventKey: 'PAY', direction: 'OUT', financialAccountId: 'acc-1', approvedByUid: 'hr-1' })
    expect(w.refunds[0]?.reference).toBe('TRF-889')
  })
  it('does not let the approver pay', async () => {
    await expect(pay({}, 'hr-1')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
  })
  it('lets the requester pay (they did not approve)', async () => {
    expect((await pay({}, 'fin-1')).status).toBe('PAID')
  })
  it('needs a reference unless cash', async () => {
    await expect(pay({ reference: undefined })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    w.refunds[0]!.method = 'CASH'
    expect((await pay({ reference: undefined, method: 'CASH' })).status).toBe('PAID')
  })
  it('pays only once', async () => {
    await pay()
    await expect(pay()).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
  })
  it('cannot pay a refund that is only requested', async () => {
    w.refunds[0]!.status = 'REQUESTED'
    await expect(pay()).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
  it('checks the account again at payment time', async () => {
    w.account = account({ allowedUses: ['RECEIVE_STUDENT_PAYMENTS'] })
    await expect(pay()).rejects.toMatchObject({ code: 'ACCOUNT_INCOMPATIBLE' })
  })
  it('can be paid from another refunds account', async () => {
    w.account = account({ id: 'acc-2', ledgerAccount: { code: '1130' } })
    await pay({ financialAccountId: 'acc-2' })
    expect(w.refunds[0]?.financialAccountId).toBe('acc-2')
  })
  it('refuses a payment date in the future or too far back, and a closed period', async () => {
    await expect(pay({ paidAt: '2026-12-20' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(pay({ paidAt: '2026-11-01' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    h.assertDateOpen.mockRejectedValueOnce(Object.assign(new Error('closed'), { code: 'PERIOD_CLOSED' }))
    await expect(pay()).rejects.toThrow('closed')
    expect(w.refunds[0]?.status).toBe('APPROVED')
  })
})

describe('a refund opened by a payment reversal (I-140)', () => {
  const input = (over: Record<string, unknown> = {}) => ({
    payment: { id: 'p1', amount: dec(400), financialAccountId: 'acc-recv', paymentNumber: 'PMT-2026-000001' },
    studentId: 'stu-1', method: 'BANK_TRANSFER', refundAccountId: 'acc-1', reason: 'Payment reversed: wrong student',
    requestedByUid: 'fin-1', approverUid: 'hr-1', approverRole: 'high_rank', now: NOW, ...over,
  })
  const open = (over: Record<string, unknown> = {}) => {
    const tx = makeTx(w)
    // The receiving account is a second account, which is the one the money is put back on.
    const find = tx.financialAccount.findUnique
    tx.financialAccount.findUnique = vi.fn(async (a: { where: { id: string } }) =>
      a.where.id === 'acc-recv' ? { ...w.account, id: 'acc-recv', displayName: 'Cash box', ledgerAccount: { code: '1110' } } : find(a))
    return openRefundForReversal(tx as never, input(over) as never)
  }

  it('the hold plan puts the cash back on the receiving account and owes it to the payer', () => {
    const plan = reversalRefundHoldPlan({
      receivingAccountCode: '1110', refundsPayableCode: PAYABLE, amount: 400, studentId: 'stu-1', reference: 'RFD-1', description: 'd',
    })
    const debit = plan.lines.find((l) => l.accountCode === '1110')!
    const credit = plan.lines.find((l) => l.accountCode === PAYABLE)!
    expect(Number(debit.debit)).toBe(400)
    expect(Number(credit.credit)).toBe(400)
  })

  it('creates the refund already APPROVED, by the reversal approver, and posts the hold on the receiving account', async () => {
    const out = await open()
    expect(out.refundNumber).toBe('RFD-2026-00007')
    expect(w.refunds[0]).toMatchObject({
      source: 'PAYMENT_REVERSAL', paymentId: 'p1', status: 'APPROVED', requestedByUid: 'fin-1', approvedByUid: 'hr-1',
      financialAccountId: 'acc-1', studentId: 'stu-1',
    })
    const [event] = h.recordAndPost.mock.calls[0]!.slice(1)
    expect(event).toMatchObject({ type: 'STUDENT_REFUND', eventKey: 'APPROVE', direction: 'IN', financialAccountId: 'acc-recv', sourceId: out.refundId })
    expect(Number(event.amount)).toBe(400)
  })

  it('then a third person can pay it, and the approver cannot', async () => {
    await open()
    await expect(payRefund({ refundId: 'rf-1', reference: 'TT-1' }, 'hr-1', 'high_rank', { now: NOW })).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    const paid = await payRefund({ refundId: 'rf-1', reference: 'TT-1' }, 'fin-2', 'finance', { now: NOW })
    expect(paid.status).toBe('PAID')
  })

  it('refuses an account that cannot pay refunds, a bad method, and a payment with no receiving account', async () => {
    w.account = account({ allowedUses: ['RECEIVE_STUDENT_PAYMENTS'] })
    await expect(open()).rejects.toMatchObject({ code: 'ACCOUNT_INCOMPATIBLE' })
    w.account = account()
    await expect(open({ method: 'BARTER' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(open({ payment: { id: 'p1', amount: dec(400), financialAccountId: null, paymentNumber: 'P' } })).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(w.refunds).toHaveLength(0)
  })

  it('a second refund for the same payment is a 409 (unique index)', async () => {
    const tx = makeTx(w)
    tx.refund.create = vi.fn(async () => { throw Object.assign(new Error('unique'), { code: 'P2002' }) })
    tx.financialAccount.findUnique = vi.fn(async () => ({ ...w.account, ledgerAccount: { code: '1110' } }))
    await expect(openRefundForReversal(tx as never, input() as never)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})
