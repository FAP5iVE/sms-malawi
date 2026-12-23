/**
 * packages/shared/constants/chartOfAccounts.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-01 and P2-02 (D-13; Part 3 §3.3 and §5).
 * [PURPOSE]: The chart of accounts v2 and the posting map ("AccountMapping" keys) as data, in one place that the
 *   server, the screens and the tests all read:
 *     - the accounts the seed creates (existing codes keep their names; new codes are added, never overwritten);
 *     - the statement section each account type may take;
 *     - the code ranges the payment-accounts registry owns (P2-03);
 *     - every posting-map key, what kind of account it must point to, and the account it points to at the start.
 *   The migrations repeat the account and key lists in SQL (existing databases are seeded by the migration, empty ones
 *   by `seedChartOfAccounts`). `chartOfAccountsSeed.test.ts` fails if the two ever disagree.
 * [WHY NEW]: both web and server need these lists, and this package cannot import from either.
 */

export const LEDGER_ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const
export type LedgerAccountType = (typeof LEDGER_ACCOUNT_TYPES)[number]

export const STATEMENT_SECTIONS = [
  'CURRENT_ASSET',
  'NON_CURRENT_ASSET',
  'CURRENT_LIABILITY',
  'NON_CURRENT_LIABILITY',
  'EQUITY',
  'OPERATING_REVENUE',
  'OTHER_REVENUE',
  'CONTRA_REVENUE',
  'OPERATING_EXPENSE',
  'OTHER_EXPENSE',
] as const
export type StatementSection = (typeof STATEMENT_SECTIONS)[number]

/** Which sections an account of each type may be reported under. */
export const SECTIONS_BY_TYPE: Readonly<Record<LedgerAccountType, readonly StatementSection[]>> = {
  ASSET: ['CURRENT_ASSET', 'NON_CURRENT_ASSET'],
  LIABILITY: ['CURRENT_LIABILITY', 'NON_CURRENT_LIABILITY'],
  EQUITY: ['EQUITY'],
  REVENUE: ['OPERATING_REVENUE', 'OTHER_REVENUE', 'CONTRA_REVENUE'],
  EXPENSE: ['OPERATING_EXPENSE', 'OTHER_EXPENSE'],
}

/** The first digit of a code says what kind of account it is (1 assets … 5 expenses). */
export const CODE_FIRST_DIGIT: Readonly<Record<LedgerAccountType, string>> = {
  ASSET: '1',
  LIABILITY: '2',
  EQUITY: '3',
  REVENUE: '4',
  EXPENSE: '5',
}

export const ACCOUNT_CODE_PATTERN = /^[1-5][0-9]{3}$/

export const SECTION_LABELS: Readonly<Record<StatementSection, string>> = {
  CURRENT_ASSET: 'Current asset',
  NON_CURRENT_ASSET: 'Non-current asset',
  CURRENT_LIABILITY: 'Current liability',
  NON_CURRENT_LIABILITY: 'Non-current liability',
  EQUITY: 'Equity',
  OPERATING_REVENUE: 'Operating revenue',
  OTHER_REVENUE: 'Other revenue',
  CONTRA_REVENUE: 'Contra revenue (discounts and waivers)',
  OPERATING_EXPENSE: 'Operating expense',
  OTHER_EXPENSE: 'Other expense',
}

// ─────────────────────────────────────────────────────────
//  CODE RANGES OWNED BY THE PAYMENT-ACCOUNTS REGISTRY  (Part 3 §5.1; P2-03)
//  A ledger account in these ranges is created by registering a payment account, never by hand.
// ─────────────────────────────────────────────────────────

export const REGISTRY_CODE_RANGES = {
  CASH: { from: 1010, to: 1049 },
  BANK: { from: 1050, to: 1099 },
  MOBILE_MONEY: { from: 1300, to: 1339 },
  CLEARING: { from: 1340, to: 1379 },
} as const
export type RegistryRangeCategory = keyof typeof REGISTRY_CODE_RANGES

export function isRegistryCode(code: string): boolean {
  const n = Number(code)
  if (!Number.isInteger(n)) return false
  return Object.values(REGISTRY_CODE_RANGES).some((r) => n >= r.from && n <= r.to)
}

// ─────────────────────────────────────────────────────────
//  THE CHART  (Part 3 §5.1)
//  Existing accounts keep the name they already have. The codes the plan held back (1400, 1410, 5500, 5930: fixed assets,
//  inventory valuation) are seeded by P8-05 (migration 20270113010000) and P8-06 (migration 20270113020000), which come
//  last in this list in the same order as in those migrations.
// ─────────────────────────────────────────────────────────

export interface ChartAccountSeed {
  code: string
  name: string
  type: LedgerAccountType
  /** The free-text group label that already exists on every account. */
  category: string
  statementSection: StatementSection
  /** True for accounts a posting-map key points to at the start: they cannot be renamed or deactivated by hand. */
  isSystem: boolean
}

export const CHART_OF_ACCOUNTS_V2: readonly ChartAccountSeed[] = [
  // Existing (names and groups unchanged)
  { code: '1000', name: 'Cash / Bank', type: 'ASSET', category: 'Current Assets', statementSection: 'CURRENT_ASSET', isSystem: true },
  { code: '1100', name: 'Accounts Receivable', type: 'ASSET', category: 'Current Assets', statementSection: 'CURRENT_ASSET', isSystem: true },
  { code: '1200', name: 'Library Inventory', type: 'ASSET', category: 'Non-Current Assets', statementSection: 'NON_CURRENT_ASSET', isSystem: false },
  { code: '2000', name: 'Accounts Payable', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '2100', name: 'Salaries Payable', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '3000', name: 'Retained Surplus', type: 'EQUITY', category: 'Equity', statementSection: 'EQUITY', isSystem: true },
  { code: '4000', name: 'Tuition Fee Revenue', type: 'REVENUE', category: 'Operating Revenue', statementSection: 'OPERATING_REVENUE', isSystem: true },
  { code: '4100', name: 'Boarding Fee Revenue', type: 'REVENUE', category: 'Operating Revenue', statementSection: 'OPERATING_REVENUE', isSystem: true },
  { code: '4200', name: 'Exam Fee Revenue', type: 'REVENUE', category: 'Operating Revenue', statementSection: 'OPERATING_REVENUE', isSystem: true },
  { code: '4300', name: 'Library Fine Revenue', type: 'REVENUE', category: 'Other Revenue', statementSection: 'OTHER_REVENUE', isSystem: true },
  { code: '5000', name: 'Staff Salaries Expense', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5100', name: 'Utilities Expense', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5200', name: 'Maintenance Expense', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5300', name: 'Procurement Expense', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5900', name: 'Miscellaneous Expense', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  // New: assets
  { code: '1110', name: 'Receivable — Library Fines', type: 'ASSET', category: 'Current Assets', statementSection: 'CURRENT_ASSET', isSystem: true },
  { code: '1120', name: 'Receivable — Sponsors', type: 'ASSET', category: 'Current Assets', statementSection: 'CURRENT_ASSET', isSystem: true },
  { code: '1150', name: 'Staff Loans Receivable', type: 'ASSET', category: 'Current Assets', statementSection: 'CURRENT_ASSET', isSystem: true },
  { code: '1160', name: 'Advances & Prepayments', type: 'ASSET', category: 'Current Assets', statementSection: 'CURRENT_ASSET', isSystem: true },
  { code: '1390', name: 'Transfers In Transit', type: 'ASSET', category: 'Current Assets', statementSection: 'CURRENT_ASSET', isSystem: true },
  // New: liabilities
  { code: '2110', name: 'PAYE Payable', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '2120', name: 'Pension Payable — Employee', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '2121', name: 'Pension Payable — Employer', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '2130', name: 'Other Statutory Payables — Employer', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '2200', name: 'Student Credit Liability', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '2210', name: 'Deferred Fee Income', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '2250', name: 'Refunds Payable', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '2300', name: 'Sponsor Funds Received in Advance', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '2900', name: 'Suspense — Unidentified Receipts', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  // New: equity
  { code: '3100', name: 'Opening Balance Equity', type: 'EQUITY', category: 'Equity', statementSection: 'EQUITY', isSystem: true },
  { code: '3200', name: 'Accrual Transition Adjustment', type: 'EQUITY', category: 'Equity', statementSection: 'EQUITY', isSystem: true },
  // New: revenue
  { code: '4310', name: 'Late Payment Penalty Revenue', type: 'REVENUE', category: 'Other Revenue', statementSection: 'OTHER_REVENUE', isSystem: true },
  { code: '4350', name: 'Staff Loan Interest Income', type: 'REVENUE', category: 'Other Revenue', statementSection: 'OTHER_REVENUE', isSystem: true },
  { code: '4400', name: 'Transport Fee Revenue', type: 'REVENUE', category: 'Operating Revenue', statementSection: 'OPERATING_REVENUE', isSystem: true },
  { code: '4500', name: 'Uniform Fee Revenue', type: 'REVENUE', category: 'Operating Revenue', statementSection: 'OPERATING_REVENUE', isSystem: true },
  { code: '4600', name: 'Levy Revenue', type: 'REVENUE', category: 'Operating Revenue', statementSection: 'OPERATING_REVENUE', isSystem: true },
  { code: '4700', name: 'Activity Fee Revenue', type: 'REVENUE', category: 'Operating Revenue', statementSection: 'OPERATING_REVENUE', isSystem: true },
  { code: '4800', name: 'Other Fee Revenue', type: 'REVENUE', category: 'Operating Revenue', statementSection: 'OPERATING_REVENUE', isSystem: true },
  { code: '4900', name: 'Scholarships & Discounts Allowed', type: 'REVENUE', category: 'Contra Revenue', statementSection: 'CONTRA_REVENUE', isSystem: true },
  { code: '4910', name: 'Library Fine Waivers', type: 'REVENUE', category: 'Contra Revenue', statementSection: 'CONTRA_REVENUE', isSystem: true },
  // New: expenses
  { code: '5010', name: 'Employer Pension Contribution', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5020', name: 'Other Employer Statutory Costs', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5400', name: 'Bank & Mobile-Money Charges', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5910', name: 'Bad Debts & Write-offs', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5920', name: 'Asset Advance Write-offs', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5990', name: 'Reconciliation Differences', type: 'EXPENSE', category: 'Other Expense', statementSection: 'OTHER_EXPENSE', isSystem: true },
  // [P8-05] Fixed assets (migration 20270113010000)
  { code: '1400', name: 'Fixed Assets at Cost', type: 'ASSET', category: 'Non-Current Assets', statementSection: 'NON_CURRENT_ASSET', isSystem: true },
  { code: '1410', name: 'Accumulated Depreciation', type: 'ASSET', category: 'Non-Current Assets', statementSection: 'NON_CURRENT_ASSET', isSystem: true },
  { code: '4950', name: 'Gain on Disposal of Assets', type: 'REVENUE', category: 'Other Revenue', statementSection: 'OTHER_REVENUE', isSystem: true },
  { code: '4960', name: 'Donated Assets', type: 'REVENUE', category: 'Other Revenue', statementSection: 'OTHER_REVENUE', isSystem: true },
  { code: '5500', name: 'Depreciation Expense', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5510', name: 'Loss on Disposal of Assets', type: 'EXPENSE', category: 'Other Expense', statementSection: 'OTHER_EXPENSE', isSystem: true },
  // [P8-06] Inventory valuation (migration 20270113020000)
  { code: '1210', name: 'Stores Inventory', type: 'ASSET', category: 'Current Assets', statementSection: 'CURRENT_ASSET', isSystem: true },
  { code: '2400', name: 'Goods Received Not Invoiced', type: 'LIABILITY', category: 'Current Liabilities', statementSection: 'CURRENT_LIABILITY', isSystem: true },
  { code: '5310', name: 'Inventory Consumed', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
  { code: '5930', name: 'Inventory Losses', type: 'EXPENSE', category: 'Operating Expense', statementSection: 'OPERATING_EXPENSE', isSystem: true },
]

// ─────────────────────────────────────────────────────────
//  THE POSTING MAP  (Part 3 §5.2)
//  A posting rule names a KEY ("where the tuition fee revenue goes"), never a code. The map says which account the
//  key points to today; changing it is proposed by Finance and approved by High Rank, and affects new postings only.
// ─────────────────────────────────────────────────────────

export interface MappingRule {
  /** Plain-language name shown on the Posting Map screen. */
  label: string
  /** The kind of account the key must point to. */
  type: LedgerAccountType
  /** When set, the account's statement section must be one of these. */
  sections?: readonly StatementSection[]
  /** The account the key points to at the start. Also what the code uses while `finance.v2.accountsRegistry` is off. */
  defaultCode: string
}

const REVENUE_SECTIONS = ['OPERATING_REVENUE', 'OTHER_REVENUE'] as const
const CONTRA_SECTIONS = ['CONTRA_REVENUE'] as const

export const ACCOUNT_MAPPING_RULES = {
  // Revenue
  'REVENUE.FEE.TUITION':   { label: 'Tuition fee revenue',        type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4000' },
  'REVENUE.FEE.BOARDING':  { label: 'Boarding fee revenue',       type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4100' },
  'REVENUE.FEE.EXAM':      { label: 'Exam fee revenue',           type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4200' },
  'REVENUE.FEE.TRANSPORT': { label: 'Transport fee revenue',      type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4400' },
  'REVENUE.FEE.UNIFORM':   { label: 'Uniform fee revenue',        type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4500' },
  'REVENUE.FEE.LEVY':      { label: 'Levy revenue',               type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4600' },
  'REVENUE.FEE.ACTIVITY':  { label: 'Activity fee revenue',       type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4700' },
  'REVENUE.FEE.OTHER':     { label: 'Other fee revenue',          type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4800' },
  'REVENUE.PENALTY':       { label: 'Late payment penalty revenue', type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4310' },
  'REVENUE.LIBRARY_FINE':  { label: 'Library fine revenue',       type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4300' },
  'REVENUE.LOAN_INTEREST': { label: 'Staff loan interest income', type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4350' },
  'CONTRA.SCHOLARSHIP':    { label: 'Scholarships and discounts allowed', type: 'REVENUE', sections: CONTRA_SECTIONS, defaultCode: '4900' },
  'CONTRA.FINE_WAIVER':    { label: 'Library fine waivers',       type: 'REVENUE', sections: CONTRA_SECTIONS, defaultCode: '4910' },
  // Receivables and other assets
  'AR.STUDENT':            { label: 'Student fees receivable',    type: 'ASSET', defaultCode: '1100' },
  'AR.FINE':               { label: 'Library fines receivable',   type: 'ASSET', defaultCode: '1110' },
  'AR.SPONSOR':            { label: 'Sponsors receivable',        type: 'ASSET', defaultCode: '1120' },
  'ASSET.LOAN_RECEIVABLE': { label: 'Staff loans receivable',     type: 'ASSET', defaultCode: '1150' },
  'ASSET.ADVANCES':        { label: 'Advances and prepayments',   type: 'ASSET', defaultCode: '1160' },
  'ASSET.IN_TRANSIT':      { label: 'Transfers in transit',       type: 'ASSET', defaultCode: '1390' },
  'ASSET.LEGACY_CASH':     { label: 'Cash and bank, not yet allocated to a payment account (legacy)', type: 'ASSET', defaultCode: '1000' },
  // Liabilities
  'LIAB.AP':               { label: 'Accounts payable, suppliers', type: 'LIABILITY', defaultCode: '2000' },
  'LIAB.SALARIES':         { label: 'Salaries payable (net pay)', type: 'LIABILITY', defaultCode: '2100' },
  'LIAB.PAYE':             { label: 'PAYE payable',               type: 'LIABILITY', defaultCode: '2110' },
  'LIAB.PENSION_EE':       { label: 'Pension payable, employee',  type: 'LIABILITY', defaultCode: '2120' },
  'LIAB.PENSION_ER':       { label: 'Pension payable, employer',  type: 'LIABILITY', defaultCode: '2121' },
  'LIAB.STATUTORY_OTHER':  { label: 'Other statutory payables, employer', type: 'LIABILITY', defaultCode: '2130' },
  'LIAB.STUDENT_CREDIT':   { label: 'Student credit liability',   type: 'LIABILITY', defaultCode: '2200' },
  'LIAB.DEFERRED_INCOME':  { label: 'Deferred fee income',        type: 'LIABILITY', defaultCode: '2210' },
  'LIAB.REFUNDS_PAYABLE':  { label: 'Refunds payable',            type: 'LIABILITY', defaultCode: '2250' },
  'LIAB.SPONSOR_ADVANCE':  { label: 'Sponsor funds received in advance', type: 'LIABILITY', defaultCode: '2300' },
  'LIAB.SUSPENSE':         { label: 'Suspense, unidentified receipts', type: 'LIABILITY', defaultCode: '2900' },
  // Equity
  'EQUITY.OPENING':        { label: 'Opening balance equity',     type: 'EQUITY', defaultCode: '3100' },
  'EQUITY.TRANSITION':     { label: 'Accrual transition adjustment', type: 'EQUITY', defaultCode: '3200' },
  'EQUITY.RETAINED':       { label: 'Retained surplus',           type: 'EQUITY', defaultCode: '3000' },
  // Expenses
  'EXPENSE.PAYROLL':       { label: 'Staff salaries expense',     type: 'EXPENSE', defaultCode: '5000' },
  'EXPENSE.EMPLOYER_PENSION': { label: 'Employer pension contribution', type: 'EXPENSE', defaultCode: '5010' },
  'EXPENSE.EMPLOYER_OTHER':   { label: 'Other employer statutory costs', type: 'EXPENSE', defaultCode: '5020' },
  'EXPENSE.BANK_CHARGES':  { label: 'Bank and mobile-money charges', type: 'EXPENSE', defaultCode: '5400' },
  'EXPENSE.BAD_DEBT':      { label: 'Bad debts and write-offs',   type: 'EXPENSE', defaultCode: '5910' },
  'EXPENSE.ADVANCE_WRITEOFF': { label: 'Asset advance write-offs', type: 'EXPENSE', defaultCode: '5920' },
  'EXPENSE.RECON_DIFF':    { label: 'Reconciliation differences', type: 'EXPENSE', defaultCode: '5990' },
  // Manual expenses by category. There is no SALARIES key: a manual expense in that category keeps posting to
  // EXPENSE.PAYROLL, as it always has, until P5 stops manual salary expenses (X-32).
  'EXPENSE.CATEGORY.UTILITIES':     { label: 'Utilities expense',     type: 'EXPENSE', defaultCode: '5100' },
  'EXPENSE.CATEGORY.MAINTENANCE':   { label: 'Maintenance expense',   type: 'EXPENSE', defaultCode: '5200' },
  'EXPENSE.CATEGORY.PROCUREMENT':   { label: 'Procurement expense',   type: 'EXPENSE', defaultCode: '5300' },
  'EXPENSE.CATEGORY.LIBRARY':       { label: 'Library expense',       type: 'EXPENSE', defaultCode: '5900' },
  'EXPENSE.CATEGORY.TRANSPORT':     { label: 'Transport expense',     type: 'EXPENSE', defaultCode: '5900' },
  'EXPENSE.CATEGORY.MISCELLANEOUS': { label: 'Miscellaneous expense', type: 'EXPENSE', defaultCode: '5900' },
  // [P8-05] Fixed assets
  'ASSET.FIXED_COST':             { label: 'Fixed assets at cost',          type: 'ASSET', defaultCode: '1400' },
  'ASSET.ACCUM_DEPRECIATION':     { label: 'Accumulated depreciation',      type: 'ASSET', defaultCode: '1410' },
  'REVENUE.ASSET_DISPOSAL_GAIN':  { label: 'Gain on disposal of assets',    type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4950' },
  'REVENUE.DONATED_ASSETS':       { label: 'Donated assets',                type: 'REVENUE', sections: REVENUE_SECTIONS, defaultCode: '4960' },
  'EXPENSE.DEPRECIATION':         { label: 'Depreciation expense',          type: 'EXPENSE', defaultCode: '5500' },
  'EXPENSE.ASSET_DISPOSAL_LOSS':  { label: 'Loss on disposal of assets',    type: 'EXPENSE', defaultCode: '5510' },
  // [P8-06] Inventory valuation
  'ASSET.INVENTORY':              { label: 'Stores inventory',              type: 'ASSET', defaultCode: '1210' },
  'LIAB.GRNI':                    { label: 'Goods received not invoiced',   type: 'LIABILITY', defaultCode: '2400' },
  'EXPENSE.INVENTORY_CONSUMED':   { label: 'Inventory consumed',            type: 'EXPENSE', defaultCode: '5310' },
  'EXPENSE.INVENTORY_LOSS':       { label: 'Inventory losses and write-offs', type: 'EXPENSE', defaultCode: '5930' },
} as const satisfies Record<string, MappingRule>

export type AccountMappingKey = keyof typeof ACCOUNT_MAPPING_RULES
export const ACCOUNT_MAPPING_KEYS = Object.keys(ACCOUNT_MAPPING_RULES) as AccountMappingKey[]

export function isAccountMappingKey(value: string): value is AccountMappingKey {
  return Object.prototype.hasOwnProperty.call(ACCOUNT_MAPPING_RULES, value)
}

/** The account a key points to while the registry flag is off (and at the start). */
export function defaultCodeFor(key: AccountMappingKey): string {
  return ACCOUNT_MAPPING_RULES[key].defaultCode
}

/** The group a key belongs to on the Posting Map screen: the part before the first dot. */
export function mappingGroup(key: string): string {
  return key.split('.')[0] ?? key
}

export interface MappingTarget {
  code?: string
  type: string
  statementSection: string | null
  isActive: boolean
  isPostable: boolean
}

/**
 * Why this account cannot serve this key, in words the person can read; `null` when it can. Used when a change is
 * proposed, again when it is approved, and again every time a posting resolves the key.
 */
export function mappingTargetProblem(key: AccountMappingKey, account: MappingTarget): string | null {
  const rule: MappingRule = ACCOUNT_MAPPING_RULES[key]
  const name = account.code ? `Account ${account.code}` : 'This account'
  if (account.type !== rule.type) {
    const article = (word: string) => (/^[aeiou]/i.test(word) ? 'an' : 'a')
    const have = account.type.toLowerCase()
    const need = rule.type.toLowerCase()
    return `${name} is ${article(have)} ${have} account; "${rule.label}" needs ${article(need)} ${need} account.`
  }
  if (rule.sections && (!account.statementSection || !(rule.sections as readonly string[]).includes(account.statementSection))) {
    const wanted = rule.sections.map((s) => SECTION_LABELS[s].toLowerCase()).join(' or ')
    return `${name} is not reported as ${wanted}, which "${rule.label}" needs.`
  }
  if (!account.isPostable) return `${name} is a heading and cannot take postings.`
  if (!account.isActive) return `${name} is not active.`
  return null
}
