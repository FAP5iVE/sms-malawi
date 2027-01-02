/**
 * apps/web/src/server/services/statementTables.ts
 *
 * The four ledger statements, the budget report and the statutory report as plain tables. The Excel workbook and the
 * PDF are both drawn from these, so the two never disagree.
 */

import 'server-only'
import { prisma } from '@/lib/prisma'
import { statusWord } from '@/lib/hills/statusWord'
import { balanceSheet, incomeStatement, trialBalance } from '@/server/services/ledgerStatementService'
import { cashFlow } from '@/server/services/cashFlowService'
import { budgetPosition } from '@/server/services/budgetService'
import type { StatementReportType } from '@shared/types/finance-statements'

export interface ReportTable {
  title: string
  columns: string[]
  /** Numbers are money. */
  rows: Array<Array<string | number>>
}

type Row = Array<string | number>
const money = (text: string) => Number(text)

export async function statementTable(type: StatementReportType, window: { from: string; to: string }): Promise<ReportTable> {
  if (type === 'trial_balance') {
    const tb = await trialBalance({ asAt: window.to })
    const rows: Row[] = tb.rows.filter((r) => Number(r.closing) !== 0).map((r) => [r.code, r.name, money(r.closingDebit), money(r.closingCredit)])
    rows.push(['', 'Total', money(tb.totals.closingDebit), money(tb.totals.closingCredit)])
    rows.push(['', tb.balanced ? 'Debits equal credits' : `Debits and credits differ by ${tb.difference}`, '', ''])
    return { title: 'Trial balance', columns: ['Code', 'Account', 'Debit (MWK)', 'Credit (MWK)'], rows }
  }
  if (type === 'income_statement') {
    const is = await incomeStatement(window)
    const rows = is.sections.flatMap((sec): Row[] => [...sec.lines.map((l): Row => [sec.label, l.code, l.name, money(l.amount)]), [sec.label, '', 'Total', money(sec.total)]])
    rows.push(['', '', 'Net revenue', money(is.netRevenue)], ['', '', 'Total expenses', money(is.totalExpenses)], ['', '', is.netResult.startsWith('-') ? 'Deficit' : 'Surplus', money(is.netResult)])
    return { title: 'Income statement', columns: ['Section', 'Code', 'Account', 'Amount (MWK)'], rows }
  }
  if (type === 'balance_sheet') {
    const bs = await balanceSheet({ asAt: window.to })
    const rows = [...bs.assets, ...bs.liabilities, ...bs.equity].flatMap((sec): Row[] => [...sec.lines.map((l): Row => [sec.label, l.code, l.name, money(l.amount)]), [sec.label, '', 'Total', money(sec.total)]])
    rows.push(['', '', 'Total assets', money(bs.totalAssets)], ['', '', 'Total liabilities and equity', money(bs.totalLiabilitiesAndEquity)])
    rows.push(['', '', bs.balanced ? 'Assets equal liabilities plus equity' : `Assets differ by ${bs.difference}`, ''])
    return { title: `Balance sheet as at ${window.to}`, columns: ['Section', 'Code', 'Account', 'Amount (MWK)'], rows }
  }
  const cf = await cashFlow(window)
  const rows: Row[] = [['', 'Cash at the start', money(cf.openingCash)],
    ...cf.received.map((l): Row => ['Received', l.label, money(l.amount)]),
    ['Received', 'Total received', money(cf.totalReceived)],
    ...cf.paid.map((l): Row => ['Paid', l.label, money(l.amount)]),
    ['Paid', 'Total paid', money(cf.totalPaid)],
    ['', 'Cash at the end', money(cf.closingCash)],
    ['', cf.reconciles ? 'Agrees with the ledger' : `Differs from the ledger by ${cf.difference}`, '']]
  return { title: 'Cash flow', columns: ['Direction', 'What for', 'Amount (MWK)'], rows }
}

// ── Budget against actual ───────────────────────────────────────────────────

export interface BudgetReportRow {
  department: string
  category: string
  period: string
  allocated: number
  committed: number
  spent: number
  available: number
  /** Spent and promised as a share of the allocation, e.g. "64%". */
  used: string
}

/** Approved budget lines only: a draft is not yet a budget to measure against. */
export async function budgetReportRows(academicYear: string, term: number): Promise<BudgetReportRow[]> {
  const lines = await budgetPosition(academicYear, { term, approvedOnly: true })
  return lines.map((l) => ({
    department: l.department,
    category: statusWord(l.category),
    period: l.term ? `Term ${l.term}` : 'Whole year',
    allocated: l.allocated,
    committed: l.committed,
    spent: l.spent,
    available: l.available,
    used: l.allocated > 0 ? `${Math.round(((l.committed + l.spent) / l.allocated) * 100)}%` : '—',
  }))
}

export async function budgetTable(academicYear: string, term: number): Promise<ReportTable> {
  const lines = await budgetReportRows(academicYear, term)
  const total = (pick: (l: BudgetReportRow) => number) => Math.round(lines.reduce((sum, l) => sum + pick(l), 0) * 100) / 100
  const rows: Row[] = lines.map((l) => [l.department, l.category, l.period, l.allocated, l.committed, l.spent, l.available, l.used])
  rows.push(['Total', '', '', total((l) => l.allocated), total((l) => l.committed), total((l) => l.spent), total((l) => l.available), ''])
  return { title: 'Budget against actual', columns: ['Department', 'Category', 'Period', 'Budget (MWK)', 'Promised (MWK)', 'Spent (MWK)', 'Left (MWK)', 'Used'], rows }
}

// ── Tax and pension remittances ─────────────────────────────────────────────

const KIND: Record<string, string> = { PAYE: 'PAYE', PENSION_EMPLOYEE: 'Pension (staff)', PENSION_EMPLOYER: 'Pension (school)', OTHER: 'Other' }

export interface RemittanceReportRow {
  month: string
  kind: string
  payee: string
  totalDue: number
  paid: number
  balance: number
  dueDate: Date
  status: string
}

/** Payroll months of both calendar years the academic year touches. Lateness is worked out here, not read from the row. */
export async function remittanceReportRows(academicYear: string, today: Date = new Date()): Promise<RemittanceReportRow[]> {
  const first = Number(academicYear.slice(0, 4))
  const last = Number(academicYear.slice(-4)) || first
  const rows = await prisma.statutoryRemittance.findMany({
    where: { periodYear: { gte: first, lte: last }, status: { not: 'CANCELLED' } },
    orderBy: [{ periodYear: 'asc' }, { periodMonth: 'asc' }, { kind: 'asc' }],
  })
  const startOfToday = new Date(today.toISOString().slice(0, 10))
  return rows.map((r) => ({
    month: new Date(Date.UTC(r.periodYear, r.periodMonth - 1, 1)).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
    kind: KIND[r.kind] ?? r.kind,
    payee: r.payeeName,
    totalDue: Number(r.amountDue),
    paid: Number(r.amountPaid),
    balance: Math.round((Number(r.amountDue) - Number(r.amountPaid)) * 100) / 100,
    dueDate: r.dueDate,
    status: r.status !== 'PAID' && r.dueDate < startOfToday ? 'Overdue' : statusWord(r.status),
  }))
}

export async function remittanceTable(academicYear: string): Promise<ReportTable> {
  const lines = await remittanceReportRows(academicYear)
  const total = (pick: (l: RemittanceReportRow) => number) => Math.round(lines.reduce((sum, l) => sum + pick(l), 0) * 100) / 100
  const rows: Row[] = lines.map((l) => [l.month, l.kind, l.payee, l.totalDue, l.paid, l.balance, l.dueDate.toISOString().slice(0, 10), l.status])
  rows.push(['Total', '', '', total((l) => l.totalDue), total((l) => l.paid), total((l) => l.balance), '', ''])
  return { title: 'Tax and pension remittances', columns: ['Payroll month', 'Kind', 'Pay to', 'Due (MWK)', 'Paid (MWK)', 'Still owed (MWK)', 'Due date', 'Status'], rows }
}
