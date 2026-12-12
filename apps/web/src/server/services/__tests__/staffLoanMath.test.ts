/** P5-06/P5-07: principal and interest of a staff loan repayment (OQ-09). */
import { describe, expect, it } from 'vitest'
import { balanceAgrees, outstandingOf, splitRepayment } from '../staffLoanMath'

const none = { principal: 0, interest: 0 }

describe('outstandingOf', () => {
  it('is the loan terms less the live repayments, never below zero', () => {
    const o = outstandingOf({ amount: 1000, interestAmount: 100 }, { principal: 250, interest: 25 })
    expect(o.principal.toFixed(2)).toBe('750.00')
    expect(o.interest.toFixed(2)).toBe('75.00')
    expect(o.total.toFixed(2)).toBe('825.00')
    expect(outstandingOf({ amount: 100, interestAmount: 10 }, { principal: 120, interest: 0 }).principal.toFixed(2)).toBe('0.00')
  })
})

describe('splitRepayment', () => {
  it('shares a repayment between principal and interest in proportion to what is owed', () => {
    const owed = outstandingOf({ amount: 1000, interestAmount: 100 }, none)
    const s = splitRepayment(110, owed)
    expect(s.principal.toFixed(2)).toBe('100.00')
    expect(s.interest.toFixed(2)).toBe('10.00')
  })

  it('always adds up to the repayment, to the cent', () => {
    const owed = outstandingOf({ amount: 1000, interestAmount: 123.45 }, none)
    for (const amount of [0.01, 1, 33.33, 100, 333.33, 999.99, 1123.45]) {
      const s = splitRepayment(amount, owed)
      expect(s.principal.plus(s.interest).toFixed(2)).toBe(amount.toFixed(2))
      expect(s.principal.lte(owed.principal)).toBe(true)
      expect(s.interest.lte(owed.interest)).toBe(true)
    }
  })

  it('clears both parts exactly when the whole balance is repaid', () => {
    const owed = outstandingOf({ amount: 1000, interestAmount: 123.45 }, { principal: 400.01, interest: 12.34 })
    const s = splitRepayment(owed.total, owed)
    expect(s.principal.toFixed(2)).toBe(owed.principal.toFixed(2))
    expect(s.interest.toFixed(2)).toBe(owed.interest.toFixed(2))
  })

  it('puts everything on principal when there is no interest, and everything on interest when the principal is paid', () => {
    expect(splitRepayment(50, outstandingOf({ amount: 500, interestAmount: 0 }, none)).interest.toFixed(2)).toBe('0.00')
    const s = splitRepayment(20, outstandingOf({ amount: 500, interestAmount: 30 }, { principal: 500, interest: 0 }))
    expect(s.principal.toFixed(2)).toBe('0.00')
    expect(s.interest.toFixed(2)).toBe('20.00')
  })

  it('refuses zero, and more than is owed', () => {
    const owed = outstandingOf({ amount: 100, interestAmount: 10 }, none)
    expect(() => splitRepayment(0, owed)).toThrow(RangeError)
    expect(() => splitRepayment(110.01, owed)).toThrow(RangeError)
  })
})

describe('balanceAgrees (INV-11)', () => {
  it('is true when the cached balance is what the repayments say', () => {
    expect(balanceAgrees({ amount: 1000, interestAmount: 100, balance: 825 }, { principal: 250, interest: 25 })).toBe(true)
    expect(balanceAgrees({ amount: 1000, interestAmount: 100, balance: 800 }, { principal: 250, interest: 25 })).toBe(false)
  })
})
