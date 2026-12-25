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

export const historyIntegrityChecks: IntegrityCheck[] = [termDatesMissing]
