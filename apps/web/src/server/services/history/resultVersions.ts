/**
 * apps/web/src/server/services/history/resultVersions.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.2 (docs/historical-continuity/03-service-and-workflow-spec.md §6).
 * [PURPOSE]: The sealed versions of one student's term result, and what differs between two of them. Read only.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import type { SealedSignatory, SealedSubject, SealedTermResult } from '@shared/schemas/history'

export interface ResultVersion {
  version: number
  finalisedAt: string
  finalisedBy: string
  reasons: string[]
  /** False for every version while the results are reopened. */
  current: boolean
  className: string
}

export interface ResultVersionSide {
  version: number
  finalisedAt: string
  className: string
  /** When the grading scale used was recorded. */
  scaleRecordedAt: string | null
}

interface Change { from: string | null; to: string | null }

export interface ResultComparison {
  from: ResultVersionSide
  to: ResultVersionSide
  details: Array<Change & { label: string }>
  subjects: Array<Change & { subject: string }>
  gradingScale: Array<Change & { grade: string }>
}

const revisionsOf = (studentId: string, academicYear: string, term: number) =>
  prisma.termResultRevision.findMany({ where: { studentId, academicYear, term }, orderBy: { revisionNo: 'desc' } })

export async function listResultVersions(studentId: string, academicYear: string, term: number): Promise<ResultVersion[]> {
  const rows = await revisionsOf(studentId, academicYear, term)
  if (rows.length === 0) return []
  const [staff, result] = await Promise.all([
    prisma.staffProfile.findMany({
      where: { uid: { in: [...new Set(rows.map((r) => r.releasedByUid).filter((uid): uid is string => !!uid))] } },
      select: { uid: true, firstName: true, lastName: true },
    }),
    prisma.termResult.findFirst({ where: { studentId, academicYear, term }, select: { currentRevisionId: true } }),
  ])
  const names = new Map(staff.map((s) => [s.uid, `${s.firstName} ${s.lastName}`]))

  return rows.map((row) => ({
    version: row.revisionNo,
    finalisedAt: row.releasedAt.toISOString(),
    finalisedBy: (row.releasedByUid ? names.get(row.releasedByUid) : undefined) ?? 'A staff member',
    reasons: row.changeReasons,
    current: row.id === result?.currentRevisionId,
    className: (row.content as unknown as SealedTermResult).className,
  }))
}

// ─── Comparing ──────────────────────────────────────────────────────────────

const signed = (s: SealedSignatory | null) => s?.name ?? null

/** Every part of a version other than its subjects and scale, as the words the screen shows. */
const DETAILS: ReadonlyArray<[string, (c: SealedTermResult) => string | null]> = [
  ['Class', (c) => c.className],
  ['Total marks', (c) => String(c.totalMarks)],
  ['Average', (c) => `${c.average}%`],
  ['Overall grade', (c) => c.overallGrade || null],
  ['Aggregate points', (c) => (c.aggregatePoints === null ? null : String(c.aggregatePoints))],
  ['Subjects in the aggregate', (c) => c.aggregateSubjects.join(', ') || null],
  ['Result', (c) => (c.passStatus ? 'Passed' : 'Not passed')],
  ['Position', (c) => (c.classPosition ? `${c.classPosition} of ${c.classTotal}` : null)],
  ["Class teacher's comment", (c) => c.comments.classTeacher || null],
  ["Head teacher's comment", (c) => c.comments.headTeacher || null],
  ['Days present', (c) => String(c.attendance.daysPresent)],
  ['Days absent', (c) => String(c.attendance.daysAbsent)],
  ['School days', (c) => String(c.attendance.totalSchoolDays)],
  ['Class teacher', (c) => signed(c.classTeacher)],
  ['Head teacher', (c) => signed(c.headTeacher)],
  ['Next term starts', (c) => c.nextTermDate],
]

const subjectText = (s: SealedSubject) => [
  `${s.mark}%`, `grade ${s.grade}`, s.pass ? 'pass' : 'fail',
  ...(s.caScore === null ? [] : [`assessment ${s.caScore}`]),
  ...(s.examScore === null ? [] : [`exam ${s.examScore}`]),
].join(', ')

type Band = SealedTermResult['gradingScale'][number]
const bandText = (b: Band) => `${b.minPercent} to ${b.maxPercent}%, ${b.label ?? 'no label'}, ${b.pass ? 'pass' : 'fail'}`

/** The entries that read differently in the two lists. An entry missing from one side is null there. */
function changes<T>(from: readonly T[], to: readonly T[], key: (item: T) => string, text: (item: T) => string) {
  const before = new Map(from.map((item) => [key(item), text(item)]))
  const after = new Map(to.map((item) => [key(item), text(item)]))
  return [...new Set([...before.keys(), ...after.keys()])]
    .map((k) => ({ key: k, from: before.get(k) ?? null, to: after.get(k) ?? null }))
    .filter((c) => c.from !== c.to)
}

export async function compareResultVersions(
  studentId: string, academicYear: string, term: number, fromVersion: number, toVersion: number,
): Promise<ResultComparison> {
  const rows = await revisionsOf(studentId, academicYear, term)
  const find = (version: number) => {
    const row = rows.find((r) => r.revisionNo === version)
    if (!row) throw Object.assign(new Error('That version does not exist.'), { status: 404 })
    return { row, content: row.content as unknown as SealedTermResult }
  }
  const a = find(fromVersion)
  const b = find(toVersion)

  const scales = await prisma.academicPolicyRevision.findMany({
    where: { id: { in: [a.row.policyRevisionId, b.row.policyRevisionId].filter((id): id is string => !!id) } },
    select: { id: true, createdAt: true },
  })
  const side = ({ row, content }: ReturnType<typeof find>): ResultVersionSide => ({
    version: row.revisionNo,
    finalisedAt: row.releasedAt.toISOString(),
    className: content.className,
    scaleRecordedAt: scales.find((s) => s.id === row.policyRevisionId)?.createdAt.toISOString() ?? null,
  })

  return {
    from: side(a),
    to: side(b),
    details: DETAILS
      .map(([label, read]) => ({ label, from: read(a.content), to: read(b.content) }))
      .filter((d) => d.from !== d.to),
    subjects: changes(a.content.subjects, b.content.subjects, (s) => s.subject, subjectText)
      .map(({ key, from, to }) => ({ subject: key, from, to })),
    gradingScale: changes(a.content.gradingScale, b.content.gradingScale, (g) => g.grade, bandText)
      .map(({ key, from, to }) => ({ grade: key, from, to })),
  }
}
