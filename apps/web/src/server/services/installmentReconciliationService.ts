/**
 * apps/web/src/server/services/installmentReconciliationService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-09 (A1-§10C, A1-GL-06, INV-23; Part 3 §8.7, Part 4 §2.7).
 * [PURPOSE]: Reconcile instalments to the money that pays them. Only used on the finance.v2.receivables paths.
 *   - allocateToInstallments: after a payment (or credit application) has been spread over the invoice's fees, the amount
 *     that went to the fees is spread over the invoice's unpaid instalments, earliest due date first. An instalment is PAID
 *     when it is fully covered (paidAt set), PARTIAL when part covered. One InstallmentAllocation row per instalment touched.
 *   - reverseInstallmentAllocations: a payment reversal takes its allocations back; the instalment goes back to PENDING,
 *     OVERDUE (if its day has passed) or PARTIAL. Allocation rows are marked reversed, never deleted.
 *   - splitPlan: the amounts of a new plan; they add up to the plan total to the cent (INV-23).
 *   No ledger posting: a plan divides a receivable that is already on the books (A1-GL-05).
 *   The caller holds the invoice row lock, so two payments on one invoice never allocate at the same time; each change to an
 *   instalment is still a conditional update on the paid amount it read, so a stale read fails instead of overwriting.
 */

import 'server-only'
import { add, eq, gt, gte, lt, min, round2, sub, sum, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import { FinancialError, type FinancialTx } from '@/server/lib/financialUnitOfWork'

type InstallmentStatusValue = 'PENDING' | 'PAID' | 'OVERDUE' | 'PARTIAL'

export interface InstallmentState { id: string; dueDate: Date; amount: MoneyLike; paidAmount: MoneyLike; status: string }
export interface InstallmentStep { installmentId: string; amount: ReturnType<typeof round2>; paidAfter: ReturnType<typeof round2>; status: InstallmentStatusValue }

const byDueDate = (a: InstallmentState, b: InstallmentState) => a.dueDate.getTime() - b.dueDate.getTime() || a.id.localeCompare(b.id)

/** How much of `applied` each unpaid instalment takes, earliest first. Money beyond the instalments is not allocated. */
export function planInstallmentAllocation(installments: readonly InstallmentState[], applied: MoneyLike): InstallmentStep[] {
  let left = round2(applied)
  const steps: InstallmentStep[] = []
  for (const i of [...installments].sort(byDueDate)) {
    if (!gt(left, ZERO)) break
    const owed = sub(i.amount, i.paidAmount)
    if (!gt(owed, ZERO)) continue
    const take = min(left, owed)
    const paidAfter = add(i.paidAmount, take)
    steps.push({ installmentId: i.id, amount: take, paidAfter, status: gte(paidAfter, i.amount) ? 'PAID' : 'PARTIAL' })
    left = sub(left, take)
  }
  return steps
}

/** The status an instalment returns to when money is taken off it. */
export function statusAfterReversal(i: { dueDate: Date; amount: MoneyLike; paidAfter: MoneyLike }, now: Date): InstallmentStatusValue {
  if (!gt(i.paidAfter, ZERO)) return i.dueDate.getTime() < now.getTime() ? 'OVERDUE' : 'PENDING'
  return gte(i.paidAfter, i.amount) ? 'PAID' : 'PARTIAL'
}

/** `count` instalments that add up to `total` exactly: equal amounts to the cent, the last absorbs the remainder. */
export function splitPlan(total: MoneyLike, count: number): Array<ReturnType<typeof round2>> {
  if (!Number.isInteger(count) || count < 1) throw new FinancialError('VALIDATION_ERROR', 422, 'A plan needs at least one instalment.')
  const t = round2(total)
  if (!gt(t, ZERO)) throw new FinancialError('VALIDATION_ERROR', 422, 'There is nothing left to pay on this invoice, so there is nothing to split.')
  const base = t.div(count).toDecimalPlaces(2, 1) // 1 = ROUND_DOWN
  if (!gt(base, ZERO)) throw new FinancialError('VALIDATION_ERROR', 422, 'The invoice balance is too small to split into that many instalments.')
  const parts = Array.from({ length: count - 1 }, () => base)
  parts.push(sub(t, sum(parts)))
  return parts
}

export type AllocationSource = { paymentId: string } | { creditApplicationId: string }

const sourceWhere = (s: AllocationSource) => ('paymentId' in s ? { paymentId: s.paymentId } : { creditApplicationId: s.creditApplicationId })

export async function allocateToInstallments(
  tx: FinancialTx,
  invoiceId: string,
  applied: MoneyLike,
  source: AllocationSource,
  now: Date,
): Promise<InstallmentStep[]> {
  if (!gt(round2(applied), ZERO)) return []
  const plan = await tx.installmentPlan.findUnique({ where: { invoiceId }, include: { installments: true } })
  if (!plan) return []
  const steps = planInstallmentAllocation(plan.installments, applied)
  for (const step of steps) {
    const before = plan.installments.find((i) => i.id === step.installmentId)
    if (!before) continue
    const claimed = await tx.installment.updateMany({
      where: { id: step.installmentId, paidAmount: round2(before.paidAmount).toFixed(2) },
      data: {
        paidAmount: step.paidAfter.toFixed(2),
        status: step.status,
        ...(step.status === 'PAID' ? { paidAt: now } : {}),
      },
    })
    if (claimed.count !== 1) {
      throw new FinancialError('STATE_CONFLICT', 409, 'An instalment changed while this was being recorded. Nothing was saved; please try again.')
    }
    await tx.installmentAllocation.create({
      data: { installmentId: step.installmentId, ...sourceWhere(source), amount: step.amount.toFixed(2), allocatedAt: now },
    })
  }
  return steps
}

/** Takes back what a payment (or credit application) allocated to instalments. Returns the amount taken back. */
export async function reverseInstallmentAllocations(tx: FinancialTx, source: AllocationSource, now: Date): Promise<ReturnType<typeof round2>> {
  const rows = await tx.installmentAllocation.findMany({
    where: { ...sourceWhere(source), reversedAt: null }, orderBy: { allocatedAt: 'asc' },
  })
  let total = ZERO
  for (const row of rows) {
    const claim = await tx.installmentAllocation.updateMany({ where: { id: row.id, reversedAt: null }, data: { reversedAt: now } })
    if (claim.count !== 1) continue // already taken back by another request
    const inst = await tx.installment.findUnique({ where: { id: row.installmentId } })
    if (!inst) continue
    const paidAfter = round2(sub(inst.paidAmount, row.amount))
    const safe = lt(paidAfter, ZERO) ? ZERO : paidAfter
    const status = statusAfterReversal({ dueDate: inst.dueDate, amount: inst.amount, paidAfter: safe }, now)
    const moved = await tx.installment.updateMany({
      where: { id: inst.id, paidAmount: round2(inst.paidAmount).toFixed(2) },
      data: { paidAmount: safe.toFixed(2), status, paidAt: status === 'PAID' ? inst.paidAt : null },
    })
    if (moved.count !== 1) {
      throw new FinancialError('STATE_CONFLICT', 409, 'An instalment changed while the payment was being reversed. Nothing was saved; please try again.')
    }
    total = add(total, row.amount)
  }
  return round2(total)
}

/** For the screens and checks: does the plan still add up (INV-23)? */
export function planAddsUp(totalAmount: MoneyLike, installments: ReadonlyArray<{ amount: MoneyLike; paidAmount: MoneyLike }>): boolean {
  return eq(round2(totalAmount), sum(installments.map((i) => i.amount))) && installments.every((i) => !gt(i.paidAmount, i.amount))
}

export const installmentRemaining = (i: { amount: MoneyLike; paidAmount: MoneyLike }): number => toNumber(sub(i.amount, i.paidAmount))
