/**
 * [CHANGE TYPE]: NEW FILE
 * [FILE]: apps/web/src/server/services/attendanceService.ts
 * [R-PHASE]: R6 — Academics II: Classes, Assignments & the Attendance Rebuild
 * [PURPOSE]: Postgres-backed attendance service, replacing unmediated
 *   Firestore access (attendance/{classId}/records/{date} documents) per
 *   the R3 Option B decision. Matches the established service-file
 *   pattern: import 'server-only', Prisma singleton, named exports,
 *   auditService.log(...) on the one mutating export (markAttendance).
 * [DEPENDS ON]: apps/web/src/server/services/auditService.ts,
 *   @shared/schemas/student (AttendanceEntryInput)
 */
/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: apps/web/src/server/services/attendanceService.ts
 * [R-PHASE]: R6 — Academics II: Classes, Assignments & the Attendance
 *   Rebuild; further edited in R8 — Academics IV: Report Cards,
 *   Transcripts, Promotion & Risk Assessment
 * [PURPOSE]: R8 adds getAttendanceSummaryForTerm() — reportCardService.ts,
 *   transcriptService.ts, and riskService.ts all independently called
 *   `prisma.attendance.aggregate({_sum: {present, absent}})`, assuming a
 *   shape (numeric present/absent columns) the real R6 Attendance model
 *   never had (it stores one row per student per day with a PRESENT/
 *   ABSENT/LATE status, not pre-summed counts) — every one of those calls
 *   would throw at runtime. One shared, correct implementation here avoids
 *   three independent, duplicate re-derivations of the same term-date-range
 *   + status-counting logic.
 * [DEPENDS ON]: @shared/constants/malawi (ACADEMIC_TERMS)
 */
import 'server-only'

import { prisma }        from '@/lib/prisma'
import * as auditService from '@/server/services/auditService'
import { notInClassOn } from '@/server/services/enrollmentService'
import { ACADEMIC_TERMS, parseAcademicYear } from '@shared/constants/malawi'
import type { AttendanceEntryInput } from '@shared/schemas/student'
import type { UserRole } from '@shared/types/roles'
import { findTermRange } from '@/server/services/history/academicTerms' // HC-SEAM:att-range
import { recordMarks } from '@/server/services/history/attendanceCorrections' // HC-SEAM:att-upsert
import type { CorrectionReason } from '@shared/schemas/history'

/** Truncates a YYYY-MM-DD string to a midnight-UTC Date — attendance is
 *  day-granularity, matching the Attendance.date column's convention. */
function toDateOnly(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000Z`)
}

// ─────────────────────────────────────────────────────────
//  MARK ATTENDANCE
//  One or many students, one class, one day. Re-marking the same
//  student/class/day updates the existing row (matching the old Firestore
//  setDoc({merge: true}) UX) rather than erroring on the unique constraint.
//  The rows are written by history/attendanceCorrections.ts, which keeps
//  each changed mark and asks for a reason on a past day (HC-1.2).
// ─────────────────────────────────────────────────────────

/** The register holds students who were not in the class on that date. Nothing was written. */
export class RosterChangedError extends Error {
  readonly status = 409
  constructor(readonly offenders: string[]) {
    super('The class list changed. Reload to continue.')
    this.name = 'RosterChangedError'
  }
}

export async function markAttendance(
  classId:   string,
  date:      string,
  entries:   AttendanceEntryInput[],
  markedBy:  string,
  actorRole: UserRole,
  reason?:   CorrectionReason
): Promise<void> {
  const day = toDateOnly(date)

  // SIS-1.5 / SIS-2.9: refuse the whole register, before anything is written,
  // when any submitted student was not in this class on the date being marked.
  const submitted = [...new Set(entries.map((e) => e.studentId))]
  const offenders = await notInClassOn(classId, day, submitted)
  if (offenders.length > 0) throw new RosterChangedError(offenders)

  await recordMarks(classId, date, entries, markedBy, reason) // HC-SEAM:att-upsert

  await auditService.log({
    action:     'attendance.marked',
    entityType: 'Attendance',
    entityId:   `${classId}:${date}`,
    actorUid:   markedBy,
    actorRole,
    metadata: {
      context: {
        classId,
        date,
        studentCount: entries.length,
        presentCount: entries.filter((e) => e.status === 'PRESENT').length,
        absentCount:  entries.filter((e) => e.status === 'ABSENT').length,
        lateCount:    entries.filter((e) => e.status === 'LATE').length,
      },
    },
  })
}

// ─────────────────────────────────────────────────────────
//  READ
// ─────────────────────────────────────────────────────────

export async function getForClass(classId: string, date: string) {
  return prisma.attendance.findMany({
    where: { classId, date: toDateOnly(date) },
    orderBy: { studentId: 'asc' },
  })
}

export async function getForStudent(studentId: string) {
  return prisma.attendance.findMany({
    where: { studentId },
    orderBy: { date: 'desc' },
  })
}

// ─────────────────────────────────────────────────────────
//  TERM ATTENDANCE SUMMARY
//  Resolves an academicYear+term to a real calendar date range (via
//  ACADEMIC_TERMS) and counts PRESENT/ABSENT/LATE rows for a student
//  within it — the correct replacement for the assumed-shape
//  prisma.attendance.aggregate({_sum: {present, absent}}) calls
//  previously duplicated across reportCardService.ts, transcriptService.ts,
//  and riskService.ts.
// ─────────────────────────────────────────────────────────

export interface TermAttendanceSummary {
  daysPresent: number
  daysAbsent:  number
  daysLate:    number
  totalDays:   number
  /** First and last day counted, "YYYY-MM-DD". */
  periodStart: string
  periodEnd:   string
}

/** The days that make up a term: the dates the school entered for that year (HC-1.1), else the default dates.
 *  Every attendance count goes through here, so two screens never count different days for the same term.
 *  getTermDateRange() supplies the defaults and rejects a year or term that does not exist. */
export async function resolveTermDateRange(academicYear: string, term: number): Promise<{ start: Date; end: Date }> {
  const defaults = getTermDateRange(academicYear, term)
  return (await findTermRange(academicYear, term)) ?? defaults // HC-SEAM:att-range
}

/** Resolves an academicYear ("2025/2026") + term (1|2|3) to a real
 *  [start, end] calendar date range using ACADEMIC_TERMS' month/day
 *  boundaries. Term 1 falls in the first calendar year of academicYear;
 *  Terms 2 and 3 fall in the second (the academic year spans Sept–July).
 *
 *  [BUGFIX — ERR-4, 2026-09-16] This used to parse academicYear itself via
 *  a bare `academicYear.split('/')`, with no validation — a malformed or
 *  unresolved value (e.g. the settings row for
 *  SETTING_KEYS.CURRENT_ACADEMIC_YEAR never having been configured, or a
 *  caller passing something that isn't "YYYY/YYYY") silently produced
 *  `Number(undefined)` → NaN → `new Date("NaN-09-01...")` → an Invalid
 *  Date object, which was then handed straight to
 *  `prisma.attendance.groupBy()`'s `where.date.gte/lte` and blew up as an
 *  opaque PrismaClientValidationError deep inside Prisma's runtime,
 *  instead of a clear error at the point the bad input was actually
 *  introduced. `parseAcademicYear()` (shared/constants/malawi/academic.ts)
 *  already exists to do exactly this validation — its own header comment
 *  says it throws on a malformed value "rather than silently producing
 *  NaN" — but this function had its own unvalidated copy of the same
 *  parsing logic instead of calling it. Re-thrown here with `{ status:
 *  400 }` so it reaches the client as an actionable message instead of a
 *  generic 500 (see hrService.ts's applyForLeave() for the identical
 *  status-tagging convention). `term` is now validated the same way —
 *  previously any value other than 1 or 2 silently fell through to Term
 *  3's date range. */
export function getTermDateRange(academicYear: string, term: number): { start: Date; end: Date } {
  let startYear: number, endYear: number
  try {
    ;({ startYear, endYear } = parseAcademicYear(academicYear))
  } catch (err) {
    throw Object.assign(
      new Error(err instanceof Error ? err.message : `Invalid academic year "${academicYear}".`),
      { status: 400 },
    )
  }
  if (term !== 1 && term !== 2 && term !== 3) {
    throw Object.assign(new Error(`Invalid term "${term}" — expected 1, 2, or 3.`), { status: 400 })
  }

  const year = term === 1 ? startYear : endYear
  const termKey = term === 1 ? 'TERM_1' : term === 2 ? 'TERM_2' : 'TERM_3'
  const { start, end } = ACADEMIC_TERMS[termKey]

  return {
    start: new Date(`${year}-${start}T00:00:00.000Z`),
    end:   new Date(`${year}-${end}T23:59:59.999Z`),
  }
}

/** SIS-1.6: a day counts once. A class change on the day leaves one row per class; the strongest evidence of
 *  attending wins (present, then late, then absent). */
function collapseByDay<S extends 'PRESENT' | 'ABSENT' | 'LATE'>(rows: ReadonlyArray<{ date: Date; status: S }>): Map<number, S> {
  const rank = { PRESENT: 3, LATE: 2, ABSENT: 1 } as const
  const byDay = new Map<number, S>()
  for (const row of rows) {
    const day = row.date.getTime()
    const seen = byDay.get(day)
    if (!seen || rank[row.status] > rank[seen]) byDay.set(day, row.status)
  }
  return byDay
}

function countDays(statuses: ReadonlyArray<'PRESENT' | 'ABSENT' | 'LATE'>, start: Date, end: Date): TermAttendanceSummary {
  const daysPresent = statuses.filter((s) => s === 'PRESENT').length
  const daysAbsent  = statuses.filter((s) => s === 'ABSENT').length
  const daysLate    = statuses.filter((s) => s === 'LATE').length
  return {
    daysPresent,
    daysAbsent,
    daysLate,
    totalDays: daysPresent + daysAbsent + daysLate,
    periodStart: start.toISOString().slice(0, 10),
    periodEnd: end.toISOString().slice(0, 10),
  }
}

export async function getAttendanceSummaryForTerm(
  studentId:    string,
  academicYear: string,
  term:         number,
): Promise<TermAttendanceSummary> {
  const { start, end } = await resolveTermDateRange(academicYear, term)

  const rows = await prisma.attendance.findMany({
    where:  { studentId, date: { gte: start, lte: end } },
    select: { date: true, status: true },
  })
  return countDays([...collapseByDay(rows).values()], start, end)
}

export interface AbsenceRun {
  /** First and last marked day of the run, "YYYY-MM-DD". */
  from: string
  to: string
  days: number
}

export interface AttendanceHistory {
  /** Oldest first; only terms with at least one marked day. */
  terms: Array<TermAttendanceSummary & { academicYear: string; term: number }>
  /** Runs of at least `minRun` marked school days absent. */
  absenceRuns: AbsenceRun[]
}

/** Every term the student has attendance in, counted by the same rules as one term (SIS-6). */
export async function getAttendanceHistory(studentId: string, minRun: number): Promise<AttendanceHistory> {
  const rows = await prisma.attendance.findMany({
    where:   { studentId },
    select:  { date: true, status: true },
    orderBy: { date: 'asc' },
  })
  const days = [...collapseByDay(rows)].sort(([a], [b]) => a - b)

  // A date can belong to the school year that began the September before it, or to the one that begins that year.
  const startYears = [...new Set(days.flatMap(([day]) => {
    const year = new Date(day).getUTCFullYear()
    return [year - 1, year]
  }))].sort((a, b) => a - b)

  const terms: AttendanceHistory['terms'] = []
  for (const startYear of startYears) {
    const academicYear = `${startYear}/${startYear + 1}`
    for (const term of [1, 2, 3]) {
      const { start, end } = await resolveTermDateRange(academicYear, term)
      const inTerm = days.filter(([day]) => day >= start.getTime() && day <= end.getTime())
      if (inTerm.length === 0) continue
      terms.push({ academicYear, term, ...countDays(inTerm.map(([, status]) => status), start, end) })
    }
  }

  const absenceRuns: AbsenceRun[] = []
  const iso = (day: number) => new Date(day).toISOString().slice(0, 10)
  let run: number[] = []
  const close = () => {
    if (run.length >= minRun) absenceRuns.push({ from: iso(run[0]!), to: iso(run[run.length - 1]!), days: run.length })
    run = []
  }
  for (const [day, status] of days) {
    if (status === 'ABSENT') run.push(day)
    else close()
  }
  close()

  return { terms, absenceRuns }
}
