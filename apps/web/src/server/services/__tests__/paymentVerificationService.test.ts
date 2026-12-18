// @vitest-environment node
/**
 * paymentVerificationService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-05 (A1-EV-D; A2-MC-04).
 *
 * In-memory rows. The database rule behind a dispute (a DISPUTED payment keeps its reason, time and person) is proven by the
 * migration run; the whole path on a real database is in __integration__/reconciliation.itest.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({
  flags: { accountsRegistry: true, reconciliation: true } as Record<string, boolean>,
  tx: {} as Record<string, unknown>,
  payments: new Map<string, Record<string, any>>(), // eslint-disable-line @typescript-eslint/no-explicit-any
  matchedInFull: true,
  audit: vi.fn(),
  lockReconciliation: vi.fn(),
  groups: [] as unknown[],
  disputed: [] as unknown[],
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async (m: string) => h.flags[m] === true) }))
vi.mock('@/server/services/accountMappingService', () => ({
  assertRegistryOn: vi.fn(async () => {
    if (!h.flags.accountsRegistry) throw Object.assign(new Error('registry off'), { code: 'NOT_CONFIGURED' })
  }),
}))
vi.mock('@/server/lib/financialUnitOfWork', async () => {
  const actual = await vi.importActual<typeof import('../../lib/financialUnitOfWork')>('../../lib/financialUnitOfWork')
  return { ...actual, runFinancialTransaction: (_o: unknown, fn: (tx: unknown) => unknown) => fn(h.tx) }
})
vi.mock('@/server/services/reconciliationService', () => ({
  lockReconciliation: h.lockReconciliation,
  paymentMatchedInFull: vi.fn(async () => h.matchedInFull),
}))
vi.mock('@/server/services/cashbookService', async () => {
  const actual = await vi.importActual<typeof import('../cashbookService')>('../cashbookService').catch(() => null)
  return {
    startOfSchoolDay: (day: string) => new Date(Date.parse(`${day}T00:00:00+02:00`)),
    endOfSchoolDay: (day: string) => new Date(Date.parse(`${day}T00:00:00+02:00`) + 86_400_000),
    ...(actual ?? {}),
  }
})

import { clearPaymentDispute, disputePayment, verificationReport } from '../paymentVerificationService'
import { withoutVerification } from '@/server/lib/paymentVisibility'

const NOW = new Date('2026-12-16T14:00:00.000Z')
const err = async (p: Promise<unknown>) => {
  try { await p } catch (e) { return e as { code?: string; status?: number; message: string } }
  return undefined
}

function payment(over: Row = {}): Row {
  return {
    id: 'p1', paymentNumber: 'PMT-2026-000001', amount: '5000.00', status: 'RECORDED', verificationStatus: 'UNVERIFIED',
    financialAccountId: 'bank', disputeReason: null, disputedAt: null, disputedByUid: null, ...over,
  }
}

beforeEach(() => {
  h.payments.clear(); h.audit.mockReset(); h.lockReconciliation.mockReset()
  h.flags.accountsRegistry = true; h.flags.reconciliation = true; h.matchedInFull = true
  h.payments.set('p1', payment())
  Object.assign(h.tx, {
    payment: {
      findUnique: vi.fn(async ({ where }: Row) => (h.payments.has(where.id) ? { ...h.payments.get(where.id) } : null)),
      findUniqueOrThrow: vi.fn(async ({ where }: Row) => ({ ...h.payments.get(where.id) })),
      updateMany: vi.fn(async ({ where, data }: Row) => {
        const row = h.payments.get(where.id)
        if (!row || (where.status && row.status !== where.status) || (where.verificationStatus && row.verificationStatus !== where.verificationStatus)) return { count: 0 }
        Object.assign(row, data)
        return { count: 1 }
      }),
      groupBy: vi.fn(async () => h.groups),
      count: vi.fn(async () => h.disputed.length),
      findMany: vi.fn(async () => h.disputed),
    },
    financialAccount: {
      findMany: vi.fn(async () => [
        { id: 'bank', displayName: 'National Bank', category: 'BANK' },
        { id: 'box', displayName: 'Bursar cash box', category: 'CASH' },
      ]),
    },
    staffProfile: { findMany: vi.fn(async () => [{ uid: 'finance-1', firstName: 'Grace', lastName: 'Banda' }]) },
    student: { findMany: vi.fn(async () => [{ id: 's1', firstName: 'Chisomo', lastName: 'Phiri' }]) },
  })
})

describe('disputing a payment', () => {
  it.each(['UNVERIFIED', 'MATCHED'])('marks a %s payment disputed with the reason, who and when, and audits it', async (from) => {
    h.payments.set('p1', payment({ verificationStatus: from }))
    await expect(disputePayment('p1', '  Bank says KES not MWK  ', 'finance-1', 'finance', { now: NOW })).resolves.toEqual({ id: 'p1', verificationStatus: 'DISPUTED' })
    expect(h.payments.get('p1')).toMatchObject({ verificationStatus: 'DISPUTED', disputeReason: 'Bank says KES not MWK', disputedAt: NOW, disputedByUid: 'finance-1' })
    expect(h.audit).toHaveBeenCalledWith(h.tx, expect.objectContaining({
      action: 'finance.payment_disputed', entityId: 'p1', before: { verificationStatus: from }, reason: 'Bank says KES not MWK',
    }))
    expect(h.lockReconciliation).toHaveBeenCalledWith(h.tx, 'bank')
  })

  it('needs a reason of 3 characters or more', async () => {
    expect(await err(disputePayment('p1', ' a ', 'finance-1', 'finance'))).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('refuses a payment already disputed, and a reversed one', async () => {
    h.payments.set('p1', payment({ verificationStatus: 'DISPUTED', disputeReason: 'x', disputedAt: NOW, disputedByUid: 'a' }))
    expect(await err(disputePayment('p1', 'Again please', 'finance-1', 'finance'))).toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('already disputed') })
    h.payments.set('p1', payment({ status: 'REVERSED' }))
    expect(await err(disputePayment('p1', 'Too late', 'finance-1', 'finance'))).toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('reversed') })
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('says so when the payment is gone, and when cash control is off', async () => {
    expect(await err(disputePayment('nope', 'Missing one', 'finance-1', 'finance'))).toMatchObject({ code: 'NOT_FOUND' })
    h.flags.reconciliation = false
    expect(await err(disputePayment('p1', 'Control is off', 'finance-1', 'finance'))).toBeDefined()
    expect(h.payments.get('p1')!.verificationStatus).toBe('UNVERIFIED')
  })

  it('a payment from before accounts were recorded can be disputed without a lock', async () => {
    h.payments.set('p1', payment({ financialAccountId: null }))
    await disputePayment('p1', 'Parent says not paid', 'finance-1', 'finance', { now: NOW })
    expect(h.lockReconciliation).not.toHaveBeenCalled()
  })
})

describe('clearing a dispute', () => {
  const disputed = (over: Row = {}) => payment({ verificationStatus: 'DISPUTED', disputeReason: 'Bank disagrees', disputedAt: NOW, disputedByUid: 'finance-1', ...over })

  it('goes back to MATCHED when statement lines cover the payment, and forgets the dispute fields', async () => {
    h.payments.set('p1', disputed())
    h.matchedInFull = true
    await expect(clearPaymentDispute('p1', 'Bank confirmed in writing', 'finance-1', 'finance')).resolves.toEqual({ id: 'p1', verificationStatus: 'MATCHED' })
    expect(h.payments.get('p1')).toMatchObject({ verificationStatus: 'MATCHED', disputeReason: null, disputedAt: null, disputedByUid: null })
    expect(h.audit).toHaveBeenCalledWith(h.tx, expect.objectContaining({
      action: 'finance.payment_dispute_cleared', before: { verificationStatus: 'DISPUTED' }, reason: 'Bank confirmed in writing',
    }))
  })

  it('goes back to UNVERIFIED when they do not', async () => {
    h.payments.set('p1', disputed())
    h.matchedInFull = false
    await expect(clearPaymentDispute('p1', 'Sorted with the bank', 'finance-1', 'finance')).resolves.toMatchObject({ verificationStatus: 'UNVERIFIED' })
  })

  it('needs a reason and a payment that is disputed', async () => {
    h.payments.set('p1', disputed())
    expect(await err(clearPaymentDispute('p1', '', 'finance-1', 'finance'))).toMatchObject({ code: 'VALIDATION_ERROR' })
    h.payments.set('p1', payment())
    expect(await err(clearPaymentDispute('p1', 'Nothing to clear', 'finance-1', 'finance'))).toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('not disputed') })
  })
})

describe('the verification report', () => {
  const group = (financialAccountId: string | null, verificationStatus: string, amount: string, count: number) =>
    ({ financialAccountId, verificationStatus, _sum: { amount }, _count: { _all: count } })

  it('splits recorded money into verified, not yet verified, cash and disputed, and the parts add up to recorded', async () => {
    h.groups = [
      group('bank', 'MATCHED', '3000.00', 3), group('bank', 'UNVERIFIED', '1000.50', 2), group('bank', 'DISPUTED', '500.00', 1),
      group('box', 'UNVERIFIED', '700.00', 4), group('box', 'DISPUTED', '50.00', 1),
      group(null, 'UNVERIFIED', '20.00', 1),
    ]
    const report = await verificationReport({ from: '2026-12-01', to: '2026-12-16' })
    expect(report.totals).toMatchObject({
      verified: '3000.00', notVerified: '1020.50', cash: '700.00', disputed: '550.00', recorded: '5270.50', recordedCount: 12,
    })
    const sum = (['verified', 'notVerified', 'cash', 'disputed'] as const).reduce((s, k) => s + Number(report.totals[k]), 0)
    expect(sum).toBeCloseTo(Number(report.totals.recorded), 2)
    expect(report.accounts.map((a) => [a.accountName, a.recorded, a.cash])).toEqual([
      ['Bursar cash box', '750.00', '700.00'],
      ['National Bank', '4500.50', '0.00'],
      ['No payment account recorded', '20.00', '0.00'],
    ])
  })

  it('asks only for payments that stand, within the days chosen', async () => {
    h.groups = []
    await verificationReport({ from: '2026-12-01', to: '2026-12-16' })
    const call = (h.tx.payment as { groupBy: ReturnType<typeof vi.fn> }).groupBy.mock.calls[0]![0]
    expect(call.where.status).toBe('RECORDED')
    expect(call.where.paidAt.gte.toISOString()).toBe('2026-11-30T22:00:00.000Z')
    expect(call.where.paidAt.lt.toISOString()).toBe('2026-12-16T22:00:00.000Z')
  })

  it('lists open disputes with student, account, reason and who raised them', async () => {
    h.groups = []
    h.disputed = [{
      id: 'p1', paymentNumber: 'PMT-2026-000001', amount: '5000', paidAt: new Date('2026-12-10T08:00:00Z'), payerName: 'Mr Phiri', reference: 'AM123',
      disputeReason: 'Bank disagrees', disputedAt: NOW, disputedByUid: 'finance-1', financialAccount: { displayName: 'National Bank' }, invoice: { studentId: 's1' },
    }]
    const report = await verificationReport({ from: '2026-12-01', to: '2026-12-16' })
    expect(report.disputedTotal).toBe(1)
    expect(report.disputed[0]).toMatchObject({
      paymentNumber: 'PMT-2026-000001', amount: '5000.00', paidAt: '2026-12-10', studentName: 'Chisomo Phiri',
      accountName: 'National Bank', disputeReason: 'Bank disagrees', disputedByName: 'Grace Banda',
    })
  })
})

describe('what a student or parent may see', () => {
  it('removes the verification fields and nothing else', () => {
    const shown = withoutVerification({
      id: 'p1', amount: '5000', verificationStatus: 'DISPUTED', disputeReason: 'Bank disagrees', disputedAt: NOW, disputedByUid: 'finance-1', status: 'RECORDED',
    })
    expect(shown).toEqual({ id: 'p1', amount: '5000', status: 'RECORDED' })
  })
})
