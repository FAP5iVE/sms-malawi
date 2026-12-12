/**
 * apps/web/src/server/services/payrollCalculation.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-01 (A1-F12/F13; X-36, X-40, X-41; C-09; CHK-11).
 * [PURPOSE]: One payslip's figures, worked out exactly. A pure function: it reads nothing and writes nothing, so the
 *   rules can be tested without a database.
 *
 *   - All arithmetic is in Decimal (src/lib/money.ts). PAYE, employee pension and employer pension are rounded
 *     half-up to 2 places PER PAYSLIP; run totals are then sums of the rounded payslip values (X-40).
 *   - The loan deduction is min(the planned monthly deduction, what is still owed on the loan, the pay left after
 *     tax, pension and the other deductions). It is never negative (X-36). It is only PLANNED here: the loan is
 *     reduced when the run is locked (X-35, P5-07).
 *   - net = gross − PAYE − pension − loan − other − fine, and it is never below zero (CHK-11). If tax and pension
 *     alone take more than the gross, the payslip cannot be made and the caller must stop the run.
 *   - Employer cost is the employer pension percentage only (OQ-06). `employerOther` is kept at zero.
 *   - `leaveDeduction` is the pay withheld for unpaid and half-paid leave. `gross` is already net of it (C-09).
 */
import { add, gt, lte, max, min, mul, percentOf, round2, sub, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import type { Decimal } from '@prisma/client/runtime/library'
import type { PayeBracket } from '@shared/types/settings'

export interface PayslipInput {
  /** Base salary plus the allowances that count this month, before any leave deduction. */
  fullGross: MoneyLike
  /** Pay withheld for leave this month. */
  leaveDeduction: MoneyLike
  payeBrackets: readonly PayeBracket[]
  /** Employee pension, as a percentage of gross. */
  pensionPercent: number
  /** Employer pension, as a percentage of gross (setting `finance_employer_pension_percent`). */
  employerPensionPercent: number
  /** The monthly deduction set on the staff member's salary structure. */
  plannedLoanDeduction: MoneyLike
  /** What is still owed on the staff member's active loan; null when there is none. */
  loanOutstanding: MoneyLike | null
  /** Deductions of other kinds (none exist yet) and the optional fine deduction (P5-08, off). */
  otherDeduction?: MoneyLike
  fineDeduction?: MoneyLike
}

export interface PayslipFigures {
  gross: Decimal
  paye: Decimal
  pension: Decimal
  employerPension: Decimal
  employerOther: Decimal
  loanDeduction: Decimal
  otherDeduction: Decimal
  fineDeduction: Decimal
  leaveDeduction: Decimal
  roundingAdjustment: Decimal
  net: Decimal
  /** True when the planned loan deduction was cut because of the loan balance or the pay left. */
  loanDeductionCapped: boolean
}

export class PayslipCalculationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PayslipCalculationError'
  }
}

/** Marginal PAYE on a monthly gross. Brackets are annual, so the gross is annualised, taxed bracket by bracket, and divided by 12. */
export function calculateMonthlyPaye(grossMonthly: MoneyLike, brackets: readonly PayeBracket[]): Decimal {
  const annual = mul(grossMonthly, 12)
  const sorted = [...brackets].sort((a, b) => a.minAnnualMwk - b.minAnnualMwk)
  let annualTax = ZERO
  for (const bracket of sorted) {
    if (lte(annual, bracket.minAnnualMwk)) continue
    const upper = bracket.maxAnnualMwk ?? toNumber(annual)
    const taxable = sub(min(annual, upper), bracket.minAnnualMwk)
    if (gt(taxable, ZERO)) annualTax = add(annualTax, mul(taxable, bracket.ratePercent).div(100))
  }
  return round2(annualTax.div(12))
}

export function calculatePayslip(input: PayslipInput): PayslipFigures {
  const leaveDeduction = round2(input.leaveDeduction)
  const gross = round2(sub(round2(input.fullGross), leaveDeduction))
  const paye = calculateMonthlyPaye(gross, input.payeBrackets)
  const pension = percentOf(gross, input.pensionPercent)
  const employerPension = percentOf(gross, input.employerPensionPercent)
  const otherDeduction = round2(input.otherDeduction ?? 0)
  const fineDeduction = round2(input.fineDeduction ?? 0)

  const available = sub(sub(sub(sub(gross, paye), pension), otherDeduction), fineDeduction)
  if (available.isNegative()) {
    throw new PayslipCalculationError(
      'Tax, pension and other deductions are more than the gross pay, so the net pay would be negative.',
    )
  }

  const planned = max(round2(input.plannedLoanDeduction), ZERO)
  const owed = input.loanOutstanding === null ? ZERO : max(round2(input.loanOutstanding), ZERO)
  const loanDeduction = min(min(planned, owed), available)
  const loanDeductionCapped = gt(planned, ZERO) && gt(planned, loanDeduction)

  const net = sub(available, loanDeduction)
  return {
    gross, paye, pension, employerPension, employerOther: ZERO, loanDeduction, otherDeduction, fineDeduction,
    leaveDeduction, roundingAdjustment: ZERO, net, loanDeductionCapped,
  }
}

export interface RunTotals {
  gross: Decimal
  net: Decimal
  paye: Decimal
  pensionEmployee: Decimal
  pensionEmployer: Decimal
  loanDeduction: Decimal
  otherDeductions: Decimal
  leaveDeduction: Decimal
  employerOther: Decimal
  fineDeduction: Decimal
}

/** Run totals are the sums of the rounded payslip values, never a recomputation (X-40). */
export function sumPayslips(figures: readonly PayslipFigures[]): RunTotals {
  const total = (pick: (f: PayslipFigures) => Decimal): Decimal => figures.reduce((acc, f) => add(acc, pick(f)), ZERO)
  return {
    gross: total((f) => f.gross),
    net: total((f) => f.net),
    paye: total((f) => f.paye),
    pensionEmployee: total((f) => f.pension),
    pensionEmployer: total((f) => f.employerPension),
    loanDeduction: total((f) => f.loanDeduction),
    otherDeductions: total((f) => f.otherDeduction),
    leaveDeduction: total((f) => f.leaveDeduction),
    employerOther: total((f) => f.employerOther),
    fineDeduction: total((f) => f.fineDeduction),
  }
}
