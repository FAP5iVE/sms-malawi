/**
 * packages/shared/types/finance-control.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-04 (Part 5 §4.14 Control Centre; §4.15 audit trail; Part 4 INV-27..29).
 * [PURPOSE]: What the Control Centre screen and the audit trail read. Money is exact decimal text.
 */

export type HeadlineTone = 'good' | 'attention' | 'bad' | 'unknown'

export interface ControlCentreSummary {
  generatedAt: string
  /** Everything unresolved in the queue, by severity. */
  exceptions: { total: number; bySeverity: Partial<Record<'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL', number>> }
  /** The last scheduled integrity run; null if it has never run. */
  integrity: { lastRunAt: string | null; problemsFound: number | null }
  ledger: { trialBalanced: boolean; trialDifference: string; balanceSheetBalanced: boolean; balanceSheetDifference: string }
  controlAccounts: { accruing: boolean; checked: number; differing: number; notChecked: number }
  periods: {
    /** The month holding today: its state. Null when no months are set up. */
    current: { id: string; startDate: string; status: 'OPEN' | 'SOFT_CLOSED' | 'CLOSED' } | null
    /** Months that ended and are not closed yet. */
    overdueToClose: number
  }
  waiting: ControlCentreWaiting
}

/** Work that is waiting on somebody. A null part belongs to a rule that is not switched on. */
export interface ControlCentreWaiting {
  /** Register rows not yet in the ledger, including failed ones. */
  postings: number
  /** Statement lines with no match, and accounts not reconciled up to the last month end. */
  bank: { unmatchedLines: number; unreconciledAccounts: number; through: string } | null
  /** Pension, PAYE and other payroll remittances not paid in full. */
  statutory: { open: number; overdue: number; amount: string }
  /** Locked payroll runs with salaries not yet paid out. */
  payroll: { runs: number; amount: string } | null
  /** Expenses above the evidence threshold with no receipt attached. */
  missingEvidence: number
}

export type AuditChainVerdict =
  | { ok: true; checked: number; verifiedAt: string }
  | { ok: false; checked: number; brokenAt: number; reason: 'GAP' | 'LINK' | 'CONTENT'; verifiedAt: string }

export interface AuditTrailRow {
  seq: number
  occurredAt: string
  actorUid: string
  actorName: string | null
  actorRole: string
  action: string
  entityType: string
  entityId: string
  reason: string | null
  /** What changed, as stored (sensitive values are masked when written). */
  before: unknown
  after: unknown
}

export interface AuditTrailPage {
  rows: AuditTrailRow[]
  /** Pass as `beforeSeq` for the next, older page; null on the last page. */
  nextBeforeSeq: number | null
}

/** What the trail can be narrowed to: everyone and every kind of record that appears on it. */
export interface AuditTrailOptions {
  people: Array<{ uid: string; name: string }>
  recordTypes: string[]
}

// ─── Go-live  [P9-06] ────────────────────────────────────────────────────────

export type GoLiveRole = 'finance' | 'high_rank'

/** The UAT scripts of Part 6 §6.4 (docs/finance-hardening/runbooks/uat-scripts.md), and who confirms each. */
export const UAT_SCRIPTS = [
  { id: 'counter', title: 'Counter day', roles: ['finance'] },
  { id: 'approvals', title: 'Approvals day', roles: ['high_rank'] },
  { id: 'procurement', title: 'Procurement to payment', roles: ['finance'] },
  { id: 'payroll', title: 'Payroll month', roles: ['finance', 'high_rank'] },
  { id: 'library', title: 'Library fines', roles: ['finance'] },
  { id: 'month-end', title: 'Month end', roles: ['finance', 'high_rank'] },
  { id: 'audit', title: 'Audit and Admin', roles: ['high_rank'] },
] as const satisfies ReadonlyArray<{ id: string; title: string; roles: readonly GoLiveRole[] }>

export const uatScriptsFor = (role: GoLiveRole) => UAT_SCRIPTS.filter((s) => (s.roles as readonly string[]).includes(role))

export interface GoLiveCheck {
  id: string
  label: string
  /** A `blocker` that is not ok stops sign-off; a `warning` is shown and does not. */
  level: 'blocker' | 'warning'
  ok: boolean
  detail: string
}

export interface GoLiveSignoffView {
  id: string
  role: GoLiveRole
  signedByUid: string
  signedByName: string | null
  signedAt: string
  backupReference: string
  note: string | null
}

export interface GoLiveStatus {
  generatedAt: string
  checks: GoLiveCheck[]
  ready: boolean
  signoffs: GoLiveSignoffView[]
  /** Both signatures are in force and nothing blocks. */
  live: boolean
}

// ─── CORRECTIONS  [P9-07] ────────────────────────────────
export const CORRECTION_KIND_LABELS = {
  EXPENSE_REVERSAL: 'Expense reversal',
  VOUCHER_REVERSAL: 'Payment voucher reversal',
  MANUAL_JOURNAL: 'Manual journal',
  JOURNAL_REVERSAL: 'Journal reversal',
} as const
export type CorrectionKind = keyof typeof CORRECTION_KIND_LABELS
export type CorrectionStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

export interface CorrectionLineView {
  accountCode: string
  accountName: string
  debit: number
  credit: number
  memo: string | null
}

export interface CorrectionView {
  id: string
  kind: CorrectionKind
  status: CorrectionStatus
  title: string
  amount: number
  reason: string
  requestedByUid: string
  requestedByName: string | null
  requestedAt: string
  decidedByName: string | null
  decidedAt: string | null
  decisionNotes: string | null
  /** Manual journals only. */
  entryDate: string | null
  lines: CorrectionLineView[]
  /** An approved manual journal that has no reversal open or done. */
  canRequestReversal: boolean
}

export interface JournalAccountChoice {
  code: string
  name: string
  type: string
}
