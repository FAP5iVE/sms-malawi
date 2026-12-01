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
 * [DEPENDS ON]: apps/web/prisma/schema.prisma (Budget.category enum)
 */

import 'server-only'
import { prisma } from '@/lib/prisma'
import * as auditService from '@/server/services/auditService'
import type { ExpenseCategory, Prisma } from '@prisma/client'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import type { CreateBudgetInput } from '@shared/schemas/finance'

export async function createBudget(data: CreateBudgetInput, actorUid: string) {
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
  return prisma.$transaction(async (tx) => {
    const budget = await tx.budget.create({
      data: {
        academicYear: data.academicYear,
        term: data.term ?? null,              // nullable field — null not undefined
        department: data.department,
        category: data.category,
        allocated: data.allocated,
        description: data.description ?? null, // nullable field
        budgetWindowId: data.budgetWindowId ?? null,
        createdByUid: actorUid,
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.budget_created', entityType: 'Budget', entityId: budget.id, actorUid, after: budget,
    })
    return budget
  })
}

export async function getBudgets(academicYear: string) {
  return prisma.budget.findMany({
    where: { academicYear },
    orderBy: [{ department: 'asc' }, { category: 'asc' }],
  })
}

export async function getBudgetVsActual(academicYear: string, term?: number) {
  // Viewing a term shows that term's budgets PLUS the full-year (term = null)
  // ones, which apply to every term. A bare `{ term }` filter used to drop
  // the annual budgets entirely.
  const budgets = await prisma.budget.findMany({
    where: { academicYear, ...(term ? { OR: [{ term }, { term: null }] } : {}) },
    orderBy: [{ department: 'asc' }, { category: 'asc' }],
  })

  // Money already promised to open requisitions / POs but not yet spent.
  const committedRows = budgets.length
    ? await prisma.budgetCommitment.groupBy({
        by: ['budgetId'],
        where: { budgetId: { in: budgets.map((b) => b.id) }, status: { in: ['RESERVED', 'COMMITTED'] } },
        _sum: { amount: true },
      })
    : []
  const committedById = new Map(committedRows.map((r) => [r.budgetId, Number(r._sum.amount ?? 0)]))

  return budgets.map((b) => {
    const allocated = Number(b.allocated)
    const spent = Number(b.spent)
    const committed = committedById.get(b.id) ?? 0
    return {
      // id is required: requisitions are attached to a budget by id, and the
      // UI previously had no way to learn one.
      id: b.id,
      department: b.department,
      category: b.category,
      term: b.term,
      budgetWindowId: b.budgetWindowId,
      description: b.description,
      allocated,
      spent,
      committed,
      remaining: allocated - spent,
      // Same formula budgetWindowService.getBudgetAvailability uses.
      available: allocated - committed - spent,
    }
  })
}

/**
 * [P1-08] Record an approved expense against its budget, inside the approval's transaction (A1-F6, A2-PH1-3).
 * Exactly one budget line may cover the expense: same academic year and category, for the expense's term or for the
 * full year. Several lines → AMBIGUOUS_BUDGET (the amount is never counted on all of them). None → NO_BUDGET, unless
 * a High Rank override reason is given, and then no budget line moves. Choosing the exact line arrives with P4-01.
 */
export async function updateBudgetSpent(
  tx: Prisma.TransactionClient,
  expense: { category: ExpenseCategory; academicYear: string; term: number; amount: Prisma.Decimal | number },
  options: { overrideReason?: string } = {},
): Promise<{ budgetId: string | null }> {
  const matches = await tx.budget.findMany({
    where: {
      academicYear: expense.academicYear,
      category: expense.category,
      OR: [{ term: expense.term }, { term: null }],
    },
    select: { id: true, department: true, term: true },
    orderBy: { id: 'asc' },
  })
  const wanted = `${expense.category.toLowerCase()} in ${expense.academicYear}, term ${expense.term}`
  if (matches.length > 1) {
    throw new FinancialError(
      'AMBIGUOUS_BUDGET', 422,
      `${matches.length} budget lines cover ${wanted}, so the expense cannot be charged to one of them. `
        + 'Leave one budget line for this category and period, then approve again.',
      { budgets: matches },
    )
  }
  const budget = matches[0]
  if (!budget) {
    if (options.overrideReason) return { budgetId: null }
    throw new FinancialError(
      'NO_BUDGET', 422,
      `There is no budget for ${wanted}. Create the budget first, or High Rank can approve it from `
        + 'Finances → Expenses with a reason.',
      { category: expense.category, academicYear: expense.academicYear, term: expense.term },
    )
  }
  await tx.budget.update({ where: { id: budget.id }, data: { spent: { increment: expense.amount } } })
  return { budgetId: budget.id }
}
