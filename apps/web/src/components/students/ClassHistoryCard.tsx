/**
 * apps/web/src/components/students/ClassHistoryCard.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-2.10 (manifest row 6A-8).
 * [PURPOSE]: The student's class history from the placement ledger, newest first. Read only.
 */
'use client'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useStudentPlacements } from '@/hooks/useStudents'
import { studentClassWithStream } from '@/lib/hills/studentClass'
import type { ApiStudentPlacement } from '@shared/types/api'

const START_WORDS: Record<ApiStudentPlacement['startReason'], string> = {
  ADMISSION:    'Admitted',
  PROMOTION:    'Promoted into the class',
  REPEAT:       'Repeating the year',
  CLASS_CHANGE: 'Moved into the class',
  REACTIVATION: 'Returned to school',
  CORRECTION:   'Record corrected',
}

const END_WORDS: Record<NonNullable<ApiStudentPlacement['endReason']>, string> = {
  PROMOTED:     'promoted',
  REPEATED:     'repeated the year',
  CLASS_CHANGE: 'moved class',
  EXITED:       'left the school',
  GRADUATED:    'graduated',
  CORRECTION:   'record corrected',
}

/** "12 Jan 2026". The ledger stores dates without a time, so they are read in UTC. */
export function placementDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

export function placementClass(p: Pick<ApiStudentPlacement, 'className' | 'classStream'>): string {
  return studentClassWithStream({ className: p.className, classStream: p.classStream }) ?? p.className
}

export function ClassHistoryCard({ studentId }: { studentId: string }) {
  const { data, isLoading, isError, refetch } = useStudentPlacements(studentId)

  return (
    <section>
      <h2 className="mb-3 font-heading text-sm font-semibold text-body">Class history</h2>
      {isLoading ? (
        <div role="status" aria-label="Loading class history">
          <Skeleton className="h-12 w-full" />
        </div>
      ) : isError ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm">The class history could not be loaded.</p>
          <Button type="button" variant="outline" onClick={() => refetch()}>Try again</Button>
        </div>
      ) : !data || data.length === 0 ? (
        <p className="text-sm text-muted">No class recorded yet.</p>
      ) : (
        <ul className="divide-y divide-base">
          {data.map((p) => (
            <li key={p.id} className="py-2.5 first:pt-0">
              <p className="text-sm font-medium text-body">
                {placementClass(p)} <span className="font-normal text-muted">· {p.academicYear}</span>
              </p>
              <p className="text-xs text-muted">
                {placementDay(p.startDate)} to {p.endDate ? placementDay(p.endDate) : 'now'} · {START_WORDS[p.startReason]}
                {p.endReason ? `, then ${END_WORDS[p.endReason]}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
