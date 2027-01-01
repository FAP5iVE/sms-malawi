/**
 * apps/web/src/server/services/studentIntegrityService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 plan SIS-0.1 (docs/student-360, Part 4 §12, Part 6 §4).
 * [PURPOSE]: Read-only checks on student records. Each check counts the records
 *   that break one rule and returns up to 20 of their ids. Nothing here writes,
 *   so it is safe to run against production. The same code backs the Data checks
 *   page and tools/student-integrity/run.mts.
 */
import 'server-only'

import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { missingPlacementWhere } from '@/server/services/enrollmentService'
import { historyIntegrityChecks } from '@/server/services/history/integrityChecks' // HC-SEAM:integrity
import * as studentAccessService from '@/server/services/studentAccessService'
import * as settingsService from '@/server/services/settingsService'
import { SETTING_KEYS } from '@shared/types/settings'
import { parseAcademicYear } from '@shared/constants/malawi'
import type {
  ApiIntegrityCheck,
  ApiIntegrityReport,
  ApiIntegritySample,
  ApiIntegritySeverity,
} from '@shared/types/api'

export const INTEGRITY_SAMPLE_SIZE = 20

function check(
  code: string,
  severity: ApiIntegritySeverity,
  description: string,
  samples: ApiIntegritySample[],
  count: number = samples.length,
): ApiIntegrityCheck {
  return { code, severity, description, count, samples: samples.slice(0, INTEGRITY_SAMPLE_SIZE) }
}

const students = (rows: ReadonlyArray<{ id: string }>): ApiIntegritySample[] =>
  rows.map((r) => ({ entity: 'student', id: r.id }))

const applications = (rows: ReadonlyArray<{ id: string }>): ApiIntegritySample[] =>
  rows.map((r) => ({ entity: 'application', id: r.id }))

/** "2025/2026" shifted by `by` years. */
function shiftAcademicYear(academicYear: string, by: number): string {
  const { startYear, endYear } = parseAcademicYear(academicYear)
  return `${startYear + by}/${endYear + by}`
}

/**
 * The class years an active student may sit in today. Besides the current year,
 * the promotion window allows the next year (promotion committed, year setting
 * not yet rolled over) and the previous year (setting rolled over, promotion not
 * yet committed).
 */
async function allowedClassYears(current: string): Promise<string[]> {
  const previous = shiftAcademicYear(current, -1)
  const committed = await prisma.promotionRun.findMany({
    where:  { academicYear: { in: [previous, current] }, status: 'COMMITTED' },
    select: { academicYear: true },
  })
  const done = new Set(committed.map((r) => r.academicYear))
  const allowed = [current]
  if (done.has(current)) allowed.push(shiftAcademicYear(current, 1))
  if (!done.has(previous)) allowed.push(previous)
  return allowed
}

// ── Checks ────────────────────────────────────────────────

async function activeInArchivedClass(): Promise<ApiIntegrityCheck> {
  const where = { status: 'ACTIVE' as const, class: { status: 'ARCHIVED' as const } }
  const [count, rows] = await Promise.all([
    prisma.student.count({ where }),
    prisma.student.findMany({ where, select: { id: true }, orderBy: { id: 'asc' }, take: INTEGRITY_SAMPLE_SIZE }),
  ])
  return check('IC-01', 'high', 'Active students placed in an archived class', students(rows), count)
}

async function activeInWrongYear(current: string): Promise<ApiIntegrityCheck> {
  const where = { status: 'ACTIVE' as const, class: { academicYear: { notIn: await allowedClassYears(current) } } }
  const [count, rows] = await Promise.all([
    prisma.student.count({ where }),
    prisma.student.findMany({ where, select: { id: true }, orderBy: { id: 'asc' }, take: INTEGRITY_SAMPLE_SIZE }),
  ])
  return check('IC-02', 'medium', 'Active students in a class from a different academic year', students(rows), count)
}

async function exitFieldMismatch(): Promise<ApiIntegrityCheck> {
  const where = {
    OR: [
      { status: 'ARCHIVED' as const, OR: [{ exitReason: null }, { exitDate: null }] },
      {
        status: { not: 'ARCHIVED' as const },
        OR: [{ exitReason: { not: null } }, { exitDate: { not: null } }, { exitNote: { not: null } }],
      },
    ],
  }
  const [count, rows] = await Promise.all([
    prisma.student.count({ where }),
    prisma.student.findMany({ where, select: { id: true }, orderBy: { id: 'asc' }, take: INTEGRITY_SAMPLE_SIZE }),
  ])
  return check('IC-06', 'medium', 'Exit details do not match the status of the student', students(rows), count)
}

async function brokenApplicationLinks(): Promise<ApiIntegrityCheck> {
  const rows = await prisma.application.findMany({
    where:   { OR: [{ status: 'ADMITTED' }, { convertedStudentId: { not: null } }] },
    select:  { id: true, status: true, convertedStudentId: true, admissionType: true },
    orderBy: { id: 'asc' },
  })
  const linkedIds = rows.map((r) => r.convertedStudentId).filter((id): id is string => id !== null)
  const existing = linkedIds.length
    ? await prisma.student.findMany({ where: { id: { in: linkedIds } }, select: { id: true } })
    : []
  const studentIds = new Set(existing.map((s) => s.id))
  // A student has one first admission. A returnee's later applications point at the same record (SIS-3.5).
  const uses = new Map<string, number>()
  for (const r of rows) {
    if (r.convertedStudentId === null || r.admissionType === 'RETURNEE') continue
    uses.set(r.convertedStudentId, (uses.get(r.convertedStudentId) ?? 0) + 1)
  }

  const broken = rows.filter((r) => {
    if (r.convertedStudentId === null) return r.status === 'ADMITTED'
    if (!studentIds.has(r.convertedStudentId)) return true
    return r.admissionType !== 'RETURNEE' && (uses.get(r.convertedStudentId) ?? 0) > 1
  })
  return check('IC-07', 'high', 'Admitted applications without exactly one student record', applications(broken))
}

/**
 * NRB numbers are unique on students but not on applications. A number is a clash
 * when it belongs to more than one person, where an application that was converted
 * counts as the student it became. Refused applications are ignored.
 */
async function sharedNrbNumbers(): Promise<ApiIntegrityCheck> {
  const [studentRows, applicationRows] = await Promise.all([
    prisma.student.findMany({
      where:  { nrbNumber: { not: null } },
      select: { id: true, nrbNumber: true },
    }),
    prisma.application.findMany({
      where:  { nrbNumber: { not: null }, status: { not: 'DENIED' } },
      select: { id: true, nrbNumber: true, convertedStudentId: true },
    }),
  ])

  // NRB number -> person key -> the record to link to.
  const holders = new Map<string, Map<string, ApiIntegritySample>>()
  const add = (nrb: string | null, person: string, sample: ApiIntegritySample) => {
    const key = nrb?.trim().toUpperCase()
    if (!key) return
    const people = holders.get(key) ?? new Map<string, ApiIntegritySample>()
    if (!people.has(person)) people.set(person, sample)
    holders.set(key, people)
  }
  for (const s of studentRows) add(s.nrbNumber, s.id, { entity: 'student', id: s.id })
  for (const a of applicationRows) {
    add(
      a.nrbNumber,
      a.convertedStudentId ?? `application:${a.id}`,
      a.convertedStudentId ? { entity: 'student', id: a.convertedStudentId } : { entity: 'application', id: a.id },
    )
  }

  const samples = [...holders.values()].filter((people) => people.size > 1).flatMap((people) => [...people.values()])
  return check('IC-08', 'medium', 'The same NRB number on more than one person', samples)
}

async function sameNameAndBirthDate(): Promise<ApiIntegrityCheck> {
  const rows = await prisma.student.findMany({
    select:  { id: true, firstName: true, lastName: true, dateOfBirth: true },
    orderBy: { id: 'asc' },
  })
  const groups = new Map<string, string[]>()
  for (const r of rows) {
    const key = [
      r.firstName.trim().toLowerCase(),
      r.lastName.trim().toLowerCase(),
      r.dateOfBirth.toISOString().slice(0, 10),
    ].join('|')
    const ids = groups.get(key)
    if (ids) ids.push(r.id)
    else groups.set(key, [r.id])
  }
  const samples = students([...groups.values()].filter((ids) => ids.length > 1).flat().map((id) => ({ id })))
  return check('IC-09', 'medium', 'Students with the same name and date of birth', samples)
}

async function guardiansWithoutOnePrimary(): Promise<ApiIntegrityCheck> {
  const [noPrimary, primaryCounts] = await Promise.all([
    prisma.student.findMany({
      where:  { guardians: { some: {}, none: { isPrimary: true } } },
      select: { id: true },
    }),
    prisma.studentGuardian.groupBy({
      by:     ['studentId'],
      where:  { isPrimary: true },
      _count: { _all: true },
    }),
  ])
  const many = primaryCounts.filter((g) => g._count._all > 1).map((g) => ({ id: g.studentId }))
  const samples = students([...noPrimary, ...many].sort((a, b) => a.id.localeCompare(b.id)))
  return check('IC-10', 'medium', 'Students whose guardians have no single primary contact', samples)
}

async function graduatedWithoutOutcome(): Promise<ApiIntegrityCheck> {
  const where = { status: 'GRADUATED' as const, yearOutcomes: { none: { outcome: 'GRADUATED' as const } } }
  const [count, rows] = await Promise.all([
    prisma.student.count({ where }),
    prisma.student.findMany({ where, select: { id: true }, orderBy: { id: 'asc' }, take: INTEGRITY_SAMPLE_SIZE }),
  ])
  return check('IC-14', 'medium', 'Graduated students with no graduation year recorded', students(rows), count)
}

/** Counts students, not cases, so every sample can be opened from the Data checks page. */
async function caseProblems(): Promise<ApiIntegrityCheck> {
  const where = {
    OR: [
      { cases: { some: { status: 'CLOSED' as const, outcome: null } } },
      { status: 'ARCHIVED' as const, cases: { some: { status: { not: 'CLOSED' as const } } } },
    ],
  }
  const [count, rows] = await Promise.all([
    prisma.student.count({ where }),
    prisma.student.findMany({ where, select: { id: true }, orderBy: { id: 'asc' }, take: INTEGRITY_SAMPLE_SIZE }),
  ])
  return check('IC-13', 'medium', 'Cases closed without an outcome, or still open for a student who has left', students(rows), count)
}

// ── Placement ledger (SIS-2.3) ────────────────────────────

async function withoutPlacement(): Promise<ApiIntegrityCheck> {
  const [count, rows] = await Promise.all([
    prisma.student.count({ where: missingPlacementWhere }),
    prisma.student.findMany({
      where: missingPlacementWhere, select: { id: true }, orderBy: { id: 'asc' }, take: INTEGRITY_SAMPLE_SIZE,
    }),
  ])
  return check('IC-03', 'high', 'Students in a class with no placement record', students(rows), count)
}

async function severalOpenPlacements(): Promise<ApiIntegrityCheck> {
  const groups = await prisma.studentEnrollment.groupBy({
    by:     ['studentId'],
    where:  { endDate: null },
    _count: { _all: true },
  })
  const many = groups.filter((g) => g._count._all > 1).map((g) => ({ id: g.studentId }))
  return check('IC-04', 'high', 'Students with more than one open placement', students(many))
}

async function placementInAnotherClass(): Promise<ApiIntegrityCheck> {
  const open = await prisma.studentEnrollment.findMany({
    where:   { endDate: null },
    select:  { classId: true, student: { select: { id: true, classId: true } } },
    orderBy: { studentId: 'asc' },
  })
  const wrong = open.filter((row) => row.student.classId !== row.classId).map((row) => ({ id: row.student.id }))
  return check('IC-05', 'high', 'Students whose open placement is for a different class from their record', students(wrong))
}

// ── Report ────────────────────────────────────────────────

/**
 * Adds the name each sample is shown with; a label a check already set is kept after the name. Names stay out of the
 * command-line output. Also used by the retention review.
 */
export async function labelSamples(samples: ApiIntegritySample[]): Promise<void> {
  const idsOf = (entity: ApiIntegritySample['entity']) =>
    [...new Set(samples.filter((s) => s.entity === entity).map((s) => s.id))]
  const studentIds = idsOf('student')
  const applicationIds = idsOf('application')
  const [studentRows, applicationRows] = await Promise.all([
    studentIds.length
      ? prisma.student.findMany({
          where:  { id: { in: studentIds } },
          select: { id: true, registrationNo: true, firstName: true, lastName: true },
        })
      : [],
    applicationIds.length
      ? prisma.application.findMany({
          where:  { id: { in: applicationIds } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [],
  ])
  const labels = new Map<string, string>([
    ...studentRows.map((s) => [`student:${s.id}`, `${s.registrationNo} ${s.firstName} ${s.lastName}`] as const),
    ...applicationRows.map((a) => [`application:${a.id}`, `${a.firstName} ${a.lastName} (application)`] as const),
  ])
  for (const sample of samples) {
    const label = labels.get(`${sample.entity}:${sample.id}`)
    if (label) sample.label = sample.label ? `${label} · ${sample.label}` : label
  }
}

/** Asks Firebase, so it can fail on its own: it then says so and the other checks still report. */
async function archivedWithWorkingLogin(): Promise<ApiIntegrityCheck> {
  const description = 'Archived students whose login still works (open the student to sync it)'
  try {
    const rows = await studentAccessService.enabledArchivedStudents()
    return check('IC-11', 'high', description, students(rows), rows.length)
  } catch (err) {
    logger.error({ err }, '[studentIntegrityService] IC-11 could not run')
    return { ...check('IC-11', 'high', description, []), unavailable: true }
  }
}

// ── Historical Continuity checks (IC-15 to IC-18, INT-3) ──

/** HC samples are the ids of its own rows. The page opens people, so each id is turned into what to open. */
async function historySamples(code: string, ids: string[]): Promise<ApiIntegritySample[]> {
  if (ids.length === 0) return []
  const student = (id: string, label?: string): ApiIntegritySample => ({ entity: 'student', id, ...(label ? { label } : {}) })
  const termResults = () =>
    prisma.termResult.findMany({ where: { id: { in: ids } }, select: { studentId: true, academicYear: true, term: true } })

  if (code === 'IC-15') {
    return (await termResults()).map((r) => student(r.studentId, `${r.academicYear} Term ${r.term}`))
  }
  // IC-16 mixes term results, students (their transcript) and issued documents.
  if (code === 'IC-16') {
    const [results, people, documents] = await Promise.all([
      termResults(),
      prisma.student.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      prisma.studentDocument.findMany({ where: { id: { in: ids } }, select: { studentId: true } }),
    ])
    return [
      ...results.map((r) => student(r.studentId, `report card, ${r.academicYear} Term ${r.term}`)),
      ...people.map((s) => student(s.id, 'transcript')),
      ...documents.map((d) => student(d.studentId, 'issued document')),
    ]
  }
  if (code === 'IC-17') {
    const rows = await prisma.attendanceCorrection.findMany({
      where:    { attendanceId: { in: ids } },
      select:   { studentId: true, date: true },
      distinct: ['attendanceId'],
    })
    return rows.map((r) => student(r.studentId, `attendance on ${r.date.toISOString().slice(0, 10)}`))
  }
  // IC-18 counts academic years.
  return ids.map((year) => ({ entity: 'academicYear', id: year, label: `Enter the term dates for ${year}` }))
}

async function historyCheck(source: (typeof historyIntegrityChecks)[number]): Promise<ApiIntegrityCheck> {
  const { count, sampleIds } = await source.run(prisma)
  return check(source.code, source.severity, source.title, await historySamples(source.code, sampleIds), count)
}

/**
 * Every check the report runs, in the order the page lists them. A later check
 * (from any plan) is added as one line here.
 */
export const INTEGRITY_CHECKS: ReadonlyArray<(ctx: { academicYear: string }) => Promise<ApiIntegrityCheck>> = [
  () => activeInArchivedClass(),
  (ctx) => activeInWrongYear(ctx.academicYear),
  () => withoutPlacement(),
  () => severalOpenPlacements(),
  () => placementInAnotherClass(),
  () => exitFieldMismatch(),
  () => brokenApplicationLinks(),
  () => sharedNrbNumbers(),
  () => sameNameAndBirthDate(),
  () => guardiansWithoutOnePrimary(),
  () => archivedWithWorkingLogin(),
  () => caseProblems(),
  () => graduatedWithoutOutcome(),
  ...historyIntegrityChecks.map((source) => () => historyCheck(source)),
]

export async function runIntegrityReport(): Promise<ApiIntegrityReport> {
  const academicYear = await settingsService.get(SETTING_KEYS.CURRENT_ACADEMIC_YEAR)
  const checks = await Promise.all(INTEGRITY_CHECKS.map((run) => run({ academicYear })))
  await labelSamples(checks.flatMap((c) => c.samples))
  return { generatedAt: new Date().toISOString(), academicYear, checks }
}
