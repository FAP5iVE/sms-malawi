// @vitest-environment node
/**
 * accrualCutoverPlan.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P9-04 (accrual cutover; D-01a).
 *
 * How one invoice from before accrual is converted. The whole run (plan, approval, apply, reverse, the control-account
 * ties) needs a database and is in __integration__/accrualCutover.itest.ts.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { convertInvoice, invoiceProblem, type CutoverInvoice, type CutoverLine } from '../accrualCutoverPlan'

const line = (id: string, over: Partial<CutoverLine> = {}): CutoverLine => ({
  id, version: 0, kind: 'FEE', amount: '1000.00', paidAmount: '0.00', balance: '1000.00', grossAmount: null,
  discountShare: '0.00', sponsorFundedShare: '0.00', recognisedAmount: '0.00', recognitionDate: null,
  revenueMappingKey: 'REVENUE.FEE.TUITION', ...over,
})
const invoice = (over: Partial<CutoverInvoice> = {}): CutoverInvoice => ({
  id: 'inv-1', invoiceNumber: 'INV-1', version: 3, totalAmount: '1000.00', paidAmount: '0.00', balance: '1000.00',
  recognitionDate: null, lineItems: [line('l1')], ...over,
})

describe('invoiceProblem', () => {
  it('accepts an invoice whose figures agree', () => {
    expect(invoiceProblem(invoice())).toBeNull()
  })

  it.each<[string, Partial<CutoverInvoice>, RegExp]>([
    ['the balance is not total less paid', { paidAmount: '100.00' }, /do not agree/],
    ['more is paid than the total', { paidAmount: '1100.00', balance: '-100.00' }, /do not agree/],
    ['a line does not add up', { lineItems: [line('l1', { balance: '900.00' })] }, /fee line/],
    ['a line has no revenue account', { lineItems: [line('l1', { revenueMappingKey: null })] }, /RA-3/],
    ['the lines owe less than the invoice', { lineItems: [line('l1', { paidAmount: '600.00', balance: '400.00' })] }, /owe less/],
  ])('refuses when %s', (_name, over, message) => {
    expect(invoiceProblem(invoice(over))).toMatch(message)
  })
})

describe('convertInvoice', () => {
  const CUTOVER = '2027-01-04'

  it('a term that has started: everything is earned, and what was stored before is kept for a reversal', () => {
    const out = convertInvoice(invoice(), '2026-09-07', CUTOVER)
    expect(out).toMatchObject({ balance: '1000.00', deferred: '0.00' })
    expect(out.accrue).toMatchObject({ id: 'inv-1', version: 3, status: 'POSTED', recognitionDateBefore: null })
    expect(out.accrue.lines[0]).toMatchObject({
      grossAmount: '1000.00', recognisedAmount: '1000.00',
      before: { grossAmount: null, recognisedAmount: '0.00', recognitionDate: null },
    })
  })

  it('a term that has not started: what is still owed on the fees is deferred, money received stays earned', () => {
    const out = convertInvoice(invoice({
      paidAmount: '400.00', balance: '600.00', lineItems: [line('l1', { paidAmount: '400.00', balance: '600.00' })],
    }), '2027-04-12', CUTOVER)
    expect(out).toMatchObject({ balance: '600.00', deferred: '600.00' })
    expect(out.accrue.status).toBe('DEFERRED')
    expect(out.accrue.lines[0]!.recognisedAmount).toBe('400.00')
  })

  it('defers fees only: a fine on the invoice is owed but not unearned', () => {
    const out = convertInvoice(invoice({
      totalAmount: '1100.00', balance: '1100.00',
      lineItems: [line('l1'), line('l2', { kind: 'FINE', amount: '100.00', balance: '100.00' })],
    }), '2027-04-12', CUTOVER)
    expect(out).toMatchObject({ balance: '1100.00', deferred: '1000.00' })
    expect(out.accrue.lines.map((l) => l.recognisedAmount)).toEqual(['0.00', '100.00'])
  })

  it('never defers more than the invoice owes, sharing it over the fees to the cent', () => {
    // Credit came off the invoice balance but not off its lines.
    const out = convertInvoice(invoice({
      totalAmount: '1900.00', balance: '1900.00', lineItems: [line('l1'), line('l2')],
    }), '2027-04-12', CUTOVER)
    expect(out.deferred).toBe('1900.00')
    expect(out.accrue.lines.map((l) => l.recognisedAmount)).toEqual(['50.00', '50.00'])
  })

  it('a settled invoice of a term that has not started is posted, with nothing deferred', () => {
    const out = convertInvoice(invoice({
      paidAmount: '1000.00', balance: '0.00', lineItems: [line('l1', { paidAmount: '1000.00', balance: '0.00' })],
    }), '2027-04-12', CUTOVER)
    expect(out).toMatchObject({ balance: '0.00', deferred: '0.00' })
    expect(out.accrue.status).toBe('POSTED')
  })

  it('takes the gross fee from the discount when none is stored, and adds a sponsor\'s share to what is earned', () => {
    const out = convertInvoice(invoice({
      totalAmount: '600.00', balance: '600.00',
      lineItems: [line('l1', { amount: '600.00', balance: '600.00', discountShare: '50.00', sponsorFundedShare: '400.00' })],
    }), '2026-09-07', CUTOVER)
    expect(out.accrue.lines[0]).toMatchObject({ grossAmount: '650.00', recognisedAmount: '1000.00' })
  })
})
