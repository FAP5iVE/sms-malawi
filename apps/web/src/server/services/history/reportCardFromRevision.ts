/**
 * apps/web/src/server/services/history/reportCardFromRevision.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.4; contract seam HC-SEAM:reportcard and port C4.
 * [PURPOSE]: The parts of a report card that must not change after publication, taken from the sealed version, and the
 *   class a student was in for a MANEB term, which has no term result to say so. Who the student is and what the
 *   school is called are not decided here: they are read live.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import type { ReportCardData } from '@/components/shared/PrintableReportCard'
import { isTermPublished } from '@/server/services/termPublication'
import { FORM_NUMBERS, getManebExamType } from '@shared/constants/malawi'
import type { SealedTermResult } from '@shared/schemas/history'
import { placementReader } from './ports'
import { sealedContentFor } from './publishedResults'

type SealedCardFields = Pick<ReportCardData,
  | 'classForm' | 'subjects' | 'classPosition' | 'classTotal' | 'totalMarks' | 'averagePercent' | 'gradingTrack'
  | 'gradingScale' | 'overallGrade' | 'aggregatePoints' | 'aggregateSubjects' | 'daysPresent' | 'daysAbsent'
  | 'totalSchoolDays' | 'classTeacher' | 'classTeacherTitle' | 'classTeacherComment' | 'headTeacher'
  | 'headTeacherTitle' | 'headTeacherComment' | 'nextTermDate' | 'promotionStatus' | 'nextClass'>

type Outcome = Pick<ReportCardData, 'promotionStatus' | 'nextClass'>

export function reportCardFromRevision(content: SealedTermResult, outcome: Outcome): SealedCardFields {
  const msce = content.gradingTrack === 'MSCE'
  return {
    classForm: content.classForm,
    gradingTrack: content.gradingTrack,
    subjects: content.subjects.map((s) => ({
      subject: s.subject,
      total: s.mark,
      grade: s.grade,
      remarks: s.remarks,
      ...(s.caScore !== null ? { caScore: s.caScore } : {}),
      ...(s.examScore !== null ? { examScore: s.examScore } : {}),
      ...(msce ? { points: s.points, inAggregate: content.aggregateSubjects.includes(s.subject) } : {}),
    })),
    gradingScale: content.gradingScale,
    ...(!msce && content.overallGrade ? { overallGrade: content.overallGrade } : {}),
    aggregatePoints: content.aggregatePoints,
    aggregateSubjects: content.aggregateSubjects,
    classPosition: content.classPosition,
    classTotal: content.classTotal,
    totalMarks: content.totalMarks,
    averagePercent: content.average,
    ...content.attendance,
    classTeacher: content.classTeacher?.name ?? '—',
    ...(content.classTeacher ? { classTeacherTitle: content.classTeacher.title } : {}),
    classTeacherComment: content.comments.classTeacher,
    headTeacher: content.headTeacher?.name ?? '—',
    ...(content.headTeacher ? { headTeacherTitle: content.headTeacher.title } : {}),
    headTeacherComment: content.comments.headTeacher,
    ...(content.nextTermDate ? { nextTermDate: content.nextTermDate } : {}),
    ...outcome,
  }
}

/** Only Term 3 carries an outcome, and only when one was recorded for the year. */
async function yearOutcome(studentId: string, academicYear: string, term: number, form: number): Promise<Outcome> {
  const none: Outcome = { promotionStatus: null, nextClass: undefined }
  if (term !== 3) return none
  const row = await prisma.studentYearOutcome.findFirst({ where: { studentId, academicYear }, select: { outcome: true } })
  if (row?.outcome === 'REPEATED') return { promotionStatus: 'REPEAT', nextClass: undefined }
  if (row?.outcome !== 'PROMOTED') return none
  const next = form + 1
  return { promotionStatus: 'PASS_AND_PROCEED', nextClass: next <= Math.max(...FORM_NUMBERS) ? `Form ${next}` : undefined }
}

export interface PublishedReportCard {
  className: string
  classTeacherUid?: string
  headTeacherUid?: string
  card: SealedCardFields
}

/** Null when the term is not published for this student: the caller then builds the live, provisional card. */
export async function publishedReportCard(
  studentId: string, term: number, academicYear: string,
): Promise<PublishedReportCard | null> {
  const row = await prisma.termResult.findFirst({
    where: { studentId, term, academicYear }, select: { id: true, classId: true, currentRevisionId: true },
  })
  if (!row || !(await isTermPublished(prisma, row.classId, academicYear, term))) return null
  const content = (await sealedContentFor([row])).get(row.id)!
  return {
    className: content.className,
    classTeacherUid: content.classTeacher?.uid,
    headTeacherUid: content.headTeacher?.uid,
    card: reportCardFromRevision(content, await yearOutcome(studentId, academicYear, term, content.classForm)),
  }
}

export interface SatClass { name: string; form: number; teacherId: string | null }

/** The class the student was in for that term, from the placement history (INT-5). Null when nothing records it. */
export async function classSatIn(studentId: string, academicYear: string, term: number): Promise<SatClass | null> {
  const placement = await placementReader.classForPeriod(studentId, academicYear, term)
  if (!placement) return null
  return prisma.class.findUnique({
    where: { id: placement.classId }, select: { name: true, form: true, teacherId: true },
  })
}

/**
 * The class a MANEB candidate sat the exam in, or null when the term is not a MANEB term for them. Where no class was
 * recorded for that year, the MANEB record still says which exam, so which form, it was.
 */
export async function manebSitting(studentId: string, academicYear: string, term: number): Promise<SatClass | null> {
  if (term !== 3) return null
  const placement = await placementReader.classForPeriod(studentId, academicYear, term)
  if (placement) {
    if (!getManebExamType(placement.form, 3)) return null
    const klass = await prisma.class.findUnique({
      where: { id: placement.classId }, select: { name: true, form: true, teacherId: true },
    })
    return klass ?? null
  }
  const record = await prisma.manebRecord.findFirst({ where: { studentId, academicYear }, select: { examType: true } })
  return record ? { name: '—', form: record.examType === 'JCE' ? 2 : 4, teacherId: null } : null
}
