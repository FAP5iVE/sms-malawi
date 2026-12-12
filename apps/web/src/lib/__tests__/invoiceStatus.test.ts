/**
 * [PLAN]: Finance Hardening Plan P3-05 (X-21). Locks in the rule of lib/invoiceStatus.ts and the fix that keeps the
 * Prisma runtime out of the client bundle: derivedInvoiceStatus must agree with money.ts for every finite amount, and a
 * value that is not a number must never turn an invoice overdue (it used to throw inside money.ts).
 */
import { describe, expect, it } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'
import { gt, ZERO } from '@/lib/money'
import { derivedInvoiceStatus } from '@/lib/invoiceStatus'

const NOW = new Date('2027-02-10T12:00:00Z')
const PAST = '2027-01-01T00:00:00Z'
const FUTURE = '2027-03-01T00:00:00Z'

const amounts = ['0', '0.00', '0.01', '0.1', '1', '12.50', '999999999.99', '-0.01', '-5']

describe('derivedInvoiceStatus', () => {
  it.each(['UNPAID', 'PARTIAL'])('%s past its due date is OVERDUE exactly when money.gt says a balance is left', (status) => {
    for (const a of amounts) {
      for (const balance of [a, Number(a), new Decimal(a)]) {
        const expected = gt(balance, ZERO) ? 'OVERDUE' : status
        expect(derivedInvoiceStatus({ status, balance, dueDate: PAST }, NOW)).toBe(expected)
      }
    }
  })

  it('is not overdue before the due date, without a due date, or when the status is not UNPAID or PARTIAL', () => {
    expect(derivedInvoiceStatus({ status: 'UNPAID', balance: '100', dueDate: FUTURE }, NOW)).toBe('UNPAID')
    expect(derivedInvoiceStatus({ status: 'PARTIAL', balance: '100', dueDate: null }, NOW)).toBe('PARTIAL')
    expect(derivedInvoiceStatus({ status: 'PARTIAL', balance: '100', dueDate: undefined }, NOW)).toBe('PARTIAL')
    for (const status of ['PAID', 'VOID', 'OVERDUE', 'DRAFT']) {
      expect(derivedInvoiceStatus({ status, balance: '100', dueDate: PAST }, NOW)).toBe(status)
    }
  })

  it('never turns an invoice overdue because of a balance that is not a number, and never throws', () => {
    for (const balance of ['', 'abc', 'NaN', 'Infinity', NaN, Infinity]) {
      expect(derivedInvoiceStatus({ status: 'UNPAID', balance, dueDate: PAST }, NOW)).toBe('UNPAID')
    }
  })
})
