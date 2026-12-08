/**
 * apps/web/src/server/services/staffLoanMath.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-06/P5-07 (OQ-09; PR-20 to PR-22; INV-11).
 * [PURPOSE]: How a staff loan's balance divides into principal and interest, and how a repayment is split between
 *   the two. Pure functions, so the rules are tested without a database.
 *
 *   A loan owes `amount` (principal) plus `interestAmount`. Only the principal is a receivable when the loan is paid
 *   out; interest is income when it is COLLECTED (OQ-09). A repayment is shared between what is still owed of each, in
 *   proportion, to the cent (largest remainder, `allocate`), so the last repayment clears both exactly.
 */
import { add, allocate, gt, isZero, max, sub, ZERO, type MoneyLike } from '@/lib/money'
import type { Decimal } from '@prisma/client/runtime/library'

export interface LoanOutstanding {
  principal: Decimal
  interest: Decimal
  total: Decimal
}

/** What is still owed, from the loan's terms and the live (not reversed) repayments made so far. */
export function outstandingOf(
  loan: { amount: MoneyLike; interestAmount: MoneyLike },
  repaid: { principal: MoneyLike; interest: MoneyLike },
): LoanOutstanding {
  const principal = max(sub(loan.amount, repaid.principal), ZERO)
  const interest = max(sub(loan.interestAmount, repaid.interest), ZERO)
  return { principal, interest, total: add(principal, interest) }
}

export interface RepaymentSplit {
  principal: Decimal
  interest: Decimal
}

/** Split a repayment between principal and interest in proportion to what is still owed of each. */
export function splitRepayment(amount: MoneyLike, outstanding: LoanOutstanding): RepaymentSplit {
  if (!gt(amount, ZERO)) throw new RangeError('A repayment must be more than zero.')
  if (gt(amount, outstanding.total)) throw new RangeError('A repayment cannot be more than what is still owed.')
  if (isZero(outstanding.interest)) return { principal: allocate(amount, [1])[0]!, interest: ZERO }
  if (isZero(outstanding.principal)) return { principal: ZERO, interest: allocate(amount, [1])[0]! }
  const [principal, interest] = allocate(amount, [outstanding.principal, outstanding.interest]) as [Decimal, Decimal]
  // The shares of a repayment never pass what is owed of either part (largest remainder can add one cent).
  if (gt(principal, outstanding.principal)) {
    const over = sub(principal, outstanding.principal)
    return { principal: outstanding.principal, interest: add(interest, over) }
  }
  if (gt(interest, outstanding.interest)) {
    const over = sub(interest, outstanding.interest)
    return { principal: add(principal, over), interest: outstanding.interest }
  }
  return { principal, interest }
}

/** True when a loan's cached balance is what its repayments say it is (INV-11). */
export function balanceAgrees(
  loan: { amount: MoneyLike; interestAmount: MoneyLike; balance: MoneyLike },
  repaid: { principal: MoneyLike; interest: MoneyLike },
): boolean {
  const owed = outstandingOf(loan, repaid)
  return isZero(sub(owed.total, loan.balance))
}
