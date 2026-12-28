/**
 * apps/web/src/server/services/repairReplay.ts
 *
 * [CHANGE TYPE]: NEW FILE (the arithmetic of the historical repair, kept free of the database so it can be tested line by line)
 * [PLAN]: Finance Hardening Plan P9-02 (Part 6 §5.3: RA-1 and RA-6).
 * [PURPOSE]: Replays what already happened, in order, and says either exactly what a record should hold or why it cannot be
 *   worked out. It never guesses: anything that does not tie out to the cent is returned as a reason for manual review.
 */
import 'server-only'
import { add, eq, gt, lt, max, min, sub, sum, ZERO, type MoneyLike } from '@/lib/money'
import { splitRepayment } from '@/server/services/staffLoanMath'

// ─── RA-1: applied and excess amounts of old payment allocations ───────────────────────────────────────────────────

export interface ReplayLine { id: string; amount: MoneyLike; paidAmount: MoneyLike }

export interface ReplayAllocation { id: string; lineItemId: string; amount: MoneyLike; appliedAmount: MoneyLike | null; createdAt: Date }

export interface ReplayPayment {
  id: string
  paidAt: Date
  amount: MoneyLike
  creditAmount: MoneyLike
  reversed: boolean
  /** Sum of the student credits this payment made, as they were first made. */
  creditsMade: MoneyLike
  allocations: ReplayAllocation[]
}

/** Student credit used against one fee. It reduced the fee's balance like a payment did. */
export interface ReplayCreditUse { at: Date; lineItemId: string; amount: MoneyLike }

export interface ReplayedPayment {
  id: string
  allocations: Array<{ id: string; applied: string; excess: string }>
  creditAmount: string
}

export type ReplayResult =
  | { ok: true; payments: ReplayedPayment[] }
  | { ok: false; reason: string }

/**
 * One invoice. An allocation that already records what it applied is taken as it is; one that does not applied what the
 * old code applied: the amount asked, up to what the fee still owed at that moment. Reversed payments are left alone.
 * The whole invoice fails unless every fee ends at its stored paid amount and every filled payment's excess is exactly the
 * student credit it made.
 */
export function replayInvoice(input: {
  lines: ReplayLine[]
  payments: ReplayPayment[]
  creditUses: ReplayCreditUse[]
}): ReplayResult {
  const paid = new Map(input.lines.map((l) => [l.id, ZERO as ReturnType<typeof add>]))
  const lineById = new Map(input.lines.map((l) => [l.id, l]))

  // Payments before credit uses at the same instant: a credit can only be used after the payment that made it.
  const events = [
    ...input.payments.filter((p) => !p.reversed).map((p) => ({ at: p.paidAt.getTime(), order: 0, id: p.id, payment: p, use: null as ReplayCreditUse | null })),
    ...input.creditUses.map((u, i) => ({ at: u.at.getTime(), order: 1, id: String(i).padStart(6, '0'), payment: null as ReplayPayment | null, use: u })),
  ].sort((a, b) => a.at - b.at || a.order - b.order || a.id.localeCompare(b.id))

  const filled: ReplayedPayment[] = []
  for (const event of events) {
    if (event.use) {
      const before = paid.get(event.use.lineItemId)
      if (before === undefined) return { ok: false, reason: 'A student credit was used on a fee that is not on this invoice.' }
      paid.set(event.use.lineItemId, add(before, event.use.amount))
      continue
    }
    const payment = event.payment!
    const needsFill = payment.allocations.some((a) => a.appliedAmount === null)
    let applied = ZERO as ReturnType<typeof add>
    const rows: ReplayedPayment['allocations'] = []
    const ordered = [...payment.allocations].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
    for (const allocation of ordered) {
      const line = lineById.get(allocation.lineItemId)
      if (!line) return { ok: false, reason: `Payment ${payment.id} was put on a fee that is not on this invoice.` }
      const before = paid.get(line.id)!
      const share = allocation.appliedAmount !== null
        ? add(allocation.appliedAmount, ZERO)
        : min(allocation.amount, max(sub(line.amount, before), ZERO))
      paid.set(line.id, add(before, share))
      applied = add(applied, share)
      if (allocation.appliedAmount === null) {
        rows.push({ id: allocation.id, applied: share.toFixed(2), excess: max(sub(allocation.amount, share), ZERO).toFixed(2) })
      }
    }
    if (!needsFill) continue

    const credit = sub(payment.amount, applied)
    if (lt(credit, ZERO)) return { ok: false, reason: `Payment ${payment.id}: more was applied to fees than was paid.` }
    if (!eq(credit, payment.creditsMade)) {
      return {
        ok: false,
        reason: `Payment ${payment.id}: MWK ${credit.toFixed(2)} of it did not reach a fee, but the student credit it made is MWK ${add(payment.creditsMade, ZERO).toFixed(2)}.`,
      }
    }
    filled.push({ id: payment.id, allocations: rows, creditAmount: credit.toFixed(2) })
  }

  for (const line of input.lines) {
    const replayed = paid.get(line.id)!
    if (!eq(replayed, line.paidAmount)) {
      return {
        ok: false,
        reason: `The replay puts MWK ${replayed.toFixed(2)} on one fee, but the fee records MWK ${add(line.paidAmount, ZERO).toFixed(2)} paid.`,
      }
    }
  }
  return { ok: true, payments: filled }
}

// ─── RA-6: loan repayments rebuilt from payslips ──────────────────────────────────────────────────────────────────

export interface ReplayLoan { amount: MoneyLike; interestAmount: MoneyLike; totalRepaid: MoneyLike }

export interface ReplayPayslip { payslipId: string; payrollRunId: string; deduction: MoneyLike; repaidAt: Date }

export interface ReplayLoanRow { id: string; amount: MoneyLike; carried: boolean }

export interface RebuiltRepayment {
  payslipId: string
  payrollRunId: string
  amount: string
  principal: string
  interest: string
  repaidAt: string
  balanceAfter: string
}

export type LoanReplayResult =
  | { ok: true; rows: RebuiltRepayment[]; replaces: string | null }
  | { ok: false; reason: string }

/**
 * One loan. The deductions of its unlinked payslips must add up exactly to what was repaid before repayments were recorded:
 * the carried-over row the P5 migration wrote, or, without one, the repaid total less the rows already there.
 */
export function replayLoan(input: {
  loan: ReplayLoan
  payslips: ReplayPayslip[]
  liveRows: ReplayLoanRow[]
  /** Loans of the same staff member that have been repaid at all. More than one: deductions cannot be told apart. */
  repaidLoansOfStaff: number
}): LoanReplayResult {
  const { loan, liveRows } = input
  if (input.repaidLoansOfStaff > 1) return { ok: false, reason: 'The staff member has repaid more than one loan, so a deduction cannot be placed.' }
  const carried = liveRows.filter((r) => r.carried)
  if (carried.length > 1) return { ok: false, reason: 'The loan has more than one carried-over repayment row.' }
  const slips = [...input.payslips].filter((s) => gt(s.deduction, ZERO))
    .sort((a, b) => a.repaidAt.getTime() - b.repaidAt.getTime() || a.payslipId.localeCompare(b.payslipId))
  if (slips.length === 0) return { ok: false, reason: 'No payslip deduction is left to rebuild from.' }

  const others = sum(liveRows.filter((r) => !r.carried).map((r) => r.amount))
  const target = carried[0] ? add(carried[0].amount, ZERO) : sub(loan.totalRepaid, others)
  const deducted = sum(slips.map((s) => s.deduction))
  if (!eq(deducted, target)) {
    return { ok: false, reason: `The payslips deducted MWK ${deducted.toFixed(2)}, but MWK ${target.toFixed(2)} is recorded as repaid before repayments were kept.` }
  }
  const owedAtStart = add(loan.amount, loan.interestAmount)
  if (gt(deducted, owedAtStart)) return { ok: false, reason: 'More was deducted than the loan ever owed.' }

  let principalLeft = add(loan.amount, ZERO)
  let interestLeft = add(loan.interestAmount, ZERO)
  const rows: RebuiltRepayment[] = slips.map((slip) => {
    const split = splitRepayment(slip.deduction, { principal: principalLeft, interest: interestLeft, total: add(principalLeft, interestLeft) })
    principalLeft = sub(principalLeft, split.principal)
    interestLeft = sub(interestLeft, split.interest)
    return {
      payslipId: slip.payslipId, payrollRunId: slip.payrollRunId, amount: add(slip.deduction, ZERO).toFixed(2),
      principal: split.principal.toFixed(2), interest: split.interest.toFixed(2),
      repaidAt: slip.repaidAt.toISOString(), balanceAfter: add(principalLeft, interestLeft).toFixed(2),
    }
  })
  return { ok: true, rows, replaces: carried[0]?.id ?? null }
}
