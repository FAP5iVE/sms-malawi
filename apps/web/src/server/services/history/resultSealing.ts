/**
 * apps/web/src/server/services/history/resultSealing.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.1 (docs/historical-continuity/02 §6 and 03 §4).
 * [PURPOSE]: Freezes each student's term result, exactly as it is published, into a numbered version.
 *
 * [HOW IT DECIDES]: TermResult.currentRevisionId says whether a row is finalised. Sealing sets it; reopening any exam
 *   of that class and term clears it. A new version is written only when the content differs from the latest one, and
 *   no version is ever changed or removed.
 * [CONCURRENCY]: sealing and reopening take the same advisory lock for one class, year and term, and sealing checks
 *   again inside it that every end-of-term exam is still released.
 */
import 'server-only'
import { randomUUID } from 'node:crypto'
import type { Prisma, TermResult } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as attendanceService from '@/server/services/attendanceService'
import * as auditService from '@/server/services/auditService'
import { scalePolicy } from '@/server/services/gradeService'
import { resolveHeadTeacher, resolveStaffSignatory, type PdfSignatory } from '@/server/services/pdfBranding'
import { resolveNextTermStart } from '@/server/services/reportCardService'
import { isTermPublished } from '@/server/services/termPublication'
import { getGradingTrack } from '@shared/constants/malawi'
import type { SealedClass, SealedSignatory, SealedTermResult } from '@shared/schemas/history'
import { contentHash } from './canonical'
import { lockAcademicPolicy, POLICY_TRANSACTION } from './policyRevisions'
import type { ScalePolicyRow } from './policyDescriptions'
import type { HistoryDb } from './contracts'

export interface SealActor { uid: string; role: string }

/** One class is a few hundred statements; waiting for the lock counts towards the time. */
export const SEAL_TRANSACTION = { timeout: 30_000 }

const UNLOCK_ACTION = 'exam.marks_unlocked'
const COMMENT_EDITED = 'Comment edited after release'
const ATTENDANCE_BATCH = 10

interface ResultSet { classId: string; academicYear: string; term: number }

export async function lockResultSet(tx: HistoryDb, { classId, academicYear, term }: ResultSet): Promise<void> {
  const key = `hc:seal:${classId}:${academicYear}:${term}`
  await tx.$queryRaw`SELECT 1 AS "held" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))) AS "lock"`
}

/** True when the class has end-of-term exams for the term and every one of them is released. */
export async function isFullyReleased(db: HistoryDb, set: ResultSet): Promise<boolean> {
  // The same rule learners are shown results by (SIS-1.9), so the two cannot drift.
  return isTermPublished(db, set.classId, set.academicYear, set.term)
}

/** True when any student's result for this class and term is finalised. */
export async function hasSealedResults(db: HistoryDb, set: ResultSet): Promise<boolean> {
  return (await db.termResult.count({ where: { ...set, currentRevisionId: { not: null } } })) > 0
}

/**
 * - `empty`      nothing has been calculated
 * - `incomplete` a calculation stopped part-way (positions were never written)
 * - `reopened`   marks were reopened, so the figures must be calculated again before they are sealed
 * - `unsealed`   complete figures that were never finalised
 * - `sealed`     every row is finalised
 */
export type ResultSetState = 'empty' | 'incomplete' | 'reopened' | 'unsealed' | 'sealed'

export async function resultSetState(db: HistoryDb, set: ResultSet): Promise<ResultSetState> {
  const rows = await db.termResult.findMany({
    where: { ...set }, select: { currentRevisionId: true, releasedAt: true, classTotal: true },
  })
  if (rows.length === 0) return 'empty'
  if (rows.every((r) => r.currentRevisionId)) return 'sealed'
  if (rows.some((r) => r.releasedAt && !r.currentRevisionId)) return 'reopened'
  if (rows.some((r) => r.classTotal === 0)) return 'incomplete'
  // Published before versions existed: there is no releasedAt to go by, so the unlock log says whether it was reopened.
  if (rows.every((r) => !r.releasedAt) && (await unlockReasons(db, set)).length > 0) return 'reopened'
  return 'unsealed'
}

/** Every reopening of this class and term, oldest first. */
async function unlockReasons(db: HistoryDb, set: ResultSet): Promise<Array<{ at: Date; reason: string }>> {
  const exams = await db.exam.findMany({ where: { ...set }, select: { id: true } })
  const entries = await db.auditLog.findMany({
    where: { action: UNLOCK_ACTION, entityType: 'Exam', entityId: { in: exams.map((e) => e.id) } },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true, metadata: true },
  })
  return entries.map((e) => ({
    at: e.createdAt,
    reason: (e.metadata as { context?: { reason?: string } } | null)?.context?.reason ?? '',
  }))
}

// ─── What gets frozen ───────────────────────────────────────────────────────

/** The grading scale in use now, on file. Records it first if it was changed outside the settings screens. */
async function currentScaleRevision(): Promise<{ id: string; rows: ScalePolicyRow[] }> {
  return prisma.$transaction(async (tx) => {
    await lockAcademicPolicy(tx)
    const rows = scalePolicy(await tx.gradingScale.findMany())
    const hash = contentHash(rows)
    const latest = await tx.academicPolicyRevision.findFirst({
      where: { kind: 'GRADING_SCALE' }, orderBy: { createdAt: 'desc' }, select: { id: true, contentHash: true, createdAt: true },
    })
    if (latest?.contentHash === hash) return { id: latest.id, rows }
    const createdAt = new Date(Math.max(Date.now(), latest ? latest.createdAt.getTime() + 1 : 0))
    const created = await tx.academicPolicyRevision.create({
      data: {
        kind: 'GRADING_SCALE', payload: rows as unknown as Prisma.InputJsonValue, contentHash: hash,
        reason: null, createdByUid: null, createdAt,
      },
    })
    return { id: created.id, rows }
  }, POLICY_TRANSACTION)
}

const signatory = (s: PdfSignatory | null): SealedSignatory | null =>
  (s?.uid && s.name ? { uid: s.uid, name: s.name, title: s.title } : null)

async function attendanceFor(studentId: string, academicYear: string, term: number): Promise<SealedTermResult['attendance']> {
  const summary = await attendanceService.getAttendanceSummaryForTerm(studentId, academicYear, term)
  return { daysPresent: summary.daysPresent, daysAbsent: summary.daysAbsent, totalSchoolDays: summary.totalDays }
}

type StoredSubject = { average: number; grade: string; pass: boolean; ca?: { points: number }; exam?: { points: number } }

interface Surroundings {
  classId: string
  className: string
  classForm: number
  scale: ScalePolicyRow[]
  comments: SealedTermResult['comments']
  attendance: SealedTermResult['attendance']
  classTeacher: SealedSignatory | null
  headTeacher: SealedSignatory | null
  nextTermDate: string | null
}

function sealedContent(row: TermResult, around: Surroundings): SealedTermResult {
  const gradingTrack = (row.gradingTrack as 'JCE' | 'MSCE' | null) ?? getGradingTrack(around.classForm)
  const track = around.scale
    .filter((s) => s.examType === (gradingTrack === 'MSCE' ? 'INTERNAL_F3F4' : 'INTERNAL_F1F2'))
    .sort((a, b) => a.displayOrder - b.displayOrder)
  // An MSCE grade's points are its place in the active scale, as gradeService.getGradePoints counts them.
  const points = track.filter((s) => s.isActive).map((s) => s.grade)
  const labels = new Map(track.map((s) => [s.grade, s.label]))
  const stored = (row.subjectResults ?? {}) as unknown as Record<string, StoredSubject>

  return {
    format: 1,
    classId: around.classId,
    className: around.className,
    classForm: around.classForm,
    gradingTrack,
    totalMarks: Number(row.totalMark),
    average: Number(row.average),
    overallGrade: row.grade,
    aggregatePoints: row.aggregatePoints,
    aggregateSubjects: (row.aggregateSubjects as string[] | null) ?? [],
    passStatus: row.passStatus,
    classPosition: row.classPosition || row.position || 0,
    classTotal: row.classTotal,
    subjects: Object.keys(stored).sort().map((subject) => {
      const s = stored[subject]!
      const place = points.indexOf(s.grade)
      return {
        subject,
        mark: s.average,
        grade: s.grade,
        pass: s.pass,
        remarks: labels.get(s.grade) ?? (s.pass ? 'Pass' : 'Fail'),
        caScore: s.ca?.points ?? null,
        examScore: s.exam?.points ?? null,
        points: gradingTrack === 'MSCE' && place !== -1 ? place + 1 : null,
      }
    }),
    gradingScale: track.map((s) => ({
      grade: s.grade, minPercent: s.minPercent, maxPercent: s.maxPercent, pass: s.pass, label: s.label,
    })),
    comments: around.comments,
    attendance: around.attendance,
    classTeacher: around.classTeacher,
    headTeacher: around.headTeacher,
    nextTermDate: around.nextTermDate,
  }
}

// ─── Sealing a class ────────────────────────────────────────────────────────

export interface SealOutcome extends SealedClass {
  /** How many new versions this call wrote. */
  created: number
}

/**
 * Finalise every result of one class for one term. Safe to repeat: unchanged results keep their version. Refused
 * unless every end-of-term exam of the class is released.
 */
export async function sealClassResults(
  classId: string, academicYear: string, term: number, actor: SealActor,
): Promise<SealOutcome> {
  const set = { classId, academicYear, term }
  const [scale, klass, before] = await Promise.all([
    currentScaleRevision(),
    prisma.class.findUniqueOrThrow({ where: { id: classId }, select: { name: true, form: true, teacherId: true } }),
    prisma.termResult.findMany({ where: set, select: { studentId: true } }),
  ])
  const [classTeacher, directoryHead, nextTermDate] = await Promise.all([
    resolveStaffSignatory(klass.teacherId),
    resolveHeadTeacher(),
    resolveNextTermStart(term as 1 | 2 | 3, academicYear, klass.form),
  ])
  const attendance = new Map<string, SealedTermResult['attendance']>()
  for (let i = 0; i < before.length; i += ATTENDANCE_BATCH) {
    await Promise.all(before.slice(i, i + ATTENDANCE_BATCH).map(async ({ studentId }) => {
      attendance.set(studentId, await attendanceFor(studentId, academicYear, term))
    }))
  }

  return prisma.$transaction(async (tx) => {
    await lockResultSet(tx, set)
    if (!(await isFullyReleased(tx, set))) {
      throw Object.assign(new Error('Not every end-of-term exam of this class is released.'), { status: 409 })
    }
    const rows = await tx.termResult.findMany({ where: set, orderBy: { studentId: 'asc' } })
    const ids = rows.map((r) => r.id)
    const [comments, versions, reopenings] = await Promise.all([
      tx.teacherComment.findMany({ where: { termResultId: { in: ids } }, orderBy: { createdAt: 'asc' } }),
      tx.termResultRevision.findMany({
        where: { termResultId: { in: ids } }, orderBy: { revisionNo: 'desc' },
        select: { id: true, termResultId: true, revisionNo: true, contentHash: true, createdAt: true },
      }),
      unlockReasons(tx, set),
    ])
    const latest = new Map<string, (typeof versions)[number]>()
    for (const v of versions) if (!latest.has(v.termResultId)) latest.set(v.termResultId, v)

    const now = new Date()
    const additions: Prisma.TermResultRevisionCreateManyInput[] = []
    const pointers: Array<{ row: (typeof rows)[number]; revisionId: string }> = []
    let version = 0

    for (const row of rows) {
      const own = comments.filter((c) => c.termResultId === row.id)
      const byClassTeacher = own.find((c) => c.authorUid === klass.teacherId)
      const byHead = own.find((c) => c.authorUid !== klass.teacherId)
      // The directory's Head Teacher signs; only without one, whoever wrote the head's comment.
      const headTeacher = directoryHead ?? (byHead ? await resolveStaffSignatory(byHead.authorUid) : null)
      const content = sealedContent(row, {
        classId,
        className: klass.name,
        classForm: klass.form,
        scale: scale.rows,
        comments: { classTeacher: byClassTeacher?.comment ?? '', headTeacher: byHead?.comment ?? '' },
        attendance: attendance.get(row.studentId) ?? await attendanceFor(row.studentId, academicYear, term),
        classTeacher: signatory(classTeacher),
        headTeacher: signatory(headTeacher),
        nextTermDate: nextTermDate ?? null,
      })
      const hash = contentHash(content)
      const previous = latest.get(row.id)
      if (previous?.contentHash === hash) {
        version = Math.max(version, previous.revisionNo)
        pointers.push({ row, revisionId: previous.id })
        continue
      }
      const revisionNo = (previous?.revisionNo ?? 0) + 1
      const revisionId = randomUUID()
      additions.push({
        id: revisionId,
        termResultId: row.id,
        studentId: row.studentId,
        academicYear,
        term,
        revisionNo,
        classId,
        contentHash: hash,
        content: content as unknown as Prisma.InputJsonValue,
        policyRevisionId: scale.id,
        releasedAt: now,
        releasedByUid: actor.uid,
        changeReasons: previous
          ? reopenings.filter((r) => r.reason && r.at > previous.createdAt).map((r) => r.reason)
          : [],
        supersedesRevisionId: previous?.id ?? null,
      })
      version = Math.max(version, revisionNo)
      pointers.push({ row, revisionId })
    }

    if (additions.length > 0) await tx.termResultRevision.createMany({ data: additions })
    for (const { row, revisionId } of pointers) {
      if (row.currentRevisionId === revisionId && row.releasedAt) continue
      await tx.termResult.update({
        where: { id: row.id }, data: { currentRevisionId: revisionId, releasedAt: row.releasedAt ?? now },
      })
    }
    if (additions.length > 0) {
      await auditSealed(tx, set, actor, additions.length)
    }
    return { classId, className: klass.name, version, students: rows.length, created: additions.length }
  }, SEAL_TRANSACTION)
}

async function auditSealed(tx: HistoryDb, set: ResultSet, actor: SealActor, sealed: number): Promise<void> {
  await auditService.log({
    action: 'exam.results_sealed',
    entityType: 'Class',
    entityId: `${set.classId}:${set.academicYear}:T${set.term}`,
    actorUid: actor.uid,
    actorRole: actor.role,
    metadata: { context: { ...set, sealed } },
  }, tx)
}

// ─── A comment edited after publication ─────────────────────────────────────

/**
 * Give one student a new version after a published comment changed. Only the comment differs from the version before:
 * nothing else is read again. Does nothing for a result that is not finalised; its next sealing picks the comment up.
 */
export async function sealCommentEdit(
  termResultId: string, kind: 'CLASS_TEACHER' | 'HEAD_TEACHER', comment: string, actor: SealActor,
): Promise<void> {
  const row = await prisma.termResult.findUnique({
    where: { id: termResultId }, select: { classId: true, academicYear: true, term: true, currentRevisionId: true },
  })
  if (!row?.currentRevisionId) return
  const set = { classId: row.classId, academicYear: row.academicYear, term: row.term }

  await prisma.$transaction(async (tx) => {
    await lockResultSet(tx, set)
    const live = await tx.termResult.findUnique({ where: { id: termResultId }, select: { currentRevisionId: true } })
    if (!live?.currentRevisionId) return
    const current = await tx.termResultRevision.findUniqueOrThrow({ where: { id: live.currentRevisionId } })
    const published = current.content as unknown as SealedTermResult
    const slot = kind === 'CLASS_TEACHER' ? 'classTeacher' : 'headTeacher'
    const content: SealedTermResult = { ...published, comments: { ...published.comments, [slot]: comment } }
    const hash = contentHash(content)
    if (hash === current.contentHash) return

    const newest = await tx.termResultRevision.findFirst({
      where: { termResultId }, orderBy: { revisionNo: 'desc' }, select: { revisionNo: true },
    })
    const revision = await tx.termResultRevision.create({
      data: {
        termResultId,
        studentId: current.studentId,
        academicYear: current.academicYear,
        term: current.term,
        revisionNo: (newest?.revisionNo ?? current.revisionNo) + 1,
        classId: current.classId,
        contentHash: hash,
        content: content as unknown as Prisma.InputJsonValue,
        policyRevisionId: current.policyRevisionId,
        releasedAt: new Date(),
        releasedByUid: actor.uid,
        changeReasons: [COMMENT_EDITED],
        supersedesRevisionId: current.id,
      },
    })
    await tx.termResult.update({ where: { id: termResultId }, data: { currentRevisionId: revision.id } })
    await auditSealed(tx, set, actor, 1)
  }, SEAL_TRANSACTION)
}
