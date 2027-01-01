/**
 * apps/web/src/server/services/history/transcriptFromRevisions.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.4; contract seam HC-SEAM:transcript.
 * [PURPOSE]: A transcript's published terms from their sealed versions, with the student's MANEB results and the
 *   outcome of each year. Which terms are published is decided by the caller (SIS-1.9).
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import type { TranscriptData, TranscriptTermRecord } from '@/server/services/transcriptService'
import { sealedContentFor } from './publishedResults'

interface PublishedRow { id: string; currentRevisionId: string | null; academicYear: string; term: number }

/** One transcript block per row, in the order given. */
export async function transcriptFromRevisions(rows: readonly PublishedRow[]): Promise<TranscriptTermRecord[]> {
  const contents = await sealedContentFor(rows)
  return rows.map((row) => {
    const content = contents.get(row.id)!
    const msce = content.gradingTrack === 'MSCE'
    return {
      academicYear: row.academicYear,
      term: row.term,
      className: content.className,
      gradingTrack: content.gradingTrack,
      gradeScale: content.gradingScale.map(({ grade, pass, label }) => ({ grade, pass, label })),
      subjects: content.subjects.map((s) => ({
        subject: s.subject,
        total: s.mark,
        grade: s.grade,
        ...(s.caScore !== null ? { caScore: s.caScore } : {}),
        ...(s.examScore !== null ? { examScore: s.examScore } : {}),
        ...(msce ? { points: s.points, inAggregate: content.aggregateSubjects.includes(s.subject) } : {}),
      })),
      aggregatePoints: content.aggregatePoints,
      termAverage: content.average,
      classPosition: content.classPosition,
      classTotal: content.classTotal,
      daysPresent: content.attendance.daysPresent,
      daysAbsent: content.attendance.daysAbsent,
    }
  })
}

/** MANEB results that have come back, and how each school year ended. */
export async function transcriptHistory(studentId: string): Promise<Pick<TranscriptData, 'maneb' | 'outcomes'>> {
  const [records, outcomes] = await Promise.all([
    prisma.manebRecord.findMany({
      where: { studentId, status: { in: ['RESULTS_RECEIVED', 'CERTIFIED'] } }, orderBy: { academicYear: 'asc' },
    }),
    prisma.studentYearOutcome.findMany({ where: { studentId }, orderBy: { academicYear: 'asc' } }),
  ])
  return {
    maneb: records.map((r) => ({
      examType: r.examType,
      academicYear: r.academicYear,
      candidateNo: r.candidateNo,
      result: r.overallGrade ?? '—',
      points: r.aggregatePoints ?? null,
      subjects: Object.entries((r.subjectGrades ?? {}) as Record<string, string>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([subject, grade]) => ({ subject, grade })),
    })),
    outcomes: outcomes.map((o) => ({ academicYear: o.academicYear, form: o.form, outcome: o.outcome })),
  }
}
