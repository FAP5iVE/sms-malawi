/**
 * P5-01: the payslip calculation. Checks the net-pay equation, rounding per payslip, totals as sums of payslips,
 * the loan deduction cap and the negative-net refusal. T-10.
 */
import { describe, expect, it } from 'vitest'
import { calculateMonthlyPaye, calculatePayslip, PayslipCalculationError, sumPayslips } from '../payrollCalculation'
import { add, sub } from '@/lib/money'

// Annual brackets: 0–1,200,000 free; 1,200,000–3,600,000 at 25 %; above that 30 %.
const BRACKETS = [
  { minAnnualMwk: 0, maxAnnualMwk: 1_200_000, ratePercent: 0 },
  { minAnnualMwk: 1_200_000, maxAnnualMwk: 3_600_000, ratePercent: 25 },
  { minAnnualMwk: 3_600_000, maxAnnualMwk: null, ratePercent: 30 },
] as never

const base = {
  leaveDeduction: 0, payeBrackets: BRACKETS, pensionPercent: 5, employerPensionPercent: 10,
  plannedLoanDeduction: 0, loanOutstanding: null,
}

describe('calculateMonthlyPaye', () => {
  it('taxes bracket by bracket and rounds to 2 places', () => {
    expect(calculateMonthlyPaye(100_000, BRACKETS).toFixed(2)).toBe('0.00')          // annual 1,200,000
    expect(calculateMonthlyPaye(200_000, BRACKETS).toFixed(2)).toBe('25000.00')      // (2,400,000 − 1,200,000) × 25 % / 12
    // 333,333.33 × 12 = 3,999,999.96: 2,400,000 at 25 % = 600,000, plus 399,999.96 at 30 % = 119,999.988;
    // 719,999.988 / 12 = 59,999.999 → 60000.00 (rounded half up on the payslip)
    expect(calculateMonthlyPaye(333_333.33, BRACKETS).toFixed(2)).toBe('60000.00')
  })
})

describe('calculatePayslip', () => {
  it('satisfies net = gross − PAYE − pension − loan − other − fine', () => {
    const f = calculatePayslip({ ...base, fullGross: 250_000.55, plannedLoanDeduction: 20_000, loanOutstanding: 90_000 })
    const rebuilt = sub(sub(sub(sub(sub(f.gross, f.paye), f.pension), f.loanDeduction), f.otherDeduction), f.fineDeduction)
    expect(f.net.toFixed(2)).toBe(rebuilt.toFixed(2))
    expect(f.net.isNegative()).toBe(false)
  })

  it('rounds each component to 2 places, half up, on the payslip', () => {
    const f = calculatePayslip({ ...base, fullGross: 123_456.78, pensionPercent: 5, employerPensionPercent: 10 })
    expect(f.pension.toFixed(2)).toBe('6172.84')          // 6172.839 → 6172.84
    expect(f.employerPension.toFixed(2)).toBe('12345.68') // 12345.678 → 12345.68
    expect(f.paye.decimalPlaces()).toBeLessThanOrEqual(2)
  })

  it('takes the leave deduction off the gross before PAYE and pension (C-09)', () => {
    const f = calculatePayslip({ ...base, fullGross: 100_000, leaveDeduction: 10_000 })
    expect(f.gross.toFixed(2)).toBe('90000.00')
    expect(f.pension.toFixed(2)).toBe('4500.00')
    expect(f.leaveDeduction.toFixed(2)).toBe('10000.00')
  })

  it('caps the loan deduction at what is still owed', () => {
    const f = calculatePayslip({ ...base, fullGross: 100_000, plannedLoanDeduction: 20_000, loanOutstanding: 7_500.5 })
    expect(f.loanDeduction.toFixed(2)).toBe('7500.50')
    expect(f.loanDeductionCapped).toBe(true)
  })

  it('caps the loan deduction at the pay left, so net pay is never negative', () => {
    const f = calculatePayslip({ ...base, fullGross: 10_000, plannedLoanDeduction: 50_000, loanOutstanding: 500_000 })
    expect(f.loanDeduction.toFixed(2)).toBe('9500.00')    // 10,000 − 5 % pension
    expect(f.net.toFixed(2)).toBe('0.00')
  })

  it('deducts nothing when the staff member has no active loan', () => {
    const f = calculatePayslip({ ...base, fullGross: 100_000, plannedLoanDeduction: 20_000, loanOutstanding: null })
    expect(f.loanDeduction.toFixed(2)).toBe('0.00')
    expect(f.loanDeductionCapped).toBe(true)
  })

  it('refuses a payslip whose tax and pension are more than the gross', () => {
    const steep = [{ minAnnualMwk: 0, maxAnnualMwk: null, ratePercent: 100 }] as never
    expect(() => calculatePayslip({ ...base, fullGross: 1_000, payeBrackets: steep, pensionPercent: 5 }))
      .toThrow(PayslipCalculationError)
  })

  it('keeps employer other costs at zero (OQ-06) and makes an all-zero payslip for a zero salary', () => {
    const f = calculatePayslip({ ...base, fullGross: 0 })
    expect(f.employerOther.toFixed(2)).toBe('0.00')
    expect(f.net.toFixed(2)).toBe('0.00')
  })
})

describe('sumPayslips', () => {
  it('totals the rounded payslip values, so totals equal the sum of the payslips', () => {
    const rows = [123_456.78, 99_999.99, 76_543.21].map((fullGross) =>
      calculatePayslip({ ...base, fullGross, plannedLoanDeduction: 1_000, loanOutstanding: 50_000 }))
    const t = sumPayslips(rows)
    const grossSum = rows.reduce((acc, r) => add(acc, r.gross), add(0, 0))
    expect(t.gross.toFixed(2)).toBe(grossSum.toFixed(2))
    // The run's own equation holds: gross − PAYE − pension − loan − other − fine = net.
    const rebuilt = sub(sub(sub(sub(sub(t.gross, t.paye), t.pensionEmployee), t.loanDeduction), t.otherDeductions), t.fineDeduction)
    expect(t.net.toFixed(2)).toBe(rebuilt.toFixed(2))
  })
})
