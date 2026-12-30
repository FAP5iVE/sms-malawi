/**
 * [P9-02] The replay behind RA-1 and RA-6: it reproduces what the old code did, and refuses anything that does not tie out.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { replayInvoice, replayLoan, type ReplayPayment } from '../repairReplay'

const day = (n: number) => new Date(Date.UTC(2026, 0, n))

const payment = (id: string, paidAt: Date, amount: number, allocations: Array<[string, number]>, extra: Partial<ReplayPayment> = {}): ReplayPayment => ({
  id, paidAt, amount, creditAmount: 0, reversed: false, creditsMade: 0,
  allocations: allocations.map(([lineItemId, a], i) => ({ id: `${id}-a${i}`, lineItemId, amount: a, appliedAmount: null, createdAt: paidAt })),
  ...extra,
})

describe('replayInvoice (RA-1)', () => {
  it('fills applied and excess in date order, the excess being the student credit made', () => {
    const result = replayInvoice({
      lines: [{ id: 'tuition', amount: 1000, paidAmount: 1000 }, { id: 'exam', amount: 200, paidAmount: 100 }],
      payments: [
        payment('p2', day(5), 500, [['tuition', 400], ['exam', 100]], { creditsMade: 100 }),
        payment('p1', day(2), 700, [['tuition', 700]]),
      ],
      creditUses: [],
    })
    expect(result).toEqual({
      ok: true,
      payments: [
        { id: 'p1', creditAmount: '0.00', allocations: [{ id: 'p1-a0', applied: '700.00', excess: '0.00' }] },
        {
          id: 'p2', creditAmount: '100.00',
          allocations: [{ id: 'p2-a0', applied: '300.00', excess: '100.00' }, { id: 'p2-a1', applied: '100.00', excess: '0.00' }],
        },
      ],
    })
  })

  it('counts money a payment did not put on any fee as its credit', () => {
    const result = replayInvoice({
      lines: [{ id: 'l', amount: 100, paidAmount: 100 }],
      payments: [payment('p', day(1), 150, [['l', 100]], { creditsMade: 50 })],
      creditUses: [],
    })
    expect(result).toMatchObject({ ok: true, payments: [{ id: 'p', creditAmount: '50.00' }] })
  })

  it('lets a used student credit take up part of a fee before the next payment', () => {
    const result = replayInvoice({
      lines: [{ id: 'l', amount: 100, paidAmount: 100 }],
      payments: [payment('p', day(3), 80, [['l', 80]], { creditsMade: 30 })],
      creditUses: [{ at: day(2), lineItemId: 'l', amount: 50 }],
    })
    expect(result).toMatchObject({ ok: true, payments: [{ allocations: [{ applied: '50.00', excess: '30.00' }] }] })
  })

  it('keeps an applied amount that is already recorded and only fills the rest', () => {
    const recorded = payment('new', day(1), 60, [['l', 60]])
    recorded.allocations[0]!.appliedAmount = 60
    const result = replayInvoice({
      lines: [{ id: 'l', amount: 100, paidAmount: 100 }],
      payments: [recorded, payment('old', day(2), 40, [['l', 40]])],
      creditUses: [],
    })
    expect(result).toEqual({ ok: true, payments: [{ id: 'old', creditAmount: '0.00', allocations: [{ id: 'old-a0', applied: '40.00', excess: '0.00' }] }] })
  })

  it('ignores a reversed payment', () => {
    const result = replayInvoice({
      lines: [{ id: 'l', amount: 100, paidAmount: 40 }],
      payments: [payment('gone', day(1), 100, [['l', 100]], { reversed: true }), payment('p', day(2), 40, [['l', 40]])],
      creditUses: [],
    })
    expect(result).toMatchObject({ ok: true, payments: [{ id: 'p' }] })
  })

  it('refuses the invoice when a fee does not end at its stored paid amount', () => {
    const result = replayInvoice({
      lines: [{ id: 'l', amount: 100, paidAmount: 90 }],
      payments: [payment('p', day(1), 80, [['l', 80]])],
      creditUses: [],
    })
    expect(result).toMatchObject({ ok: false })
    expect((result as { reason: string }).reason).toContain('MWK 80.00')
  })

  it('refuses the invoice when the excess is not the credit that was made', () => {
    const result = replayInvoice({
      lines: [{ id: 'l', amount: 100, paidAmount: 100 }],
      payments: [payment('p', day(1), 130, [['l', 130]], { creditsMade: 10 })],
      creditUses: [],
    })
    expect((result as { reason: string }).reason).toContain('student credit it made is MWK 10.00')
  })
})

describe('replayLoan (RA-6)', () => {
  const slip = (id: string, month: number, deduction: number) => ({ payslipId: id, payrollRunId: `run-${month}`, deduction, repaidAt: day(month) })

  it('rebuilds the rows from payslips and replaces the carried-over row', () => {
    const result = replayLoan({
      loan: { amount: 1000, interestAmount: 100, totalRepaid: 440 },
      payslips: [slip('s2', 2, 220), slip('s1', 1, 220)],
      liveRows: [{ id: 'carried', amount: 440, carried: true }],
      repaidLoansOfStaff: 1,
    })
    expect(result).toMatchObject({ ok: true, replaces: 'carried' })
    const rows = (result as { rows: Array<{ payslipId: string; principal: string; interest: string; balanceAfter: string }> }).rows
    expect(rows.map((r) => [r.payslipId, r.principal, r.interest, r.balanceAfter])).toEqual([
      ['s1', '200.00', '20.00', '880.00'],
      ['s2', '200.00', '20.00', '660.00'],
    ])
  })

  it('without a carried row, the slips must equal the repaid total less the rows already there', () => {
    const base = { loan: { amount: 1000, interestAmount: 0, totalRepaid: 500 }, payslips: [slip('s1', 1, 200)], repaidLoansOfStaff: 1 }
    expect(replayLoan({ ...base, liveRows: [{ id: 'manual', amount: 300, carried: false }] })).toMatchObject({ ok: true, replaces: null })
    expect(replayLoan({ ...base, liveRows: [] })).toMatchObject({ ok: false })
  })

  it('refuses when the deductions cannot belong to one loan, or do not add up', () => {
    const base = { loan: { amount: 1000, interestAmount: 0, totalRepaid: 200 }, payslips: [slip('s1', 1, 200)], liveRows: [] }
    expect(replayLoan({ ...base, repaidLoansOfStaff: 2 })).toMatchObject({ ok: false })
    expect(replayLoan({ ...base, repaidLoansOfStaff: 1, payslips: [slip('s1', 1, 150)] })).toMatchObject({ ok: false })
    expect(replayLoan({ ...base, repaidLoansOfStaff: 1, payslips: [] })).toMatchObject({ ok: false })
  })
})
