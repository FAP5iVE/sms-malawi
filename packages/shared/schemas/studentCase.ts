/**
 * packages/shared/schemas/studentCase.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5.2 (Part 4 §11).
 * [PURPOSE]: Request bodies and list filters of the student-case endpoints. The forms validate with the same schemas.
 */
import { z } from 'zod'
import {
  CASE_DOMAINS,
  CASE_NOTE_MAX,
  CASE_OUTCOME_MAX,
  CASE_OUTCOME_TYPES,
  CASE_STATUSES,
  CASE_TITLE_MAX,
} from '../constants/studentCases'

/** A calendar day, "YYYY-MM-DD", that really exists. */
const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date in YYYY-MM-DD form.')
  .refine((day) => {
    const date = new Date(`${day}T00:00:00.000Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day)
  }, 'That date does not exist.')

const Title = z
  .string()
  .trim()
  .min(3, 'Say in a few words what the case is about.')
  .max(CASE_TITLE_MAX, `Keep the title under ${CASE_TITLE_MAX} characters.`)

const OwnerUid = z.string().trim().min(1, 'Choose who will follow this up.').max(128)

export const OpenCaseSchema = z
  .object({
    domain:   z.enum(CASE_DOMAINS, { errorMap: () => ({ message: 'Choose what the case is about.' }) }),
    title:    Title,
    ownerUid: OwnerUid,
    dueDate:  Day.optional(),
  })
  .strict()

export const CaseNoteSchema = z
  .object({
    body: z
      .string()
      .trim()
      .min(1, 'Write the note first.')
      .max(CASE_NOTE_MAX, `Keep the note under ${CASE_NOTE_MAX} characters.`),
  })
  .strict()

export const UpdateCaseSchema = z
  .object({
    ownerUid: OwnerUid.optional(),
    /** null removes the due date. */
    dueDate:  Day.nullable().optional(),
    status:   z.enum(['IN_PROGRESS', 'CLOSED']).optional(),
    outcomeType: z.enum(CASE_OUTCOME_TYPES, { errorMap: () => ({ message: 'Choose how the case ended.' }) }).optional(),
    outcome:  z.string().trim().max(CASE_OUTCOME_MAX, `Keep the outcome under ${CASE_OUTCOME_MAX} characters.`).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.ownerUid === undefined && value.dueDate === undefined && value.status === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Nothing to change.' })
    }
    if (value.status === 'CLOSED' && !value.outcomeType) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['outcomeType'], message: 'Choose how the case ended.' })
    }
    if (value.status !== 'CLOSED' && value.outcomeType !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['outcomeType'], message: 'An outcome is recorded only when the case is closed.' })
    }
    if (value.status === 'CLOSED' && !value.outcome) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['outcome'], message: 'Say what the outcome was before closing.' })
    }
    if (value.status !== 'CLOSED' && value.outcome !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['outcome'], message: 'An outcome is recorded only when the case is closed.' })
    }
  })

export const CaseListQuerySchema = z.object({
  /** "me" or a staff member's uid. */
  owner:     z.string().max(128).optional(),
  status:    z.enum(CASE_STATUSES).optional(),
  /** "open" = not closed yet (open or in progress). */
  state:     z.enum(['open', 'closed']).optional(),
  domain:    z.enum(CASE_DOMAINS).optional(),
  studentId: z.string().max(64).optional(),
  overdue:   z.enum(['true', 'false']).optional(),
})

export type OpenCaseInput = z.infer<typeof OpenCaseSchema>
export type UpdateCaseInput = z.infer<typeof UpdateCaseSchema>
export type CaseNoteInput = z.infer<typeof CaseNoteSchema>
export type CaseListQuery = z.infer<typeof CaseListQuerySchema>
