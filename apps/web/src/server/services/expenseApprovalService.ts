/**
 * [CHANGE TYPE]: NEW FILE
 * [FILE]: apps/web/src/server/services/expenseApprovalService.ts
 * [PURPOSE]: Expense approve / reject logic, extracted out of the two inline
 *   handlers in routes/finances.ts so the Finances page and the Approvals Hub
 *   run the SAME code. Behaviour is unchanged (approve updates the row, bumps
 *   the budget's spent figure and posts a balanced journal entry) with one
 *   deliberate fix: both operations now refuse anything that is not PENDING.
 *   The old handlers had no status check, so approving an already-approved
 *   expense a second time (double-click, two reviewers, a retried request)
 *   posted a second journal entry and counted the spend against the budget
 *   twice.
 *   [P1-08] Approve and mark-paid are each one transaction: the row is locked
 *   and claimed, the budget line is charged, and the register row and journal
 *   entry are written with it. Nothing is left half done, and nothing is
 *   posted "best effort" any more: if the entry cannot be written, the expense
 *   stays as it was and the person is told why.
 * [DEPENDS ON]: budgetService, financialRegisterService, auditService
 */

import 'server-only'
import type { Expense } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as budgetService from '@/server/services/budgetService'
import * as financialRegister from '@/server/services/financialRegisterService'
import * as auditService from '@/server/services/auditService'
import { assertNotSelfReview } from '@/server/lib/selfReview'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import { gt, toNumber, ZERO } from '@/lib/money'
import { createMappingResolver, expenseKeyForCategory } from '@/server/services/accountMappingService'

// [P2-02] The expense account is no longer a table in this file. Each ExpenseCategory names a posting-map key
// (`expenseKeyForCategory`: EXPENSE.CATEGORY.UTILITIES, …) and the map says which account it points to. At the start
// the map holds exactly what this file used to: SALARIES 5000, UTILITIES 5100, MAINTENANCE 5200, PROCUREMENT 5300, and
// 5900 for LIBRARY, TRANSPORT and MISCELLANEOUS. While `finance.v2.accountsRegistry` is off those codes are used as is.

function alreadyDecided(status: string): FinancialError {
  return new FinancialError(
    'STATE_CONFLICT', 409,
    status === 'PENDING' ? 'This expense has already been decided.' : `This expense is already ${status.toLowerCase()}.`,
    { status },
  )
}

/** Lock the expense row for the rest of the transaction and read it. */
async function lockExpense(tx: FinancialTx, id: string): Promise<Expense> {
  await tx.$queryRaw`SELECT "id" FROM "expenses" WHERE "id" = ${id} FOR UPDATE`
  const expense = await tx.expense.findUnique({ where: { id } })
  if (!expense) throw new FinancialError('NOT_FOUND', 404, 'Expense not found.')
  return expense
}

const supplierParty = (expense: Expense) =>
  expense.supplierId ? { partyType: 'SUPPLIER' as const, partyId: expense.supplierId } : {}

export interface ApproveExpenseOptions {
  /** High Rank's reason for approving an expense that no budget line covers. */
  budgetOverrideReason?: string
  /** alpha_admin passes every role rule, including who may override a budget. */
  superUser?: boolean
  idempotency?: IdempotencyContext
}

/**
 * @param paidImmediately decides which ledger account the approval posts
 *   against: Cash (already paid) or Accounts Payable (owed — cleared later
 *   via mark-paid). Defaults to true so callers that don't send the field
 *   keep today's behaviour (approval = paid).
 */
export async function approveExpense(
  id: string,
  actorUid: string,
  actorRole: string,
  paidImmediately = true,
  options: ApproveExpenseOptions = {},
) {
  const overrideReason = options.budgetOverrideReason?.trim() || undefined
  if (overrideReason && actorRole !== 'high_rank' && !options.superUser) {
    throw new FinancialError('FORBIDDEN', 403, 'Only High Rank can approve an expense that no budget covers.')
  }

  let budgetId: string | null = null
  const expense = await runFinancialTransaction(
    { actorUid, idempotency: options.idempotency },
    async (tx) => {
      const current = await lockExpense(tx, id)
      // [Issue 7] Whoever recorded an expense may not approve it (Approvals Hub parity).
      assertNotSelfReview(current.recordedByUid, actorUid, 'expense')
      const now = new Date()
      // Conditional claim: only one caller can move PENDING → APPROVED.
      const claim = await tx.expense.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: 'APPROVED',
          approvedByUid: actorUid,
          approvedAt: now,
          ...(paidImmediately ? { paidAt: now, paidByUid: actorUid } : {}),
        },
      })
      if (claim.count !== 1) throw alreadyDecided(current.status)

      const approved = await tx.expense.findUniqueOrThrow({ where: { id } })
      budgetId = (await budgetService.updateBudgetSpent(tx, approved, { overrideReason })).budgetId

      let registerId: string | undefined
      if (gt(approved.amount, ZERO)) {
        const amount = toNumber(approved.amount)
        const accounts = createMappingResolver(tx)
        const registered = await financialRegister.recordAndPost(
          tx,
          {
            type: 'EXPENSE_RECOGNITION',
            sourceType: 'EXPENSE',
            sourceId: id,
            eventKey: 'RECOGNITION',
            // An expense that is only owed moves no cash yet.
            direction: paidImmediately ? 'OUT' : 'NONE',
            amount: approved.amount,
            occurredAt: now,
            actorUid,
            actorRole,
            approvedByUid: actorUid,
            ...supplierParty(approved),
            idempotency: options.idempotency,
          },
          {
            reference: `EXP-${id.slice(-8).toUpperCase()}`,
            description: `Expense approved — ${approved.description} (${approved.category})`,
            lines: [
              {
                accountCode: await accounts.code(expenseKeyForCategory(approved.category)),
                debit: amount,
                description: approved.description,
              },
              paidImmediately
                ? { accountCode: await accounts.code('ASSET.LEGACY_CASH'), credit: amount, description: 'Cash paid for expense' }
                : { accountCode: await accounts.code('LIAB.AP'), credit: amount, description: `Owed — ${approved.description}` },
            ],
          },
        )
        registerId = registered.transactionId
      }

      // The override is the reason this approval was allowed: it is recorded with the approval or not at all.
      if (budgetId === null) {
        await auditService.log({
          action: 'finance.expense_budget_overridden', entityType: 'Expense', entityId: id, actorUid, actorRole,
          metadata: {
            context: {
              reason: overrideReason, amount: toNumber(approved.amount), category: approved.category,
              academicYear: approved.academicYear, term: approved.term,
            },
          },
        }, tx)
      }
      // [P1-11] Last in the transaction: the audit chain is the last lock taken.
      await auditService.recordFinancial(tx, {
        action: 'finance.expense_approved', entityType: 'Expense', entityId: id, actorUid, actorRole,
        financialTransactionId: registerId,
        before: { status: 'PENDING' },
        after: { status: 'APPROVED', amount: approved.amount, category: approved.category, paidImmediately, budgetId },
      })
      if (budgetId === null) {
        await auditService.recordFinancial(tx, {
          action: 'finance.expense_budget_overridden', entityType: 'Expense', entityId: id, actorUid, actorRole,
          financialTransactionId: registerId, reason: overrideReason,
          after: {
            amount: approved.amount, category: approved.category,
            academicYear: approved.academicYear, term: approved.term,
          },
        })
      }
      return approved
    },
  )

  // A replayed request approved nothing new.
  if (!options.idempotency?.replayed) {
    await auditService.logAfterCommit({
      action: 'finance.expense_approved',
      entityType: 'Expense',
      entityId: id,
      actorUid,
      actorRole,
      metadata: { context: { amount: Number(expense.amount), category: expense.category, paidImmediately, budgetId } },
    })
  }

  return expense
}

/**
 * Settle an approved expense that was left owed: stamps it paid and posts
 * DR 2000 Accounts Payable / CR 1000 Cash, as one unit.
 */
export async function markExpensePaid(
  id: string,
  actorUid: string,
  actorRole: string,
  options: { idempotency?: IdempotencyContext } = {},
) {
  const expense = await runFinancialTransaction(
    { actorUid, idempotency: options.idempotency },
    async (tx) => {
      const current = await lockExpense(tx, id)
      if (current.status !== 'APPROVED') {
        throw new FinancialError('STATE_CONFLICT', 409, 'Only approved expenses can be marked as paid.')
      }
      const now = new Date()
      const claim = await tx.expense.updateMany({
        where: { id, status: 'APPROVED', paidAt: null },
        data: { paidAt: now, paidByUid: actorUid },
      })
      if (claim.count !== 1) {
        throw new FinancialError('STATE_CONFLICT', 409, 'This expense is already marked as paid.')
      }
      let registerId: string | undefined
      if (gt(current.amount, ZERO)) {
        const amount = toNumber(current.amount)
        const accounts = createMappingResolver(tx)
        const registered = await financialRegister.recordAndPost(
          tx,
          {
            type: 'EXPENSE_PAYMENT',
            sourceType: 'EXPENSE_PAYMENT',
            sourceId: id,
            eventKey: 'PAYMENT',
            direction: 'OUT',
            amount: current.amount,
            occurredAt: now,
            actorUid,
            actorRole,
            ...supplierParty(current),
            idempotency: options.idempotency,
          },
          {
            reference: `EXP-PAY-${id.slice(-8).toUpperCase()}`,
            description: `Payable settled — ${current.description}`,
            lines: [
              { accountCode: await accounts.code('LIAB.AP'), debit: amount, description: 'Clear payable' },
              { accountCode: await accounts.code('ASSET.LEGACY_CASH'), credit: amount, description: 'Cash paid' },
            ],
          },
        )
        registerId = registered.transactionId
      }
      const saved = await tx.expense.findUniqueOrThrow({ where: { id } })
      await auditService.recordFinancial(tx, {
        action: 'finance.expense_paid', entityType: 'Expense', entityId: id, actorUid, actorRole,
        financialTransactionId: registerId,
        before: { paidAt: null }, after: { paidAt: saved.paidAt, amount: current.amount },
      })
      return saved
    },
  )

  if (!options.idempotency?.replayed) {
    await auditService.logAfterCommit({
      action: 'finance.expense_paid', entityType: 'Expense', entityId: id, actorUid, actorRole,
      metadata: { context: { amount: Number(expense.amount) } },
    })
  }
  return expense
}

/**
 * No ledger posting — only an APPROVED expense reaches the ledger.
 * The reason (when given) goes to the audit trail; Expense has no notes column.
 */
export async function rejectExpense(id: string, actorUid: string, actorRole: string, reason?: string) {
  const pre = await prisma.expense.findUnique({ where: { id }, select: { recordedByUid: true } })
  if (pre) assertNotSelfReview(pre.recordedByUid, actorUid, 'expense')
  await prisma.$transaction(async (tx) => {
    const claim = await tx.expense.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'REJECTED' },
    })
    if (claim.count === 0) {
      const existing = await tx.expense.findUnique({ where: { id }, select: { status: true } })
      if (!existing) throw new FinancialError('NOT_FOUND', 404, 'Expense not found.')
      throw alreadyDecided(existing.status)
    }
    await auditService.recordFinancial(tx, {
      action: 'finance.expense_rejected', entityType: 'Expense', entityId: id, actorUid, actorRole, reason,
      before: { status: 'PENDING' }, after: { status: 'REJECTED' },
    })
  })

  await auditService.logAfterCommit({
    action: 'finance.expense_rejected',
    entityType: 'Expense',
    entityId: id,
    actorUid,
    actorRole,
    metadata: { context: { reason: reason ?? null } },
  })

  return prisma.expense.findUniqueOrThrow({ where: { id } })
}
