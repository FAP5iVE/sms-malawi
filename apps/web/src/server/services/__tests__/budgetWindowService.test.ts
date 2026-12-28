// @vitest-environment node
/**
 * budgetWindowService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-04 (A1-F7, OP-11; X-29; UQ-11, UQ-12).
 *
 * The commitment lifecycle with a mocked transaction: reserve (locked, no duplicate, approved line, within what is available),
 * resize to the order total, commit, consume in parts, release with a reason. Two requisitions racing for the last of a line, and the
 * unique indexes UQ-11 and UQ-12, are exercised on a real Postgres in `commitmentLifecycle.itest.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(),
    create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), aggregate: vi.fn(), groupBy: vi.fn(),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tx: any = {
    $queryRaw: vi.fn(),
    budget: model(), budgetCommitment: model(), budgetConsumption: model(), expenseBudgetAllocation: model(),
  }
  return { tx, audit: vi.fn() }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: { ...h.tx, $transaction: vi.fn(async (fn: (c: unknown) => unknown) => fn(h.tx)) } }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit, log: vi.fn(), logAfterCommit: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => false), get: vi.fn() }))

import {
  commitCommitment, consumeCommitment, getBudgetAvailability, releaseCommitmentTx, reserveCommitment, resizeCommitment,
} from '../budgetWindowService'

const dec = (v: string | number) => new Decimal(v)
const claimed = { count: 1 }

const budget = (over: Record<string, unknown> = {}) => ({
  id: 'b1', academicYear: '2026/2027', approvalStatus: 'APPROVED', allocated: dec('10000'), spent: dec('1000'), ...over,
})
const commitment = (over: Record<string, unknown> = {}) => ({
  id: 'c1', budgetId: 'b1', status: 'COMMITTED', amount: dec('3000'), consumedAmount: dec('0'), releasedAmount: dec('0'), ...over,
})
/** What the active commitments of the line hold, as the aggregate returns it. */
const held = (amount: number, consumed = 0, released = 0) =>
  h.tx.budgetCommitment.aggregate.mockResolvedValue({ _sum: { amount: dec(amount), consumedAmount: dec(consumed), releasedAmount: dec(released) } })

beforeEach(() => {
  vi.resetAllMocks()
  h.tx.$queryRaw.mockResolvedValue([])
  h.tx.budget.findUnique.mockResolvedValue(budget())
  h.tx.budget.findUniqueOrThrow.mockResolvedValue(budget())
  held(0)
  h.tx.budgetCommitment.updateMany.mockResolvedValue(claimed)
})

describe('reserving (UQ-11)', () => {
  const input = { budgetId: 'b1', purchaseRequisitionId: 'r1', amount: 2000 }

  it('locks the budget row first, then reserves what is available', async () => {
    h.tx.budgetCommitment.findFirst.mockResolvedValue(null)
    h.tx.budgetCommitment.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'c1', ...data }))
    const created = await reserveCommitment(h.tx, input, 'maker')
    expect(created).toMatchObject({ budgetId: 'b1', purchaseRequisitionId: 'r1', status: 'RESERVED', createdByUid: 'maker', amount: dec('2000') })
    expect(h.tx.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(h.tx.budgetCommitment.findFirst.mock.invocationCallOrder[0]!)
  })

  it('a second active reservation for the same requisition or order is refused', async () => {
    h.tx.budgetCommitment.findFirst.mockResolvedValue({ id: 'other' })
    await expect(reserveCommitment(h.tx, input, 'maker')).rejects.toMatchObject({ status: 409 })
    expect(h.tx.budgetCommitment.create).not.toHaveBeenCalled()
  })

  it('a line that is not approved cannot be reserved against', async () => {
    h.tx.budgetCommitment.findFirst.mockResolvedValue(null)
    h.tx.budget.findUnique.mockResolvedValue(budget({ approvalStatus: 'SUBMITTED' }))
    await expect(reserveCommitment(h.tx, input, 'maker')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('not approved') })
  })

  it('refuses more than allocated - what active commitments still hold - spent', async () => {
    h.tx.budgetCommitment.findFirst.mockResolvedValue(null)
    // 10000 - (5000 reserved, 1000 of it already used = 4000 held) - 1000 spent = 5000 available
    held(5000, 1000)
    await expect(reserveCommitment(h.tx, { ...input, amount: 5000.01 }, 'maker'))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('exceeds available budget (MWK 5000.00)') })
    h.tx.budgetCommitment.create.mockResolvedValue({ id: 'c2' })
    await expect(reserveCommitment(h.tx, { ...input, amount: 5000 }, 'maker')).resolves.toBeDefined()
  })
})

describe('resizing to the order total', () => {
  beforeEach(() => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ status: 'RESERVED' }))
    h.tx.budgetCommitment.findUniqueOrThrow.mockResolvedValue(commitment({ status: 'RESERVED', amount: dec('2500') }))
  })

  it('a lower total gives the difference back', async () => {
    await resizeCommitment(h.tx, 'c1', 2500, { allowExtra: false })
    expect(h.tx.budgetCommitment.updateMany.mock.calls[0]![0].data).toEqual({ amount: dec('2500') })
    expect(h.tx.budgetCommitment.updateMany.mock.calls[0]![0].where).toMatchObject({ id: 'c1', status: 'RESERVED', amount: dec('3000') })
  })

  it('a higher total needs High Rank\'s approval', async () => {
    await expect(resizeCommitment(h.tx, 'c1', 3500, { allowExtra: false }))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_BUDGET', status: 422 })
    expect(h.tx.budgetCommitment.updateMany).not.toHaveBeenCalled()
  })

  it('a higher total is allowed with approval, only up to what is available', async () => {
    held(3000) // 10000 - 3000 - 1000 = 6000 available; the extra 3000 fits
    await expect(resizeCommitment(h.tx, 'c1', 6000, { allowExtra: true })).resolves.toBeDefined()
    held(8000) // available 1000; the extra 3000 does not
    await expect(resizeCommitment(h.tx, 'c1', 6000, { allowExtra: true }))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_BUDGET', details: { available: 1000, extra: 3000 } })
  })

  it('cannot go below what was already used or released', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ consumedAmount: dec('1000'), releasedAmount: dec('500') }))
    await expect(resizeCommitment(h.tx, 'c1', 1400, { allowExtra: true })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('only an active commitment, and a lost claim is a conflict', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ status: 'RELEASED' }))
    await expect(resizeCommitment(h.tx, 'c1', 1000, { allowExtra: true })).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ status: 'RESERVED' }))
    h.tx.budgetCommitment.updateMany.mockResolvedValue({ count: 0 })
    await expect(resizeCommitment(h.tx, 'c1', 1000, { allowExtra: true })).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('committing', () => {
  it('claims RESERVED → COMMITTED under the budget lock', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ status: 'RESERVED' }))
    h.tx.budgetCommitment.findUniqueOrThrow.mockResolvedValue(commitment())
    await commitCommitment(h.tx, 'c1')
    expect(h.tx.budgetCommitment.updateMany).toHaveBeenCalledWith({ where: { id: 'c1', status: 'RESERVED' }, data: { status: 'COMMITTED' } })
    expect(h.tx.$queryRaw).toHaveBeenCalledTimes(1)
  })

  it('refuses a commitment that is not RESERVED, with nothing changed', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment())
    h.tx.budgetCommitment.updateMany.mockResolvedValue({ count: 0 })
    await expect(commitCommitment(h.tx, 'c1')).rejects.toMatchObject({ status: 409 })
  })
})

describe('consuming in parts', () => {
  beforeEach(() => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment())
    h.tx.budgetConsumption.create.mockResolvedValue({})
  })

  it('an expense uses part of the commitment: one consumption row, the commitment stays COMMITTED', async () => {
    const taken = await consumeCommitment(h.tx, 'c1', 'e1', dec('1000'), 'boss')
    expect(taken).toBe(1000)
    expect(h.tx.budgetConsumption.create).toHaveBeenCalledWith({ data: { commitmentId: 'c1', expenseId: 'e1', amount: dec('1000'), createdByUid: 'boss' } })
    const claim = h.tx.budgetCommitment.updateMany.mock.calls[0]![0]
    expect(claim.where).toMatchObject({ id: 'c1', status: 'COMMITTED', consumedAmount: dec('0'), releasedAmount: dec('0') })
    expect(claim.data).toEqual({ consumedAmount: dec('1000') })
  })

  it('the last of it marks the commitment CONSUMED', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ consumedAmount: dec('2000') }))
    await consumeCommitment(h.tx, 'c1', 'e2', dec('1000'))
    expect(h.tx.budgetCommitment.updateMany.mock.calls[0]![0].data).toEqual({ consumedAmount: dec('3000'), status: 'CONSUMED' })
  })

  it('an expense larger than what remains takes only what remains', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ consumedAmount: dec('2500') }))
    expect(await consumeCommitment(h.tx, 'c1', 'e3', dec('1000'))).toBe(500)
    expect(h.tx.budgetConsumption.create.mock.calls[0]![0].data.amount).toEqual(dec('500'))
  })

  it('a commitment with nothing left gives 0 and writes nothing; a commitment not COMMITTED is refused', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ consumedAmount: dec('2000'), releasedAmount: dec('1000') }))
    expect(await consumeCommitment(h.tx, 'c1', 'e4', dec('10'))).toBe(0)
    expect(h.tx.budgetConsumption.create).not.toHaveBeenCalled()
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ status: 'RESERVED' }))
    await expect(consumeCommitment(h.tx, 'c1', 'e4', dec('10'))).rejects.toMatchObject({ status: 409 })
  })

  it('a lost claim is a conflict', async () => {
    h.tx.budgetCommitment.updateMany.mockResolvedValue({ count: 0 })
    await expect(consumeCommitment(h.tx, 'c1', 'e5', dec('10'))).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('releasing with a reason (X-29)', () => {
  const actor = { uid: 'finance1', role: 'finance' as const }

  it('a commitment that was never used becomes RELEASED, giving back all of it', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ status: 'RESERVED' }))
    const out = await releaseCommitmentTx(h.tx, 'c1', 'Requisition cancelled', actor)
    expect(out).toEqual({ released: 3000 })
    expect(h.tx.budgetCommitment.updateMany.mock.calls[0]![0].data).toMatchObject({
      releasedAmount: dec('3000'), status: 'RELEASED', releaseReason: 'Requisition cancelled', releasedByUid: 'finance1',
    })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'finance.budgetCommitment.release', reason: 'Requisition cancelled' })
  })

  it('a commitment used in part gives back the rest and becomes CONSUMED (nothing left)', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ consumedAmount: dec('1200') }))
    const out = await releaseCommitmentTx(h.tx, 'c1', 'Purchase order closed', actor)
    expect(out).toEqual({ released: 1800 })
    expect(h.tx.budgetCommitment.updateMany.mock.calls[0]![0].data).toMatchObject({ releasedAmount: dec('1800'), status: 'CONSUMED' })
  })

  it('a commitment already used up or released is left alone', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment({ status: 'CONSUMED' }))
    expect(await releaseCommitmentTx(h.tx, 'c1', 'x', actor)).toBeNull()
    expect(h.tx.budgetCommitment.updateMany).not.toHaveBeenCalled()
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('a lost claim is a conflict and audits nothing', async () => {
    h.tx.budgetCommitment.findUnique.mockResolvedValue(commitment())
    h.tx.budgetCommitment.updateMany.mockResolvedValue({ count: 0 })
    await expect(releaseCommitmentTx(h.tx, 'c1', 'x', actor)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.audit).not.toHaveBeenCalled()
  })
})

describe('availability reads the single position', () => {
  it('allocated, committed (what remains), spent and available', async () => {
    h.tx.budget.findUnique.mockResolvedValue(budget())
    h.tx.budget.findMany.mockResolvedValue([{ ...budget(), department: 'ICT', category: 'PROCUREMENT', term: null }])
    h.tx.budgetCommitment.groupBy.mockResolvedValue([{ budgetId: 'b1', _sum: { amount: dec('3000'), consumedAmount: dec('500'), releasedAmount: dec('0') } }])
    h.tx.expenseBudgetAllocation.groupBy.mockResolvedValue([])
    expect(await getBudgetAvailability('b1')).toEqual({ budgetId: 'b1', allocated: 10000, spent: 1000, activeCommitments: 2500, available: 6500 })
  })
})
