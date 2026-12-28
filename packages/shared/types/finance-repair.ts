/**
 * packages/shared/types/finance-repair.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.3 repair classes, §5.4 outputs of a scan; D-05).
 * [PURPOSE]: What a historical-repair scan reports and what the Repair console reads. A scan writes nothing but its own
 *   report; money is exact decimal text.
 */

import type { FinanceV2Module } from './settings'

/** A: mechanical and verifiable. B: needs approval and creates adjusting entries. C: manual review, never auto-corrected. */
export type RepairClass = 'A' | 'B' | 'C'

export type RepairRuleId =
  | 'RA-1' | 'RA-2' | 'RA-3' | 'RA-4' | 'RA-5' | 'RA-6' | 'RA-7'
  | 'RB-1' | 'RB-2' | 'RB-3' | 'RB-4' | 'RB-5' | 'RB-6' | 'RB-7' | 'RB-8' | 'RB-10'
  | 'RC-1' | 'RC-2' | 'RC-3' | 'RC-4' | 'RC-5' | 'RC-6' | 'RC-7'

/** Who should look at a finding that cannot be corrected by rule. */
export type RepairOwner = 'Finance' | 'High Rank' | 'HR' | 'Library' | 'Procurement'

/** The entry a Class B correction would post, shown for review only. Nothing is posted by a scan. */
export interface ProposedRepairEntry {
  entryKind: 'BACKFILL' | 'REVERSAL' | 'RECLASSIFICATION'
  entryDate: string | null
  lines: Array<{ accountCode: string; debit?: string; credit?: string; description: string }>
}

export interface RepairItem {
  /** The record concerned (payment id, invoice id, payroll run id, a month...). */
  sourceType: string
  sourceId: string
  amount: string | null
  /** When the record happened, so the reviewer can place it. */
  occurredAt: string | null
  /** Rule-specific facts: the reference looked for, the amounts compared, the candidates found. */
  evidence: Record<string, unknown>
  proposed?: ProposedRepairEntry
}

export interface RepairRuleResult {
  id: RepairRuleId
  class: RepairClass
  title: string
  /** What the rule does when it is applied (P9-02 onward). A scan never does it. */
  action: string
  /** Who looks at a finding that is not corrected by rule. */
  owner: RepairOwner
  /** Exact count of records matched. */
  count: number
  /** Sum of the amounts matched, when the rule has an amount; null otherwise. */
  amount: string | null
  /** For a rule that reads several kinds of record: how many of each (by `sourceType`). */
  breakdown: Record<string, number> | null
  /** The first records matched, at most `RepairScanReport.itemLimit`. */
  items: RepairItem[]
  /** True when `count` is larger than the items listed. */
  truncated: boolean
  /** Said when the count is a floor rather than exact (a check that stops at a limit); otherwise null. */
  note: string | null
  /** True when the rule could not be checked; `error` says why. Its count is then not a "none found". */
  failed: boolean
  error: string | null
}

export interface RepairControlDifference {
  account: string
  label: string
  status: 'AGREES' | 'DIFFERS' | 'NOT_CHECKED'
  /** Ledger less sub-ledger, exact text; null when not checked. */
  difference: string | null
}

export interface RepairScanTotals {
  rules: number
  failed: number
  byClass: Record<RepairClass, { rulesWithFindings: number; records: number }>
}

export interface RepairScanReport {
  /** Rises when the rules change, so two reports are never compared as if they used the same rules. */
  rulesVersion: number
  generatedAt: string
  itemLimit: number
  totals: RepairScanTotals
  rules: RepairRuleResult[]
  /** Control accounts against their sub-ledgers as they stand BEFORE any repair (Part 6 §5.4). */
  controlAccountsBefore: { cutoverApplied: boolean; differences: RepairControlDifference[] }
  /** Balance of the legacy cash account 1000 (debits less credits), the input to RB-10. Null when RB-10 could not be checked. */
  legacyCashBalance: string | null
}

/** One row of the list of scans. */
export interface RepairScanSummary {
  id: string
  scanNumber: number
  createdAt: string
  createdByUid: string
  createdByName: string | null
  rulesVersion: number
  reportHash: string
  totals: RepairScanTotals
}

export interface RepairScanDetail extends RepairScanSummary {
  report: RepairScanReport
  /** False when the stored report no longer hashes to `reportHash`: it must not be relied on. */
  hashVerified: boolean
}

export interface RepairScanList {
  scans: RepairScanSummary[]
}

// ─── [P9-02..06] Repair batches: the dry run, its approval, application, verification and reversal ──────────────────

export type RepairBatchClass = 'A' | 'B' | 'CUTOVER'
export type RepairBatchStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'APPLIED' | 'REJECTED' | 'CANCELLED' | 'REVERSED'
export type RepairItemStatus = 'PLANNED' | 'APPLIED' | 'SKIPPED' | 'REVERSED'

/** A rule a batch can carry. RB-9 is the accrual cutover (P9-04), RB-10 the legacy cash reclassification (P9-05). */
export type RepairBatchRuleId =
  | 'RA-1' | 'RA-2' | 'RA-3' | 'RA-4' | 'RA-5' | 'RA-6' | 'RA-7'
  | 'RB-1' | 'RB-2' | 'RB-3' | 'RB-4' | 'RB-5' | 'RB-6' | 'RB-7' | 'RB-8' | 'RB-9' | 'RB-10'

/** The rules a person prepares a batch from. RB-9 is the cutover, which has its own step. */
export type PreparableRuleId = Exclude<RepairBatchRuleId, 'RB-9'>

/** The order rules are applied in inside one batch: a later rule may rely on an earlier one. */
export const CLASS_A_RULES: readonly PreparableRuleId[] = ['RA-1', 'RA-2', 'RA-3', 'RA-4', 'RA-5', 'RA-6', 'RA-7']
export const CLASS_B_RULES: readonly PreparableRuleId[] = ['RB-1', 'RB-2', 'RB-3', 'RB-4', 'RB-5', 'RB-6', 'RB-7', 'RB-8', 'RB-10']
/** Rules that post only what a person attests, with a document. */
export const ATTESTED_RULES: readonly RepairBatchRuleId[] = ['RB-6', 'RB-7', 'RB-8', 'RB-10']

/** One posting an item would make, shown before anyone approves it. */
export interface RepairPostingPreview {
  date: string
  reference: string
  description: string
  lines: Array<{ accountCode: string; debit?: string; credit?: string; description: string }>
}

export interface RepairBatchItemView {
  id: string
  seq: number
  ruleId: RepairBatchRuleId
  sourceType: string
  sourceId: string
  amount: string
  /** What the item does, in words. */
  summary: string
  postings: RepairPostingPreview[]
  status: RepairItemStatus
  /** Why it was skipped, when it was. */
  message: string | null
}

export interface RepairBatchSummary {
  id: string
  batchNumber: number
  scanId: string
  scanNumber: number
  repairClass: RepairBatchClass
  ruleIds: RepairBatchRuleId[]
  status: RepairBatchStatus
  cutoverDate: string | null
  itemCount: number
  totalAmount: string
  preparedByUid: string
  preparedByName: string | null
  preparedAt: string
  decidedByName: string | null
  decidedAt: string | null
  decisionNote: string | null
  appliedByName: string | null
  appliedAt: string | null
  backupReference: string | null
  reversedByName: string | null
  reversedAt: string | null
  reversalReason: string | null
}

/** What was checked after a batch was applied or reversed (Part 6 §5.5). */
export interface RepairVerification {
  checkedAt: string
  applied: number
  skipped: number
  trialBalance: { debit: string; credit: string; balanced: boolean }
  controlAccounts: RepairControlDifference[]
  cutoverApplied: boolean
  legacyCashBalance: string
  auditChain: { ok: boolean; checked: number; reason: string | null }
  /** Records still found by the batch's own rules afterwards. */
  remaining: Array<{ ruleId: string; count: number; failed: boolean }>
}

/** [P9-04] The finance modules that must be on for the cutover, by the names the rollout screen uses. */
export const CUTOVER_MODULES = ['accountsRegistry', 'receivables', 'fines', 'payroll', 'loans'] as const satisfies readonly FinanceV2Module[]
export const CUTOVER_MODULE_NAMES: Record<(typeof CUTOVER_MODULES)[number], string> = {
  accountsRegistry: 'Payment accounts', receivables: 'Receivables', fines: 'Library fines', payroll: 'Payroll', loans: 'Staff loans',
}

/** One condition of the cutover, passed or not, with why. */
export interface CutoverCheck {
  id: 'modules' | 'date' | 'once' | 'batches' | 'repairs'
  label: string
  passed: boolean
  detail: string
}

/** Where the cutover stands, before anyone prepares it. */
export interface CutoverStatus {
  /** The date the figures below were checked for. */
  date: string
  checks: CutoverCheck[]
  /** Records whose figures do not add up; the first ones, with `blockerCount` the exact number. */
  blockers: Array<{ sourceId: string; evidence: string }>
  blockerCount: number
  applied: { batchNumber: number; cutoverDate: string } | null
  openBatch: { id: string; batchNumber: number; status: RepairBatchStatus } | null
}

/** What the cutover entries would do to the books, shown to the person who approves them. */
export interface CutoverEffect {
  accounts: Array<{ code: string; name: string; debit: string; credit: string }>
  /** Each control account against its sub-ledger, now and after the cutover. */
  controlAccounts: Array<{
    code: string; name: string; ledgerNow: string; ledgerAfter: string; subLedgerAfter: string; differenceAfter: string
  }>
}

export interface RepairBatchDetail extends RepairBatchSummary {
  /** For a cutover that is not applied yet; null otherwise. */
  cutoverEffect: CutoverEffect | null
  items: RepairBatchItemView[]
  /** Items listed; `itemCount` is the exact number. */
  itemsTruncated: boolean
  verification: RepairVerification | null
}

export interface RepairBatchList {
  batches: RepairBatchSummary[]
}

/** What preparing a batch gave: the batch, unless nothing could be repaired by rule. */
export interface RepairPrepareResult {
  batchId: string | null
  itemCount: number
  /** Findings added to the manual-review list instead. */
  reviewCount: number
}

export interface RepairReviewItemView {
  id: string
  ruleId: string
  sourceType: string
  sourceId: string
  amount: string
  evidence: string
  status: 'OPEN' | 'RESOLVED'
  assigneeUid: string | null
  assigneeName: string | null
  resolutionNote: string | null
  resolvedByName: string | null
  resolvedAt: string | null
  createdAt: string
}

export interface RepairReviewList {
  items: RepairReviewItemView[]
  open: number
}

export interface RepairReviewAssignee {
  uid: string
  name: string
}

/** Where the historical repair stands, for the P9-06 sign-off. */
export interface RepairStatusReport {
  generatedAt: string
  /** The newest scan, or null when none was run. */
  latestScan: { id: string; scanNumber: number; createdAt: string; totals: RepairScanTotals } | null
  batches: Record<RepairBatchStatus, number>
  openReviewItems: number
  cutover: { applied: boolean; date: string | null }
  verification: RepairVerification
  /** Every check of the sign-off sheet, each passed or not, with why. */
  checks: Array<{ id: string; label: string; passed: boolean; detail: string }>
  enforcement: Array<{ name: string; state: 'IN_PLACE' | 'BLOCKED' | 'MISSING'; detail: string }>
}
