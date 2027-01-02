/**
 * packages/shared/schemas/history.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.1 (docs/historical-continuity/03-service-and-workflow-spec.md §3).
 * [PURPOSE]: Request shapes and rules for Historical Continuity endpoints.
 */
import { z } from 'zod'
import type { SupportNeedTypeValue } from '../constants/malawi'
import { todayInSchool } from '../utils/assignment'
import { getTermDatesForYear, parseAcademicYear, type TermNumber } from '../constants/malawi/academic'

// ─── Term calendar ──────────────────────────────────────────────────────────

export const AcademicYearKeySchema = z.string().regex(/^\d{4}\/\d{4}$/, 'Choose an academic year.').refine((value) => {
  const [start, end] = value.split('/').map(Number)
  return end === start! + 1
}, 'An academic year covers two years in a row, for example 2025/2026.')

/** A real calendar date written "YYYY-MM-DD". "2026-02-30" is not one. */
const isRealDate = (value: string) => {
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}
const TermDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter both dates.').refine(isRealDate, 'That date does not exist.')

/** [HC-4.1] The day an as-at statement stands for: a real date that has arrived in school time. */
export const StatementAsAtSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.')
  .refine(isRealDate, 'That date does not exist.')
  .refine((value) => value <= todayInSchool(), 'The date cannot be in the future.')

export const AcademicTermInputSchema = z.object({
  term: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  startDate: TermDateSchema,
  endDate: TermDateSchema,
})
export type AcademicTermInput = z.infer<typeof AcademicTermInputSchema>

/** "2025-09-08" as "8 Sept 2025", for messages. */
export const formatTermDay = (iso: string) =>
  new Date(`${iso}T00:00:00.000Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/**
 * The whole set of entered terms for one year, with `expected`: the entered terms the screen loaded before editing,
 * so that one person's save cannot silently undo another's. A term left out keeps its default dates, so the rules are checked
 * against the calendar that would actually be in effect: entered dates, filled in with the defaults.
 */
export const AcademicTermsSaveSchema = z
  .object({
    academicYear: AcademicYearKeySchema,
    terms: z.array(AcademicTermInputSchema).max(3),
    expected: z.array(AcademicTermInputSchema).max(3),
  })
  .superRefine(({ academicYear, terms }, ctx) => {
    const problem = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message })
    // Zod still calls this after a field has failed; a malformed year or date has already been reported.
    if (!AcademicYearKeySchema.safeParse(academicYear).success) return
    if (terms.some((t) => !TermDateSchema.safeParse(t.startDate).success || !TermDateSchema.safeParse(t.endDate).success)) return
    const { startYear, endYear } = parseAcademicYear(academicYear)
    const entered = new Map<TermNumber, AcademicTermInput>()
    let valid = true

    for (const t of terms) {
      if (entered.has(t.term)) { problem(`Term ${t.term} is listed more than once.`); valid = false }
      entered.set(t.term, t)
      if (t.endDate <= t.startDate) { problem(`Term ${t.term} must end after it starts.`); valid = false }
      if ([t.startDate, t.endDate].some((d) => ![startYear, endYear].includes(Number(d.slice(0, 4))))) {
        problem(`Term ${t.term} dates must fall in ${startYear} or ${endYear}.`)
        valid = false
      }
    }
    if (!valid) return

    const calendar = getTermDatesForYear(academicYear).map((d) => {
      const t = entered.get(d.term)
      return t
        ? { term: d.term, start: t.startDate, end: t.endDate, isDefault: false }
        : { term: d.term, start: d.start, end: d.end, isDefault: true }
    })
    for (let i = 1; i < calendar.length; i++) {
      const before = calendar[i - 1]!
      const next = calendar[i]!
      if (next.start > before.end || (before.isDefault && next.isDefault)) continue
      const missing = [before, next].find((t) => t.isDefault)
      problem(
        `Term ${next.term}${next.isDefault ? ' (default dates)' : ''} must start after Term ${before.term}` +
        `${before.isDefault ? ' (default dates)' : ''} ends (${formatTermDay(before.end)}).` +
        (missing ? ` Enter Term ${missing.term} as well.` : ''),
      )
    }
  })
export type AcademicTermsSave = z.infer<typeof AcademicTermsSaveSchema>

export interface AcademicTermView {
  term: TermNumber
  startDate: string
  endDate: string
  /** `entered` = saved by the school; `default` = the built-in dates are in effect. */
  source: 'entered' | 'default'
  defaultStartDate: string
  defaultEndDate: string
}

export interface AcademicTermCalendar {
  academicYear: string
  terms: AcademicTermView[]
}

// ─── Attendance corrections (HC-1.2) ────────────────────────────────────────

export const ATTENDANCE_CORRECTION_REASONS = ['MARKED_IN_ERROR', 'ARRIVED_LATE', 'ABSENCE_EXPLAINED', 'OTHER'] as const
export type AttendanceCorrectionReasonCode = (typeof ATTENDANCE_CORRECTION_REASONS)[number]

export const ATTENDANCE_REASON_LABELS: Record<AttendanceCorrectionReasonCode, string> = {
  MARKED_IN_ERROR: 'Marked in error',
  ARRIVED_LATE: 'Arrived late',
  ABSENCE_EXPLAINED: 'Absence explained',
  OTHER: 'Other',
}

export const CORRECTION_NOTE_MAX = 200

/** Spread into the attendance request, then checked by checkCorrectionReason. */
export const correctionReasonFields = {
  reasonCode: z.enum(ATTENDANCE_CORRECTION_REASONS).optional(),
  reasonText: z.string().trim().max(CORRECTION_NOTE_MAX, `Keep the note to ${CORRECTION_NOTE_MAX} characters.`).optional(),
}

export interface CorrectionReason {
  reasonCode?: AttendanceCorrectionReasonCode
  reasonText?: string
}

/** A note goes with "Other", and only with "Other". */
export function checkCorrectionReason({ reasonCode, reasonText }: CorrectionReason, ctx: z.RefinementCtx): void {
  const problem = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reasonText'], message })
  if (reasonCode === 'OTHER' && !reasonText) problem('Say what the reason is.')
  if (reasonCode !== 'OTHER' && reasonText !== undefined) problem('A note can only be added to "Other".')
}

export type AttendanceMark = 'PRESENT' | 'ABSENT' | 'LATE'

/** The 422 body when a past day's marks would change and no reason was given. Nothing has been saved. */
export interface ReasonRequiredBody {
  error: string
  code: 'REASON_REQUIRED'
  changes: Array<{ studentId: string; from: AttendanceMark; to: AttendanceMark }>
}

/** One student's corrected day: the first mark, then each change in the order made. Staff only. */
export interface AttendanceCorrectionDay {
  attendanceId: string
  studentId: string
  /** "YYYY-MM-DD" */
  date: string
  original: { status: AttendanceMark; byName: string; at: string | null }
  changes: Array<{
    id: string
    from: AttendanceMark
    to: AttendanceMark
    byName: string
    at: string
    reasonCode: AttendanceCorrectionReasonCode | null
    reasonText: string | null
  }>
}

export const ClassCorrectionsQuerySchema = z.object({
  classId: z.string().min(1),
  date: TermDateSchema,
})

export const StudentCorrectionsQuerySchema = z.object({
  year: AcademicYearKeySchema,
  term: z.enum(['1', '2', '3']).transform((t) => Number(t) as 1 | 2 | 3),
})

// ─── Academic policy history (HC-1.3) ───────────────────────────────────────

export const POLICY_KINDS = ['GRADING_SCALE', 'PROMOTION_RULES', 'CA_CONFIG'] as const
export type PolicyKind = (typeof POLICY_KINDS)[number]
export const PolicyKindSchema = z.enum(POLICY_KINDS)

export const POLICY_REASON_MAX = 300

/** Optional. Blank is the same as not given. */
export const PolicyReasonSchema = z
  .string()
  .trim()
  .max(POLICY_REASON_MAX, `Keep the reason to ${POLICY_REASON_MAX} characters.`)
  .optional()
  .transform((value) => value || undefined)

const MARK_RANGE = 'Enter marks from 0 to 100.'
const MarkSchema = z.number().int('Marks are whole numbers.').min(0, MARK_RANGE).max(100, MARK_RANGE)
const gradeValues = {
  minPercent: MarkSchema,
  maxPercent: MarkSchema,
  pass: z.boolean(),
  label: z.string().max(100, 'Keep each label to 100 characters.').nullable(),
}

/**
 * Every changed row of every grading scale in one request, so one save is one version. `expected` is what the screen
 * had loaded for that row, so that one person's save cannot silently undo another's.
 */
export const GradeScaleSaveSchema = z.object({
  changes: z.array(z.object({ id: z.string().min(1), ...gradeValues, expected: z.object(gradeValues) })).min(1).max(100),
  reason: PolicyReasonSchema,
})
export type GradeScaleChange = z.infer<typeof GradeScaleSaveSchema>['changes'][number]

export interface PolicySection {
  title: string
  lines: string[]
}

export interface PolicyRevisionView {
  id: string
  at: string
  /** null = this version was already in use when it was first put on file, so no author is known. */
  byName: string | null
  reason: string | null
  /** Against the version before it; empty for the oldest one on file. */
  changes: string[]
  /** The whole of this version. */
  sections: PolicySection[]
}

// ─── Identity edit history (HC-1.4) ─────────────────────────────────────────

/**
 * The details that say who a student is and how to reach the family. Class, status and exit details are Student
 * 360's record, not this one; the photo is a file key, which would mean nothing in a list of old and new values.
 * The order is the order changes are listed in.
 */
export const IDENTITY_FIELD_LABELS = {
  firstName:            'First name',
  lastName:             'Last name',
  otherNames:           'Other names',
  dateOfBirth:          'Date of birth',
  sex:                  'Sex',
  nationality:          'Nationality',
  nrbNumber:            'NRB number',
  district:             'District',
  traditionalAuthority: 'Traditional Authority',
  village:              'Village',
  religion:             'Religion',
  homeLanguage:         'Home language',
  address:              'Address',
  physicalAddress:      'Physical address',
  phone:                'Phone',
  email:                'Email',
  guardianName:         'Guardian name',
  guardianRelation:     'Guardian relationship',
  guardianPhone:        'Guardian phone',
  admissionType:        'Admission type',
  previousSchool:       'Previous school',
  reasonForTransfer:    'Reason for transfer',
} as const

export type IdentityField = keyof typeof IDENTITY_FIELD_LABELS
export const IDENTITY_FIELDS = Object.keys(IDENTITY_FIELD_LABELS) as IdentityField[]

export interface IdentityChange {
  field: IdentityField
  label: string
  /** null = nothing was recorded. Both are null for the NRB number, which is never copied. */
  from: string | null
  to: string | null
}

export interface IdentityRevisionView {
  id: string
  at: string
  by: string
  changes: IdentityChange[]
}

// ─── Ending a special need (HC-1.5) ─────────────────────────────────────────

export const SUPPORT_NEED_END_REASON_MAX = 300

export const EndSupportNeedSchema = z.object({
  endedReason: z
    .string({ required_error: 'Say why this need is ending.', invalid_type_error: 'Say why this need is ending.' })
    .trim()
    .min(1, 'Say why this need is ending.')
    .max(SUPPORT_NEED_END_REASON_MAX, `Keep the reason to ${SUPPORT_NEED_END_REASON_MAX} characters.`),
})
export type EndSupportNeedInput = z.infer<typeof EndSupportNeedSchema>

/** A special need with how it ended. The three "ended" values are null while the need is current. */
export interface SupportNeedRecord {
  id: string
  type: SupportNeedTypeValue
  accommodation: string | null
  assistiveDevice: string | null
  identifiedAt: string | null
  createdAt: string
  endedAt: string | null
  endedReason: string | null
  /** The name of whoever ended it. */
  endedBy: string | null
}

// ─── Sealed term results (HC-2.1) ───────────────────────────────────────────

export const REOPEN_REASON_MIN = 3
export const REOPEN_REASON_MAX = 300

/** Body of POST /exams/:id/unlock. Whether a reason is required depends on what was published, so the service decides. */
export const ReopenExamSchema = z.object({
  reason: z.string().trim().max(REOPEN_REASON_MAX, `Keep the reason under ${REOPEN_REASON_MAX} characters.`).optional(),
})
export type ReopenExamInput = z.infer<typeof ReopenExamSchema>

export interface SealedSignatory {
  uid: string
  name: string
  title: string
}

export interface SealedSubject {
  subject: string
  mark: number
  grade: string
  pass: boolean
  remarks: string
  caScore: number | null
  examScore: number | null
  /** MSCE track only. */
  points: number | null
}

/**
 * Everything a report card prints for one student and term, as it stood when the results were published. Who the
 * student is and what the school is called are not part of it.
 */
export interface SealedTermResult {
  format: 1
  classId: string
  className: string
  classForm: number
  gradingTrack: 'JCE' | 'MSCE'
  totalMarks: number
  average: number
  /** Empty on the MSCE track. */
  overallGrade: string
  aggregatePoints: number | null
  aggregateSubjects: string[]
  passStatus: boolean
  classPosition: number
  classTotal: number
  subjects: SealedSubject[]
  gradingScale: Array<{ grade: string; minPercent: number; maxPercent: number; pass: boolean; label: string | null }>
  comments: { classTeacher: string; headTeacher: string }
  attendance: { daysPresent: number; daysAbsent: number; totalSchoolDays: number }
  classTeacher: SealedSignatory | null
  headTeacher: SealedSignatory | null
  nextTermDate: string | null
}

/** One class sealed by a release. */
export interface SealedClass {
  classId: string
  className: string
  /** The highest version number any student of the class now has for the term. */
  version: number
  students: number
}

export interface ReleaseClassProblem {
  classId: string
  className: string
  reason: string
}

export interface ReleaseTermResponse {
  released: number
  announced: boolean
  announcementId: string | null
  notComputed: ReleaseClassProblem[]
  sealed: SealedClass[]
  notSealed: ReleaseClassProblem[]
}

// ─── Issued documents (HC-2.3) ──────────────────────────────────────────────

export const StudentDocumentsQuerySchema = z.object({
  kind: z.enum(['REPORT_CARD', 'TRANSCRIPT']).optional(),
  scope: z.string().max(60).optional(),
})

// ─── Result versions (HC-2.2) ───────────────────────────────────────────────

export const ResultVersionsQuerySchema = z.object({
  academicYear: z.string().regex(/^\d{4}\/\d{4}$/),
  term: z.coerce.number().int().min(1).max(3),
})

export const ResultCompareQuerySchema = ResultVersionsQuerySchema.extend({
  from: z.coerce.number().int().min(1),
  to: z.coerce.number().int().min(1),
})

// ─── Staff, user and asset change history (HC-3) ────────────────────────────

/** `before` is the `nextCursor` of the page already shown: the time and id of its last entry. */
export const EntityHistoryQuerySchema = z.object({
  before: z.string().max(100).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z_[A-Za-z0-9_-]+$/, 'Open the history again.').optional(),
})

export interface EntityHistoryChange {
  field: string
  label: string
  /** null when the old value is not known or there was none. */
  from: string | null
  to: string
}

export interface EntityHistoryEntry {
  id: string
  at: string
  by: string
  byRole: string | null
  sentence: string
  changes: EntityHistoryChange[]
}

export interface EntityHistoryPage {
  entries: EntityHistoryEntry[]
  nextCursor: string | null
}
