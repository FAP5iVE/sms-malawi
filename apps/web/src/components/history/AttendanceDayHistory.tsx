'use client'

/**
 * apps/web/src/components/history/AttendanceDayHistory.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.2 (Part 6 rows A4, A5).
 * [PURPOSE]: What happened to one student's mark on one day, opened under the register row, with the rest of the
 *   term's changes one tap further. Staff only; the server decides who.
 */
import { useState } from 'react'
import { useEffectiveViewingPeriod } from '@/hooks/useViewingPeriod'
import type { AttendanceCorrectionDay } from '@shared/schemas/history'
import { changeLine, firstMarkLine, termChangeLine } from './attendanceCorrectionText'
import { useStudentCorrections } from './useAttendanceCorrections'

const LINK = 'min-h-11 text-xs font-semibold text-tone-teal app-action'

export function AttendanceDayHistory({ id, name, day }: { id: string; name: string; day: AttendanceCorrectionDay }) {
  const { academicYear, term } = useEffectiveViewingPeriod()
  const [showTerm, setShowTerm] = useState(false)
  const period = `Term ${term}, ${academicYear}`

  return (
    <section id={id} aria-label={`Changes for ${name}`} className="mb-2 rounded-xl border border-base bg-page px-3 py-2">
      <ol className="space-y-1 text-xs text-body break-words">
        <li>{firstMarkLine(day)}</li>
        {day.changes.map((change) => <li key={change.id}>{changeLine(change)}</li>)}
      </ol>
      {showTerm
        ? <TermChanges studentId={day.studentId} year={academicYear} term={term} period={period} />
        : <button type="button" className={LINK} onClick={() => setShowTerm(true)}>All changes in {period}</button>}
    </section>
  )
}

function TermChanges({ studentId, year, term, period }: { studentId: string; year: string; term: number; period: string }) {
  const { data, isError, refetch } = useStudentCorrections(studentId, year, term)

  if (isError) {
    return (
      <p className="pt-2 text-xs text-tone-coral" role="alert">
        Couldn’t load the changes. <button type="button" className={LINK} onClick={() => refetch()}>Try again</button>
      </p>
    )
  }
  if (!data) return <p className="pt-2 text-xs text-muted">Loading changes…</p>
  if (data.length === 0) return <p className="pt-2 text-xs text-muted">No changes in {period}.</p>

  return (
    <div className="mt-2 border-t border-base pt-2">
      <p className="text-xs font-semibold text-muted">All changes in {period}</p>
      <ul className="mt-1 space-y-1 text-xs text-body break-words">
        {data.flatMap((d) => d.changes.map((change) => <li key={change.id}>{termChangeLine(d, change)}</li>))}
      </ul>
    </div>
  )
}
