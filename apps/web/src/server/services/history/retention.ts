/**
 * apps/web/src/server/services/history/retention.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.1; contract C3.
 * [PURPOSE]: Which Student 360 retention rule each HC table follows, for INT-6 to feed into the retention review.
 *   It only counts; nothing here (or anywhere in either plan) deletes. Each task adds the row for its own table.
 */
import 'server-only'
import type { RetentionContribution } from './contracts'

export const retentionContribution: RetentionContribution = async (db) => [
  { table: 'academic_policy_revisions', rule: 'school configuration: kept', eligibleCount: 0, totalCount: await db.academicPolicyRevision.count() },
  { table: 'student_documents', rule: 'permanent academic record: kept', eligibleCount: 0, totalCount: await db.studentDocument.count() },
  { table: 'academic_terms', rule: 'school configuration: kept', eligibleCount: 0, totalCount: await db.academicTerm.count() },
  // The free-text note on a correction is nulled by Student 360's redaction step, once that runbook exists.
  { table: 'attendance_corrections', rule: 'with attendance (academic record): kept', eligibleCount: 0, totalCount: await db.attendanceCorrection.count() },
  // Nothing is eligible until Student 360 records when a student left for good; INT-6 counts them from that.
  { table: 'student_identity_revisions', rule: 'with guardian contact cards: values removed 2 years after exit', eligibleCount: 0, totalCount: await db.studentIdentityRevision.count() },
  { table: 'term_result_revisions', rule: 'permanent academic record: kept', eligibleCount: 0, totalCount: await db.termResultRevision.count() },
  // Counts the needs that have ended, which is what Historical Continuity added to this table.
  { table: 'student_support_needs', rule: 'with support needs: enrolled + 2 years after exit, then free text redacted', eligibleCount: 0, totalCount: await db.studentSupportNeed.count({ where: { endedAt: { not: null } } }) },
]
