/**
 * packages/shared/schemas/finance-assets.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05 and P8-06: the request bodies of the fixed-asset and stock-value routes.
 * Amounts are strings with at most two decimal places; dates are YYYY-MM-DD. Unknown fields are refused.
 */
import { z } from 'zod'
import { COSTING_METHODS, COSTING_SCOPES, DISPOSAL_KINDS } from '../types/finance-assets'

const Amount = z.string().trim().regex(/^\d{1,10}(\.\d{1,2})?$/, 'Enter an amount with at most 2 decimal places.')
const PositiveAmount = Amount.refine((v) => Number(v) > 0, 'The amount must be more than zero.')
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date as YYYY-MM-DD.').refine((day) => {
  const date = new Date(`${day}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day
}, 'That date does not exist.')
const Reason = z.string().trim().min(3, 'Give a reason of at least 3 characters.').max(500)
const Note = z.string().trim().max(500).optional()

export const DecisionSchema = z.object({ note: Note }).strict()
export const RejectSchema = z.object({ note: Reason }).strict()
export const ReasonOnlySchema = z.object({ reason: Reason }).strict()

export const ProposeFixedAssetPolicySchema = z.object({
  label: z.string().trim().min(2).max(120),
  capitalisationThreshold: Amount,
  // The rules are checked in full by depreciationRulesProblems(), which names every category that is wrong.
  rules: z.record(z.string(), z.unknown()),
  reason: Note,
}).strict()

export const RequestCapitalisationSchema = z.object({
  assetId: z.string().min(1, 'Choose the asset.'),
  kind: z.enum(['OPENING', 'DONATION']),
  cost: PositiveAmount,
  capitalisedAt: Day.optional(),
  openingAccumulated: Amount.optional(),
  remainingLifeMonths: z.number().int().min(1).max(1200).optional(),
  note: Note,
}).strict()

export const RequestDisposalSchema = z.object({
  recordId: z.string().min(1, 'Choose the asset.'),
  kind: z.enum(DISPOSAL_KINDS),
  disposalDate: Day,
  proceeds: Amount.optional(),
  financialAccountId: z.string().min(1).optional(),
  reason: Reason,
}).strict()

export const PostDepreciationSchema = z.object({ periodId: z.string().min(1, 'Choose the month.') }).strict()

export const ProposeInventoryPolicySchema = z.object({
  label: z.string().trim().min(2).max(120),
  method: z.enum(COSTING_METHODS),
  scope: z.enum(COSTING_SCOPES),
  categories: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  reason: Note,
}).strict()

export const PostOpeningValuationSchema = z.object({
  lines: z.array(z.object({ itemId: z.string().min(1), unitCost: PositiveAmount }).strict()).min(1).max(500),
}).strict()
