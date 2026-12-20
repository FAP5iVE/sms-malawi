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
  controlAccounts: { cutoverApplied: boolean; checked: number; differing: number; notChecked: number }
  periods: {
    /** The month holding today: its state. Null when no months are set up. */
    current: { id: string; startDate: string; status: 'OPEN' | 'SOFT_CLOSED' | 'CLOSED' } | null
    /** Months that ended and are not closed yet. */
    overdueToClose: number
  }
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
