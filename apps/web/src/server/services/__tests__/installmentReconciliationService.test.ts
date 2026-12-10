// @vitest-environment node
/**
 * installmentReconciliationService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-09 (A1-§10C, INV-23).
 * In-memory instalments. The CHECKs and the delete trigger are proven by the migration run, not here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/server/lib/financialUnitOfWork', () => ({
  FinancialError: class FinancialError extends Error {
    constructor(public code: string, public status: number, message: string) { super(message) }
  },
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import {
  allocateToInstallments, planAddsUp, planInstallmentAllocation, reverseInstallmentAllocations, splitPlan, statusAfterReversal,
} from '../installmentReconciliationService'

const day = (m: number, d: number) => new Date(2027, m, d)
const inst = (id: string, due: Date, amount: number, paid = 0, status = 'PENDING') => ({ id, dueDate: due, amount, paidAmount: paid, status })

describe('splitPlan', () => {
  it('adds up to the total to the cent, the last absorbing the remainder', () => {
    const parts = splitPlan('100.00', 3).map(String)
    expect(parts).toEqual(['33.33', '33.33', '33.34'])
  })
  it('is exact for awkward totals and counts (INV-23)', () => {
    for (const [total, count] of [['0.10', 3], ['1234567.89', 7], ['10.00', 1], ['0.07', 7], ['999999.99', 12]] as const) {
      const parts = splitPlan(total, count)
      expect(parts.reduce((a, p) => a.plus(p), splitPlan('1', 1)[0]!.minus(1)).toFixed(2)).toBe(Number(total).toFixed(2))
      expect(parts.every((p) => p.gt(0))).toBe(true)
    }
  })
  it('refuses nothing to split, and too many parts for the balance', () => {
    expect(() => splitPlan('0', 3)).toThrow(/nothing left/)
    expect(() => splitPlan('0.02', 3)).toThrow(/too small/)
    expect(() => splitPlan('10', 0)).toThrow(/at least one/)
  })
})

describe('planInstallmentAllocation', () => {
  const list = [inst('c', day(3, 1), 300), inst('a', day(1, 1), 300), inst('b', day(2, 1), 300)]
  it('pays the earliest due date first, whatever order they come in', () => {
    const steps = planInstallmentAllocation(list, 450)
    expect(steps.map((s) => [s.installmentId, s.amount.toNumber(), s.status])).toEqual([['a', 300, 'PAID'], ['b', 150, 'PARTIAL']])
  })
  it('carries on from a part-paid instalment and skips paid ones', () => {
    const steps = planInstallmentAllocation([inst('a', day(1, 1), 300, 300, 'PAID'), inst('b', day(2, 1), 300, 100, 'PARTIAL'), inst('c', day(3, 1), 300)], 250)
    expect(steps.map((s) => [s.installmentId, s.amount.toNumber(), s.paidAfter.toNumber(), s.status])).toEqual([['b', 200, 300, 'PAID'], ['c', 50, 50, 'PARTIAL']])
  })
  it('does not allocate more than the instalments are owed', () => {
    const steps = planInstallmentAllocation([inst('a', day(1, 1), 100)], 500)
    expect(steps).toHaveLength(1)
    expect(steps[0]!.amount.toNumber()).toBe(100)
  })
  it('allocates nothing for nothing', () => {
    expect(planInstallmentAllocation(list, 0)).toEqual([])
  })
  it('an overdue instalment is paid before a later one', () => {
    const steps = planInstallmentAllocation([inst('late', day(0, 1), 100, 0, 'OVERDUE'), inst('next', day(5, 1), 100)], 100)
    expect(steps.map((s) => s.installmentId)).toEqual(['late'])
  })
})

describe('statusAfterReversal', () => {
  it('goes back to pending, overdue or partial depending on the day and what is left', () => {
    const now = day(2, 1)
    expect(statusAfterReversal({ dueDate: day(3, 1), amount: 100, paidAfter: 0 }, now)).toBe('PENDING')
    expect(statusAfterReversal({ dueDate: day(1, 1), amount: 100, paidAfter: 0 }, now)).toBe('OVERDUE')
    expect(statusAfterReversal({ dueDate: day(1, 1), amount: 100, paidAfter: 40 }, now)).toBe('PARTIAL')
    expect(statusAfterReversal({ dueDate: day(1, 1), amount: 100, paidAfter: 100 }, now)).toBe('PAID')
  })
})

interface Row { id: string; planId: string; dueDate: Date; amount: string; paidAmount: string; status: string; paidAt: Date | null }
interface Alloc { id: string; installmentId: string; paymentId?: string; creditApplicationId?: string; amount: string; allocatedAt: Date; reversedAt: Date | null }

function makeTx(rows: Row[], allocs: Alloc[], opts: { staleOnce?: boolean } = {}) {
  let stale = opts.staleOnce ?? false
  return {
    installmentPlan: {
      findUnique: vi.fn(async ({ where }: { where: { invoiceId: string } }) =>
        where.invoiceId === 'inv-1' ? { id: 'plan-1', invoiceId: 'inv-1', installments: rows.map((r) => ({ ...r })) } : null),
    },
    installment: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; paidAmount: string }; data: Record<string, unknown> }) => {
        const r = rows.find((x) => x.id === where.id)
        if (stale) { stale = false; return { count: 0 } }
        if (!r || Number(r.paidAmount) !== Number(where.paidAmount)) return { count: 0 }
        Object.assign(r, data)
        return { count: 1 }
      }),
    },
    installmentAllocation: {
      create: vi.fn(async ({ data }: { data: Omit<Alloc, 'id' | 'reversedAt'> }) => { allocs.push({ id: `al-${allocs.length + 1}`, reversedAt: null, ...data }); return data }),
      findMany: vi.fn(async ({ where }: { where: { paymentId?: string; creditApplicationId?: string } }) =>
        allocs.filter((a) => a.reversedAt === null && (where.paymentId ? a.paymentId === where.paymentId : a.creditApplicationId === where.creditApplicationId))),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: { reversedAt: Date } }) => {
        const a = allocs.find((x) => x.id === where.id && x.reversedAt === null)
        if (!a) return { count: 0 }
        a.reversedAt = data.reversedAt
        return { count: 1 }
      }),
    },
  }
}

let rows: Row[]
let allocs: Alloc[]
beforeEach(() => {
  rows = [
    { id: 'i1', planId: 'plan-1', dueDate: day(1, 1), amount: '300.00', paidAmount: '0.00', status: 'PENDING', paidAt: null },
    { id: 'i2', planId: 'plan-1', dueDate: day(2, 1), amount: '300.00', paidAmount: '0.00', status: 'PENDING', paidAt: null },
    { id: 'i3', planId: 'plan-1', dueDate: day(3, 1), amount: '300.00', paidAmount: '0.00', status: 'PENDING', paidAt: null },
  ]
  allocs = []
})

describe('allocateToInstallments', () => {
  const now = new Date('2027-01-15T10:00:00Z')
  it('does nothing for an invoice with no plan, or for nothing applied', async () => {
    const tx = makeTx(rows, allocs)
    expect(await allocateToInstallments(tx as never, 'inv-other', 100, { paymentId: 'p1' }, now)).toEqual([])
    expect(await allocateToInstallments(tx as never, 'inv-1', 0, { paymentId: 'p1' }, now)).toEqual([])
    expect(allocs).toHaveLength(0)
  })
  it('pays the first, part-pays the second, records one allocation each, sets paidAt only on a paid one', async () => {
    const tx = makeTx(rows, allocs)
    await allocateToInstallments(tx as never, 'inv-1', 450, { paymentId: 'p1' }, now)
    expect(rows.map((r) => [r.id, r.paidAmount, r.status])).toEqual([['i1', '300.00', 'PAID'], ['i2', '150.00', 'PARTIAL'], ['i3', '0.00', 'PENDING']])
    expect(rows[0]!.paidAt).toEqual(now)
    expect(rows[1]!.paidAt).toBeNull()
    expect(allocs.map((a) => [a.installmentId, a.paymentId, a.amount])).toEqual([['i1', 'p1', '300.00'], ['i2', 'p1', '150.00']])
  })
  it('a second payment carries on where the first stopped', async () => {
    const tx = makeTx(rows, allocs)
    await allocateToInstallments(tx as never, 'inv-1', 450, { paymentId: 'p1' }, now)
    await allocateToInstallments(tx as never, 'inv-1', 300, { paymentId: 'p2' }, now)
    expect(rows.map((r) => [r.paidAmount, r.status])).toEqual([['300.00', 'PAID'], ['300.00', 'PAID'], ['150.00', 'PARTIAL']])
  })
  it('a credit application is allocated the same way and recorded against the application', async () => {
    const tx = makeTx(rows, allocs)
    await allocateToInstallments(tx as never, 'inv-1', 100, { creditApplicationId: 'ca-1' }, now)
    expect(allocs[0]).toMatchObject({ installmentId: 'i1', creditApplicationId: 'ca-1', amount: '100.00' })
    expect(allocs[0]!.paymentId).toBeUndefined()
  })
  it('more than the plan covers: the rest is simply not allocated (allocations never exceed an instalment)', async () => {
    const tx = makeTx(rows, allocs)
    await allocateToInstallments(tx as never, 'inv-1', 5000, { paymentId: 'p1' }, now)
    expect(rows.every((r) => r.status === 'PAID' && r.paidAmount === '300.00')).toBe(true)
    expect(allocs.reduce((a, x) => a + Number(x.amount), 0)).toBe(900)
  })
  it('a stale read fails the whole payment instead of overwriting', async () => {
    const tx = makeTx(rows, allocs, { staleOnce: true })
    await expect(allocateToInstallments(tx as never, 'inv-1', 100, { paymentId: 'p1' }, now)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('reverseInstallmentAllocations', () => {
  const t0 = new Date('2027-01-15T10:00:00Z')
  const later = new Date('2027-02-10T10:00:00Z')
  it('takes a payment back: paid instalment becomes overdue if its day has passed, partial one pending again', async () => {
    const tx = makeTx(rows, allocs)
    await allocateToInstallments(tx as never, 'inv-1', 450, { paymentId: 'p1' }, t0)
    const back = await reverseInstallmentAllocations(tx as never, { paymentId: 'p1' }, later)
    expect(back.toNumber()).toBe(450)
    expect(rows.map((r) => [r.paidAmount, r.status])).toEqual([['0.00', 'OVERDUE'], ['0.00', 'PENDING'], ['0.00', 'PENDING']])
    expect(rows[0]!.paidAt).toBeNull()
    expect(allocs.every((a) => a.reversedAt !== null)).toBe(true)
    expect(allocs).toHaveLength(2) // history stays
  })
  it('only the reversed payment is taken back; another payment keeps its instalments', async () => {
    const tx = makeTx(rows, allocs)
    await allocateToInstallments(tx as never, 'inv-1', 300, { paymentId: 'p1' }, t0)
    await allocateToInstallments(tx as never, 'inv-1', 100, { paymentId: 'p2' }, t0)
    await reverseInstallmentAllocations(tx as never, { paymentId: 'p2' }, t0)
    expect(rows.map((r) => [r.paidAmount, r.status])).toEqual([['300.00', 'PAID'], ['0.00', 'PENDING'], ['0.00', 'PENDING']])
  })
  it('a part-paid instalment loses only its share of the reversed payment', async () => {
    const tx = makeTx(rows, allocs)
    await allocateToInstallments(tx as never, 'inv-1', 100, { paymentId: 'p1' }, t0)
    await allocateToInstallments(tx as never, 'inv-1', 250, { paymentId: 'p2' }, t0)
    await reverseInstallmentAllocations(tx as never, { paymentId: 'p2' }, t0)
    expect(rows.map((r) => [r.paidAmount, r.status])).toEqual([['100.00', 'PARTIAL'], ['0.00', 'PENDING'], ['0.00', 'PENDING']])
  })
  it('is safe to run twice: the second time there is nothing left to take back', async () => {
    const tx = makeTx(rows, allocs)
    await allocateToInstallments(tx as never, 'inv-1', 200, { paymentId: 'p1' }, t0)
    await reverseInstallmentAllocations(tx as never, { paymentId: 'p1' }, t0)
    expect((await reverseInstallmentAllocations(tx as never, { paymentId: 'p1' }, t0)).toNumber()).toBe(0)
  })
  it('a payment with no instalment allocations takes back nothing', async () => {
    const tx = makeTx(rows, allocs)
    expect((await reverseInstallmentAllocations(tx as never, { paymentId: 'none' }, t0)).toNumber()).toBe(0)
  })
})

describe('planAddsUp (INV-23)', () => {
  it('true when instalments sum to the plan total and none is over-paid', () => {
    expect(planAddsUp('600.00', [{ amount: '300.00', paidAmount: '300.00' }, { amount: '300.00', paidAmount: '0' }])).toBe(true)
  })
  it('false when they do not add up or one is over-paid', () => {
    expect(planAddsUp('600.00', [{ amount: '300.00', paidAmount: 0 }, { amount: '299.99', paidAmount: 0 }])).toBe(false)
    expect(planAddsUp('600.00', [{ amount: '300.00', paidAmount: 301 }, { amount: '300.00', paidAmount: 0 }])).toBe(false)
  })
})
