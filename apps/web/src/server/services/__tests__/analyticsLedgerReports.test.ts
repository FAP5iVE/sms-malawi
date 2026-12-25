// @vitest-environment node
/**
 * analyticsLedgerReports.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-02 (D-26, X-31).
 *
 * With finance.v2.reports ON the per-term cash flow comes from the register and the expense breakdown from the ledger
 * (payroll included); with it OFF the figures are exactly what they were. A term with no usable dates falls back to the old
 * figures rather than showing zeros.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  reportsOn: false,
  window: vi.fn(),
  yearWindow: vi.fn(),
  totals: vi.fn(),
  incomeStatement: vi.fn(),
  invoiceAggregate: vi.fn(),
  expenseAggregate: vi.fn(),
  expenseGroupBy: vi.fn(),
  payrollFindMany: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    invoice: { aggregate: h.invoiceAggregate },
    expense: { aggregate: h.expenseAggregate, groupBy: h.expenseGroupBy },
    payrollRun: { findMany: h.payrollFindMany },
  },
}))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => h.reportsOn) }))
vi.mock('@/server/services/registerReportingService', () => ({
  loadTermWindow: h.window, loadYearWindow: h.yearWindow, registerTotals: h.totals,
}))
vi.mock('@/server/services/ledgerStatementService', () => ({ incomeStatement: h.incomeStatement }))
vi.mock('@/server/services/attendanceService', () => ({ getAttendanceSummaryForTerm: vi.fn(), resolveTermDateRange: vi.fn() }))
vi.mock('@/server/services/gradeService', () => ({ getPassingGrades: vi.fn(), isPassingClassification: vi.fn(), isDistinctionGrade: vi.fn() }))
vi.mock('@/server/services/analytics/financeAnalytics', () => ({ loadBudgetPosition: vi.fn() }))

import { getFinanceCashFlow, getFinanceExpenseBreakdown } from '../analyticsService'

beforeEach(() => {
  vi.clearAllMocks()
  h.reportsOn = false
  h.payrollFindMany.mockResolvedValue([])
  h.invoiceAggregate.mockResolvedValue({ _sum: { paidAmount: 1000 } })
  h.expenseAggregate.mockResolvedValue({ _sum: { amount: 200 } })
})

describe('getFinanceCashFlow', () => {
  it('OFF: invoices and approved expenses, exactly as before', async () => {
    const rows = await getFinanceCashFlow('2026/2027')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ term: 1, revenue: 1000, expenses: 200, payroll: 0, net: 800 })
    expect(h.totals).not.toHaveBeenCalled()
  })

  it('ON: each term from the register over the term\'s days, payroll shown on its own', async () => {
    h.reportsOn = true
    h.window.mockImplementation(async (_year: string, term: number) => ({ from: `2026-0${term}-01`, to: `2026-0${term}-28` }))
    h.totals.mockImplementation(async (from: string) => (from === '2026-01-01'
      ? { FEES_RECEIVED: '5000.00', EXPENSES_PAID: '1200.00', PAYROLL_PAID: '2000.00' }
      : { FEES_RECEIVED: '0.00', EXPENSES_PAID: '0.00', PAYROLL_PAID: '0.00' }))
    const rows = await getFinanceCashFlow('2026/2027')
    expect(rows[0]).toEqual({ academicYear: '2026/2027', term: 1, revenue: 5000, expenses: 1200, payroll: 2000, net: 1800 })
    expect(rows[1]).toMatchObject({ revenue: 0, net: 0 })
    expect(h.invoiceAggregate).not.toHaveBeenCalled()
  })

  it('ON but a term has no usable dates: that term falls back to the old figures', async () => {
    h.reportsOn = true
    h.window.mockResolvedValue(null)
    const rows = await getFinanceCashFlow('2026/2027')
    expect(rows[0]).toMatchObject({ revenue: 1000, expenses: 200 })
  })
})

describe('getFinanceExpenseBreakdown', () => {
  it('OFF: approved expense records by category', async () => {
    h.expenseGroupBy.mockResolvedValue([{ category: 'UTILITIES', _sum: { amount: 300 } }])
    const rows = await getFinanceExpenseBreakdown('2026/2027', 1)
    expect(rows).toEqual([{ category: 'UTILITIES', value: 300, pct: 100 }])
    expect(h.incomeStatement).not.toHaveBeenCalled()
  })

  it('ON: expense accounts from the ledger over the term, payroll included, biggest first', async () => {
    h.reportsOn = true
    h.window.mockResolvedValue({ from: '2026-09-07', to: '2026-12-11' })
    h.incomeStatement.mockResolvedValue({
      sections: [
        { key: 'OPERATING_REVENUE', lines: [{ code: '4000', name: 'Tuition Fee Revenue', amount: '9000.00' }] },
        { key: 'OPERATING_EXPENSE', lines: [
          { code: '5100', name: 'Utilities Expense', amount: '300.00' },
          { code: '5000', name: 'Staff Salaries Expense', amount: '700.00' },
          { code: '5200', name: 'Maintenance Expense', amount: '0.00' },
        ] },
        { key: 'OTHER_EXPENSE', lines: [{ code: '5990', name: 'Reconciliation Differences', amount: '0.00' }] },
      ],
    })
    const rows = await getFinanceExpenseBreakdown('2026/2027', 1)
    expect(h.incomeStatement).toHaveBeenCalledWith({ from: '2026-09-07', to: '2026-12-11' })
    expect(rows).toEqual([
      { category: 'Staff Salaries Expense', value: 700, pct: 70 },
      { category: 'Utilities Expense', value: 300, pct: 30 },
    ])
  })

  it('ON with no term given covers the whole year', async () => {
    h.reportsOn = true
    h.yearWindow.mockResolvedValue({ from: '2026-09-07', to: '2027-08-06' })
    h.incomeStatement.mockResolvedValue({ sections: [] })
    expect(await getFinanceExpenseBreakdown('2026/2027')).toEqual([])
    expect(h.yearWindow).toHaveBeenCalledWith('2026/2027')
  })
})
