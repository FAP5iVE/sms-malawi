// @vitest-environment node
/**
 * sponsorRefundService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3 follow-up, I-153 (giving a sponsor's advance back; SoD-03; PR-05 for sponsors).
 *
 * The transaction runs against in-memory rows. The advance claim is a raw conditional UPDATE in the service; the fake `$executeRaw`
 * applies the same condition (allocated + refunded + amount <= amount) to the in-memory payment, so "claimed once" and "cannot take
 * more than is held" are exercised. The real statement, the SoD CHECKs and the delete trigger are proven by the migration run.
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
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(async () => 3) }))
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
  advanceHeld, approveSponsorRefund, cancelSponsorRefund, formatSponsorRefundNumber, paySponsorRefund, rejectSponsorRefund,
  requestSponsorRefund, sponsorRefundApprovalPlan, sponsorRefundPaymentPlan, totalAdvanceHeld,
} from '../sponsorRefundService'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'

const dec = (v: string | number) => new Decimal(v)
const ADVANCE = defaultCodeFor('LIAB.SPONSOR_ADVANCE')
const PAYABLE = defaultCodeFor('LIAB.REFUNDS_PAYABLE')
const NOW = new Date('2026-12-08T10:00:00.000Z')

interface Pay { id: string; sponsorId: string; amount: Decimal; allocatedAmount: Decimal; refundedAmount: Decimal }
interface Ref {
  id: string; refundNumber: string; sponsorId: string; sponsorPaymentId: string; amount: Decimal; method: string; financialAccountId: string
  status: string; requestedByUid: string; approvedByUid: string | null; reason: string; reference?: string | null
}
interface Account {
  id: string; displayName: string; status: string; currency: string; allowedUses: string[]; supportedMethods: string[]
  ledgerAccount: { code: string } | null
}
interface World { payment: Pay; refunds: Ref[]; account: Account }

const account = (over: Partial<Account> = {}): Account => ({
  id: 'acc-1', displayName: 'Standard Bank', status: 'ACTIVE', currency: 'MWK', allowedUses: ['REFUNDS', 'RECEIVE_SPONSOR_FUNDS'],
  supportedMethods: ['CASH', 'BANK_TRANSFER', 'CHEQUE'], ledgerAccount: { code: '1120' }, ...over,
})
const world = (over: Partial<World> = {}): World => ({
  payment: { id: 'sp-pay-1', sponsorId: 'sp-1', amount: dec(10000), allocatedAmount: dec(6000), refundedAmount: dec(0) }, // 4000 held
  refunds: [], account: account(), ...over,
})
const refund = (over: Partial<Ref> = {}): Ref => ({
  id: 'sr-1', refundNumber: 'SRF-2026-00003', sponsorId: 'sp-1', sponsorPaymentId: 'sp-pay-1', amount: dec(1500), method: 'BANK_TRANSFER',
  financialAccountId: 'acc-1', status: 'REQUESTED', requestedByUid: 'fin-1', approvedByUid: null, reason: 'Sponsor withdrew the award', ...over,
})

function makeTx(w: World) {
  return {
    $executeRaw: vi.fn(async (_s: TemplateStringsArray, ...v: unknown[]) => {
      // values: amount (set), payment id, amount (condition)
      const x = dec(String(v[0]))
      if (w.payment.id !== String(v[1])) return 0
      if (w.payment.allocatedAmount.plus(w.payment.refundedAmount).plus(x).gt(w.payment.amount)) return 0
      w.payment.refundedAmount = w.payment.refundedAmount.plus(x)
      return 1
    }),
    sponsorPayment: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === w.payment.id ? { ...w.payment } : null)) },
    financialAccount: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === w.account.id ? w.account : null)) },
    sponsorRefund: {
      aggregate: vi.fn(async () => ({
        _sum: { amount: w.refunds.filter((r) => r.status === 'REQUESTED').reduce((a, r) => a.plus(r.amount), dec(0)) },
      })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `sr-${w.refunds.length + 1}`, status: 'REQUESTED', approvedByUid: null, ...data } as unknown as Ref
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
  requestSponsorRefund({
    sponsorPaymentId: 'sp-pay-1', amount: 1500, method: 'BANK_TRANSFER', financialAccountId: 'acc-1', reason: 'Sponsor withdrew the award', ...over,
  } as never, 'fin-1', 'finance', { now: NOW })

describe('numbers, advance and plans', () => {
  it('formats SRF-YYYY-00000', () => {
    expect(formatSponsorRefundNumber(2026, 3)).toBe('SRF-2026-00003')
  })
  it('the advance held is what came in, less what charges used, less what has gone back', () => {
    expect(advanceHeld({ amount: 10000, allocatedAmount: 6000, refundedAmount: 500 }).toNumber()).toBe(3500)
    expect(totalAdvanceHeld([
      { amount: 10000, allocatedAmount: 6000, refundedAmount: 500 }, { amount: 2000, allocatedAmount: 2000, refundedAmount: 0 },
    ]).toNumber()).toBe(3500)
  })
  it('approval moves the sponsor advance to refunds payable and balances', () => {
    const plan = sponsorRefundApprovalPlan({ advanceCode: ADVANCE, refundsPayableCode: PAYABLE, amount: 1500, sponsorId: 'sp-1', reference: 'R', description: 'd' })
    const dr = plan.lines.filter((l) => l.accountCode === ADVANCE).reduce((a, l) => a.plus(l.debit ?? 0), dec(0))
    const cr = plan.lines.filter((l) => l.accountCode === PAYABLE).reduce((a, l) => a.plus(l.credit ?? 0), dec(0))
    expect(dr.toNumber()).toBe(1500)
    expect(cr.toNumber()).toBe(1500)
  })
  it('payment moves refunds payable out of the paying account', () => {
    const plan = sponsorRefundPaymentPlan({ refundsPayableCode: PAYABLE, accountLedgerCode: '1120', amount: 1500, sponsorId: 'sp-1', reference: 'R', description: 'd' })
    expect(plan.lines.find((l) => l.accountCode === PAYABLE)?.debit).toBeTruthy()
    expect(plan.lines.find((l) => l.accountCode === '1120')?.credit).toBeTruthy()
  })
})

describe('requestSponsorRefund', () => {
  it('creates a REQUESTED refund with its number and moves nothing', async () => {
    const r = await request()
    expect(r.refundNumber).toBe('SRF-2026-00003')
    expect(w.refunds[0]?.status).toBe('REQUESTED')
    expect(w.payment.refundedAmount.toNumber()).toBe(0)
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
  it.each([
    [{ amount: 0 }, 'more than zero'],
    [{ amount: 4500 }, 'held in advance'],
    [{ method: 'MOBILE_MONEY' }, 'how the refund'],
    [{ reason: 'no' }, 'reason'],
    [{ sponsorPaymentId: 'nope' }, 'does not exist'],
  ])('refuses %j', async (over, text) => {
    await expect(request(over)).rejects.toThrow(new RegExp(text))
  })
  it('refuses a payment with nothing held in advance', async () => {
    w.payment.allocatedAmount = dec(10000)
    await expect(request()).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
  it('counts refunds already waiting against what is held', async () => {
    w.refunds.push(refund({ amount: dec(3000) }))
    await expect(request({ amount: 1500 })).rejects.toThrow(/already asked for/)
  })
  it('counts what has already gone back', async () => {
    w.payment.refundedAmount = dec(3000) // 1000 left
    await expect(request({ amount: 1500 })).rejects.toThrow(/Only MWK 1000.00/)
  })
  it.each([
    ['inactive', { status: 'SUSPENDED' }, 'ACCOUNT_INACTIVE'],
    ['not for refunds', { allowedUses: ['RECEIVE_SPONSOR_FUNDS'] }, 'ACCOUNT_INCOMPATIBLE'],
    ['wrong method', { supportedMethods: ['CASH'] }, 'ACCOUNT_INCOMPATIBLE'],
  ])('refuses an account that is %s', async (_n, over, code) => {
    w.account = account(over as Partial<Account>)
    await expect(request()).rejects.toMatchObject({ code })
  })
})

describe('approveSponsorRefund', () => {
  beforeEach(() => { w.refunds.push(refund()) })

  it('takes the amount out of the advance, posts it and records the approver', async () => {
    const r = await approveSponsorRefund('sr-1', 'hr-1', 'high_rank', undefined, { now: NOW })
    expect(r.status).toBe('APPROVED')
    expect(w.payment.refundedAmount.toNumber()).toBe(1500)
    const event = (h.recordAndPost.mock.calls[0] as unknown[])[1] as Record<string, unknown>
    expect(event).toMatchObject({
      type: 'SPONSOR_PAYMENT', sourceType: 'SPONSOR_PAYMENT', sourceId: 'sp-pay-1', eventKey: 'REFUND-APPROVE:sr-1', direction: 'NONE',
      partyType: 'SPONSOR', partyId: 'sp-1',
    })
    expect(w.refunds[0]?.approvedByUid).toBe('hr-1')
  })
  it('does not let the requester approve', async () => {
    await expect(approveSponsorRefund('sr-1', 'fin-1', 'admin')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(w.payment.refundedAmount.toNumber()).toBe(0)
  })
  it('stops when the advance was spent on a charge in the meantime', async () => {
    w.payment.allocatedAmount = dec(9000) // 1000 left, 1500 asked
    await expect(approveSponsorRefund('sr-1', 'hr-1', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
  it('only one of two approvals wins and the advance is taken once', async () => {
    const results = await Promise.allSettled([
      approveSponsorRefund('sr-1', 'hr-1', 'high_rank', undefined, { now: NOW }),
      approveSponsorRefund('sr-1', 'hr-2', 'high_rank', undefined, { now: NOW }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(w.payment.refundedAmount.toNumber()).toBe(1500)
  })
  it('two refunds cannot together take more than is held', async () => {
    w.refunds.push(refund({ id: 'sr-2', refundNumber: 'SRF-2026-00004', amount: dec(3000) }))
    await approveSponsorRefund('sr-1', 'hr-1', 'high_rank', undefined, { now: NOW })
    await expect(approveSponsorRefund('sr-2', 'hr-1', 'high_rank', undefined, { now: NOW })).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(w.payment.refundedAmount.toNumber()).toBe(1500)
  })
  it('refuses a refund that is not waiting', async () => {
    w.refunds[0]!.status = 'REJECTED'
    await expect(approveSponsorRefund('sr-1', 'hr-1', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('reject and withdraw', () => {
  beforeEach(() => { w.refunds.push(refund()) })
  it('rejects with a reason and leaves the advance alone', async () => {
    const r = await rejectSponsorRefund('sr-1', 'hr-1', 'high_rank', 'Not agreed', NOW)
    expect(r.status).toBe('REJECTED')
    expect(w.payment.refundedAmount.toNumber()).toBe(0)
  })
  it('needs a reason to reject, and not the requester', async () => {
    await expect(rejectSponsorRefund('sr-1', 'hr-1', 'high_rank', ' ')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(rejectSponsorRefund('sr-1', 'fin-1', 'admin', 'x')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
  })
  it('lets only the requester withdraw, and only before approval', async () => {
    await expect(cancelSponsorRefund('sr-1', 'hr-1', 'high_rank')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await cancelSponsorRefund('sr-1', 'fin-1', 'finance', NOW)).status).toBe('CANCELLED')
    w.refunds[0]!.status = 'APPROVED'
    await expect(cancelSponsorRefund('sr-1', 'fin-1', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('paySponsorRefund', () => {
  beforeEach(() => { w.refunds.push(refund({ status: 'APPROVED', approvedByUid: 'hr-1' })) })
  const pay = (over: Record<string, unknown> = {}, uid = 'fin-2') =>
    paySponsorRefund({ refundId: 'sr-1', reference: 'TRF-889', ...over } as never, uid, 'finance', { now: NOW })

  it('pays from the account and posts the second half', async () => {
    const r = await pay()
    expect(r.status).toBe('PAID')
    const event = (h.recordAndPost.mock.calls[0] as unknown[])[1] as Record<string, unknown>
    expect(event).toMatchObject({ eventKey: 'REFUND-PAY:sr-1', direction: 'OUT', financialAccountId: 'acc-1', approvedByUid: 'hr-1', partyType: 'SPONSOR' })
    expect(w.refunds[0]?.reference).toBe('TRF-889')
  })
  it('the approver cannot pay', async () => {
    await expect(pay({}, 'hr-1')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
  it('needs a reference unless it is cash', async () => {
    await expect(pay({ reference: undefined })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const r = await pay({ reference: undefined, method: 'CASH' })
    expect(r.status).toBe('PAID')
  })
  it('refuses a refund that is not approved or already paid', async () => {
    w.refunds[0]!.status = 'REQUESTED'
    await expect(pay()).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    w.refunds[0]!.status = 'PAID'
    await expect(pay()).rejects.toThrow(/already been paid/)
  })
  it('refuses a payment date in the future', async () => {
    await expect(pay({ paidAt: '2026-12-20' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })
  it('refuses an account that cannot pay refunds', async () => {
    w.account = account({ allowedUses: ['RECEIVE_SPONSOR_FUNDS'] })
    await expect(pay()).rejects.toMatchObject({ code: 'ACCOUNT_INCOMPATIBLE' })
  })
  it('only one of two payments wins', async () => {
    const results = await Promise.allSettled([pay({}, 'fin-2'), pay({}, 'fin-3')])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
  })
})
