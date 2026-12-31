// @vitest-environment node
/**
 * statementReports.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-01 (Part 4 §12.1; INV-09).
 *
 * Cash flow, ageing and the control-account ties. The SQL was run against a real database while writing it and is covered
 * again by __integration__/ledgerStatements.itest.ts; here the database answers are given and the services' own work is
 * checked: labels, totals, the register-versus-ledger check, ageing buckets, and the tie statuses.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ queryRaw: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {} }))
vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: h.queryRaw } }))
vi.mock('@/server/services/cashbookService', () => ({
  startOfSchoolDay: (day: string) => new Date(Date.parse(`${day}T00:00:00+02:00`)),
  endOfSchoolDay: (day: string) => new Date(Date.parse(`${day}T00:00:00+02:00`) + 86_400_000),
}))

import { cashFlow } from '../cashFlowService'
import { payablesAgeing, receivablesAgeing, AGEING_MAX_ROWS } from '../ageingService'
import { controlAccountReport, CONTROL_TIES, CUTOVER_NOTE } from '../controlAccountService'

beforeEach(() => h.queryRaw.mockReset())

describe('cashFlow', () => {
  it('lists money in and out by what it was for, and agrees with the ledger when the register explains it', async () => {
    h.queryRaw
      .mockResolvedValueOnce([
        { type: 'STUDENT_PAYMENT', direction: 'IN', total: '5000.00' },
        { type: 'EXPENSE_PAYMENT', direction: 'OUT', total: '1200.00' },
        { type: 'PAYROLL_DISBURSEMENT', direction: 'OUT', total: '2000.00' },
      ])
      .mockResolvedValueOnce([{ opening: '1000.00', closing: '2800.00' }])
    const cf = await cashFlow({ from: '2026-10-01', to: '2026-10-31', periodId: 'p-oct' })
    expect(cf.received).toEqual([{ label: 'Fees received from students', amount: '5000.00' }])
    expect(cf.paid.map((l) => l.label)).toEqual(['Paid to suppliers and for expenses', 'Salaries paid'])
    expect(cf).toMatchObject({
      openingCash: '1000.00', totalReceived: '5000.00', totalPaid: '3200.00', netMovement: '1800.00',
      closingCash: '2800.00', ledgerClosingCash: '2800.00', reconciles: true, difference: '0.00',
    })
    expect(cf.basis).toEqual({ mode: 'PERIOD', from: '2026-10-01', to: '2026-10-31', periodId: 'p-oct' })
  })

  it('says by how much the register and the ledger differ, and still shows the statement', async () => {
    h.queryRaw
      .mockResolvedValueOnce([{ type: 'STUDENT_PAYMENT', direction: 'IN', total: '100.00' }])
      .mockResolvedValueOnce([{ opening: '0.00', closing: '130.50' }])
    const cf = await cashFlow({ from: '2026-10-01', to: '2026-10-31' })
    expect(cf.reconciles).toBe(false)
    expect(cf.difference).toBe('30.50')
    expect(cf.closingCash).toBe('100.00')
  })

  it('names a kind it has no label for, and handles a quiet period', async () => {
    h.queryRaw.mockResolvedValueOnce([{ type: 'ASSET_DISPOSAL', direction: 'IN', total: '10.00' }]).mockResolvedValueOnce([])
    const cf = await cashFlow({ from: '2026-10-01', to: '2026-10-31' })
    expect(cf.received[0]!.label).toBe('Asset disposal')
    expect(cf.openingCash).toBe('0.00')
  })

  it('refuses bad dates', async () => {
    await expect(cashFlow({ from: '2026-10-31', to: '2026-10-01' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(cashFlow({ from: 'x', to: '2026-10-01' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(h.queryRaw).not.toHaveBeenCalled()
  })
})

describe('ageing', () => {
  const now = new Date('2026-12-19T10:00:00+02:00')

  it('receivables age from the due date: not yet due and due today are current', async () => {
    h.queryRaw.mockResolvedValueOnce([
      { id: 'i1', invoiceNumber: 'INV-1', firstName: 'Ada', lastName: 'Banda', dueDate: new Date('2026-12-25T00:00:00Z'), balance: '100.00' },
      { id: 'i2', invoiceNumber: 'INV-2', firstName: 'Bo', lastName: 'Phiri', dueDate: new Date('2026-12-19T00:00:00Z'), balance: '50.00' },
      { id: 'i3', invoiceNumber: 'INV-3', firstName: 'Chi', lastName: 'Mwale', dueDate: new Date('2026-12-09T00:00:00Z'), balance: '75.50' },
      { id: 'i4', invoiceNumber: 'INV-4', firstName: 'Di', lastName: 'Zulu', dueDate: new Date('2026-09-01T00:00:00Z'), balance: '300.00' },
    ])
    const report = await receivablesAgeing(now)
    const amount = (key: string) => report.buckets.find((b) => b.key === key)!
    expect(report.kind).toBe('RECEIVABLES')
    expect(report.agedFrom).toBe('DUE_DATE')
    expect(amount('current')).toMatchObject({ amount: '150.00', count: 2 })
    expect(amount('d1_30')).toMatchObject({ amount: '75.50', count: 1 })
    expect(amount('d90_plus')).toMatchObject({ amount: '300.00', count: 1 })
    expect(report.total).toBe('525.50')
    expect(report.rows[0]).toMatchObject({ id: 'i4', name: 'Di Zulu', reference: 'INV-4', dueDate: '2026-09-01', bucket: 'd90_plus' })
    expect(report.truncated).toBe(false)
  })

  it('payables age from the day the bill was recorded and show no due date', async () => {
    h.queryRaw.mockResolvedValueOnce([
      { id: 'e1', description: 'Maize', payeeName: 'Kondwani Traders', supplierInvoiceNumber: 'K-77', incurredAt: new Date('2026-11-01T00:00:00Z'), outstanding: '900.00' },
      { id: 'e2', description: 'Chalk', payeeName: null, supplierInvoiceNumber: null, incurredAt: new Date('2026-12-18T00:00:00Z'), outstanding: '40.00' },
    ])
    const report = await payablesAgeing(now)
    expect(report.agedFrom).toBe('RECORDED_DATE')
    expect(report.rows.map((r) => [r.name, r.bucket, r.dueDate])).toEqual([['Kondwani Traders', 'd31_60', null], ['Chalk', 'd1_30', null]])
    expect(report.total).toBe('940.00')
  })

  it('lists only the largest rows but totals every open item', async () => {
    const many = Array.from({ length: AGEING_MAX_ROWS + 5 }, (_, i) => ({
      id: `i${i}`, invoiceNumber: `INV-${i}`, firstName: 'S', lastName: String(i), dueDate: new Date('2026-12-25T00:00:00Z'), balance: '1.00',
    }))
    h.queryRaw.mockResolvedValueOnce(many)
    const report = await receivablesAgeing(now)
    expect(report.rows).toHaveLength(AGEING_MAX_ROWS)
    expect(report.truncated).toBe(true)
    expect(report.total).toBe(`${AGEING_MAX_ROWS + 5}.00`)
  })
})

describe('controlAccountReport', () => {
  const ledger = (over: Record<string, string> = {}) => {
    const balances: Record<string, string> = { '1100': '1000.00', '2000': '-300.00', '2200': '-80.00', ...over }
    return CONTROL_TIES.map((t) => ({ code: t.code, name: `Account ${t.code}`, balance: balances[t.code] ?? '0.00' }))
  }
  const subLedgers = (over: Record<string, string> = {}) => [{
    invoices: '1000.00', libraryFines: '0', sponsorCharges: '0', advances: '0', expenses: '300.00', paye: '0', pensionEmployee: '0',
    pensionEmployer: '0', otherStatutory: '0', studentCredits: '80.00', refunds: '0', loanPrincipal: '0', deferredFees: '0', ...over,
  }]

  it('reports each tie in the account\'s natural direction and says where they agree', async () => {
    h.queryRaw.mockResolvedValueOnce(ledger()).mockResolvedValueOnce(subLedgers()).mockResolvedValueOnce([{ applied: true }])
    const report = await controlAccountReport(new Date('2026-12-19T10:00:00+02:00'))
    const tie = (code: string) => report.ties.find((t) => t.accountCode === code)!
    expect(tie('2000')).toMatchObject({ ledger: '300.00', subLedgerTotal: '300.00', difference: '0.00', status: 'AGREES', note: null })
    expect(tie('2200')).toMatchObject({ ledger: '80.00', status: 'AGREES' })
    expect(report.agrees).toBe(true)
    expect(report.cutoverApplied).toBe(true)
    expect(report.asAt).toBe('2026-12-19')
  })

  it('marks the ties it cannot work out as NOT_CHECKED with the reason, never as agreeing', async () => {
    h.queryRaw.mockResolvedValueOnce(ledger()).mockResolvedValueOnce(subLedgers()).mockResolvedValueOnce([{ applied: true }])
    const { ties } = await controlAccountReport()
    for (const code of ['2100']) {
      const t = ties.find((x) => x.accountCode === code)!
      expect(t).toMatchObject({ status: 'NOT_CHECKED', subLedgerTotal: null, difference: null })
      expect(t.note).toBeTruthy()
    }
  })

  it('ties staff loans and deferred fees to what the cutover carries over (P9-04)', async () => {
    h.queryRaw.mockResolvedValueOnce(ledger({ '1150': '450.00', '2210': '-200.00' }))
      .mockResolvedValueOnce(subLedgers({ loanPrincipal: '450.00', deferredFees: '250.00' })).mockResolvedValueOnce([{ applied: true }])
    const { ties } = await controlAccountReport()
    expect(ties.find((t) => t.accountCode === '1150')).toMatchObject({ ledger: '450.00', subLedgerTotal: '450.00', status: 'AGREES' })
    expect(ties.find((t) => t.accountCode === '2210')).toMatchObject({ ledger: '200.00', difference: '-50.00', status: 'DIFFERS' })
  })

  it('a difference after the cutover is an exception; before it, it is expected and says so', async () => {
    h.queryRaw.mockResolvedValueOnce(ledger({ '1100': '900.00' })).mockResolvedValueOnce(subLedgers()).mockResolvedValueOnce([{ applied: true }])
    const after = await controlAccountReport()
    expect(after.ties.find((t) => t.accountCode === '1100')).toMatchObject({ status: 'DIFFERS', difference: '-100.00', note: null })
    expect(after.agrees).toBe(false)

    h.queryRaw.mockResolvedValueOnce(ledger({ '1100': '900.00' })).mockResolvedValueOnce(subLedgers()).mockResolvedValueOnce([{ applied: false }])
    const before = await controlAccountReport()
    expect(before.cutoverApplied).toBe(false)
    expect(before.ties.find((t) => t.accountCode === '1100')!.note).toBe(CUTOVER_NOTE)
  })

  it('covers every control account the specification lists for INV-09 that has stored fields', () => {
    expect(CONTROL_TIES.map((t) => t.code)).toEqual(
      ['1100', '1110', '1120', '1150', '1160', '2000', '2100', '2110', '2120', '2121', '2130', '2200', '2210', '2250',
        // P8-05 and P8-06: fixed assets (cost, accumulated depreciation), stock, goods received not invoiced
        '1400', '1410', '1210', '2400'])
    expect(CONTROL_TIES.filter((t) => t.key === null).map((t) => t.code)).toEqual(['2100'])
  })
})
