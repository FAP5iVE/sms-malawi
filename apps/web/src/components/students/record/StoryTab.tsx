/**
 * apps/web/src/components/students/record/StoryTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-6.5 (Part 5 §4.2, row 6A-19).
 * [PURPOSE]: The student's story, newest first, grouped by academic year, with a chip per chapter the server says
 *   this viewer may see. Older entries are loaded on request.
 */
'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { placementDay } from '@/components/students/ClassHistoryCard'
import { SectionError, SectionLoading, sectionHeading } from '@/components/students/record/SectionState'
import { useStudentTimeline } from '@/hooks/useStudents'
import { chipClass } from '@/lib/hills/chip'
import { getAcademicYearForDate } from '@shared/constants/malawi/academic'
import { TIMELINE_CHAPTER_LABELS, type TimelineChapter } from '@shared/schemas/studentTimeline'
import { ROLE_LABELS, type UserRole } from '@shared/types/roles'
import type { ApiTimelineEvent } from '@shared/types/api'

/**
 * Events carry a date, not a school year, so the year is read off the calendar (September to August).
 * The list arrives newest first, so each year is one run.
 */
function byYear(events: ApiTimelineEvent[]) {
  const groups: Array<{ year: string; events: ApiTimelineEvent[] }> = []
  for (const event of events) {
    const year = getAcademicYearForDate(new Date(event.at))
    const last = groups[groups.length - 1]
    if (last?.year === year) last.events.push(event)
    else groups.push({ year, events: [event] })
  }
  return groups
}

export function StoryTab({ studentId }: { studentId: string }) {
  const [chapter, setChapter] = useState<TimelineChapter | null>(null)
  const story = useStudentTimeline(studentId, chapter)
  const [chapters, setChapters] = useState<TimelineChapter[]>([])

  // Remembered, so the chips stay in place while another chapter loads or if it fails.
  const offered = story.data?.pages[0]?.chapters
  if (offered && offered.join() !== chapters.join()) setChapters(offered)

  const events = story.data?.pages.flatMap((page) => page.events) ?? []

  return (
    <div className="space-y-4">
      {chapters.length > 1 && (
        <div role="group" aria-label="Show one chapter of the story" className="flex flex-wrap gap-2">
          {[null, ...chapters].map((c) => (
            <button key={c ?? 'all'} type="button" aria-pressed={chapter === c} onClick={() => setChapter(c)} className={chipClass(chapter === c)}>
              {c ? TIMELINE_CHAPTER_LABELS[c] : 'All'}
            </button>
          ))}
        </div>
      )}

      {story.isLoading ? (
        <SectionLoading label="Loading the story" />
      ) : !story.data ? (
        <SectionError message="The story could not be loaded." onRetry={() => void story.refetch()} />
      ) : events.length === 0 ? (
        <p className="text-sm text-muted">{chapter ? 'Nothing recorded in this chapter yet.' : 'Nothing recorded yet.'}</p>
      ) : (
        byYear(events).map((group) => (
          <section key={group.year}>
            <h2 className={sectionHeading}>{group.year}</h2>
            <ol className="divide-y divide-base">
              {group.events.map((event) => (
                <li key={event.id} className="grid gap-0.5 py-2.5 first:pt-0 sm:grid-cols-[minmax(8rem,11rem)_minmax(0,1fr)] sm:gap-4">
                  <p className="text-xs text-muted sm:pt-0.5">
                    <time dateTime={event.at}>{placementDay(event.at)}</time>
                  </p>
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <p className="text-sm font-medium text-body">{event.title}</p>
                    {event.summary && <p className="text-sm text-muted">{event.summary}</p>}
                    <p className="text-xs text-muted">
                      {TIMELINE_CHAPTER_LABELS[event.chapter]}
                      {event.actor ? ` · by ${ROLE_LABELS[event.actor.role as UserRole] ?? 'staff'}` : ''}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        ))
      )}

      {story.isFetchNextPageError && (
        <p role="alert" className="text-sm">Older entries could not be loaded. Press Load older to try again.</p>
      )}
      {story.hasNextPage && (
        <Button type="button" variant="outline" className="min-h-11" disabled={story.isFetchingNextPage} onClick={() => void story.fetchNextPage()}>
          {story.isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          Load older
        </Button>
      )}
    </div>
  )
}
