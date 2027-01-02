/**
 * apps/web/src/components/students/record/AcademicsTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-6.2 (row 6A-18).
 * [PURPOSE]: Class history, year outcomes, published term results and attendance by term. A block the viewer may not
 *   see is absent from the server's answer and is not drawn. Historical Continuity's result versions and issued
 *   documents sit under them (INT-4), each for those who hold its permission.
 */
'use client'

import { ResultVersionHistory } from '@/components/history/ResultVersionHistory' // HC-SEAM:ui-versions
import { StudentDocumentsList } from '@/components/history/StudentDocumentsList'
import { ClassHistoryCard } from '@/components/students/ClassHistoryCard'
import { SectionError, SectionLoading, sectionHeading } from '@/components/students/record/SectionState'
import { usePermissions } from '@/hooks/usePermissions'
import { useStudentAcademics } from '@/hooks/useStudents'
import { useEffectiveViewingPeriod } from '@/hooks/useViewingPeriod'
import { formatScore } from '@/lib/reportFormat'
import type { ApiStudentYearOutcomeRow } from '@shared/types/api'

const OUTCOME_WORDS: Record<ApiStudentYearOutcomeRow['outcome'], string> = {
  PROMOTED:       'Promoted',
  REPEATED:       'Repeated the year',
  GRADUATED:      'Graduated',
  AWAITING_MANEB: 'Awaiting MANEB results',
}

export function AcademicsTab({ studentId }: { studentId: string }) {
  const { data, isLoading, refetch } = useStudentAcademics(studentId)
  const viewing = useEffectiveViewingPeriod()
  const { can } = usePermissions()

  if (isLoading) return <SectionLoading label="Loading academics" />
  if (!data) return <SectionError message="The academic record could not be loaded." onRetry={() => void refetch()} />

  return (
    <div className="space-y-6 [&>*+*]:border-t [&>*+*]:border-base [&>*+*]:pt-6">
      <ClassHistoryCard studentId={studentId} />

      <section>
        <h2 className={sectionHeading}>Year outcomes</h2>
        {data.outcomes.length === 0 ? (
          <p className="text-sm text-muted">No year has been closed yet.</p>
        ) : (
          <ul className="divide-y divide-base">
            {data.outcomes.map((o) => (
              <li key={o.academicYear} className="py-2.5 text-sm first:pt-0">
                <span className="font-medium text-body">{o.academicYear}</span>
                <span className="text-muted"> · Form {o.form} · {OUTCOME_WORDS[o.outcome]}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.results && (
        <section>
          <h2 className={sectionHeading}>Published term results</h2>
          {data.results.length === 0 ? (
            <p className="text-sm text-muted">No results have been published yet.</p>
          ) : (
            <ul className="divide-y divide-base">
              {data.results.map((r) => (
                <li key={`${r.academicYear}-${r.term}`} className="py-2.5 first:pt-0">
                  <p className="text-sm font-medium text-body">
                    {r.academicYear} · Term {r.term}
                    {r.academicYear === viewing.academicYear && r.term === viewing.term && (
                      <span className="font-normal text-muted"> · the period you are viewing</span>
                    )}
                  </p>
                  <p className="text-xs text-muted">
                    Average {formatScore(r.average)} · Grade {r.grade}
                    {r.aggregatePoints === null ? '' : ` · Aggregate ${r.aggregatePoints}`} · {r.passStatus ? 'Passed' : 'Did not pass'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {data.attendance && (
        <section>
          <h2 className={sectionHeading}>Attendance by term</h2>
          {data.attendance.length === 0 ? (
            <p className="text-sm text-muted">No attendance recorded yet.</p>
          ) : (
            <ul className="divide-y divide-base">
              {data.attendance.map((t) => (
                <li key={`${t.academicYear}-${t.term}`} className="py-2.5 first:pt-0">
                  <p className="text-sm font-medium text-body">{t.academicYear} · Term {t.term}</p>
                  <p className="text-xs text-muted">
                    Present {t.daysPresent} of {t.totalDays} days · Absent {t.daysAbsent} · Late {t.daysLate}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* HC-SEAM:ui-versions — what this term's results said each time they were finalised. */}
      {can('exam.viewAllResults') && (
        <ResultVersionHistory studentId={studentId} academicYear={viewing.academicYear} term={viewing.term} />
      )}

      {/* The server lists issued documents to those who may issue them. */}
      {can('exam.generateReportCard') && (
        <section>
          <h2 className={sectionHeading}>Report cards and transcripts issued</h2>
          <StudentDocumentsList studentId={studentId} />
        </section>
      )}
    </div>
  )
}
