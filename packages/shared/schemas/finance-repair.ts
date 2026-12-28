/**
 * packages/shared/schemas/finance-repair.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-02..P9-05 (Part 6 §5.1, §5.5; PR-29, PR-33).
 * [PURPOSE]: The request bodies of the Repair console. Kept apart from schemas/finance.ts, like finance-assets.ts.
 */
import { z } from 'zod'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD.').refine(
  (value) => {
    // Zod runs this even when the pattern above failed, and an unreadable date throws from toISOString.
    const date = new Date(`${value}T00:00:00.000Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  }, 'That date does not exist.',
)
const amount = z.coerce.number().positive().max(9_999_999_999).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'At most two decimals.')

/** What a person attests for a rule that cannot be worked out from the books (RB-6, RB-7, RB-8, RB-10). */
export const RepairAttestationSchema = z.discriminatedUnion('ruleId', [
  z.object({
    ruleId: z.literal('RB-6'), payrollRunId: z.string().min(1), component: z.enum(['PAYROLL_NET', 'PAYE', 'PENSION']),
    paidOn: day, reference: z.string().trim().min(1).max(120),
  }),
  z.object({ ruleId: z.literal('RB-7'), loanId: z.string().min(1), paidOn: day, reference: z.string().trim().min(1).max(120) }),
  z.object({ ruleId: z.literal('RB-8'), advanceId: z.string().min(1), paidOn: day, reference: z.string().trim().min(1).max(120) }),
  z.object({
    ruleId: z.literal('RB-10'), financialAccountId: z.string().min(1), amount, asOfDate: day,
    reference: z.string().trim().min(1).max(120),
  }),
])
export type RepairAttestation = z.infer<typeof RepairAttestationSchema>

const RULES = ['RA-1', 'RA-2', 'RA-3', 'RA-4', 'RA-5', 'RA-6', 'RA-7', 'RB-1', 'RB-2', 'RB-3', 'RB-4', 'RB-5', 'RB-6', 'RB-7', 'RB-8', 'RB-10'] as const

/** A list sent in a multipart form arrives as JSON text. */
const fromJsonText = (value: unknown) => {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

/**
 * Prepare a batch. Sent as JSON, or as multipart (field `file` = the evidence) with the two lists as JSON text.
 */
export const PrepareRepairBatchSchema = z.object({
  scanId: z.string().min(1),
  repairClass: z.enum(['A', 'B']),
  ruleIds: z.preprocess(fromJsonText, z.array(z.enum(RULES)).min(1, 'Choose at least one rule.')),
  attestations: z.preprocess(fromJsonText, z.array(RepairAttestationSchema).max(200).optional()),
})
export type PrepareRepairBatchInput = z.infer<typeof PrepareRepairBatchSchema>

export const PrepareCutoverSchema = z.object({ scanId: z.string().min(1), cutoverDate: day })
export type PrepareCutoverInput = z.infer<typeof PrepareCutoverSchema>
/** [P9-04] The date the cutover conditions are checked for; left out, the server picks the current term's first day. */
export const CutoverStatusQuerySchema = z.object({ date: day.optional() })

export const RepairDecisionSchema = z.object({ note: z.string().trim().max(500).optional() })
export const RepairReasonSchema = z.object({ reason: z.string().trim().min(5, 'Say why, in a few words.').max(500) })
export const ApplyRepairBatchSchema = z.object({
  /** The Neon branch or dump taken before applying (runbook "backup-and-freeze" §4), e.g. pre-P9-02-2027-01-15. */
  backupReference: z.string().trim().min(5, 'Name the backup taken before applying.').max(200),
})

export const RepairReviewAssignSchema = z.object({ assigneeUid: z.string().min(1).nullable() })
export const RepairReviewResolveSchema = z.object({ note: z.string().trim().min(5, 'Say what was done.').max(1000) })
