/**
 * packages/shared/types/finance-period-close.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-03 (A2-MC-09; Part 3 §7.2 close prerequisites; Part 4 §12.2; SM-19).
 * [PURPOSE]: What the period close checklist and the close actions send and return.
 *   Money is exact decimal text. A day is YYYY-MM-DD, the Africa/Blantyre calendar day.
 */

export type CloseItemKey =
  | 'PERIOD_ENDED'
  | 'RECONCILED'
  | 'EXCEPTIONS'
  | 'DEFERRED_INCOME'
  | 'PAYROLL'
  | 'INTEGRITY'
  | 'TRIAL_BALANCE'
  | 'EARLIER_OPEN'

/** PASS: nothing to do. FAIL: stops the close. WARN: shown, never stops. NOT_APPLICABLE: the feature is off or empty. */
export type CloseItemStatus = 'PASS' | 'FAIL' | 'WARN' | 'NOT_APPLICABLE'

export interface CloseChecklistItem {
  key: CloseItemKey
  label: string
  status: CloseItemStatus
  /** Whether a FAIL on this item stops the close. */
  blocking: boolean
  /** One sentence: what was found. */
  detail: string
  /** The finance screen where it is put right (a tab key of the Finances page). */
  screen: 'reconciliation' | 'control' | 'receivables' | 'payroll' | 'ledger' | 'periods'
}

export type CloseStatus = 'OPEN' | 'SOFT_CLOSED' | 'CLOSED'

export interface UnpaidPayrollRun {
  runId: string
  month: number
  year: number
  version: number
  /** Net pay still to pay out or waiting for confirmation. */
  toPay: string
}

export interface CloseChecklist {
  periodId: string
  startDate: string
  endDate: string
  status: CloseStatus
  items: CloseChecklistItem[]
  /** Payroll runs that are locked but not fully paid out: the close needs each one accepted by name. */
  unpaidPayrollRuns: UnpaidPayrollRun[]
  /** Soft close only needs the period to have ended. */
  canSoftClose: boolean
  /** Every blocking item passes (accepted unpaid payroll counts as passing only at the close itself). */
  canClose: boolean
  blockers: string[]
  evaluatedAt: string
  /** SoD-11: closing needs a reason when the person prepared the last open reconciliation or manual journal. */
  preparedBySelf: { reconciliations: number; manualJournals: number } | null
}

export interface AcceptedUnpaidRun {
  runId: string
  note: string
  toPay: string
}

export interface ClosePeriodInput {
  /** Each locked run that is not fully paid, accepted as unpaid with a note. */
  acceptUnpaidRuns?: Array<{ runId: string; note: string }>
  /** Required when SoD-11 applies (the closer prepared something in the period). */
  overrideReason?: string
}

export interface PeriodCloseResult {
  periodId: string
  status: CloseStatus
  snapshots?: number
  closedAt?: string
}

/** The balances of one account over a closed period. Closing balance is debits minus credits, like the trial balance. */
export interface PeriodSnapshotRow {
  accountId: string
  code: string
  name: string
  openingBalance: string
  debits: string
  credits: string
  closingBalance: string
}

export interface PeriodCloseReport {
  period: { id: string; startDate: string; endDate: string; status: CloseStatus; fiscalYear: number }
  closedBy: string | null
  closedAt: string | null
  checklist: Array<Pick<CloseChecklistItem, 'key' | 'label' | 'status' | 'detail'>>
  acceptedUnpaid: AcceptedUnpaidRun[]
  overrideReason: string | null
  totals: { debits: string; credits: string; revenue: string; expenses: string; result: string }
  snapshots: PeriodSnapshotRow[]
}
