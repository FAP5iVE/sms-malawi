/**
 * apps/web/src/server/services/history/retention.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.1; contract C3. Eligible counts wired by INT-6.
 * [PURPOSE]: Which Student 360 retention rule each HC table follows, for the retention review.
 *   It only counts; nothing here (or anywhere in either plan) deletes. Each task adds the row for its own table.
 *   Student 360 says who is past a period; this counts the HC rows of those students that still hold something.
 */
import 'server-only'
import type { RetentionContribution, RetentionDue } from './contracts'

const NOBODY: RetentionDue = { welfare: [], contacts: [] }

export const retentionContribution: RetentionContribution = async (db, due = NOBODY) => {
  const whenAny = (ids: string[], count: () => Promise<number>) => (ids.length === 0 ? Promise.resolve(0) : count())
  const [corrections, identities, needs] = await Promise.all([
    whenAny(due.welfare, () => db.attendanceCorrection.count({
      where: { studentId: { in: due.welfare }, reasonText: { not: null } },
    })),
    whenAny(due.contacts, () => db.studentIdentityRevision.count({
      where: { studentId: { in: due.contacts }, redactedAt: null },
    })),
    whenAny(due.welfare, () => db.studentSupportNeed.count({
      where: {
        studentId: { in: due.welfare },
        endedAt: { not: null },
        OR: [{ accommodation: { not: null } }, { assistiveDevice: { not: null } }, { endedReason: { not: null } }],
      },
    })),
  ])

  return [
    { table: 'academic_policy_revisions', rule: 'school configuration: kept', eligibleCount: 0, totalCount: await db.academicPolicyRevision.count() },
    { table: 'student_documents', rule: 'permanent academic record: kept', eligibleCount: 0, totalCount: await db.studentDocument.count() },
    { table: 'academic_terms', rule: 'school configuration: kept', eligibleCount: 0, totalCount: await db.academicTerm.count() },
    { table: 'attendance_corrections', rule: 'academic record: kept; the typed note is removed 2 years after exit or graduation', eligibleCount: corrections, totalCount: await db.attendanceCorrection.count() },
    { table: 'student_identity_revisions', rule: 'with guardian contact cards: values removed 2 years after exit or graduation', eligibleCount: identities, totalCount: await db.studentIdentityRevision.count() },
    { table: 'term_result_revisions', rule: 'permanent academic record: kept', eligibleCount: 0, totalCount: await db.termResultRevision.count() },
    // Counts the needs that have ended, which is what Historical Continuity added to this table.
    { table: 'student_support_needs', rule: 'with support needs: enrolled + 2 years after exit, then free text redacted', eligibleCount: needs, totalCount: await db.studentSupportNeed.count({ where: { endedAt: { not: null } } }) },
  ]
}
