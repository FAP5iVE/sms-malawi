/*
 * apps/web/src/server/services/budgetWindowService.ts
 *
 * [CHANGE TYPE]: NEW FILE (R22)
 * [PURPOSE]: BudgetWindow CRUD, plus the shared BudgetCommitment
 *   reserve/consume/release logic used by procurementService.
 *
 *   Duplicate reservation of the same obligation is prevented here at the
 *   service layer (inside the same transaction that creates the
 *   commitment) — Artefact 6 §13 / Artefact 8 §14 call for this; it can't
 *   be a DB constraint because purchaseRequisitionId/purchaseOrderId are
 *   both nullable, which would make a DB unique constraint silently inert
 *   for the common single-FK case under Postgres NULL semantics.
 *
 *   `Budget.spent` is never touched here. Availability is computed as
 *   allocated - active commitments - spent, matching Artefact 6 §34's
 *   formula, without double counting.
 *
 *   [P4-04] (A1-F7, OP-11; X-29; UQ-11, UQ-12) The commitment lifecycle is now
 *   RESERVED -> COMMITTED -> consumed in parts by approved expenses (`budget_consumptions`)
 *   or released, with the reason. What a commitment still holds is
 *   amount - consumedAmount - releasedAmount; `budgetService.committedRemaining` is the one
 *   definition. Every step locks the budget row first, so two requisitions cannot both take
 *   the last of a line, and every step is a claim on the status it read. A purchase order that
 *   finds no reservation is an error, not a silent skip.
 * [DEPENDS ON]: apps/web/prisma/schema.prisma (BudgetWindow, BudgetCommitment — R22)
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import * as auditService from '@/server/services/auditService'
import type { UserRole } from '@shared/types/roles'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { committedRemaining, budgetPosition } from '@/server/services/budgetService'
import { add, gt, lt, money, sub, toNumber, ZERO } from '@/lib/money'

type Tx = Prisma.TransactionClient

// ─── BUDGET WINDOWS ───────────────────────────────────────

export async function listBudgetWindows(filters: { academicYear?: string; status?: string }) {
  return prisma.budgetWindow.findMany({
    where: { academicYear: filters.academicYear, status: filters.status as never },
    orderBy: [{ academicYear: 'desc' }, { term: 'asc' }],
  })
}

export async function createBudgetWindow(
  input: {
    name: string; academicYear: string; term?: number; type: string
    submissionStart: string; submissionEnd: string
    reviewStart?: string; reviewEnd?: string; approvalStart?: string; approvalEnd?: string
    departmentId?: string
  },
  actorUid: string, actorRole: UserRole,
) {
  const window = await prisma.$transaction(async (tx) => {
    const created = await tx.budgetWindow.create({
      data: {
        name: input.name,
        academicYear: input.academicYear,
        term: input.term,
        type: input.type as never,
        submissionStart: new Date(input.submissionStart),
        submissionEnd: new Date(input.submissionEnd),
        reviewStart: input.reviewStart ? new Date(input.reviewStart) : undefined,
        reviewEnd: input.reviewEnd ? new Date(input.reviewEnd) : undefined,
        approvalStart: input.approvalStart ? new Date(input.approvalStart) : undefined,
        approvalEnd: input.approvalEnd ? new Date(input.approvalEnd) : undefined,
        departmentId: input.departmentId,
        status: 'DRAFT',
        createdByUid: actorUid,
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.budgetWindow.create', entityType: 'BudgetWindow', entityId: created.id,
      actorUid, actorRole, after: created,
    })
    return created
  })
  await auditService.logAfterCommit({
    action: 'finance.budgetWindow.create', entityType: 'BudgetWindow', entityId: window.id,
    actorUid, actorRole, metadata: { context: { academicYear: window.academicYear, term: window.term } },
  })
  return window
}

/**
 * [P4-01] (X-33) A window moves only along these steps; there is no free any-to-any. REVIEW may go back to OPEN
 * (the reviewers asked for more bids). ARCHIVED is final.
 */
export const BUDGET_WINDOW_TRANSITIONS = {
  DRAFT: ['OPEN'],
  OPEN: ['REVIEW', 'CLOSED'],
  REVIEW: ['OPEN', 'CLOSED'],
  CLOSED: ['ARCHIVED'],
  ARCHIVED: [],
} as const satisfies Record<'DRAFT' | 'OPEN' | 'REVIEW' | 'CLOSED' | 'ARCHIVED', readonly string[]>

export async function setBudgetWindowStatus(
  id: string, status: 'DRAFT' | 'OPEN' | 'REVIEW' | 'CLOSED' | 'ARCHIVED',
  actorUid: string, actorRole: UserRole,
) {
  const existing = await prisma.budgetWindow.findUnique({ where: { id } })
  if (!existing) throw Object.assign(new Error('Budget window not found.'), { status: 404 })
  const allowed: readonly string[] = BUDGET_WINDOW_TRANSITIONS[existing.status]
  if (!allowed.includes(status)) {
    throw Object.assign(
      new Error(
        `A budget window that is ${existing.status.toLowerCase()} cannot become ${status.toLowerCase()}. `
        + (allowed.length ? `It can become: ${allowed.map((a) => a.toLowerCase()).join(', ')}.` : 'It is final.'),
      ),
      { status: 409, code: 'STATE_CONFLICT' },
    )
  }

  const window = await prisma.$transaction(async (tx) => {
    // Claim: only the request that still sees the status it checked can move it.
    const claim = await tx.budgetWindow.updateMany({ where: { id, status: existing.status }, data: { status } })
    if (claim.count !== 1) {
      throw Object.assign(new Error('This budget window was changed by someone else. Refresh and try again.'), { status: 409, code: 'STATE_CONFLICT' })
    }
    const saved = await tx.budgetWindow.findUniqueOrThrow({ where: { id } })
    await auditService.recordFinancial(tx, {
      action: 'finance.budgetWindow.setStatus', entityType: 'BudgetWindow', entityId: id, actorUid, actorRole,
      before: { status: existing.status }, after: { status },
    })
    return saved
  })
  await auditService.logAfterCommit({
    action: 'finance.budgetWindow.setStatus', entityType: 'BudgetWindow', entityId: id,
    actorUid, actorRole, metadata: { context: { from: existing.status, to: status } },
  })
  return window
}

/** The single currently-open window for a department (or school-wide), if any. */
export async function getOpenBudgetWindow(departmentId: string | null, academicYear: string) {
  return prisma.budgetWindow.findFirst({
    where: {
      academicYear,
      status: 'OPEN',
      OR: [{ departmentId }, { departmentId: null }],
    },
    orderBy: { departmentId: 'desc' }, // department-specific window wins over a school-wide one
  })
}

// ─── AVAILABILITY ─────────────────────────────────────────

/** Allocated, committed, spent and available for one line. The same figures as `budgetService.budgetPosition` (X-31). */
export async function getBudgetAvailability(budgetId: string) {
  const budget = await prisma.budget.findUnique({ where: { id: budgetId }, select: { academicYear: true } })
  if (!budget) throw Object.assign(new Error('Budget not found.'), { status: 404 })
  const [row] = await budgetPosition(budget.academicYear, { budgetIds: [budgetId] })
  if (!row) throw Object.assign(new Error('Budget not found.'), { status: 404 })
  return {
    budgetId,
    allocated: row.allocated,
    spent: row.spent,
    activeCommitments: row.committed,
    available: row.available,
  }
}

// ─── COMMITMENTS (called from procurementService and the expense approval inside their own transactions) ──

const ACTIVE = ['RESERVED', 'COMMITTED'] as const

/** Take the budget row's lock, so reservations, consumptions and releases on one line take turns. */
async function lockBudgetRow(tx: Tx, budgetId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "budgets" WHERE "id" = ${budgetId} FOR UPDATE`
}

const remainingOf = (c: { amount: Prisma.Decimal; consumedAmount: Prisma.Decimal; releasedAmount: Prisma.Decimal }) =>
  sub(sub(c.amount, c.consumedAmount), c.releasedAmount)

/**
 * Reserves `amount` against `budgetId` for a given obligation (a requisition, ahead of PO issuance). Throws if an active
 * (RESERVED or COMMITTED) commitment already exists for the same obligation (UQ-11, UQ-12 hold this in the database too),
 * if the line is not approved, or if the reservation would exceed what is available.
 */
export async function reserveCommitment(
  tx: Tx,
  input: { budgetId: string; budgetWindowId?: string | null; purchaseRequisitionId?: string; purchaseOrderId?: string; amount: number },
  actorUid: string,
) {
  await lockBudgetRow(tx, input.budgetId)
  const dupe = await tx.budgetCommitment.findFirst({
    where: {
      status: { in: [...ACTIVE] },
      OR: [
        input.purchaseRequisitionId ? { purchaseRequisitionId: input.purchaseRequisitionId } : undefined,
        input.purchaseOrderId ? { purchaseOrderId: input.purchaseOrderId } : undefined,
      ].filter(Boolean) as Prisma.BudgetCommitmentWhereInput[],
    },
  })
  if (dupe) throw Object.assign(new Error('An active budget commitment already exists for this obligation.'), { status: 409 })

  const budget = await tx.budget.findUnique({ where: { id: input.budgetId } })
  if (!budget) throw Object.assign(new Error('Budget not found.'), { status: 400 })
  if (budget.approvalStatus !== 'APPROVED') {
    throw Object.assign(new Error('That budget line is not approved yet, so it cannot be reserved against.'), { status: 409 })
  }

  const amount = money(input.amount)
  const held = await committedRemaining(tx, input.budgetId)
  const available = sub(sub(budget.allocated, held), budget.spent)
  if (gt(amount, available)) {
    throw Object.assign(
      new Error(`Requested amount (MWK ${toNumber(amount).toFixed(2)}) exceeds available budget (MWK ${toNumber(available).toFixed(2)}).`),
      { status: 409 },
    )
  }

  return tx.budgetCommitment.create({
    data: {
      budgetId: input.budgetId,
      budgetWindowId: input.budgetWindowId ?? undefined,
      purchaseRequisitionId: input.purchaseRequisitionId,
      purchaseOrderId: input.purchaseOrderId,
      amount,
      status: 'RESERVED',
      createdByUid: actorUid,
    },
  })
}

/**
 * The purchase order's total may differ from what the requisition reserved. A smaller total gives the difference back (the
 * commitment shrinks, never below what is already used). A larger total needs the extra to be available AND `allowExtra`
 * (High Rank): otherwise INSUFFICIENT_BUDGET.
 */
export async function resizeCommitment(
  tx: Tx, commitmentId: string, newAmount: number, options: { allowExtra: boolean },
) {
  const first = await tx.budgetCommitment.findUnique({ where: { id: commitmentId } })
  if (!first) throw Object.assign(new Error('Budget commitment not found.'), { status: 404 })
  await lockBudgetRow(tx, first.budgetId)
  const commitment = await tx.budgetCommitment.findUnique({ where: { id: commitmentId } })
  if (!commitment) throw Object.assign(new Error('Budget commitment not found.'), { status: 404 })
  if (!(ACTIVE as readonly string[]).includes(commitment.status)) {
    throw new FinancialError('STATE_CONFLICT', 409, 'Only an active commitment can be resized.', { status: commitment.status })
  }
  const target = money(newAmount)
  const used = add(commitment.consumedAmount, commitment.releasedAmount)
  if (lt(target, used)) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'The order total is less than what has already been used or released on its reservation.')
  }
  const extra = sub(target, commitment.amount)
  if (gt(extra, ZERO)) {
    const budget = await tx.budget.findUniqueOrThrow({ where: { id: commitment.budgetId } })
    const held = await committedRemaining(tx, commitment.budgetId)
    const available = sub(sub(budget.allocated, held), budget.spent)
    if (!options.allowExtra) {
      throw new FinancialError(
        'INSUFFICIENT_BUDGET', 422,
        `The order total is MWK ${toNumber(extra).toFixed(2)} more than the budget reserved for its requisition. High Rank must approve the extra amount.`,
        { reserved: toNumber(commitment.amount), total: toNumber(target) },
      )
    }
    if (gt(extra, available)) {
      throw new FinancialError(
        'INSUFFICIENT_BUDGET', 422,
        `The order total is MWK ${toNumber(extra).toFixed(2)} more than reserved, but only MWK ${toNumber(available).toFixed(2)} is available on the budget line.`,
        { available: toNumber(available), extra: toNumber(extra) },
      )
    }
  }
  const claim = await tx.budgetCommitment.updateMany({
    where: { id: commitmentId, status: commitment.status, amount: commitment.amount, consumedAmount: commitment.consumedAmount, releasedAmount: commitment.releasedAmount },
    data: { amount: target },
  })
  if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'The budget reservation was changed by someone else. Refresh and try again.')
  return tx.budgetCommitment.findUniqueOrThrow({ where: { id: commitmentId } })
}

/** Moves a RESERVED commitment to COMMITTED (once a PO is approved). A claim on the status it read. */
export async function commitCommitment(tx: Tx, commitmentId: string) {
  const first = await tx.budgetCommitment.findUnique({ where: { id: commitmentId } })
  if (!first) throw Object.assign(new Error('Budget commitment not found.'), { status: 404 })
  await lockBudgetRow(tx, first.budgetId)
  const claim = await tx.budgetCommitment.updateMany({
    where: { id: commitmentId, status: 'RESERVED' },
    data: { status: 'COMMITTED' },
  })
  if (claim.count !== 1) throw Object.assign(new Error('Only a RESERVED commitment can be committed.'), { status: 409 })
  return tx.budgetCommitment.findUniqueOrThrow({ where: { id: commitmentId } })
}

/**
 * An approved expense uses up (part of) a COMMITTED commitment. Takes the smaller of what the expense asks and what the commitment
 * still holds, writes one consumption row (never changed afterwards) and marks the commitment CONSUMED when nothing remains.
 * Returns what was taken (0 when nothing remained).
 */
export async function consumeCommitment(
  tx: Tx, commitmentId: string, expenseId: string, wanted: Prisma.Decimal | number, actorUid = 'system',
): Promise<number> {
  const first = await tx.budgetCommitment.findUnique({ where: { id: commitmentId } })
  if (!first) throw Object.assign(new Error('Budget commitment not found.'), { status: 404 })
  await lockBudgetRow(tx, first.budgetId)
  const commitment = await tx.budgetCommitment.findUnique({ where: { id: commitmentId } })
  if (!commitment) throw Object.assign(new Error('Budget commitment not found.'), { status: 404 })
  if (commitment.status !== 'COMMITTED') {
    throw Object.assign(new Error('Only a COMMITTED commitment can be consumed.'), { status: 409 })
  }
  const left = remainingOf(commitment)
  const wantedMoney = money(wanted)
  const take = lt(wantedMoney, left) ? wantedMoney : left
  if (!gt(take, ZERO)) return 0

  await tx.budgetConsumption.create({ data: { commitmentId, expenseId, amount: take, createdByUid: actorUid } })
  const consumed = add(commitment.consumedAmount, take)
  const emptied = sub(sub(commitment.amount, consumed), commitment.releasedAmount).isZero()
  const claim = await tx.budgetCommitment.updateMany({
    where: { id: commitmentId, status: 'COMMITTED', consumedAmount: commitment.consumedAmount, releasedAmount: commitment.releasedAmount },
    data: { consumedAmount: consumed, ...(emptied ? { status: 'CONSUMED' as const } : {}) },
  })
  if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'The budget commitment was changed by someone else. Refresh and try again.')
  return toNumber(take)
}

/**
 * Gives back what a commitment still holds, with the reason, inside the caller's transaction: a rejected or cancelled
 * requisition or order, or an order closed with money left over. A commitment already used up or released is left alone
 * and `null` is returned.
 */
export async function releaseCommitmentTx(
  tx: Tx,
  commitmentId: string,
  reason: string,
  actor: { uid: string; role: UserRole },
): Promise<{ released: number } | null> {
  const first = await tx.budgetCommitment.findUnique({ where: { id: commitmentId } })
  if (!first) throw Object.assign(new Error('Budget commitment not found.'), { status: 404 })
  await lockBudgetRow(tx, first.budgetId)
  const commitment = await tx.budgetCommitment.findUnique({ where: { id: commitmentId } })
  if (!commitment) throw Object.assign(new Error('Budget commitment not found.'), { status: 404 })
  if (!(ACTIVE as readonly string[]).includes(commitment.status)) return null

  const left = remainingOf(commitment)
  const released = add(commitment.releasedAmount, left)
  const claim = await tx.budgetCommitment.updateMany({
    where: { id: commitmentId, status: commitment.status, consumedAmount: commitment.consumedAmount, releasedAmount: commitment.releasedAmount },
    data: {
      releasedAmount: released,
      // Used in part: it is CONSUMED (nothing left). Never used: RELEASED.
      status: gt(commitment.consumedAmount, ZERO) ? 'CONSUMED' : 'RELEASED',
      releaseReason: reason, releasedByUid: actor.uid, releasedAt: new Date(),
    },
  })
  if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'The budget commitment was changed by someone else. Refresh and try again.')
  await auditService.recordFinancial(tx, {
    action: 'finance.budgetCommitment.release', entityType: 'BudgetCommitment', entityId: commitmentId,
    actorUid: actor.uid, actorRole: actor.role, reason,
    before: { status: commitment.status, remaining: toNumber(left) },
    after: { status: gt(commitment.consumedAmount, ZERO) ? 'CONSUMED' : 'RELEASED', budgetId: commitment.budgetId, released: toNumber(left) },
  })
  return { released: toNumber(left) }
}

/** Releases a RESERVED/COMMITTED commitment without spending it (the endpoint-level wrapper). */
export async function releaseCommitment(commitmentId: string, actorUid: string, actorRole: UserRole, reason = 'Released by finance') {
  const result = await prisma.$transaction(async (tx) => {
    const outcome = await releaseCommitmentTx(tx, commitmentId, reason, { uid: actorUid, role: actorRole })
    if (!outcome) throw Object.assign(new Error('Only an active commitment can be released.'), { status: 409 })
    return outcome
  })
  await auditService.logAfterCommit({
    action: 'finance.budgetCommitment.release', entityType: 'BudgetCommitment', entityId: commitmentId,
    actorUid, actorRole, metadata: { context: { released: result.released, reason } },
  })
  return prisma.budgetCommitment.findUniqueOrThrow({ where: { id: commitmentId } })
}
