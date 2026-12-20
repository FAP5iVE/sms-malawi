// @vitest-environment node
/**
 * reportExportStatements.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-02 (D-26; Part 5 §4.13 export).
 *
 * The ledger statements as workbooks for a term's days: right days, amounts as numbers, the check line (debits equal
 * credits, assets equal liabilities plus equity), a term with no dates refused, and the expense report showing the
 * ledger total with payroll next to the approved expenses it lists.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import ExcelJS from 'exceljs'

const h = vi.hoisted(() => ({
  uploaded: null as null | Buffer,
  window: vi.fn(),
  trialBalance: vi.fn(),
  incomeStatement: vi.fn(),
  balanceSheet: vi.fn(),
  cashFlow: vi.fn(),
  expenseFindMany: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {} }))
vi.mock('@/lib/prisma', () => ({ prisma: { expense: { findMany: h.expenseFindMany } } }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCIAL_REPORT: 'financial_report' },
  uploadFile: vi.fn(async (_prefix: string, buffer: Buffer) => { h.uploaded = buffer; return { fileId: 'f1' } }),
  getSignedViewUrl: vi.fn((id: string) => `/api/files/${id}`),
}))
vi.mock('@/server/services/schoolLogoService', () => ({
  getRasterSchoolLogo: vi.fn(async () => ({
    base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    rasterFormat: 'png',
  })),
}))
vi.mock('@/server/services/settingsService', () => ({ getIdentitySettings: vi.fn(async () => ({ schoolName: 'Test School' })) }))
vi.mock('@/server/services/registerReportingService', () => ({ loadTermWindow: h.window }))
vi.mock('@/server/services/ledgerStatementService', () => ({
  trialBalance: h.trialBalance, incomeStatement: h.incomeStatement, balanceSheet: h.balanceSheet,
}))
vi.mock('@/server/services/cashFlowService', () => ({ cashFlow: h.cashFlow }))

import { generateFinancialReport } from '../reportExportService'

async function sheetRows(): Promise<Array<Array<string | number | null>>> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(h.uploaded as never)
  const ws = wb.worksheets[0]!
  const rows: Array<Array<string | number | null>> = []
  ws.eachRow((row) => rows.push((row.values as unknown[]).slice(1).map((v) => (typeof v === 'string' || typeof v === 'number' ? v : null))))
  return rows
}

beforeEach(() => {
  vi.clearAllMocks()
  h.uploaded = null
  h.window.mockResolvedValue({ from: '2026-09-07', to: '2026-12-11' })
})

describe('statement workbooks', () => {
  it('trial balance: read at the last day of the term, numbers not text, with the check line', async () => {
    h.trialBalance.mockResolvedValue({
      rows: [
        { code: '1000', name: 'Cash / Bank', closing: '600.00', closingDebit: '600.00', closingCredit: '0.00' },
        { code: '2000', name: 'Accounts Payable', closing: '-600.00', closingDebit: '0.00', closingCredit: '600.00' },
        { code: '9999', name: 'Empty', closing: '0.00', closingDebit: '0.00', closingCredit: '0.00' },
      ],
      totals: { closingDebit: '600.00', closingCredit: '600.00' }, balanced: true, difference: '0.00',
    })
    const url = await generateFinancialReport('trial_balance', '2026/2027', 1)
    expect(url).toBe('/api/files/f1')
    expect(h.trialBalance).toHaveBeenCalledWith({ asAt: '2026-12-11' })
    const rows = await sheetRows()
    expect(rows.some((r) => r[0] === '1000' && r[1] === 'Cash / Bank' && r[2] === 600)).toBe(true)
    expect(rows.some((r) => r[0] === '9999')).toBe(false)
    expect(rows.some((r) => r[1] === 'Debits equal credits')).toBe(true)
  })

  it('trial balance that does not balance says by how much', async () => {
    h.trialBalance.mockResolvedValue({ rows: [], totals: { closingDebit: '10.00', closingCredit: '5.00' }, balanced: false, difference: '5.00' })
    await generateFinancialReport('trial_balance', '2026/2027', 1)
    expect((await sheetRows()).some((r) => r[1] === 'Debits and credits differ by 5.00')).toBe(true)
  })

  it('income statement: the term\'s days, section totals and the surplus', async () => {
    h.incomeStatement.mockResolvedValue({
      sections: [
        { label: 'Fee and operating revenue', lines: [{ code: '4000', name: 'Tuition Fee Revenue', amount: '900.00' }], total: '900.00' },
        { label: 'Operating expenses', lines: [{ code: '5000', name: 'Staff Salaries Expense', amount: '400.00' }], total: '400.00' },
      ],
      netRevenue: '900.00', totalExpenses: '400.00', netResult: '500.00',
    })
    await generateFinancialReport('income_statement', '2026/2027', 1)
    expect(h.incomeStatement).toHaveBeenCalledWith({ from: '2026-09-07', to: '2026-12-11' })
    const rows = await sheetRows()
    expect(rows.some((r) => r[2] === 'Staff Salaries Expense' && r[3] === 400)).toBe(true)
    expect(rows.some((r) => r[2] === 'Surplus' && r[3] === 500)).toBe(true)
  })

  it('balance sheet: totals both sides and shows the INV-28 check', async () => {
    h.balanceSheet.mockResolvedValue({
      assets: [{ label: 'Current assets', lines: [{ code: '1000', name: 'Cash / Bank', amount: '900.00' }], total: '900.00' }],
      liabilities: [{ label: 'Current liabilities', lines: [{ code: '2000', name: 'Accounts Payable', amount: '300.00' }], total: '300.00' }],
      equity: [{ label: 'Equity', lines: [{ code: '3000', name: 'Retained Surplus', amount: '600.00' }], total: '600.00' }],
      totalAssets: '900.00', totalLiabilitiesAndEquity: '900.00', balanced: true, difference: '0.00',
    })
    await generateFinancialReport('balance_sheet', '2026/2027', 1)
    expect(h.balanceSheet).toHaveBeenCalledWith({ asAt: '2026-12-11' })
    const rows = await sheetRows()
    expect(rows.some((r) => r[2] === 'Total assets' && r[3] === 900)).toBe(true)
    expect(rows.some((r) => r[2] === 'Assets equal liabilities plus equity')).toBe(true)
  })

  it('cash flow: opening, what came in and went out, closing, and the ledger check', async () => {
    h.cashFlow.mockResolvedValue({
      openingCash: '100.00', received: [{ label: 'Fees received from students', amount: '500.00' }], paid: [{ label: 'Salaries paid', amount: '200.00' }],
      totalReceived: '500.00', totalPaid: '200.00', closingCash: '400.00', reconciles: false, difference: '3.00',
    })
    await generateFinancialReport('cash_flow', '2026/2027', 1)
    const rows = await sheetRows()
    expect(rows.some((r) => r[1] === 'Cash at the end' && r[2] === 400)).toBe(true)
    expect(rows.some((r) => r[1] === 'Differs from the ledger by 3.00')).toBe(true)
  })

  it('refuses a term that has no dates rather than guessing the days', async () => {
    h.window.mockResolvedValue(null)
    await expect(generateFinancialReport('trial_balance', '2026/2027', 1)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(h.uploaded).toBeNull()
  })
})

describe('expense report', () => {
  it('lists the expenses, totals the approved ones, and shows the ledger total with payroll', async () => {
    h.expenseFindMany.mockResolvedValue([
      { category: 'UTILITIES', description: 'Water', amount: 100, incurredAt: new Date('2026-10-01'), status: 'APPROVED' },
      { category: 'UTILITIES', description: 'Draft power bill', amount: 999, incurredAt: new Date('2026-10-02'), status: 'PENDING' },
    ])
    h.incomeStatement.mockResolvedValue({ totalExpenses: '1100.00' })
    await generateFinancialReport('expense_breakdown', '2026/2027', 1)
    const rows = await sheetRows()
    expect(rows.some((r) => r[0] === 'Approved expenses in the list' && r[2] === 100)).toBe(true)
    expect(rows.some((r) => r[0] === 'All expenses in the ledger, payroll included' && r[2] === 1100)).toBe(true)
  })
})
