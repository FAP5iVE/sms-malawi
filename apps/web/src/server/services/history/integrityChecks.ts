/**
 * apps/web/src/server/services/history/integrityChecks.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.1; contract C2.
 * [PURPOSE]: IC-15 to IC-18. Each check is added by the task that creates the table it reads; INT-3 adapts this list
 *   to Student 360's Data checks page.
 */
import 'server-only'
import { getAcademicYearForDate } from '@shared/constants/malawi/academic'
import type { IntegrityCheck } from './contracts'
import { isFullyReleased } from './resultSealing'

/**
 * IC-15: a published term result with no sealed version while its exams are all released, or a result whose version
 * numbers have a gap. Pressing Release End-of-Term for the term repairs the first.
 */
const releasedResultsSealed: IntegrityCheck = {
  code: 'IC-15',
  title: 'Released results with no sealed version',
  severity: 'high',
  async run(db) {
    const [unsealed, versions] = await Promise.all([
      db.termResult.findMany({
        where: { releasedAt: { not: null }, currentRevisionId: null },
        select: { id: true, classId: true, academicYear: true, term: true },
      }),
      db.termResultRevision.groupBy({ by: ['termResultId'], _count: { _all: true }, _max: { revisionNo: true } }),
    ])
    const released = new Map<string, boolean>()
    const bad = new Set<string>()
    for (const { id, classId, academicYear, term } of unsealed) {
      const key = `${classId}:${academicYear}:${term}`
      if (!released.has(key)) released.set(key, await isFullyReleased(db, { classId, academicYear, term }))
      if (released.get(key)) bad.add(id)
    }
    // Versions are numbered from 1, so as many rows as the highest number means none is missing.
    for (const v of versions) if (v._count._all !== v._max.revisionNo) bad.add(v.termResultId)
    const ids = [...bad].sort()
    return { count: ids.length, sampleIds: ids.slice(0, 10) }
  },
}

/** IC-17: a correction history whose attendance row is gone, or whose latest new mark is not the mark on the row. */
const correctionsMatchRegister: IntegrityCheck = {
  code: 'IC-17',
  title: 'Attendance corrections that do not match the register',
  severity: 'medium',
  async run(db) {
    const bad = await db.$queryRaw<Array<{ attendanceId: string }>>`
      SELECT latest."attendanceId"
      FROM (
        SELECT DISTINCT ON ("attendanceId") "attendanceId", "newStatus"
        FROM "attendance_corrections"
        ORDER BY "attendanceId", "correctedAt" DESC, "id" DESC
      ) AS latest
      LEFT JOIN "attendance_records" AS a ON a."id" = latest."attendanceId"
      WHERE a."id" IS NULL OR a."status" <> latest."newStatus"
      ORDER BY latest."attendanceId"`
    return { count: bad.length, sampleIds: bad.slice(0, 10).map((r) => r.attendanceId) }
  },
}

/** IC-18: attendance recorded in an academic year whose term dates were never entered. Counts years, not rows. */
const termDatesMissing: IntegrityCheck = {
  code: 'IC-18',
  title: 'Attendance in a year with no term dates',
  severity: 'medium',
  async run(db) {
    const [days, entered] = await Promise.all([
      db.attendance.groupBy({ by: ['date'] }),
      db.academicTerm.findMany({ select: { academicYear: true }, distinct: ['academicYear'] }),
    ])
    const covered = new Set(entered.map((t) => t.academicYear))
    const missing = [...new Set(days.map((d) => getAcademicYearForDate(d.date)))].filter((y) => !covered.has(y)).sort()
    return { count: missing.length, sampleIds: missing.slice(0, 10) }
  },
}

export const historyIntegrityChecks: IntegrityCheck[] = [releasedResultsSealed, correctionsMatchRegister, termDatesMissing]
