/**
 * packages/shared/types/finance-statements.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-01 (Part 4 §12.1; Part 5 §4.13; INV-09, INV-27, INV-28).
 * [PURPOSE]: The shapes of the statements read from the ledger: trial balance, income statement, balance sheet,
 *   cash flow, ageing and the control-account ties. Every amount is exact decimal text with two places
 *   ("1234.50"), never a float. A statement says which day or period it covers and whether it agrees with itself.
 */

/** What a statement covers: everything up to a day, or the movement between two days (both school days, inclusive). */
export type StatementBasis =
  | { mode: 'AS_AT'; asAt: string }
  | { mode: 'PERIOD'; from: string; to: string; periodId: string | null }

// ─── Trial balance ─────────────────────────────────────────────────────────────

export interface TrialBalanceRow {
  accountId: string
  code: string
  name: string
  type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE'
  isActive: boolean
  /** Debits less credits before the period starts. "0.00" for an as-at statement. */
  opening: string
  debits: string
  credits: string
  /** Debits less credits at the end: positive is a debit balance, negative a credit balance. */
  closing: string
  /** The closing balance shown in the debit column ("0.00" when it is a credit balance). */
  closingDebit: string
  closingCredit: string
}

export interface TrialBalance {
  basis: StatementBasis
  rows: TrialBalanceRow[]
  totals: {
    debits: string
    credits: string
    closingDebit: string
    closingCredit: string
  }
  /** INV-27: the total of the debit column equals the total of the credit column. */
  balanced: boolean
  difference: string
}

// ─── Income statement ─────────────────────────────────────────────────────────

export type IncomeSectionKey =
  | 'OPERATING_REVENUE' | 'OTHER_REVENUE' | 'CONTRA_REVENUE' | 'OPERATING_EXPENSE' | 'OTHER_EXPENSE'

export interface StatementLine {
  code: string
  name: string
  amount: string
}

export interface IncomeSection {
  key: IncomeSectionKey
  label: string
  lines: StatementLine[]
  total: string
}

export interface IncomeStatement {
  basis: Extract<StatementBasis, { mode: 'PERIOD' }>
  sections: IncomeSection[]
  /** Operating and other revenue less contra revenue (scholarships, waivers). */
  netRevenue: string
  totalExpenses: string
  /** Net revenue less expenses; negative is a deficit. */
  netResult: string
}

// ─── Balance sheet ────────────────────────────────────────────────────────────

export type BalanceSectionKey =
  | 'CURRENT_ASSET' | 'NON_CURRENT_ASSET' | 'CURRENT_LIABILITY' | 'NON_CURRENT_LIABILITY' | 'EQUITY'

export interface BalanceSection {
  key: BalanceSectionKey
  label: string
  lines: StatementLine[]
  total: string
}

/** The six questions an owner asks of a balance sheet (Part 5 §4.13). */
export interface BalanceSheetTiles {
  schoolOwns: string
  owedToSchool: string
  owedToSuppliers: string
  owedToStaffAndStatutory: string
  studentAdvanceCredit: string
  accumulatedSurplus: string
}

export interface BalanceSheet {
  basis: Extract<StatementBasis, { mode: 'AS_AT' }>
  assets: BalanceSection[]
  liabilities: BalanceSection[]
  equity: BalanceSection[]
  totalAssets: string
  totalLiabilities: string
  totalLiabilitiesAndEquity: string
  /** Equity accounts plus the result of every year to date (no year-end closing entry is posted). */
  totalEquity: string
  /** Result of fiscal years before the current one, and of the current year so far. */
  priorYearsResult: string
  currentYearResult: string
  currentYearStart: string
  tiles: BalanceSheetTiles
  /** INV-28: assets = liabilities + equity + (revenue − expenses). */
  balanced: boolean
  difference: string
}

// ─── Cash flow ───────────────────────────────────────────────────────────────

export interface CashFlowLine {
  label: string
  amount: string
}

export interface CashFlowStatement {
  basis: Extract<StatementBasis, { mode: 'PERIOD' }>
  openingCash: string
  received: CashFlowLine[]
  paid: CashFlowLine[]
  totalReceived: string
  totalPaid: string
  netMovement: string
  closingCash: string
  /** What the ledger says the payment accounts hold at the end; the register and the ledger should agree. */
  ledgerClosingCash: string
  reconciles: boolean
  difference: string
}

// ─── Ageing ──────────────────────────────────────────────────────────────────

export type AgeingBucketKey = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus'

export interface AgeingRow {
  id: string
  name: string
  reference: string | null
  dueDate: string | null
  outstanding: string
  bucket: AgeingBucketKey
  daysPastDue: number
}

export interface AgeingReport {
  kind: 'RECEIVABLES' | 'PAYABLES'
  asAt: string
  /** Receivables age from the invoice due date; payables from the day the bill was recorded (no terms are stored). */
  agedFrom: 'DUE_DATE' | 'RECORDED_DATE'
  buckets: Array<{ key: AgeingBucketKey; label: string; amount: string; count: number }>
  total: string
  rows: AgeingRow[]
  truncated: boolean
}

// ─── Control accounts (INV-09) ──────────────────────────────────────────────

export type ControlTieStatus = 'AGREES' | 'DIFFERS' | 'NOT_CHECKED'

export interface ControlTie {
  accountCode: string
  accountName: string
  subLedger: string
  /** The ledger balance in the account's natural direction (credit for a liability). */
  ledger: string
  subLedgerTotal: string | null
  difference: string | null
  status: ControlTieStatus
  /** Why a tie is not checked, or why a difference is expected. */
  note: string | null
}

export interface ControlAccountReport {
  asAt: string
  ties: ControlTie[]
  /** Differences before the accrual cutover are expected; after it each one is an exception. */
  cutoverApplied: boolean
  agrees: boolean
}

// ─── Workbook exports ────────────────────────────────────────────────────────

/** The statements that can be downloaded as workbooks for a term's days (Reports export). */
export const STATEMENT_REPORT_TYPES = ['trial_balance', 'income_statement', 'balance_sheet', 'cash_flow'] as const
export type StatementReportType = (typeof STATEMENT_REPORT_TYPES)[number]
