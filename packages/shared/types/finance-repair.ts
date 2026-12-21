/**
 * packages/shared/types/finance-repair.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.3 repair classes, §5.4 outputs of a scan; D-05).
 * [PURPOSE]: What a historical-repair scan reports and what the Repair console reads. A scan writes nothing but its own
 *   report; money is exact decimal text.
 */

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
