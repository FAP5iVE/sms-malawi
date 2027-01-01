// @vitest-environment node
/**
 * budgetService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-01 (T-05; A1-F6, A2-F4; X-28, X-31, X-33).
 *
 * Prisma is mocked: these prove which budget line is charged and how much, what is refused, and what the approval steps claim.
 * That the database refuses a duplicate line, an allocation over the expense or a changed allocation is exercised on a real
 * Postgres (see IMPLEMENTATION-LOG-P4.md); the integration file `budgetHardening.itest.ts` repeats it for the owner's suite.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'
import type { ExpenseCategory } from '@prisma/client'

const h = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(),
    create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), groupBy: vi.fn(), aggregate: vi.fn(),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    $queryRaw: vi.fn(),
    budget: model(), budgetWindow: model(), budgetCommitment: model(), expenseBudgetAllocation: model(),
    staffProfile: model(), idempotencyRecord: model(),
  }
  prisma.$transaction = vi.fn()
  return { prisma, v2: { expenses: false }, audit: vi.fn() }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit, log: vi.fn(), logAfterCommit: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (module: string) => module === 'expenses' && h.v2.expenses),
  get: vi.fn(async () => 0), getMany: vi.fn(),
}))

import {
  approveBudget, budgetPosition, changeBudget, createBudget, decideBudgetChange, rejectBudget, submitBudget, updateBudgetSpent,
} from '../budgetService'

const dec = (v: string | number) => new Decimal(v)
const claimed = { count: 1 }
const lost = { count: 0 }

const line = (id: string, over: Record<string, unknown> = {}) => ({
  id, academicYear: '2026/2027', term: null, department: 'ICT', category: 'PROCUREMENT', approvalStatus: 'APPROVED',
  allocated: dec('10000'), spent: dec('0'), createdByUid: 'maker', submittedByUid: 'maker', description: null,
  budgetWindowId: null, submittedAt: null, approvedAt: null, decisionReason: null, ...over,
})
// category is typed as ExpenseCategory: without it the literal widens to string through the spread and updateBudgetSpent
// (which takes the Prisma enum) no longer type-checks in a build that has the generated client.
const expense = (over: Record<string, unknown> = {}) => ({
  id: 'exp1', category: 'PROCUREMENT' as ExpenseCategory, academicYear: '2026/2027', term: 1, amount: dec('1000'), budgetId: null, ...over,
})

beforeEach(() => {
  vi.resetAllMocks()
  h.v2.expenses = false
  h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
  h.prisma.$queryRaw.mockResolvedValue([])
  h.prisma.staffProfile.findUnique.mockResolvedValue(null)
})

// ─────────────────────────────────────────────────────────────────────────────
describe('charging an approved expense to its budget line (T-05)', () => {
  it('an expense naming the ICT line changes only that line, even though another line has the same category', async () => {
    h.prisma.budget.findMany.mockResolvedValue([line('b-ict')])
    const result = await updateBudgetSpent(h.prisma, expense({ budgetId: 'b-ict' }), { actorUid: 'boss' })
    expect(result).toEqual({ budgetId: 'b-ict', allocations: [{ budgetId: 'b-ict', amount: 1000 }], override: null })
    expect(h.prisma.budget.update).toHaveBeenCalledTimes(1)
    expect(h.prisma.budget.update).toHaveBeenCalledWith({ where: { id: 'b-ict' }, data: { spent: { increment: dec('1000') } } })
    expect(h.prisma.expenseBudgetAllocation.create).toHaveBeenCalledWith({
      data: { expenseId: 'exp1', budgetId: 'b-ict', amount: dec('1000'), createdByUid: 'boss' },
    })
    // Two lines match the category, but the named line decides: nothing is looked up by category.
    expect(h.prisma.budget.findMany.mock.calls[0]![0].where).toEqual({ id: { in: ['b-ict'] } })
  })

  it('with no line named and two matching lines it refuses (AMBIGUOUS_BUDGET) and moves nothing', async () => {
    h.prisma.budget.findMany.mockResolvedValue([line('b1'), line('b2', { department: 'Admin' })])
    await expect(updateBudgetSpent(h.prisma, expense())).rejects.toMatchObject({ code: 'AMBIGUOUS_BUDGET', status: 422 })
    expect(h.prisma.budget.update).not.toHaveBeenCalled()
    expect(h.prisma.expenseBudgetAllocation.create).not.toHaveBeenCalled()
  })

  it('a line that covers nothing is refused (NO_BUDGET); a reason lets it through and nothing is charged', async () => {
    h.prisma.budget.findMany.mockResolvedValue([])
    await expect(updateBudgetSpent(h.prisma, expense())).rejects.toMatchObject({ code: 'NO_BUDGET', status: 422 })
    const overridden = await updateBudgetSpent(h.prisma, expense(), { overrideReason: 'Burst pipe' })
    expect(overridden).toEqual({ budgetId: null, allocations: [], override: 'NO_BUDGET' })
    expect(h.prisma.budget.update).not.toHaveBeenCalled()
  })

  it('the one matching approved line is charged when none is named (version 1 behaviour)', async () => {
    h.prisma.budget.findMany.mockResolvedValue([line('b1')])
    const result = await updateBudgetSpent(h.prisma, expense(), { actorUid: 'boss' })
    expect(result.budgetId).toBe('b1')
    expect(h.prisma.budget.findMany.mock.calls[0]![0].where).toEqual({
      academicYear: '2026/2027', category: 'PROCUREMENT', approvalStatus: 'APPROVED', OR: [{ term: 1 }, { term: null }],
    })
  })

  it('a split is charged to each line, in ascending id order, and the shares must add up to the expense', async () => {
    h.prisma.budget.findMany.mockResolvedValue([line('b-a'), line('b-b', { department: 'Admin' })])
    const result = await updateBudgetSpent(h.prisma, expense(), {
      actorUid: 'boss',
      allocations: [{ budgetId: 'b-b', amount: 400 }, { budgetId: 'b-a', amount: 600 }],
    })
    expect(result.allocations).toEqual([{ budgetId: 'b-a', amount: 600 }, { budgetId: 'b-b', amount: 400 }])
    expect(h.prisma.budget.update.mock.calls.map((c: unknown[]) => (c[0] as { where: { id: string } }).where.id)).toEqual(['b-a', 'b-b'])
    // Locked in ascending order before anything is written.
    expect(h.prisma.$queryRaw).toHaveBeenCalledTimes(2)
  })

  it('shares that do not add up to the expense are refused before anything is written', async () => {
    await expect(updateBudgetSpent(h.prisma, expense(), { allocations: [{ budgetId: 'b-a', amount: 900 }] }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 })
    expect(h.prisma.budget.update).not.toHaveBeenCalled()
    expect(h.prisma.$queryRaw).not.toHaveBeenCalled()
  })

  it('the same line twice, or a zero share, is refused', async () => {
    await expect(updateBudgetSpent(h.prisma, expense(), {
      allocations: [{ budgetId: 'b-a', amount: 500 }, { budgetId: 'b-a', amount: 500 }],
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(updateBudgetSpent(h.prisma, expense(), {
      allocations: [{ budgetId: 'b-a', amount: 1000 }, { budgetId: 'b-b', amount: 0 }],
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it.each([
    ['a draft line', line('b1', { approvalStatus: 'DRAFT' }), 'STATE_CONFLICT'],
    ['a line of another year', line('b1', { academicYear: '2025/2026' }), 'VALIDATION_ERROR'],
    ['a line of another category', line('b1', { category: 'UTILITIES' }), 'VALIDATION_ERROR'],
    ['a line of another term', line('b1', { term: 2 }), 'VALIDATION_ERROR'],
  ])('%s cannot take the expense', async (_name, budget, code) => {
    h.prisma.budget.findMany.mockResolvedValue([budget])
    await expect(updateBudgetSpent(h.prisma, expense({ budgetId: 'b1' }))).rejects.toMatchObject({ code })
    expect(h.prisma.budget.update).not.toHaveBeenCalled()
  })

  it('a line that does not exist is refused', async () => {
    h.prisma.budget.findMany.mockResolvedValue([])
    await expect(updateBudgetSpent(h.prisma, expense({ budgetId: 'ghost' }))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  describe('with finance.v2.expenses on', () => {
    beforeEach(() => {
      h.v2.expenses = true
      h.prisma.budget.findMany.mockResolvedValue([line('b1', { allocated: dec('1500'), spent: dec('400') })])
    })

    it('refuses an expense over the line\'s availability (committed money counts)', async () => {
      h.prisma.budgetCommitment.aggregate.mockResolvedValue({ _sum: { amount: dec('300') } })
      // available = 1500 - 300 - 400 = 800 < 1000
      await expect(updateBudgetSpent(h.prisma, expense({ budgetId: 'b1' })))
        .rejects.toMatchObject({ code: 'INSUFFICIENT_BUDGET', status: 422, details: { available: 800, needed: 1000 } })
      expect(h.prisma.budget.update).not.toHaveBeenCalled()
    })

    it('an expense linked to its own commitment does not count that commitment against itself', async () => {
      h.prisma.budgetCommitment.aggregate.mockResolvedValue({ _sum: { amount: null } })
      await updateBudgetSpent(h.prisma, expense({ budgetId: 'b1' }))
      expect(h.prisma.budgetCommitment.aggregate.mock.calls[0]![0].where).toEqual({
        budgetId: 'b1', status: { in: ['RESERVED', 'COMMITTED'] }, NOT: { expenseId: 'exp1' },
      })
    })

    it('High Rank\'s reason lets an over-budget expense through, marked as an override', async () => {
      h.prisma.budgetCommitment.aggregate.mockResolvedValue({ _sum: { amount: dec('300') } })
      const result = await updateBudgetSpent(h.prisma, expense({ budgetId: 'b1' }), { overrideReason: 'Urgent', actorUid: 'boss' })
      expect(result.override).toBe('OVER_BUDGET')
      expect(h.prisma.budget.update).toHaveBeenCalledTimes(1)
    })

    it('an expense within the availability is charged without an override', async () => {
      h.prisma.budgetCommitment.aggregate.mockResolvedValue({ _sum: { amount: null } })
      const result = await updateBudgetSpent(h.prisma, expense({ budgetId: 'b1', amount: dec('1100') }))
      expect(result.override).toBeNull()
    })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('creating a budget line', () => {
  const input = { academicYear: '2026/2027', department: ' ICT ', category: 'PROCUREMENT', allocated: 5000 } as const
  beforeEach(() => {
    h.prisma.budget.findFirst.mockResolvedValue(null)
    h.prisma.budget.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'new', ...data }))
  })

  it('version 1 (flag off): usable at once, department trimmed', async () => {
    const created = await createBudget(input, 'maker', 'finance')
    expect(created).toMatchObject({ approvalStatus: 'APPROVED', department: 'ICT', createdByUid: 'maker' })
  })

  it('flag on: a draft that waits for approval', async () => {
    h.v2.expenses = true
    expect(await createBudget(input, 'maker')).toMatchObject({ approvalStatus: 'DRAFT' })
  })

  it('a second live line for the same year, term, department and category is refused (UQ-14)', async () => {
    h.prisma.budget.findFirst.mockResolvedValue({ id: 'existing' })
    await expect(createBudget(input, 'maker')).rejects.toMatchObject({ code: 'DUPLICATE', status: 409 })
    expect(h.prisma.budget.create).not.toHaveBeenCalled()
    // The check ignores rejected lines and compares the department without case.
    expect(h.prisma.budget.findFirst.mock.calls[0]![0].where).toMatchObject({
      term: null, department: { equals: 'ICT', mode: 'insensitive' }, approvalStatus: { not: 'REJECTED' },
    })
  })

  it('the database trigger is the backstop: its refusal also becomes DUPLICATE', async () => {
    h.prisma.budget.create.mockRejectedValue(new Error('budgets_line_key: a budget line for 2026/2027 already exists'))
    await expect(createBudget(input, 'maker')).rejects.toMatchObject({ code: 'DUPLICATE', status: 409 })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('budget approval steps (SM-22)', () => {
  beforeEach(() => {
    h.prisma.budget.findUnique.mockResolvedValue(line('b1', { approvalStatus: 'SUBMITTED' }))
    h.prisma.budget.findUniqueOrThrow.mockResolvedValue(line('b1', { approvalStatus: 'APPROVED' }))
    h.prisma.budget.updateMany.mockResolvedValue(claimed)
  })

  it('submit claims DRAFT → SUBMITTED', async () => {
    await submitBudget('b1', 'maker', 'finance')
    expect(h.prisma.budget.updateMany.mock.calls[0]![0].where).toEqual({ id: 'b1', approvalStatus: 'DRAFT' })
    expect(h.prisma.budget.updateMany.mock.calls[0]![0].data).toMatchObject({ approvalStatus: 'SUBMITTED', submittedByUid: 'maker' })
  })

  it('submit of a line that is not a draft is a STATE_CONFLICT', async () => {
    h.prisma.budget.updateMany.mockResolvedValue(lost)
    await expect(submitBudget('b1', 'maker', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('approve claims SUBMITTED → APPROVED for another person and audits it', async () => {
    await approveBudget('b1', 'boss', 'high_rank')
    expect(h.prisma.budget.updateMany.mock.calls[0]![0].where).toEqual({ id: 'b1', approvalStatus: 'SUBMITTED' })
    expect(h.prisma.budget.updateMany.mock.calls[0]![0].data).toMatchObject({ approvalStatus: 'APPROVED', approvedByUid: 'boss' })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'finance.budget_approved', entityId: 'b1' })
  })

  it('the person who created or submitted the line cannot approve it (SoD-01)', async () => {
    await expect(approveBudget('b1', 'maker', 'high_rank')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION', status: 403 })
    expect(h.prisma.budget.updateMany).not.toHaveBeenCalled()
    h.prisma.budget.findUnique.mockResolvedValue(line('b1', { approvalStatus: 'SUBMITTED', createdByUid: 'maker', submittedByUid: 'sub' }))
    await expect(approveBudget('b1', 'sub', 'high_rank')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
  })

  it('the same person under another login but the same staff profile is also refused', async () => {
    h.prisma.staffProfile.findUnique.mockImplementation(async ({ where }: { where: { uid: string } }) => ({ id: where.uid === 'boss' || where.uid === 'maker' ? 'staff-1' : 'staff-2' }))
    await expect(approveBudget('b1', 'boss', 'high_rank')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
  })

  it('a line that is not submitted cannot be approved or rejected', async () => {
    h.prisma.budget.findUnique.mockResolvedValue(line('b1', { approvalStatus: 'DRAFT' }))
    await expect(approveBudget('b1', 'boss', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    await expect(rejectBudget('b1', 'boss', 'high_rank', 'no')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('a lost claim on approve is a STATE_CONFLICT and audits nothing', async () => {
    h.prisma.budget.updateMany.mockResolvedValue(lost)
    await expect(approveBudget('b1', 'boss', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('reject needs a reason and records it', async () => {
    await expect(rejectBudget('b1', 'boss', 'high_rank', '   ')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(h.prisma.$transaction).not.toHaveBeenCalled()
    await rejectBudget('b1', 'boss', 'high_rank', ' Too high ')
    expect(h.prisma.budget.updateMany.mock.calls[0]![0].data).toMatchObject({ approvalStatus: 'REJECTED', decisionReason: 'Too high' })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'finance.budget_rejected', reason: 'Too high' })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('the single position (X-31)', () => {
  it('gives allocated, committed, spent and available for each line, and an empty year gives nothing', async () => {
    h.prisma.budget.findMany.mockResolvedValue([])
    expect(await budgetPosition('2026/2027')).toEqual([])
    expect(h.prisma.budgetCommitment.groupBy).not.toHaveBeenCalled()

    h.prisma.budget.findMany.mockResolvedValue([line('b1', { allocated: dec('10000'), spent: dec('2500.50') })])
    h.prisma.budgetCommitment.groupBy.mockResolvedValue([{ budgetId: 'b1', _sum: { amount: dec('1000') } }])
    h.prisma.expenseBudgetAllocation.groupBy.mockResolvedValue([{ budgetId: 'b1', _sum: { amount: dec('2500.50') } }])
    const [row] = await budgetPosition('2026/2027')
    expect(row).toMatchObject({
      id: 'b1', allocated: 10000, committed: 1000, spent: 2500.5, allocationsTotal: 2500.5, remaining: 7499.5, available: 6499.5,
      approvalStatus: 'APPROVED',
    })
  })

  it('a term view asks for that term and the whole-year lines; analytics can ask for approved lines only', async () => {
    h.prisma.budget.findMany.mockResolvedValue([])
    await budgetPosition('2026/2027', { term: 2, approvedOnly: true })
    expect(h.prisma.budget.findMany.mock.calls[0]![0].where).toEqual({
      academicYear: '2026/2027', OR: [{ term: 2 }, { term: null }], approvalStatus: 'APPROVED',
    })
  })

  it('a line with no commitments and no allocations shows zero, not undefined', async () => {
    h.prisma.budget.findMany.mockResolvedValue([line('b1', { allocated: dec('500'), spent: dec('0') })])
    h.prisma.budgetCommitment.groupBy.mockResolvedValue([])
    h.prisma.expenseBudgetAllocation.groupBy.mockResolvedValue([])
    const [row] = await budgetPosition('2026/2027')
    expect(row).toMatchObject({ committed: 0, spent: 0, allocationsTotal: 0, available: 500 })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('changing a budget line', () => {
  const current = (over: Record<string, unknown> = {}) =>
    line('b1', { pendingAllocated: null, pendingByUid: null, pendingReason: null, ...over })
  beforeEach(() => {
    h.prisma.budget.findMany.mockResolvedValue([current({ spent: dec('4000') })])
    h.prisma.budgetCommitment.groupBy.mockResolvedValue([])
    h.prisma.expenseBudgetAllocation.groupBy.mockResolvedValue([])
    h.prisma.budget.findUnique.mockResolvedValue(current())
    h.prisma.budget.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...current(), ...data }))
  })
  const written = () => h.prisma.budget.update.mock.calls[0]![0].data as Record<string, unknown>

  it('flag off: a new amount applies at once', async () => {
    await changeBudget('b1', { allocated: 12000 }, 'maker', 'finance')
    expect(written()).toMatchObject({ allocated: 12000 })
    expect(written()).not.toHaveProperty('pendingAllocated')
  })

  it('flag on: a new amount for an approved line waits, and the line keeps its amount', async () => {
    h.v2.expenses = true
    await changeBudget('b1', { allocated: 12000, reason: 'More pupils' }, 'maker', 'finance')
    expect(written()).toMatchObject({ pendingAllocated: 12000, pendingByUid: 'maker', pendingReason: 'More pupils' })
    expect(written()).not.toHaveProperty('allocated')
  })

  it('flag on: a draft changes at once, and an approved line needs a reason', async () => {
    h.v2.expenses = true
    h.prisma.budget.findUnique.mockResolvedValueOnce(current({ approvalStatus: 'DRAFT' }))
    await changeBudget('b1', { allocated: 12000 }, 'maker', 'finance')
    expect(written()).toMatchObject({ allocated: 12000 })
    await expect(changeBudget('b1', { allocated: 12000 }, 'maker', 'finance')).rejects.toMatchObject({ status: 400 })
  })

  it('refuses an amount below what is spent and committed', async () => {
    await expect(changeBudget('b1', { allocated: 3999 }, 'maker', 'finance')).rejects.toMatchObject({ status: 400 })
    expect(h.prisma.budget.update).not.toHaveBeenCalled()
  })

  it.each(['SUBMITTED', 'REJECTED'])('refuses a %s line', async (approvalStatus) => {
    h.prisma.budget.findUnique.mockResolvedValue(current({ approvalStatus }))
    await expect(changeBudget('b1', { allocated: 12000 }, 'maker', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('a second change is refused while one waits', async () => {
    h.prisma.budget.findUnique.mockResolvedValue(current({ pendingAllocated: dec('11000'), pendingByUid: 'maker' }))
    await expect(changeBudget('b1', { allocated: 12000 }, 'maker', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('approval moves the waiting amount onto the line; the person who asked cannot give it', async () => {
    h.prisma.budget.findUnique.mockResolvedValue(current({ pendingAllocated: dec('12000'), pendingByUid: 'maker' }))
    await expect(decideBudgetChange('b1', 'APPROVE', 'maker', 'high_rank')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(h.prisma.budget.update).not.toHaveBeenCalled()
    await decideBudgetChange('b1', 'APPROVE', 'boss', 'high_rank')
    expect(written()).toMatchObject({ allocated: dec('12000'), pendingAllocated: null, pendingByUid: null })
  })

  it('rejecting needs a reason and leaves the amount alone', async () => {
    h.prisma.budget.findUnique.mockResolvedValue(current({ pendingAllocated: dec('12000'), pendingByUid: 'maker' }))
    await expect(decideBudgetChange('b1', 'REJECT', 'boss', 'high_rank')).rejects.toMatchObject({ status: 400 })
    await decideBudgetChange('b1', 'REJECT', 'boss', 'high_rank', 'Not this term')
    expect(written()).not.toHaveProperty('allocated')
    expect(written()).toMatchObject({ pendingAllocated: null })
  })
})
