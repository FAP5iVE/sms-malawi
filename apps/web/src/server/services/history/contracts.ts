/**
 * apps/web/src/server/services/history/contracts.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.1; contracts C1 to C3 (docs/historical-continuity/07-parallel-delivery-contract.md §6).
 * [PURPOSE]: The shapes Historical Continuity hands to Student 360. Student 360 owns the real types; these are HC's
 *   copies so the two lanes can be built without importing each other. The integration tasks (INT-1, 3, 6) adapt them
 *   to whatever Student 360 ships.
 */
import type { Prisma } from '@prisma/client'
import type { UserRole } from '@shared/types/roles'

/** The shared Prisma client, or the client of a transaction in progress. */
export type HistoryDb = Prisma.TransactionClient

// ─── C1: timeline sources ───────────────────────────────────────────────────

/** Copied from the Student 360 plan, Part 4 §9. */
export interface TimelineEvent {
  /** "<source>:<rowId>:<type>" */
  id: string
  at: Date
  chapter: string
  type: string
  title: string
  summary?: string
  actor?: { role: string }
  href?: string
}

export interface TimelineViewer {
  uid: string
  role: UserRole
}

export interface TimelineSourceContext {
  db: HistoryDb
  studentId: string
  viewer: TimelineViewer
  /** Only events older than this. */
  before?: Date
  limit: number
}

/** Returns the newest `limit + 1` events older than `before`, so the caller can tell whether more exist. */
export type TimelineSource = (context: TimelineSourceContext) => Promise<TimelineEvent[]>

// ─── C2: integrity checks ───────────────────────────────────────────────────

export interface IntegrityCheck {
  /** IC-15 to IC-18. IC-01 to IC-14 belong to Student 360. */
  code: string
  title: string
  severity: 'high' | 'medium'
  run(db: HistoryDb): Promise<{ count: number; sampleIds: string[] }>
}

// ─── C3: retention ──────────────────────────────────────────────────────────

export interface RetentionRow {
  table: string
  /** The Student 360 D-22 rule this table follows. HC adds no periods of its own. */
  rule: string
  eligibleCount: number
  totalCount: number
}

/** The students Student 360 has found past a period (INT-6). HC counts its own rows for them. */
export interface RetentionDue {
  /** Left or graduated 2 years ago or more: support needs, welfare and case free text. */
  welfare: string[]
  /** The same, less those who still owe fees: guardian contact details and old identity values. */
  contacts: string[]
}

export type RetentionContribution = (db: HistoryDb, due?: RetentionDue) => Promise<RetentionRow[]>
