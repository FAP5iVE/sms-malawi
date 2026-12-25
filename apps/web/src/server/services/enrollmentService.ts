/**
 * apps/web/src/server/services/enrollmentService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-2.2 and 2.3 (docs/student-360, Part 3 §2 and §7, Part 4 §2).
 * [PURPOSE]: The placement ledger. One StudentEnrollment row covers [startDate, endDate) in one class.
 *   This service is the only writer of Student.classId and of the ledger. The writes that change them take the
 *   caller's transaction, so a class, a status and the ledger can never change separately.
 *
 *   Strict: nothing here repairs a missing row on the side. A student who should have an open placement and has
 *   none is an error, fixed once by reconcile() from the Data checks page.
 */
import 'server-only'

import type { EnrollmentEndReason, EnrollmentStartReason, ExitReason, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as auditService from '@/server/services/auditService'
import * as settingsService from '@/server/services/settingsService'
import { ACADEMIC_TERMS, parseAcademicYear } from '@shared/constants/malawi'
import { schoolDayOf, todayInSchool } from '@shared/utils/assignment'
import { SETTING_KEYS } from '@shared/types/settings'
import type { UserRole } from '@shared/types/roles'
import type { ApiStudentPlacement } from '@shared/types/api'

type Tx = Prisma.TransactionClient

export interface Actor {
  uid: string
  role: UserRole
}

/** A YYYY-MM-DD day as the midnight-UTC instant a DATE column stores. */
export const dateOnly = (day: string): Date => new Date(`${day}T00:00:00.000Z`)

/** Today in school time, as stored in a DATE column. */
export const today = (): Date => dateOnly(todayInSchool())

const conflict = (message: string) => Object.assign(new Error(message), { status: 409 })

export const RECORD_CHANGED = 'This record changed while you were working. Reload and try again.'

export const missingPlacement = () =>
  conflict('This student has no placement record. Run "Fix missing placements" on the Data checks page, then try again.')

/** Who may place a student in a different form, with a reason. */
const MAY_OVERRIDE_FORM: readonly UserRole[] = ['admin', 'high_rank']

export interface TargetClass {
  id: string
  name: string
  form: number
  academicYear: string
}

/**
 * The class a student is being put into (D-05): it must exist, be active and belong to the current academic year.
 * `alsoYear` allows a second year: the year of the class the student is already in (promotion committed, year
 * setting not yet rolled over), or the application's year at admission.
 */
export async function assertPlaceableClass(db: Tx, classId: string, alsoYear?: string | null): Promise<TargetClass> {
  const cls = await db.class.findUnique({
    where:  { id: classId },
    select: { id: true, name: true, form: true, academicYear: true, status: true },
  })
  if (!cls) throw Object.assign(new Error('Class not found.'), { status: 404 })
  if (cls.status !== 'ACTIVE') throw conflict(`${cls.name} is archived. Choose an active class.`)
  const current = await settingsService.get(SETTING_KEYS.CURRENT_ACADEMIC_YEAR)
  if (current && cls.academicYear !== current && cls.academicYear !== alsoYear) {
    throw conflict(`${cls.name} is a ${cls.academicYear} class. Choose a ${current} class.`)
  }
  return { id: cls.id, name: cls.name, form: cls.form, academicYear: cls.academicYear }
}

export async function findOpenPlacement(db: Tx, studentId: string) {
  return db.studentEnrollment.findFirst({ where: { studentId, endDate: null } })
}

/** Opens a row for a class the caller has already validated. Does not touch Student.classId. */
export async function openPlacement(
  tx: Tx,
  input: {
    studentId: string
    classId: string
    reason: EnrollmentStartReason
    actorUid: string
    startDate?: Date
  },
): Promise<void> {
  const cls = await tx.class.findUniqueOrThrow({
    where:  { id: input.classId },
    select: { form: true, academicYear: true },
  })
  await tx.studentEnrollment.create({
    data: {
      studentId:    input.studentId,
      classId:      input.classId,
      academicYear: cls.academicYear,
      form:         cls.form,
      startDate:    input.startDate ?? today(),
      startReason:  input.reason,
      createdByUid: input.actorUid,
    },
  })
}

/**
 * Closes the open row, if there is one, and returns its id. An end date earlier than the start (an exit dated
 * before the placement was recorded) closes the row on its start date: it then covers no day.
 */
export async function closePlacement(
  tx: Tx,
  input: {
    studentId: string
    reason: EnrollmentEndReason
    actorUid: string
    endDate?: Date
    exitReason?: ExitReason
    exitNote?: string | null
    exitSnapshot?: Prisma.InputJsonValue
  },
): Promise<string | null> {
  const open = await findOpenPlacement(tx, input.studentId)
  if (!open) return null
  const asked = input.endDate ?? today()
  const closed = await tx.studentEnrollment.updateMany({
    where: { id: open.id, endDate: null },
    data: {
      endDate:    asked < open.startDate ? open.startDate : asked,
      endReason:  input.reason,
      endedByUid: input.actorUid,
      ...(input.reason === 'EXITED'
        ? {
            exitReason: input.exitReason ?? null,
            exitNote:   input.exitNote ?? null,
            ...(input.exitSnapshot !== undefined ? { exitSnapshot: input.exitSnapshot } : {}),
          }
        : {}),
    },
  })
  if (closed.count === 0) throw conflict(RECORD_CHANGED)
  return open.id
}

/** True when the invoices already raised may no longer match what the new class is charged (OQ-11). */
async function feeStructureDiffers(tx: Tx, fromClassId: string | null, to: TargetClass): Promise<boolean> {
  if (!fromClassId) return false
  const structures = await tx.feeStructure.findMany({
    where:  { classId: { in: [fromClassId, to.id] }, academicYear: to.academicYear, isActive: true },
    select: { classId: true, term: true, category: true, amount: true },
  })
  const shape = (classId: string) =>
    structures
      .filter((s) => s.classId === classId)
      .map((s) => `${s.term}|${s.category}|${Number(s.amount)}`)
      .sort()
      .join(';')
  return shape(fromClassId) !== shape(to.id)
}

export interface ChangeClassInput {
  studentId: string
  /** null takes the student out of their class. */
  toClassId: string | null
  /** Required when the new class is in another form. */
  reason?: string | null
  actor: Actor
}

/**
 * Moves a student to another class inside the caller's transaction: ledger, Student.classId and audit together.
 * Does nothing when the student is already there.
 */
export async function changeClass(tx: Tx, input: ChangeClassInput): Promise<{ changed: boolean; feeStructureDiffers: boolean }> {
  const student = await tx.student.findUnique({
    where:  { id: input.studentId },
    select: { status: true, classId: true, class: { select: { name: true, form: true, academicYear: true } } },
  })
  if (!student) throw Object.assign(new Error('Student not found.'), { status: 404 })
  if (student.classId === input.toClassId) return { changed: false, feeStructureDiffers: false }
  if (student.status !== 'ACTIVE' && student.status !== 'AWAITING_MANEB_RESULTS') {
    throw conflict('The class can only be changed for a student who is active or awaiting results.')
  }

  const target = input.toClassId ? await assertPlaceableClass(tx, input.toClassId, student.class?.academicYear) : null
  const reason = input.reason?.trim() || null
  if (target && student.class && target.form !== student.class.form) {
    if (!MAY_OVERRIDE_FORM.includes(input.actor.role)) {
      throw Object.assign(new Error('Only an administrator can move a student to a different form.'), { status: 403 })
    }
    if (!reason) throw Object.assign(new Error('Give a reason for moving the student to a different form.'), { status: 400 })
  }

  // The student row is written first: it locks the student, so two moves cannot both go through.
  const claimed = await tx.student.updateMany({
    where: { id: input.studentId, classId: student.classId, status: student.status },
    data:  { classId: input.toClassId },
  })
  if (claimed.count === 0) throw conflict(RECORD_CHANGED)

  const closed = await closePlacement(tx, {
    studentId: input.studentId,
    reason:    'CLASS_CHANGE',
    actorUid:  input.actor.uid,
  })
  if (student.classId && !closed) throw missingPlacement()
  if (target) {
    await openPlacement(tx, {
      studentId: input.studentId,
      classId:   target.id,
      reason:    'CLASS_CHANGE',
      actorUid:  input.actor.uid,
    })
  }

  await auditService.log({
    action:     'student.class_changed',
    entityType: 'Student',
    entityId:   input.studentId,
    actorUid:   input.actor.uid,
    actorRole:  input.actor.role,
    metadata: {
      before: { classId: student.classId, className: student.class?.name ?? null },
      after:  { classId: input.toClassId, className: target?.name ?? null },
      ...(reason ? { context: { reason } } : {}),
    },
  }, tx)

  return {
    changed: true,
    feeStructureDiffers: target ? await feeStructureDiffers(tx, student.classId, target) : false,
  }
}

// ─────────────────────────────────────────────────────────
//  PROMOTION (set-based, D-16)
// ─────────────────────────────────────────────────────────

export interface PromotionMove {
  studentId: string
  classId: string
  outcome: 'PROMOTED' | 'REPEATED'
}

/** Every student about to move must have the open row the move closes. */
export async function assertOpenPlacements(studentIds: string[]): Promise<void> {
  if (studentIds.length === 0) return
  const open = await prisma.studentEnrollment.count({ where: { studentId: { in: studentIds }, endDate: null } })
  const missing = studentIds.length - open
  if (missing > 0) {
    throw conflict(
      `${missing} ${missing === 1 ? 'student has' : 'students have'} no placement record. ` +
      'Run "Fix missing placements" on the Data checks page, then commit again.',
    )
  }
}

/**
 * The ledger writes of a promotion commit, for the commit's own array transaction: one updateMany per outcome and
 * one createMany, whatever the number of students.
 */
export async function promotionWrites(
  moves: PromotionMove[],
  actorUid: string,
): Promise<Prisma.PrismaPromise<unknown>[]> {
  if (moves.length === 0) return []
  const classes = await prisma.class.findMany({
    where:  { id: { in: [...new Set(moves.map((m) => m.classId))] } },
    select: { id: true, form: true, academicYear: true },
  })
  const byId = new Map(classes.map((c) => [c.id, c]))
  const date = today()
  const close = (outcome: PromotionMove['outcome']) => {
    const ids = moves.filter((m) => m.outcome === outcome).map((m) => m.studentId)
    if (ids.length === 0) return []
    return [prisma.studentEnrollment.updateMany({
      where: { studentId: { in: ids }, endDate: null },
      data:  { endDate: date, endReason: outcome, endedByUid: actorUid },
    })]
  }
  const rows = moves.map((m) => {
    const cls = byId.get(m.classId)
    if (!cls) throw conflict('A class in this promotion no longer exists. Run the preview again.')
    return {
      studentId:    m.studentId,
      classId:      m.classId,
      academicYear: cls.academicYear,
      form:         cls.form,
      startDate:    date,
      startReason:  m.outcome === 'PROMOTED' ? ('PROMOTION' as const) : ('REPEAT' as const),
      createdByUid: actorUid,
    }
  })
  return [...close('PROMOTED'), ...close('REPEATED'), prisma.studentEnrollment.createMany({ data: rows })]
}

// ─────────────────────────────────────────────────────────
//  READS
// ─────────────────────────────────────────────────────────

/** The calendar range of a term, first and last day included. */
function termDays(academicYear: string, term: number): { start: Date; end: Date } {
  const { startYear, endYear } = parseAcademicYear(academicYear)
  const key = term === 1 ? 'TERM_1' : term === 2 ? 'TERM_2' : 'TERM_3'
  const year = term === 1 ? startYear : endYear
  const { start, end } = ACADEMIC_TERMS[key]
  return { start: dateOnly(`${year}-${start}`), end: dateOnly(`${year}-${end}`) }
}

/**
 * Which class the student was in for a term: that year's placement covering any of the term's days (the latest one
 * if the student moved; the year filter keeps a promotion committed before the term ended out of the answer), else the class recorded on that year's results, else the current class for the current year.
 * The shape is Historical Continuity's PlacementReader port (contract C4).
 */
export async function classForPeriod(
  studentId: string,
  academicYear: string,
  term: number,
): Promise<{ classId: string; form: number } | null> {
  const { start, end } = termDays(academicYear, term)
  const rows = await prisma.studentEnrollment.findMany({
    where: {
      studentId,
      academicYear,
      startDate: { lte: end },
      OR: [{ endDate: null }, { endDate: { gt: start } }],
    },
    orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
    select:  { classId: true, form: true },
    take:    1,
  })
  if (rows[0]) return rows[0]

  const recorded =
    (await prisma.termResult.findFirst({ where: { studentId, academicYear, term }, select: { classId: true } })) ??
    (await prisma.annualResult.findFirst({ where: { studentId, academicYear }, select: { classId: true } }))
  let classId = recorded?.classId ?? null
  if (!recorded) {
    const current = await settingsService.get(SETTING_KEYS.CURRENT_ACADEMIC_YEAR)
    if (academicYear !== current) return null
    const student = await prisma.student.findUnique({ where: { id: studentId }, select: { classId: true } })
    classId = student?.classId ?? null
  }
  if (!classId) return null
  const cls = await prisma.class.findUnique({ where: { id: classId }, select: { form: true } })
  return cls ? { classId, form: cls.form } : null
}

/**
 * Of the students submitted on a register for `day`, those who were not in the class that day.
 * A placement covering the day decides it; an open one also needs the student still active. A day before the
 * student's first placement is older than the ledger, so today's membership answers instead.
 */
export async function notInClassOn(classId: string, day: Date, studentIds: string[]): Promise<string[]> {
  const [students, rows] = await Promise.all([
    prisma.student.findMany({
      where:  { id: { in: studentIds } },
      select: { id: true, classId: true, status: true },
    }),
    prisma.studentEnrollment.findMany({
      where:  { studentId: { in: studentIds }, startDate: { lte: day } },
      select: { studentId: true, classId: true, endDate: true },
    }),
  ])
  const byStudent = new Map(students.map((s) => [s.id, s]))
  const started = new Set(rows.map((r) => r.studentId))
  const covering = new Map(rows.filter((r) => r.endDate === null || r.endDate > day).map((r) => [r.studentId, r]))

  return studentIds.filter((id) => {
    const student = byStudent.get(id)
    if (!student) return true
    if (!started.has(id)) return !(student.classId === classId && student.status === 'ACTIVE')
    const row = covering.get(id)
    if (!row || row.classId !== classId) return true
    return row.endDate === null && student.status !== 'ACTIVE'
  })
}

const PLACEMENT_SELECT = {
  id: true, classId: true, academicYear: true, form: true, startDate: true, endDate: true,
  startReason: true, endReason: true, class: { select: { name: true, stream: true } },
} satisfies Prisma.StudentEnrollmentSelect

function toApiPlacement(r: Prisma.StudentEnrollmentGetPayload<{ select: typeof PLACEMENT_SELECT }>): ApiStudentPlacement {
  return {
    id:           r.id,
    classId:      r.classId,
    className:    r.class.name,
    classStream:  r.class.stream,
    academicYear: r.academicYear,
    form:         r.form,
    startDate:    r.startDate.toISOString().slice(0, 10),
    endDate:      r.endDate ? r.endDate.toISOString().slice(0, 10) : null,
    startReason:  r.startReason,
    endReason:    r.endReason,
  }
}

/** The class history of one student, newest first. Exit notes are welfare-sensitive and are not included. */
export async function listForStudent(studentId: string): Promise<ApiStudentPlacement[]> {
  const rows = await prisma.studentEnrollment.findMany({
    where:   { studentId },
    orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
    select:  PLACEMENT_SELECT,
  })
  return rows.map(toApiPlacement)
}

export async function currentPlacement(studentId: string): Promise<ApiStudentPlacement | null> {
  const row = await prisma.studentEnrollment.findFirst({
    where:  { studentId, endDate: null },
    select: PLACEMENT_SELECT,
  })
  return row ? toApiPlacement(row) : null
}

// ─────────────────────────────────────────────────────────
//  RECONCILE (SIS-2.3)
// ─────────────────────────────────────────────────────────

/** Students who should have an open placement and have none (IC-03). */
export const missingPlacementWhere: Prisma.StudentWhereInput = {
  status:      { in: ['ACTIVE', 'AWAITING_MANEB_RESULTS'] },
  classId:     { not: null },
  enrollments: { none: { endDate: null } },
}

/**
 * Opens a row for every student who has a class and no open placement, dated from the day the record was made.
 * Safe to run again: a second run finds nothing.
 */
export async function reconcile(actor: Actor): Promise<{ opened: number }> {
  const students = await prisma.student.findMany({
    where:  missingPlacementWhere,
    select: { id: true, createdAt: true, class: { select: { id: true, form: true, academicYear: true } } },
  })
  const data = students.flatMap((s) =>
    s.class
      ? [{
          studentId:    s.id,
          classId:      s.class.id,
          academicYear: s.class.academicYear,
          form:         s.class.form,
          startDate:    dateOnly(schoolDayOf(s.createdAt)),
          startReason:  'ADMISSION' as const,
          createdByUid: actor.uid,
        }]
      : [],
  )
  if (data.length === 0) return { opened: 0 }

  // skipDuplicates: someone else opening the same row in the meantime is not an error.
  const { count } = await prisma.studentEnrollment.createMany({ data, skipDuplicates: true })
  await auditService.log({
    action:     'student.placements_reconciled',
    entityType: 'StudentEnrollment',
    entityId:   'reconcile',
    actorUid:   actor.uid,
    actorRole:  actor.role,
    metadata:   { context: { opened: count } },
  })
  return { opened: count }
}
