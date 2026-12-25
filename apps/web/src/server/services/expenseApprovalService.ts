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
import * as budgetWindowService from '@/server/services/budgetWindowService'
import type { BudgetChargeResult, ExpenseAllocationInput } from '@/server/services/budgetService'
import { planInvoiceSplit } from '@/server/services/procurementPostingService'
import * as financialRegister from '@/server/services/financialRegisterService'
import * as auditService from '@/server/services/auditService'
import { assertNotSelfReview } from '@/server/lib/selfReview'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import { gt, toNumber, ZERO } from '@/lib/money'
import { isFinanceV2, get as getSetting } from '@/server/services/settingsService'
import { SETTING_KEYS } from '@shared/types/settings'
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

/**
 * [P4-02] Rules that must hold before an expense is approved while finance.v2.expenses is ON (A1-F8, EV-A):
 *   - above `finance.expense.evidenceThreshold` the expense needs a receipt or invoice (a current evidence file, or the
 *     receipt uploaded before evidence rows existed);
 *   - an expense on a purchase order needs its goods receipt, unless it was recorded as an emergency purchase.
 */
async function assertApprovalRules(tx: FinancialTx, expense: Expense): Promise<void> {
  const threshold = await getSetting(SETTING_KEYS.FINANCE_EXPENSE_EVIDENCE_THRESHOLD)
  if (gt(expense.amount, threshold)) {
    const live = await tx.financialEvidence.count({
      where: { ownerType: 'EXPENSE', ownerId: expense.id, supersededById: null },
    })
    if (live === 0 && !expense.receiptKey) {
      throw new FinancialError(
        'EVIDENCE_MISSING', 422,
        `An expense above MWK ${threshold.toLocaleString('en-US')} needs its receipt or supplier invoice attached before it can be approved.`,
        { threshold, amount: toNumber(expense.amount) },
      )
    }
  }
  if (expense.purchaseOrderId && !expense.goodsReceiptId && !expense.emergency) {
    throw new FinancialError(
      'EVIDENCE_MISSING', 422,
      'An expense on a purchase order needs the goods receipt, or must be recorded as an emergency purchase with a reason.',
      { purchaseOrderId: expense.purchaseOrderId },
    )
  }
}

const supplierParty = (expense: Expense) =>
  expense.supplierId ? { partyType: 'SUPPLIER' as const, partyId: expense.supplierId } : {}

export interface ApproveExpenseOptions {
  /** High Rank's reason for approving an expense that no budget line covers. */
  budgetOverrideReason?: string
  /** alpha_admin passes every role rule, including who may override a budget. */
  superUser?: boolean
  /** [P4-01] The budget line(s) the approver charges, adding up to the expense. Without it: the line on the expense, or the one that matches. */
  allocations?: readonly ExpenseAllocationInput[]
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

  // [P4-02] While finance.v2.expenses is ON approval books the expense as OWED (Dr expense / Cr Accounts Payable, PR-11) and
  // never credits cash (X-27): money leaves only through a payment voucher (P4-03). `paidImmediately` is then ignored.
  const v2 = await isFinanceV2('expenses')
  const paidNow = paidImmediately && !v2
  let budgetId: string | null = null
  let override: BudgetChargeResult['override'] = null
  const expense = await runFinancialTransaction(
    { actorUid, idempotency: options.idempotency },
    async (tx) => {
      const current = await lockExpense(tx, id)
      // [Issue 7] Whoever recorded an expense may not approve it (Approvals Hub parity).
      assertNotSelfReview(current.recordedByUid, actorUid, 'expense')
      const now = new Date()
      if (v2) await assertApprovalRules(tx, current)
      // Conditional claim: only one caller can move PENDING → APPROVED.
      const claim = await tx.expense.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: 'APPROVED',
          approvedByUid: actorUid,
          approvedAt: now,
          // [P4-03] The version 1 route that books it as paid also keeps the payment columns true, so a later switch to
          // vouchers cannot pay the same expense again.
          ...(paidNow ? { paidAt: now, paidByUid: actorUid, paymentStatus: 'PAID' as const, paidTotal: current.amount } : {}),
          ...(v2 ? { version: { increment: 1 } } : {}),
        },
      })
      if (claim.count !== 1) throw alreadyDecided(current.status)

      const approved = await tx.expense.findUniqueOrThrow({ where: { id } })
      // [P4-04] An expense on a purchase order uses up that order's commitment: the committed money becomes spent, so it is not
      // counted twice, and the part not used stays committed until the order is closed.
      const orderCommitment = v2 && approved.purchaseOrderId
        ? await tx.budgetCommitment.findFirst({
          where: { purchaseOrderId: approved.purchaseOrderId, status: 'COMMITTED' }, select: { id: true },
        })
        : null
      const charge = await budgetService.updateBudgetSpent(tx, approved, {
        overrideReason, actorUid, ...(options.allocations ? { allocations: options.allocations } : {}),
        ...(orderCommitment ? { consumingCommitmentId: orderCommitment.id } : {}),
      })
      if (orderCommitment) {
        await budgetWindowService.consumeCommitment(tx, orderCommitment.id, approved.id, approved.amount, actorUid)
      }
      budgetId = charge.budgetId
      override = charge.override ?? null

      let registerId: string | undefined
      if (gt(approved.amount, ZERO)) {
        const amount = toNumber(approved.amount)
        const accounts = createMappingResolver(tx)
        const expenseCode = await accounts.code(expenseKeyForCategory(approved.category))
        const split = await planInvoiceSplit(tx, approved, expenseCode, now)
        const registered = await financialRegister.recordAndPost(
          tx,
          {
            type: 'EXPENSE_RECOGNITION',
            sourceType: 'EXPENSE',
            sourceId: id,
            eventKey: 'RECOGNITION',
            // An expense that is only owed moves no cash yet.
            direction: paidNow ? 'OUT' : 'NONE',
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
              // [P8-05/06] A supplier invoice for assets or valued stock splits its debit side; nothing else changes.
              ...(split ? split.debits : [{ accountCode: expenseCode, debit: amount, description: approved.description }]),
              paidNow
                ? { accountCode: await accounts.code('ASSET.LEGACY_CASH'), credit: amount, description: 'Cash paid for expense' }
                : { accountCode: await accounts.code('LIAB.AP'), credit: amount, description: `Owed — ${approved.description}` },
            ],
          },
        )
        registerId = registered.transactionId
        if (split) await split.commit(registered.transactionId, actorUid)
      }

      // The override is the reason this approval was allowed: it is recorded with the approval or not at all.
      if (override !== null) {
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
        after: { status: 'APPROVED', amount: approved.amount, category: approved.category, paidImmediately: paidNow, budgetId },
      })
      if (override !== null) {
        await auditService.recordFinancial(tx, {
          action: 'finance.expense_budget_overridden', entityType: 'Expense', entityId: id, actorUid, actorRole,
          financialTransactionId: registerId, reason: overrideReason,
          after: {
            amount: approved.amount, category: approved.category,
            academicYear: approved.academicYear, term: approved.term, override,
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
      metadata: { context: { amount: Number(expense.amount), category: expense.category, paidImmediately: paidNow, budgetId } },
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
      // [P4-03] While finance.v2.expenses is ON money leaves only through a payment voucher (evidence, an approver, a payment account).
      if (await isFinanceV2('expenses')) {
        throw new FinancialError(
          'GONE', 410,
          'Marking an expense as paid has been replaced by payment vouchers. Use Record payment on the expense.',
        )
      }
      const now = new Date()
      const claim = await tx.expense.updateMany({
        where: { id, status: 'APPROVED', paidAt: null },
        data: { paidAt: now, paidByUid: actorUid, paymentStatus: 'PAID', paidTotal: current.amount },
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
