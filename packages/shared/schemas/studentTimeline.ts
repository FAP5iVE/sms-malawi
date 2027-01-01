/**
 * packages/shared/schemas/studentTimeline.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-6.1 (Part 4 §9).
 * [PURPOSE]: The chapters of a student's story and the query of GET /students/:id/timeline. The Story tab draws its
 *   filter chips from the chapters the server says this viewer may see.
 */
import { z } from 'zod'

/** `records` is Historical Continuity's chapter (its INT-1): identity edits. */
export const TIMELINE_CHAPTERS = [
  'admission', 'journey', 'academics', 'attendance', 'accounts', 'library', 'care', 'outcome', 'records',
] as const
export type TimelineChapter = (typeof TIMELINE_CHAPTERS)[number]

export const TIMELINE_CHAPTER_LABELS: Record<TimelineChapter, string> = {
  admission:  'Admission',
  journey:    'Class journey',
  academics:  'Academics',
  attendance: 'Attendance',
  accounts:   'Accounts',
  library:    'Library',
  care:       'Care',
  outcome:    'Outcome',
  records:    'Record edits',
}

/** Consecutive absences that are worth telling someone about: the risk rules and the timeline agree on it. */
export const ABSENCE_STREAK_DAYS = 5

export const TIMELINE_PAGE_SIZE = 30

/** Unknown chapter names are ignored rather than refused. */
export const TimelineQuerySchema = z.object({
  before:   z.string().datetime({ message: 'Use the cursor the last page returned.' }).optional(),
  limit:    z.coerce.number().int().min(1).max(100).default(TIMELINE_PAGE_SIZE),
  chapters: z
    .string()
    .max(200)
    .optional()
    .transform((value) => value
      ? value.split(',').filter((c): c is TimelineChapter => (TIMELINE_CHAPTERS as readonly string[]).includes(c))
      : []),
})
export type TimelineQuery = z.infer<typeof TimelineQuerySchema>
