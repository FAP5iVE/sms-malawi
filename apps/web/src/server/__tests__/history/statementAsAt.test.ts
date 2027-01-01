// @vitest-environment node
/**
 * Historical Continuity HC-4.1: the term statement as at a chosen day (spec 03 §11).
 */
import { describe, expect, it, vi } from 'vitest'
import { endOfSchoolDay } from '@shared/utils/assignment'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/server/services/pdfBranding', () => ({}))

import { statementOn, type AsAtInvoice } from '@/server/services/history/statementAsAt'
import { buildStatementRows } from '@/server/services/studentStatementService'

const at = (ymd: string, time = '10:00') => new Date(`${ymd}T${time}:00+02:00`)
const YEAR = '2026/2027'

const line = (feeName: string, amount: number, ymd: string) => ({ feeName, amount, createdAt: at(ymd) })
const payment = (
  ymd: string, amount: number,
  over: Partial<AsAtInvoice['payments'][number]> = {},
): AsAtInvoice['payments'][number] => ({
  paidAt: at(ymd), paymentNumber: `PMT-${ymd}`, receiptNumber: `RCT-${ymd}`, method: 'CASH', amount, status: 'RECORDED',
  reversedAt: null, creditAmount: 0, studentCredits: [], ...over,
})
const invoice = (over: Partial<AsAtInvoice> = {}): AsAtInvoice => ({
  invoiceNumber: 'INV-1', academicYear: YEAR, term: 1, status: 'PARTIAL', createdAt: at('2026-09-07'), dueDate: at('2026-10-07'),
  voidedAt: null, totalAmount: 1000, balance: 600, lines: [line('Tuition', 1000, '2026-09-07')], payments: [payment('2026-09-20', 400)], creditUses: [],
  ...over,
})
const on = (invoices: AsAtInvoice[], ymd: string, term = 1) => statementOn(invoices, YEAR, term, endOfSchoolDay(ymd))

describe('a term statement as at a day', () => {
  it('leaves out money received after the day, and counts money received on it', () => {
    expect(on([invoice()], '2026-09-19')!.closing).toBe(1000)
    expect(on([invoice()], '2026-09-19')!.rows.map((r) => r.kind)).toEqual(['CHARGE'])
    expect(on([invoice()], '2026-09-20')!.closing).toBe(600)
  })

  it('counts a payment made late in the evening of the day, school time', () => {
    const i = invoice({ payments: [payment('2026-09-20', 400, { paidAt: at('2026-09-20', '23:30') })] })
    expect(on([i], '2026-09-20')!.closing).toBe(600)
  })

  it('adds a fee put on the invoice later only from the day it was added', () => {
    const i = invoice({ balance: 800, lines: [line('Tuition', 1000, '2026-09-07'), line('Transport', 200, '2026-10-01')] })
    expect(on([i], '2026-09-30')!.closing).toBe(600)
    expect(on([i], '2026-10-01')!.closing).toBe(800)
  })

  it('shows a payment reversed after the day as paid, with no reversal row', () => {
    const i = invoice({ balance: 1000, payments: [payment('2026-09-20', 400, { status: 'REVERSED', reversedAt: at('2026-11-02') })] })
    const before = on([i], '2026-10-31')!
    expect(before.closing).toBe(600)
    expect(before.rows.map((r) => r.kind)).toEqual(['CHARGE', 'PAYMENT'])
    const after = on([i], '2026-11-02')!
    expect(after.closing).toBe(1000)
    expect(after.rows.map((r) => r.kind)).toEqual(['CHARGE', 'PAYMENT', 'REVERSAL'])
  })

  it('takes credit off from the day it was used until the day that use was undone', () => {
    const i = invoice({ balance: 600, creditUses: [{ appliedAt: at('2026-10-01'), amount: 100, reversedAt: at('2026-10-15') }] })
    expect(on([i], '2026-09-30')!.closing).toBe(600)
    expect(on([i], '2026-10-14')!.closing).toBe(500)
    expect(on([i], '2026-10-15')!.closing).toBe(600)
    expect(on([i], '2026-10-15')!.rows.some((r) => r.kind === 'CREDIT_USED')).toBe(false)
  })

  it('keeps the part of an overpayment that did not reduce the invoice off the days before it', () => {
    // Recorded before the new rules: creditAmount is 0 and only the credit record says 100 went over.
    const i = invoice({
      status: 'PAID', balance: 0, payments: [payment('2026-09-20', 1100, { studentCredits: [{ originalAmount: 100 }] })],
    })
    expect(on([i], '2026-09-19')!.closing).toBe(1000)
    expect(on([i], '2026-09-20')!.closing).toBe(0)
  })

  it('does the same for an overpayment recorded with its credit amount, without counting it twice', () => {
    const i = invoice({
      status: 'PAID', balance: 0,
      payments: [payment('2026-09-20', 1100, { creditAmount: 100, studentCredits: [{ originalAmount: 100 }] })],
    })
    expect(on([i], '2026-09-19')!.closing).toBe(1000)
    expect(on([i], '2026-09-20')!.closing).toBe(0)
  })

  it('carries a discount given when the invoice was raised on every day, in the other adjustments row', () => {
    const i = invoice({ balance: 500 }) // 1,000 of fees, 400 paid, 100 taken off when it was raised
    const before = on([i], '2026-09-10')!
    expect(before.closing).toBe(900)
    expect(before.rows.at(-1)).toMatchObject({ kind: 'OTHER', credit: 100 })
  })

  it('shows the full total on old invoices that have no fee lines', () => {
    const i = invoice({ lines: [], balance: 600 })
    expect(on([i], '2026-09-10')!.closing).toBe(1000)
    expect(on([i], '2026-09-20')!.closing).toBe(600)
  })

  it('has nothing to show before the invoice was raised', () => {
    expect(on([invoice()], '2026-09-06')).toBeNull()
  })

  it('shows a cancelled invoice as owing until the day it was cancelled', () => {
    const i = invoice({ status: 'VOID', balance: 0, voidedAt: at('2026-10-10'), payments: [] })
    expect(on([i], '2026-10-09')!.closing).toBe(1000)
    expect(on([i], '2026-10-09')!.rows.map((r) => r.kind)).toEqual(['CHARGE'])
    const after = on([i], '2026-10-10')!
    expect(after.closing).toBe(0)
    expect(after.rows.at(-1)).toMatchObject({ kind: 'OTHER', description: 'Invoice cancelled' })
  })

  it('keeps the discount on a cancelled invoice for the days before it was cancelled', () => {
    const i = invoice({ status: 'VOID', totalAmount: 900, balance: 0, voidedAt: at('2026-10-10'), payments: [] })
    expect(on([i], '2026-10-09')!.closing).toBe(900)
  })

  it('picks the invoice that was in force on the day when the term was billed again', () => {
    const old = invoice({ invoiceNumber: 'INV-1', status: 'VOID', balance: 0, voidedAt: at('2026-10-10'), payments: [] })
    const fresh = invoice({
      invoiceNumber: 'INV-2', createdAt: at('2026-10-12'), balance: 900, lines: [line('Tuition', 900, '2026-10-12')], payments: [],
    })
    expect(on([old, fresh], '2026-10-09')!.invoiceNumber).toBe('INV-1')
    expect(on([old, fresh], '2026-10-11')!.invoiceNumber).toBe('INV-1')
    expect(on([old, fresh], '2026-10-11')!.closing).toBe(0)
    expect(on([old, fresh], '2026-10-12')!).toMatchObject({ invoiceNumber: 'INV-2', closing: 900 })
  })

  it('brings forward what earlier terms owed on that day, not what they owe now', () => {
    const first = invoice({ balance: 0, status: 'PAID', payments: [payment('2026-09-20', 400), payment('2027-01-20', 600)] })
    const second = invoice({
      invoiceNumber: 'INV-2', term: 2, createdAt: at('2027-01-11'), balance: 800, lines: [line('Tuition', 800, '2027-01-11')], payments: [],
    })
    expect(on([first, second], '2027-01-15', 2)!).toMatchObject({ broughtForward: 600, closing: 1400 })
    expect(on([first, second], '2027-01-20', 2)!).toMatchObject({ broughtForward: 0, closing: 800 })
  })

  it('matches the statement as it is now when the day is today', () => {
    const i = invoice({
      balance: 450, lines: [line('Tuition', 1000, '2026-09-07'), line('Transport', 200, '2026-10-01')],
      payments: [
        payment('2026-09-20', 400),
        payment('2026-09-25', 300, { status: 'REVERSED', reversedAt: at('2026-09-26') }),
        payment('2026-10-05', 300),
      ],
      creditUses: [{ appliedAt: at('2026-10-06'), amount: 50, reversedAt: null }],
    })
    const now = buildStatementRows({ broughtForward: 0, invoice: i, payments: i.payments, creditUses: i.creditUses })
    expect(on([i], '2026-12-31')!.rows).toEqual(now.rows)
    expect(on([i], '2026-12-31')!.closing).toBe(450)
  })
})
