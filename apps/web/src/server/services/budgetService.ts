/**
 * apps/web/src/server/services/budgetService.ts
 *
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R9 — Finance I: Invoicing, Fees & the Accounting Ledger
 *   Reconnection
 * [PURPOSE]: `updateBudgetSpent()`'s writes to `Budget.spent` were
 *   confirmed unread by this file's own `getBudgetVsActual()`, which
 *   instead recomputed "spent" live via a separate `Expense.groupBy`
 *   aggregation — two disconnected representations of the same number.
 *   Before removing the write, verified whether `Budget.spent` has any
 *   other confirmed reader: it does —
 *   `analyticsService.getFinanceBudgetVsActual()`, reachable via a real,
 *   mounted route (`GET /analytics/...`), reads `_sum.spent` as its
 *   fallback value. Per that finding, `getBudgetVsActual()` here is
 *   repointed to read the maintained `Budget.spent` column directly
 *   (grouped by `category`, matching `updateBudgetSpent()`'s own
 *   `category`-keyed increment — unlike analyticsService's separate,
 *   out-of-scope `department`-vs-`category` key mismatch) instead of
 *   re-aggregating, rather than removing `updateBudgetSpent()`'s write
 *   entirely and leaving that other reader permanently stale. Added
 *   `import 'server-only'`.
 *
 *   [R14 — Analytics & Reports Domain] Budget.category is now the
 *   ExpenseCategory Prisma enum rather than free text (schema.prisma +
 *   CreateBudgetSchema, same phase). updateBudgetSpent()'s `category`
 *   parameter is retyped from `string` to that enum accordingly — its only
 *   caller (finances.ts's expense-approval handler) already passes
 *   `expense.category`, which has always been an ExpenseCategory, so this
 *   is a tightening of an already-correct call, not a behaviour change.
 * [P1-08] updateBudgetSpent() now runs in the approval's transaction and charges exactly one line.
 * [P4-01] (A1-F6, A2-F4; X-28, X-31, X-33) Budget hardening:
 *   - `budgetPosition` is the one place allocated / committed / spent / available are worked out (the Budget tab, the
 *     expense approval and the analytics all read it);
 *   - an approved expense is charged to the exact budget line(s) it names (`expense_budget_allocations`, UQ-31), with the
 *     budget rows locked in ascending id order; `Budget.spent` stays as a cache of those allocations (INV-05);
 *   - a budget has an approval status (SM-22): while `finance.v2.expenses` is on a new line is DRAFT and needs another
 *     person's approval; while it is off a new line is APPROVED at once, as before;
 *   - a duplicate line (UQ-14) is refused with DUPLICATE.
 * [DEPENDS ON]: apps/web/prisma/schema.prisma (Budget.category enum)
 */

import 'server-only'
import { prisma } from '@/lib/prisma'
import * as auditService from '@/server/services/auditService'
import type { Budget, BudgetApprovalStatus, ExpenseCategory, Prisma } from '@prisma/client'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import { isFinanceV2 } from '@/server/services/settingsService'
import { add, gt, lt, money, sub, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import type { CreateBudgetInput, UpdateBudgetInput } from '@shared/schemas/finance'

/** The database refused a second live line for the same year, term, department and category (UQ-14). */
function isLineKeyViolation(err: unknown): boolean {
  const text = `${(err as { message?: unknown } | null)?.message ?? ''} ${JSON.stringify((err as { meta?: unknown } | null)?.meta ?? '')}`
  return text.includes('budgets_line_key')
}

function duplicateLine(data: { academicYear: string; term?: number | null; department: string; category: string }): FinancialError {
  return new FinancialError(
    'DUPLICATE', 409,
    `A budget line for ${data.category.toLowerCase()} in ${data.department}, ${data.academicYear}, `
      + `${data.term ? `term ${data.term}` : 'the whole year'} already exists. Change that line instead of adding a second one.`,
    { academicYear: data.academicYear, term: data.term ?? null, department: data.department, category: data.category },
  )
}

export async function createBudget(data: CreateBudgetInput, actorUid: string, actorRole?: string) {
  // A budget may be attached to the submission window it was raised under.
  // The window must exist and belong to the same academic year, otherwise the
  // link would silently mis-file the budget under another period's window.
  if (data.budgetWindowId) {
    const window = await prisma.budgetWindow.findUnique({ where: { id: data.budgetWindowId } })
    if (!window) throw Object.assign(new Error('Budget window not found.'), { status: 400 })
    if (window.academicYear !== data.academicYear) {
      throw Object.assign(
        new Error(`That budget window belongs to ${window.academicYear}, not ${data.academicYear}.`),
        { status: 400 },
      )
    }
  }
  // [P4-01] While finance.v2.expenses is off a new line is usable at once (version 1); while it is on it is a DRAFT
  // that has to be submitted and approved by another person before it takes spending.
  const needsApproval = await isFinanceV2('expenses')
  try {
    return await prisma.$transaction(async (tx) => {
      const sameLine = await tx.budget.findFirst({
        where: {
          academicYear: data.academicYear,
          term: data.term ?? null,
          department: { equals: data.department.trim(), mode: 'insensitive' },
          category: data.category,
          approvalStatus: { not: 'REJECTED' },
        },
        select: { id: true },
      })
      if (sameLine) throw duplicateLine(data)
      const budget = await tx.budget.create({
        data: {
          academicYear: data.academicYear,
          term: data.term ?? null,              // nullable field — null not undefined
          department: data.department.trim(),
          category: data.category,
          allocated: data.allocated,
          description: data.description ?? null, // nullable field
          budgetWindowId: data.budgetWindowId ?? null,
          createdByUid: actorUid,
          approvalStatus: needsApproval ? 'DRAFT' : 'APPROVED',
        },
      })
      await auditService.recordFinancial(tx, {
        action: 'finance.budget_created', entityType: 'Budget', entityId: budget.id, actorUid,
        ...(actorRole ? { actorRole } : {}), after: budget,
      })
      return budget
    })
  } catch (err) {
    if (isLineKeyViolation(err)) throw duplicateLine(data)
    throw err
  }
}

export async function getBudgets(academicYear: string) {
  return prisma.budget.findMany({
    where: { academicYear },
    orderBy: [{ department: 'asc' }, { category: 'asc' }],
  })
}

// ─── CHANGING A LINE ─────────────────────────────────────────────────────────────

/** A line cannot be cut below what is already spent on it and promised against it. */
async function assertNotBelowUsed(tx: FinancialTx, budget: Budget, allocated: MoneyLike): Promise<void> {
  const [row] = await budgetPosition(budget.academicYear, { budgetIds: [budget.id] }, tx)
  const used = add(row?.spent ?? 0, row?.committed ?? 0)
  if (lt(allocated, used)) {
    throw new FinancialError(
      'VALIDATION_ERROR', 400,
      `This line already has MWK ${toNumber(used).toLocaleString('en-US')} spent or committed, so it cannot be set below that.`,
      { used: toNumber(used) },
    )
  }
}

/**
 * Change an existing line. A draft, or any line while finance.v2.expenses is off, changes at once. A new amount for an
 * APPROVED line waits for another person (decideBudgetChange) and the line keeps working with the old amount until then.
 */
export async function changeBudget(
  id: string, input: UpdateBudgetInput, actorUid: string, actorRole: string, options: BudgetStepOptions = {},
) {
  const needsApproval = await isFinanceV2('expenses')
  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const current = await lockBudget(tx, id)
    if (current.approvalStatus === 'REJECTED') {
      throw new FinancialError('STATE_CONFLICT', 409, 'A rejected line is final. Raise a new one.')
    }
    if (current.approvalStatus === 'SUBMITTED') {
      throw new FinancialError('STATE_CONFLICT', 409, 'This line is waiting for approval. Approve or reject it before changing it.')
    }
    const newAmount = input.allocated !== undefined && !money(input.allocated).equals(money(current.allocated))
      ? input.allocated : null
    const description = input.description === undefined ? undefined : input.description.trim() || null
    const newDescription = description !== undefined && description !== current.description
    if (newAmount === null && !newDescription) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'There is nothing to change.')
    }
    const waits = newAmount !== null && needsApproval && current.approvalStatus === 'APPROVED'
    const reason = input.reason?.trim()
    if (newAmount !== null) {
      await assertNotBelowUsed(tx, current, newAmount)
      if (current.pendingAllocated !== null) {
        throw new FinancialError('STATE_CONFLICT', 409, 'A change to this line is already waiting for approval.')
      }
    }
    if (waits && !reason) throw new FinancialError('VALIDATION_ERROR', 400, 'Give a reason for changing an approved line.')

    const saved = await tx.budget.update({
      where: { id },
      data: {
        ...(newDescription ? { description } : {}),
        ...(newAmount !== null
          ? waits
            ? { pendingAllocated: newAmount, pendingReason: reason!, pendingByUid: actorUid, pendingAt: new Date() }
            : { allocated: newAmount }
          : {}),
        version: { increment: 1 },
      },
    })
    await auditService.recordFinancial(tx, {
      action: waits ? 'finance.budget_change_requested' : 'finance.budget_changed',
      entityType: 'Budget', entityId: id, actorUid, actorRole, ...(reason ? { reason } : {}),
      before: { allocated: current.allocated, description: current.description },
      after: { allocated: newAmount ?? current.allocated, description: saved.description },
    })
    return saved
  })
}

/** Approve or reject a waiting change. Never by the person who asked for it (SoD-01). */
export async function decideBudgetChange(
  id: string, decision: 'APPROVE' | 'REJECT', actorUid: string, actorRole: string, reason?: string,
  options: BudgetStepOptions = {},
) {
  const why = reason?.trim()
  if (decision === 'REJECT' && !why) throw new FinancialError('VALIDATION_ERROR', 400, 'Give a reason for rejecting this change.')
  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const current = await lockBudget(tx, id)
    if (current.pendingAllocated === null || current.pendingByUid === null) {
      throw new FinancialError('STATE_CONFLICT', 409, 'No change is waiting on this budget line.')
    }
    assertSegregation(
      'SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, current.pendingByUid),
      'You asked for this change, so another approver must decide on it.',
    )
    if (decision === 'APPROVE') await assertNotBelowUsed(tx, current, current.pendingAllocated)
    const saved = await tx.budget.update({
      where: { id },
      data: {
        ...(decision === 'APPROVE' ? { allocated: current.pendingAllocated } : {}),
        pendingAllocated: null, pendingReason: null, pendingByUid: null, pendingAt: null,
        version: { increment: 1 },
      },
    })
    await auditService.recordFinancial(tx, {
      action: decision === 'APPROVE' ? 'finance.budget_change_approved' : 'finance.budget_change_rejected',
      entityType: 'Budget', entityId: id, actorUid, actorRole, ...(why ? { reason: why } : {}),
      before: { allocated: current.allocated, requested: current.pendingAllocated },
      after: { allocated: saved.allocated },
    })
    return saved
  })
}

// ─── APPROVAL (SM-22) ────────────────────────────────────────────────────────────

function budgetNotInState(status: string, wanted: string): FinancialError {
  return new FinancialError(
    'STATE_CONFLICT', 409,
    status === wanted ? 'This budget line has already been decided.' : `This budget line is ${status.toLowerCase()}, not ${wanted.toLowerCase()}.`,
    { status, expected: wanted },
  )
}

async function lockBudget(tx: FinancialTx, id: string): Promise<Budget> {
  await tx.$queryRaw`SELECT "id" FROM "budgets" WHERE "id" = ${id} FOR UPDATE`
  const budget = await tx.budget.findUnique({ where: { id } })
  if (!budget) throw new FinancialError('NOT_FOUND', 404, 'Budget line not found.')
  return budget
}

export interface BudgetStepOptions {
  idempotency?: IdempotencyContext
}

/** DRAFT → SUBMITTED. Finance sends the line for approval. */
export async function submitBudget(id: string, actorUid: string, actorRole: string, options: BudgetStepOptions = {}) {
  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const current = await lockBudget(tx, id)
    const claim = await tx.budget.updateMany({
      where: { id, approvalStatus: 'DRAFT' },
      data: { approvalStatus: 'SUBMITTED', submittedByUid: actorUid, submittedAt: new Date(), version: { increment: 1 } },
    })
    if (claim.count !== 1) throw budgetNotInState(current.approvalStatus, 'DRAFT')
    const saved = await tx.budget.findUniqueOrThrow({ where: { id } })
    await auditService.recordFinancial(tx, {
      action: 'finance.budget_submitted', entityType: 'Budget', entityId: id, actorUid, actorRole,
      before: { approvalStatus: 'DRAFT' }, after: { approvalStatus: 'SUBMITTED', allocated: saved.allocated },
    })
    return saved
  })
}

/** SUBMITTED → APPROVED. Not the person who created or submitted the line (SoD-01). */
export async function approveBudget(id: string, actorUid: string, actorRole: string, options: BudgetStepOptions = {}) {
  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const current = await lockBudget(tx, id)
    if (current.approvalStatus !== 'SUBMITTED') throw budgetNotInState(current.approvalStatus, 'SUBMITTED')
    const actor = await resolvePerson(tx, actorUid)
    assertSegregation(
      'SoD-01', actor, await resolvePerson(tx, current.createdByUid),
      'You created this budget line, so another approver must approve it.',
    )
    if (current.submittedByUid) {
      assertSegregation(
        'SoD-01', actor, await resolvePerson(tx, current.submittedByUid),
        'You submitted this budget line, so another approver must approve it.',
      )
    }
    const claim = await tx.budget.updateMany({
      where: { id, approvalStatus: 'SUBMITTED' },
      data: { approvalStatus: 'APPROVED', approvedByUid: actorUid, approvedAt: new Date(), decisionReason: null, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw budgetNotInState(current.approvalStatus, 'SUBMITTED')
    const saved = await tx.budget.findUniqueOrThrow({ where: { id } })
    await auditService.recordFinancial(tx, {
      action: 'finance.budget_approved', entityType: 'Budget', entityId: id, actorUid, actorRole,
      before: { approvalStatus: 'SUBMITTED' }, after: { approvalStatus: 'APPROVED', allocated: saved.allocated },
    })
    return saved
  })
}

/** SUBMITTED → REJECTED, with a reason. A rejected line does not count for UQ-14, so a corrected line can be raised. */
export async function rejectBudget(
  id: string, actorUid: string, actorRole: string, reason: string, options: BudgetStepOptions = {},
) {
  const why = reason.trim()
  if (!why) throw new FinancialError('VALIDATION_ERROR', 400, 'Give a reason for rejecting this budget line.')
  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const current = await lockBudget(tx, id)
    if (current.approvalStatus !== 'SUBMITTED') throw budgetNotInState(current.approvalStatus, 'SUBMITTED')
    const actor = await resolvePerson(tx, actorUid)
    assertSegregation(
      'SoD-01', actor, await resolvePerson(tx, current.createdByUid),
      'You created this budget line, so another approver must decide on it.',
    )
    const claim = await tx.budget.updateMany({
      where: { id, approvalStatus: 'SUBMITTED' },
      data: { approvalStatus: 'REJECTED', decisionReason: why, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw budgetNotInState(current.approvalStatus, 'SUBMITTED')
    const saved = await tx.budget.findUniqueOrThrow({ where: { id } })
    await auditService.recordFinancial(tx, {
      action: 'finance.budget_rejected', entityType: 'Budget', entityId: id, actorUid, actorRole, reason: why,
      before: { approvalStatus: 'SUBMITTED' }, after: { approvalStatus: 'REJECTED' },
    })
    return saved
  })
}

// ─── THE ONE POSITION (X-31) ─────────────────────────────────────────────────────

/** What `budgetPosition` reads. A transaction client works too. */
type PositionDb = Pick<Prisma.TransactionClient, 'budget' | 'budgetCommitment' | 'expenseBudgetAllocation'>

export interface BudgetPositionRow {
  id: string
  department: string
  category: ExpenseCategory
  term: number | null
  budgetWindowId: string | null
  description: string | null
  approvalStatus: BudgetApprovalStatus
  submittedAt: Date | null
  approvedAt: Date | null
  decisionReason: string | null
  allocated: number
  /** A new amount waiting for approval; the line works with `allocated` until it is approved. */
  pendingAllocated: number | null
  pendingReason: string | null
  /** Money promised to open requisitions and purchase orders and not yet spent. */
  committed: number
  /** The cache on the budget line (`Budget.spent`). */
  spent: number
  /** Σ expense allocations on the line. Equal to `spent` once history is repaired (INV-05). */
  allocationsTotal: number
  /** allocated − spent. */
  remaining: number
  /** allocated − committed − spent: what a new requisition or expense can still draw on. */
  available: number
}

export interface BudgetPositionOptions {
  /** Show this term's lines plus the whole-year ones (a term view). */
  term?: number
  /** Only lines that take spending (analytics and forecasts). */
  approvedOnly?: boolean
  budgetIds?: readonly string[]
}

/**
 * Allocated, committed, spent and available for each budget line: the only place these are worked out. The Budget tab,
 * the position endpoint, the expense approval and the finance analytics read it. `available` is
 * `allocated − committed − spent`, the formula `budgetWindowService.getBudgetAvailability` uses.
 */
export async function budgetPosition(
  academicYear: string,
  options: BudgetPositionOptions = {},
  db: PositionDb = prisma,
): Promise<BudgetPositionRow[]> {
  // Viewing a term shows that term's budgets PLUS the full-year (term = null) ones, which apply to every term.
  const where: Prisma.BudgetWhereInput = {
    academicYear,
    ...(options.term ? { OR: [{ term: options.term }, { term: null }] } : {}),
    ...(options.approvedOnly ? { approvalStatus: 'APPROVED' } : {}),
    ...(options.budgetIds ? { id: { in: [...options.budgetIds] } } : {}),
  }
  const budgets = await db.budget.findMany({ where, orderBy: [{ department: 'asc' }, { category: 'asc' }, { id: 'asc' }] })
  if (budgets.length === 0) return []
  const ids = budgets.map((b) => b.id)

  const [committedRows, allocationRows] = await Promise.all([
    db.budgetCommitment.groupBy({
      by: ['budgetId'],
      where: { budgetId: { in: ids }, status: { in: ['RESERVED', 'COMMITTED'] } },
      // [P4-04] A commitment holds what is left of it: amount less what expenses used and what was given back.
      _sum: { amount: true, consumedAmount: true, releasedAmount: true },
    }),
    db.expenseBudgetAllocation.groupBy({
      by: ['budgetId'],
      where: { budgetId: { in: ids }, expense: { status: { not: 'REVERSED' } } }, // [P9-07]
      _sum: { amount: true },
    }),
  ])
  const committedById = new Map(committedRows.map((r) => [
    r.budgetId,
    sub(sub(r._sum.amount ?? ZERO, r._sum.consumedAmount ?? ZERO), r._sum.releasedAmount ?? ZERO),
  ]))
  const allocatedById = new Map(allocationRows.map((r) => [r.budgetId, r._sum.amount ?? ZERO]))

  return budgets.map((b) => {
    const committed = committedById.get(b.id) ?? ZERO
    return {
      // id is required: requisitions are attached to a budget by id.
      id: b.id,
      department: b.department,
      category: b.category,
      term: b.term,
      budgetWindowId: b.budgetWindowId,
      description: b.description,
      approvalStatus: b.approvalStatus,
      submittedAt: b.submittedAt,
      approvedAt: b.approvedAt,
      decisionReason: b.decisionReason,
      allocated: toNumber(b.allocated),
      pendingAllocated: b.pendingAllocated == null ? null : toNumber(b.pendingAllocated),
      pendingReason: b.pendingReason ?? null,
      committed: toNumber(committed),
      spent: toNumber(b.spent),
      allocationsTotal: toNumber(allocatedById.get(b.id) ?? ZERO),
      remaining: toNumber(sub(b.allocated, b.spent)),
      available: toNumber(sub(sub(b.allocated, committed), b.spent)),
    }
  })
}

/** The Budget tab's rows. Same figures as `budgetPosition`, kept under the name the route has always used. */
export async function getBudgetVsActual(academicYear: string, term?: number) {
  return budgetPosition(academicYear, term ? { term } : {})
}

/** One budget line with what is charged to it and what is promised against it (the Budget tab's drill-down). */
export async function getBudgetDetail(budgetId: string) {
  const budget = await prisma.budget.findUnique({ where: { id: budgetId } })
  if (!budget) throw new FinancialError('NOT_FOUND', 404, 'Budget line not found.')
  const [position, allocations, commitments] = await Promise.all([
    budgetPosition(budget.academicYear, { budgetIds: [budgetId] }),
    prisma.expenseBudgetAllocation.findMany({
      where: { budgetId },
      orderBy: { createdAt: 'desc' },
      include: { expense: { select: { id: true, description: true, category: true, incurredAt: true, status: true } } },
    }),
    prisma.budgetCommitment.findMany({
      where: { budgetId },
      orderBy: { createdAt: 'desc' },
      include: {
        purchaseRequisition: { select: { requisitionNumber: true } },
        purchaseOrder: { select: { poNumber: true } },
        expense: { select: { description: true } },
      },
    }),
  ])
  return {
    budget: position[0] ?? null,
    allocations: allocations.map((a) => ({
      id: a.id, expenseId: a.expenseId, amount: toNumber(a.amount), createdAt: a.createdAt, expense: a.expense,
    })),
    commitments: commitments.map((c) => ({
      id: c.id, status: c.status, amount: toNumber(c.amount),
      purchaseRequisitionId: c.purchaseRequisitionId, purchaseOrderId: c.purchaseOrderId, expenseId: c.expenseId,
      // What the money is promised to, in the words people use: the order if there is one, else the requisition or expense.
      what: c.purchaseOrder?.poNumber ?? c.purchaseRequisition?.requisitionNumber ?? c.expense?.description ?? null,
      createdAt: c.createdAt,
    })),
  }
}

/**
 * [P4-04] What the active commitments (RESERVED or COMMITTED) of a budget line still hold: amount less consumed and released.
 * One definition, used by the position, the availability check of an expense and the reservation of a requisition.
 */
export async function committedRemaining(
  db: Pick<Prisma.TransactionClient, 'budgetCommitment'>,
  budgetId: string,
  exclude: { expenseId?: string; commitmentId?: string } = {},
): Promise<Prisma.Decimal> {
  const active = await db.budgetCommitment.aggregate({
    where: {
      budgetId,
      status: { in: ['RESERVED', 'COMMITTED'] },
      ...(exclude.expenseId ? { NOT: { expenseId: exclude.expenseId } } : {}),
      ...(exclude.commitmentId ? { id: { not: exclude.commitmentId } } : {}),
    },
    _sum: { amount: true, consumedAmount: true, releasedAmount: true },
  })
  return sub(sub(active._sum.amount ?? ZERO, active._sum.consumedAmount ?? ZERO), active._sum.releasedAmount ?? ZERO)
}

// ─── CHARGING AN APPROVED EXPENSE (A1-F6, A2-F4) ─────────────────────────────────────

export interface ExpenseAllocationInput {
  budgetId: string
  amount: MoneyLike
}

export interface ChargedAllocation {
  budgetId: string
  amount: number
}

export interface BudgetChargeResult {
  /** The first (or only) budget line charged; null when nothing was charged. */
  budgetId: string | null
  allocations: ChargedAllocation[]
  /** Set when High Rank's reason was what let the approval through. */
  override: 'NO_BUDGET' | 'OVER_BUDGET' | null
}

export interface BudgetChargeOptions {
  /** High Rank's reason for approving an expense that no budget covers or that is over the line's availability. */
  overrideReason?: string
  /** The split the approver chose. Without it: the budget line on the expense, or the one line that matches. */
  allocations?: readonly ExpenseAllocationInput[]
  /** Who is approving (written on the allocation rows). */
  actorUid?: string
  /** [P4-04] The commitment this expense is about to use up: it is not counted against the line's availability. */
  consumingCommitmentId?: string
}

/**
 * [P4-01] Record an approved expense against its budget line(s), inside the approval's transaction.
 *
 * Which line(s), in this order: the split the approver sent; else the budget line named on the expense; else the one
 * APPROVED line with the same academic year and category, for the expense's term or the full year (several → AMBIGUOUS_BUDGET,
 * none → NO_BUDGET unless a High Rank reason is given, and then no line moves). The amounts must add up to the expense.
 *
 * Budget rows are locked in ascending id order. While `finance.v2.expenses` is on the approval is also refused with
 * INSUFFICIENT_BUDGET when a line's `allocated − committed − spent` is below its share, unless High Rank gives a reason.
 * Each share becomes an `expense_budget_allocations` row (UQ-31) and moves `Budget.spent` by exactly that share.
 */
export async function updateBudgetSpent(
  tx: Prisma.TransactionClient,
  expense: {
    id?: string
    category: ExpenseCategory
    academicYear: string
    term: number
    amount: Prisma.Decimal | number
    budgetId?: string | null
  },
  options: BudgetChargeOptions = {},
): Promise<BudgetChargeResult> {
  const amount = money(expense.amount)
  const wanted = `${expense.category.toLowerCase()} in ${expense.academicYear}, term ${expense.term}`

  // 1. Which lines.
  let shares: Array<{ budgetId: string; amount: Prisma.Decimal }> = []
  let known: Budget[] = []
  if (options.allocations && options.allocations.length > 0) {
    shares = options.allocations.map((a) => ({ budgetId: a.budgetId, amount: money(a.amount) }))
  } else if (expense.budgetId) {
    shares = [{ budgetId: expense.budgetId, amount }]
  } else {
    const matches = await tx.budget.findMany({
      where: {
        academicYear: expense.academicYear,
        category: expense.category,
        approvalStatus: 'APPROVED',
        OR: [{ term: expense.term }, { term: null }],
      },
      orderBy: { id: 'asc' },
    })
    if (matches.length > 1) {
      throw new FinancialError(
        'AMBIGUOUS_BUDGET', 422,
        `${matches.length} budget lines cover ${wanted}, so the expense cannot be charged to one of them. `
          + 'Choose the budget line when approving, or leave one budget line for this category and period.',
        { budgets: matches.map((m) => ({ id: m.id, department: m.department, term: m.term })) },
      )
    }
    const only = matches[0]
    if (!only) {
      if (options.overrideReason) return { budgetId: null, allocations: [], override: 'NO_BUDGET' }
      throw new FinancialError(
        'NO_BUDGET', 422,
        `There is no budget for ${wanted}. Create the budget first, or High Rank can approve it from `
          + 'Finances → Expenses with a reason.',
        { category: expense.category, academicYear: expense.academicYear, term: expense.term },
      )
    }
    known = [only]
    shares = [{ budgetId: only.id, amount }]
  }

  // 2. The shares must be well formed and add up to the expense.
  const seen = new Set<string>()
  for (const share of shares) {
    if (!gt(share.amount, ZERO)) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'Every budget share must be more than zero.')
    }
    if (seen.has(share.budgetId)) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'A budget line can appear only once in the split.')
    }
    seen.add(share.budgetId)
  }
  const total = shares.reduce((acc, s) => add(acc, s.amount), ZERO)
  if (total.comparedTo(amount) !== 0) {
    throw new FinancialError(
      'VALIDATION_ERROR', 400,
      `The budget shares add up to ${toNumber(total).toFixed(2)} but the expense is ${toNumber(amount).toFixed(2)}. They must be equal.`,
      { shares: toNumber(total), expense: toNumber(amount) },
    )
  }

  // 3. Lock the budget rows in ascending id order, then read them.
  const ordered = [...shares].sort((a, b) => (a.budgetId < b.budgetId ? -1 : a.budgetId > b.budgetId ? 1 : 0))
  for (const share of ordered) {
    await tx.$queryRaw`SELECT "id" FROM "budgets" WHERE "id" = ${share.budgetId} FOR UPDATE`
  }
  if (known.length === 0) {
    known = await tx.budget.findMany({ where: { id: { in: ordered.map((s) => s.budgetId) } } })
  }
  const byId = new Map(known.map((b) => [b.id, b]))

  // 4. Each line must be usable for this expense.
  for (const share of ordered) {
    const line = byId.get(share.budgetId)
    if (!line) throw new FinancialError('VALIDATION_ERROR', 400, 'That budget line does not exist.', { budgetId: share.budgetId })
    if (line.approvalStatus !== 'APPROVED') {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        `The budget line for ${line.category.toLowerCase()} in ${line.department} is ${line.approvalStatus.toLowerCase()}; only an approved line takes spending.`,
        { budgetId: line.id, approvalStatus: line.approvalStatus },
      )
    }
    if (line.academicYear !== expense.academicYear || line.category !== expense.category
      || (line.term !== null && line.term !== expense.term)) {
      throw new FinancialError(
        'VALIDATION_ERROR', 400,
        `The budget line for ${line.category.toLowerCase()} in ${line.academicYear}${line.term ? `, term ${line.term}` : ''} `
          + `does not cover this expense (${wanted}).`,
        { budgetId: line.id },
      )
    }
  }

  // 5. Availability (finance.v2.expenses only; version 1 never refused an expense for being over its line).
  let override: BudgetChargeResult['override'] = null
  if (await isFinanceV2('expenses')) {
    for (const share of ordered) {
      const line = byId.get(share.budgetId)
      if (!line) continue
      const held = await committedRemaining(tx, line.id, {
        ...(expense.id ? { expenseId: expense.id } : {}),
        ...(options.consumingCommitmentId ? { commitmentId: options.consumingCommitmentId } : {}),
      })
      const available = sub(sub(line.allocated, held), line.spent)
      if (lt(available, share.amount)) {
        if (!options.overrideReason) {
          throw new FinancialError(
            'INSUFFICIENT_BUDGET', 422,
            `The budget line for ${line.category.toLowerCase()} in ${line.department} has MWK ${toNumber(available).toFixed(2)} available, `
              + `less than the ${toNumber(share.amount).toFixed(2)} charged to it. High Rank can approve it with a reason.`,
            { budgetId: line.id, available: toNumber(available), needed: toNumber(share.amount) },
          )
        }
        override = 'OVER_BUDGET'
      }
    }
  }

  // 6. Write the allocations and move the cache by exactly each share.
  for (const share of ordered) {
    if (expense.id) {
      await tx.expenseBudgetAllocation.create({
        data: {
          expenseId: expense.id, budgetId: share.budgetId, amount: share.amount,
          createdByUid: options.actorUid ?? 'system',
        },
      })
    }
    await tx.budget.update({ where: { id: share.budgetId }, data: { spent: { increment: share.amount } } })
  }
  const charged = ordered.map((s) => ({ budgetId: s.budgetId, amount: toNumber(s.amount) }))
  return { budgetId: charged[0]?.budgetId ?? null, allocations: charged, override }
}
