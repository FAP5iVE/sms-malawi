// @vitest-environment node
/**
 * feeFinanceSummary.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-02 (D-26).
 *
 * The dashboard's "expenses" for a term: approved expense records while finance.v2.reports is OFF (or the term has no
 * dates); the ledger's total for the term's days, payroll included, when it is ON.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  reportsOn: false,
  window: vi.fn(),
  incomeStatement: vi.fn(),
  invoiceFindMany: vi.fn(),
  expenseAggregate: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: { invoice: { findMany: h.invoiceFindMany }, expense: { aggregate: h.expenseAggregate } } }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => h.reportsOn) }))
vi.mock('@/server/services/registerReportingService', () => ({ loadTermWindow: h.window }))
vi.mock('@/server/services/ledgerStatementService', () => ({ incomeStatement: h.incomeStatement }))
vi.mock('@/server/services/receiptService', () => ({}))
vi.mock('@/server/services/accountingService', () => ({}))
vi.mock('@/server/services/accountMappingService', () => ({}))
vi.mock('@/server/services/financialRegisterService', () => ({}))
vi.mock('@/server/services/algoliaService', () => ({}))
vi.mock('@/server/services/studentService', () => ({}))
vi.mock('@/server/services/notificationService', () => ({}))
vi.mock('@/server/services/auditService', () => ({}))
vi.mock('@/server/services/invoiceNumberService', () => ({}))
vi.mock('@/server/services/invoiceAccrualService', () => ({}))
vi.mock('@/server/services/studentCreditService', () => ({}))
vi.mock('@/server/services/invoiceAdjustmentService', () => ({}))
vi.mock('@/server/lib/financialUnitOfWork', () => ({ runFinancialTransaction: vi.fn(), FinancialError: class extends Error {} }))

import { getFinanceSummary } from '../feeService'

beforeEach(() => {
  vi.clearAllMocks()
  h.reportsOn = false
  h.invoiceFindMany.mockResolvedValue([{ totalAmount: 1000, paidAmount: 400, balance: 600 }])
  h.expenseAggregate.mockResolvedValue({ _sum: { amount: 250 } })
})

describe('getFinanceSummary expenses', () => {
  it('OFF: approved expense records for the term', async () => {
    const summary = await getFinanceSummary('2026/2027', 1)
    expect(summary.totalExpenses).toBe(250)
    expect(summary.totalCollected).toBe(400)
    expect(h.incomeStatement).not.toHaveBeenCalled()
  })

  it('ON: the ledger total for the term\'s days, payroll included', async () => {
    h.reportsOn = true
    h.window.mockResolvedValue({ from: '2026-09-07', to: '2026-12-11' })
    h.incomeStatement.mockResolvedValue({ totalExpenses: '1750.50' })
    const summary = await getFinanceSummary('2026/2027', 1)
    expect(h.incomeStatement).toHaveBeenCalledWith({ from: '2026-09-07', to: '2026-12-11' })
    expect(summary.totalExpenses).toBe(1750.5)
    expect(h.expenseAggregate).not.toHaveBeenCalled()
  })

  it('ON but the term has no usable dates: approved expense records', async () => {
    h.reportsOn = true
    h.window.mockResolvedValue(null)
    expect((await getFinanceSummary('2026/2027', 1)).totalExpenses).toBe(250)
  })
})
