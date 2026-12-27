/*
 * apps/web/src/server/routes/settings.ts — Phase D15
 *
 * [CHANGE TYPE]: TARGETED EDIT (the /exam route group only — every other
 *   route group in this file is unaffected)
 * [R-PHASE]: R8 — Academics IV: Report Cards, Transcripts, Promotion &
 *   Risk Assessment
 * [PURPOSE]: GET/PATCH /exam previously read and wrote promotion_min_average/
 *   promotion_required_passes via this file's own raw readSettings()/
 *   writeSettings() helpers — direct prisma.systemSettings queries that
 *   completely bypass settingsService.ts's cache. Since promotionService.ts
 *   (this same phase) now reads these two keys through settingsService.get()
 *   (which cache the value for up to 30 minutes — TTL_MS.EXAM), a PATCH
 *   through this route's old raw-bypass path would write the new value to
 *   the database correctly but leave settingsService's in-memory cache
 *   stale, so promotionService.ts's next read could still return the old
 *   value — the settings panel would appear to save successfully while the
 *   next promotion run silently used the previous threshold. Both GET and
 *   PATCH now go through settingsService.get()/setMany(), the same cached,
 *   validated path everything else in this domain uses, so admin edits to
 *   ExamGradingSettings.tsx's promotion fields are guaranteed to affect the
 *   very next runPromotion() call.
 * [DEPENDS ON]: apps/web/src/server/services/settingsService.ts
 *
 * [R-PHASE, cont.]: R12 — Library Domain & the Storage API Contract Fix.
 *   GET/PATCH /library's fine_per_day_mwk field is now backed by the real
 *   SETTING_KEYS.LIBRARY_FINE_PER_DAY (via settingsService.get/set)
 *   instead of the raw settings table — libraryService.ts's returnBook()
 *   (this phase) reads its per-day fine rate from that same setting, so
 *   an admin's edit in the panel now actually reaches the fine
 *   calculation. The other 8 /library fields are unchanged.
 *
 * Settings API for all role-contextual sections.
 *
 * Route groups:
 *   GET/PATCH  /settings/system             — Admin: school identity, calendar, security
 *   GET/PATCH  /settings/academic-policy    — Admin, High Rank: term dates, CA weights
 *   GET/PATCH  /settings/exam               — Admin, High Rank, Exam Officer: thresholds
 *   GET        /settings/grading-scales     — All (read); Admin, High Rank (write via PATCH /:id)
 *   PATCH      /settings/grading-scales/:id — Admin, High Rank: update single row
 *   POST       /settings/grading-scales/reset — Admin: reset all to MANEB defaults
 *   GET/PATCH  /settings/finance            — Admin, Finance: fee / payroll preferences
 *   GET        /settings/finance/rollout    — Admin (read), Finance, High Rank: v2 flag state
 *   POST       /settings/finance/rollout/propose          — Finance: propose a flag change
 *   POST       /settings/finance/rollout/:module/decision — High Rank: approve / reject
 *   GET/PATCH  /settings/hr                 — Admin, HR, High Rank: department/job-title taxonomy
 *   GET/PATCH  /settings/library            — Admin, Library: borrowing / fine rules
 *   GET/PATCH  /settings/classroom          — Academic: classroom preferences (per-user)
 *   GET/PATCH  /settings/notifications      — All: per-user push/email toggles
 *
 * All settings are stored as key-value pairs in the SystemSettings table.
 * Per-user settings are keyed as `{uid}:{key}` so each user has independent prefs.
 *
 * Mounted in api-app.ts:
 *   app.use('/settings', verifyAuth, settingsRouter)
 */

import 'server-only'
import { Router }            from 'express'
import { rateLimit } from '@/lib/ratelimit'
import { z }                 from 'zod'
import { prisma }            from '@/lib/prisma'
import { requireRole }       from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import {
  listGradingScales,
  updateGradeScales,
  resetToDefaults,
  invalidateGradeCache,
}                            from '@/server/services/gradeService'
import * as settingsService  from '@/server/services/settingsService'
import { saveExamPolicy }    from '@/server/services/history/policyRevisions'
import { GradeScaleSaveSchema, PolicyReasonSchema } from '@shared/schemas/history'
import * as hrService          from '@/server/services/hrService'
import * as auditService       from '@/server/services/auditService'
import type { Prisma }         from '@prisma/client'
import { SETTING_KEYS, SETTING_META, FINANCE_V2_MODULES } from '@shared/types/settings'
import { validateCaConfig } from '@shared/constants/exams'
import { validateIdFormat } from '@shared/constants/malawi/registration'
import type { SettingKey, DepartmentTitles, FinanceV2Module } from '@shared/types/settings'
import { logger }            from '@/lib/logger'
import { sendError } from '@/server/lib/sendError'
import { createDirectUploadTicket, FILE_PREFIX, getPublicViewUrl } from '@/lib/storage'

export const settingsRouter = Router()

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Read a set of settings keys, returning a key→value map */
async function readSettings(keys: string[]): Promise<Record<string, string>> {
  const rows = await prisma.systemSettings.findMany({ where: { key: { in: keys } } })
  return Object.fromEntries(rows.map((r) => [r.key, r.value as string]))
}

/** One upsert per pair, on the given client (the global one, or a caller's transaction). */
function settingUpserts(
  db:       Pick<Prisma.TransactionClient, 'systemSettings'>,
  pairs:    Record<string, string>,
  actorUid: string,
) {
  return Object.entries(pairs).map(([key, value]) =>
    db.systemSettings.upsert({
      where:  { key },
      create: { key, value, updatedByUid: actorUid },
      update: { value, updatedByUid: actorUid },
    }),
  )
}

/** Upsert a set of key-value pairs */
async function writeSettings(
  pairs:    Record<string, string>,
  actorUid: string,
): Promise<void> {
  await prisma.$transaction(settingUpserts(prisma, pairs, actorUid))
  logger.info({ event: 'settings.updated', keys: Object.keys(pairs), actorUid })
}

/** Per-user key prefix */
const userKey = (uid: string, key: string) => `${uid}:${key}`

async function readUserSettings(
  uid:  string,
  keys: string[],
): Promise<Record<string, string>> {
  const prefixed = keys.map((k) => userKey(uid, k))
  const rows     = await prisma.systemSettings.findMany({ where: { key: { in: prefixed } } })
  const map: Record<string, string> = {}
  for (const r of rows) {
    const shortKey = (r.key as string).replace(`${uid}:`, '')
    map[shortKey]  = r.value as string
  }
  return map
}

async function writeUserSettings(
  uid:      string,
  pairs:    Record<string, string>,
  actorUid: string,
): Promise<void> {
  const prefixed = Object.fromEntries(
    Object.entries(pairs).map(([k, v]) => [userKey(uid, k), v]),
  )
  await writeSettings(prefixed, actorUid)
}

// ─────────────────────────────────────────────────────────────────────────────
// SYSTEM CONFIG  (admin only)
// ─────────────────────────────────────────────────────────────────────────────

// [PRODUCTION FIX 2026-07-28] Was 'school_name', 'school_motto',
// 'school_address', 'school_phone', 'school_email', 'current_term',
// 'current_year', 'next_term_date', 'session_timeout_hr' — a confirmed
// duplicate of the dedicated School Identity panel (same school_name/
// address/phone/email keys, editable from two different forms) PLUS a
// dead field (school_motto, which nothing ever reads — the real slogan
// field is school_slogan) PLUS a broken one (current_year wrote to a key
// nobody reads; the real key is current_academic_year, SETTING_KEYS.
// CURRENT_ACADEMIC_YEAR). Calendar fields moved to Academic Policy below,
// using the corrected key name. Only genuinely system-level config remains.
const SYSTEM_KEYS = [
  'session_timeout_hr',
]

settingsRouter
  .route('/system')
  .get(requireRole(['admin']), async (req, res) => {
    const data = await readSettings(SYSTEM_KEYS)
    return res.json(data)
  })
  .patch(requireRole(['admin']), async (req, res) => {
    const allowed = Object.fromEntries(
      Object.entries(req.body as Record<string, string>)
        .filter(([k]) => SYSTEM_KEYS.includes(k)),
    )
    await writeSettings(allowed, req.user!.uid)
    return res.json({ ok: true })
  })

// ─────────────────────────────────────────────────────────────────────────────
// ACADEMIC POLICY  (admin | high_rank)
// ─────────────────────────────────────────────────────────────────────────────

// [PRODUCTION FIX 2026-07-28] current_academic_year (corrected — was
// current_year, a dead key nobody read), current_term, and next_term_date
// moved here from System Configuration, where they didn't semantically
// belong (this IS academic policy, not system config).
const ACADEMIC_KEYS = [
  'term1_start', 'term1_end', 'term2_start', 'term2_end',
  'term3_start', 'term3_end', 'min_attendance_pct',
  'report_card_comment_required',
  // [2026-10-22] 'ca_weight_pct'/'exam_weight_pct' removed: nothing ever read
  // them. Continuous-assessment weighting now lives in Exam & Grading
  // (SETTING_KEYS.EXAM_CA_*) and is what computeTermResults actually uses.
  'current_academic_year', 'current_term', 'next_term_date',
]

settingsRouter
  .route('/academic-policy')
  .get(requireRole(['admin', 'high_rank']), async (req, res) => {
    return res.json(await readSettings(ACADEMIC_KEYS))
  })
  .patch(requireRole(['admin', 'high_rank']), async (req, res) => {
    const allowed = Object.fromEntries(
      Object.entries(req.body as Record<string, string>)
        .filter(([k]) => ACADEMIC_KEYS.includes(k)),
    )
    await writeSettings(allowed, req.user!.uid)
    return res.json({ ok: true })
  })

// ─────────────────────────────────────────────────────────────────────────────
// CONTINUOUS-ASSESSMENT CONFIG  (any authenticated user — read only)
// Teachers need this to pick a CA slot when scheduling a test, and students see
// the same weights on their results; the full /exam group below is staff-only.
// ─────────────────────────────────────────────────────────────────────────────

settingsRouter.get('/exam/ca-config', async (_req, res) => {
  const v = await settingsService.getMany([
    SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED,
    SETTING_KEYS.EXAM_CA_COUNT,
    SETTING_KEYS.EXAM_CA_WEIGHTS,
  ])
  return res.json({
    enabled: v[SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED],
    count:   v[SETTING_KEYS.EXAM_CA_COUNT],
    weights: v[SETTING_KEYS.EXAM_CA_WEIGHTS],
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// EXAM SETTINGS  (admin | high_rank | exam_officer)
// ─────────────────────────────────────────────────────────────────────────────

settingsRouter
  .route('/exam')
  .get(requireRole(['admin', 'high_rank', 'exam_officer']), async (req, res) => {
    const vals = await settingsService.getMany([
      SETTING_KEYS.PROMOTION_MIN_AVERAGE,
      SETTING_KEYS.PROMOTION_REQUIRED_PASSES,
      SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED,
      SETTING_KEYS.EXAM_CA_COUNT,
      SETTING_KEYS.EXAM_CA_WEIGHTS,
    ])
    return res.json({
      promotion_min_average:     vals[SETTING_KEYS.PROMOTION_MIN_AVERAGE],
      promotion_required_passes: vals[SETTING_KEYS.PROMOTION_REQUIRED_PASSES],
      ca_aggregate_enabled:      vals[SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED],
      ca_count:                  vals[SETTING_KEYS.EXAM_CA_COUNT],
      ca_weights:                vals[SETTING_KEYS.EXAM_CA_WEIGHTS],
    })
  })
  .patch(requireRole(['admin', 'high_rank']), async (req, res) => {
    const body = req.body as {
      promotion_min_average?: number; promotion_required_passes?: number
      ca_aggregate_enabled?: boolean; ca_count?: number; ca_weights?: number[]
      reason?: unknown
    }
    const reason = PolicyReasonSchema.safeParse(body.reason)
    if (!reason.success) return res.status(400).json({ error: reason.error.issues[0]?.message })
    const updates: Array<{ key: SettingKey; value: number | boolean | number[] }> = []
    if (body.promotion_min_average     !== undefined) updates.push({ key: SETTING_KEYS.PROMOTION_MIN_AVERAGE,     value: body.promotion_min_average })
    if (body.promotion_required_passes !== undefined) updates.push({ key: SETTING_KEYS.PROMOTION_REQUIRED_PASSES, value: body.promotion_required_passes })

    // ── Continuous assessment. count + weights are cross-field (length ===
    // count, total < 100) so they are validated TOGETHER here - against the
    // submitted values, falling back to the stored ones for whichever was not
    // sent - before anything is written. Per-key shape is re-checked by
    // settingsService.setMany's zod schemas.
    const caTouched = body.ca_aggregate_enabled !== undefined || body.ca_count !== undefined || body.ca_weights !== undefined
    if (caTouched) {
      const cur = await settingsService.getMany([
        SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED, SETTING_KEYS.EXAM_CA_COUNT, SETTING_KEYS.EXAM_CA_WEIGHTS,
      ])
      const next = {
        enabled: body.ca_aggregate_enabled ?? cur[SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED],
        count:   body.ca_count             ?? cur[SETTING_KEYS.EXAM_CA_COUNT],
        weights: body.ca_weights           ?? cur[SETTING_KEYS.EXAM_CA_WEIGHTS],
      }
      // Count and weights are always kept consistent, so check them even when
      // aggregation is being switched OFF: a saved-but-broken set would block
      // the next time it is switched on.
      const problem = (next.enabled || body.ca_count !== undefined || body.ca_weights !== undefined)
        ? validateCaConfig({ count: next.count, weights: next.weights })
        : null
      if (problem) return res.status(400).json({ error: problem })
      if (body.ca_aggregate_enabled !== undefined) updates.push({ key: SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED, value: next.enabled })
      if (body.ca_count   !== undefined || body.ca_weights !== undefined) {
        updates.push({ key: SETTING_KEYS.EXAM_CA_COUNT,   value: next.count })
        updates.push({ key: SETTING_KEYS.EXAM_CA_WEIGHTS, value: next.weights })
      }
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update.' })
    }

    try {
      // [HC-1.3] Saved through the policy history, so a change of promotion rules or continuous assessment is kept.
      await saveExamPolicy(updates, { actor: { uid: req.user!.uid, role: req.user!.role }, reason: reason.data })
    } catch (err) {
      const e = err as Error & { validationErrors?: unknown }
      return sendError(res, err, { tags: { module: 'settings' }, extraFields: { validationErrors: e.validationErrors } })
    }
    return res.json({ ok: true })
  })

// ─────────────────────────────────────────────────────────────────────────────
// GRADING SCALES  (admin | high_rank — write; all authenticated — read)
// ─────────────────────────────────────────────────────────────────────────────

settingsRouter.get('/grading-scales', async (_req, res) => {
  return res.json(await listGradingScales())
})

// [HC-1.3] One request for every changed row, so one save is one version in the policy history.
settingsRouter.patch(
  '/grading-scales',
  requireRole(['admin', 'high_rank']),
  async (req, res) => {
    const parsed = GradeScaleSaveSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message })

    try {
      await updateGradeScales(parsed.data.changes, { actor: { uid: req.user!.uid, role: req.user!.role }, reason: parsed.data.reason })
    } catch (err) {
      return sendError(res, err, { tags: { module: 'settings', route: 'grading-scales' } })
    }
    return res.json(await listGradingScales())
  },
)

settingsRouter.post(
  '/grading-scales/reset',
  requireRole(['admin']),
  async (req, res) => {
    const reason = PolicyReasonSchema.safeParse((req.body as { reason?: unknown } | undefined)?.reason)
    if (!reason.success) return res.status(400).json({ error: reason.error.issues[0]?.message })

    try {
      await resetToDefaults({ actor: { uid: req.user!.uid, role: req.user!.role }, reason: reason.data })
    } catch (err) {
      return sendError(res, err, { tags: { module: 'settings', route: 'grading-scales' } })
    }
    invalidateGradeCache()
    return res.json(await listGradingScales())
  },
)

// ─────────────────────────────────────────────────────────────────────────────
// FINANCE SETTINGS  (read: admin | finance; change: FINANCE_GATES
// 'financeConfig.manage' — with `finance.v2.permissions` on, Finance only) [P1-10]
// ─────────────────────────────────────────────────────────────────────────────

const FINANCE_KEYS = [
  'fee_reminder_days_before', 'late_payment_penalty_pct',
  'late_payment_grace_days',  'invoice_due_days',
  'payroll_day_of_month',     'enable_usd_display',
  'receipt_prefix',
]

settingsRouter
  .route('/finance')
  .get(requireRole(['admin', 'finance']), async (req, res) => {
    const [scalars, payeBrackets, pensionPercent, loanInterestRate, expenseEvidenceThreshold] = await Promise.all([
      readSettings(FINANCE_KEYS),
      settingsService.get(SETTING_KEYS.FINANCE_PAYE_BRACKETS),
      settingsService.get(SETTING_KEYS.FINANCE_PENSION_PERCENT),
      // [PRODUCTION FIX 2026-07-28] PAYE brackets and pension percent were
      // real settings, correctly READ by payrollService.ts, but never
      // exposed through this route at all — confirmed FINANCE_KEYS never
      // included either key. Loan interest rate is a genuinely new
      // setting (nothing like it existed anywhere before). All three go
      // through the typed settingsService (not the generic string-only
      // readSettings/writeSettings helpers) since payeBrackets is a real
      // JSON array, matching the pattern already used for /settings/school.
      settingsService.get(SETTING_KEYS.STAFF_LOAN_INTEREST_RATE),
      // [P4-02] An expense above this amount needs its receipt before approval (while finance.v2.expenses is on).
      settingsService.get(SETTING_KEYS.FINANCE_EXPENSE_EVIDENCE_THRESHOLD),
    ])
    return res.json({ ...scalars, payeBrackets, pensionPercent, loanInterestRate, expenseEvidenceThreshold })
  })
  .patch(requireFinancePermission('financeConfig.manage'), async (req, res) => {
    const body = req.body as Record<string, unknown>
    const allowed = Object.fromEntries(
      Object.entries(body as Record<string, string>)
        .filter(([k]) => FINANCE_KEYS.includes(k)),
    )
    const uid = req.user!.uid
    const typed: Array<[SettingKey, unknown]> = []
    if (body.payeBrackets !== undefined) typed.push([SETTING_KEYS.FINANCE_PAYE_BRACKETS, body.payeBrackets])
    if (body.pensionPercent !== undefined) typed.push([SETTING_KEYS.FINANCE_PENSION_PERCENT, Number(body.pensionPercent)])
    if (body.loanInterestRate !== undefined) {
      typed.push([SETTING_KEYS.STAFF_LOAN_INTEREST_RATE, Number(body.loanInterestRate)])
    }
    // [P4-02]
    if (body.expenseEvidenceThreshold !== undefined) {
      typed.push([SETTING_KEYS.FINANCE_EXPENSE_EVIDENCE_THRESHOLD, Number(body.expenseEvidenceThreshold)])
    }
    try {
      // [P1-11] These values decide what people are charged and paid: the change and its audit row (old and new
      // values) are saved together. A value that is refused now saves nothing at all.
      if (Object.keys(allowed).length > 0 || typed.length > 0) {
        await prisma.$transaction(async (tx) => {
          const keys = [...Object.keys(allowed), ...typed.map(([key]) => key as string)]
          const rows = await tx.systemSettings.findMany({ where: { key: { in: keys } } })
          const before = Object.fromEntries(rows.map((r) => [r.key, r.value]))
          for (const upsert of settingUpserts(tx, allowed, uid)) await upsert
          for (const [key, value] of typed) await settingsService.set(key, value as never, uid, tx)
          await auditService.recordFinancial(tx, {
            action: 'finance.settings_updated', entityType: 'SystemSettings', entityId: 'finance',
            actorUid: uid, actorRole: req.user!.role,
            before, after: { ...allowed, ...Object.fromEntries(typed) },
          })
        })
        for (const [key] of typed) await settingsService.invalidate(key)
        logger.info({ event: 'settings.updated', keys: Object.keys(allowed), actorUid: uid })
      }
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Invalid finance settings data.', tags: { module: 'settings' } })
    }
    return res.json({ ok: true })
  })

// ─────────────────────────────────────────────────────────────────────────────
// FINANCE v2 ROLLOUT  (Finance Hardening Plan — D-28 / P0-03)
// ─────────────────────────────────────────────────────────────────────────────
//   GET  /settings/finance/rollout                   — admin (read-only), finance, high_rank
//   POST /settings/finance/rollout/propose           — finance proposes a flag change
//   POST /settings/finance/rollout/:module/decision  — high_rank approves / rejects
// Flags are never writable through the generic settings routes above; the
// proposer can never decide their own proposal (enforced in settingsService).

const RolloutModuleSchema = z.enum(
  FINANCE_V2_MODULES as [FinanceV2Module, ...FinanceV2Module[]],
)

const RolloutProposeSchema = z.object({
  module:  RolloutModuleSchema,
  enabled: z.boolean(),
  reason:  z.string().trim().min(1, 'A reason is required.').max(500),
})

const RolloutDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  note:     z.string().trim().max(500).optional(),
})

settingsRouter.get(
  '/finance/rollout',
  requireRole(['admin', 'finance', 'high_rank']),
  async (_req, res) => {
    try {
      return res.json({ modules: await settingsService.getFinanceV2Rollout() })
    } catch (err) {
      return sendError(res, err, { defaultStatus: 500, fallbackMessage: 'Could not load the rollout state.', tags: { module: 'settings' } })
    }
  },
)

settingsRouter.post(
  '/finance/rollout/propose',
  requireRole(['finance']),
  async (req, res) => {
    const parsed = RolloutProposeSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' })
    try {
      const proposal = await settingsService.proposeFinanceV2Change(
        parsed.data,
        { uid: req.user!.uid, role: req.user!.role },
      )
      return res.status(201).json({ proposal })
    } catch (err) {
      return sendError(res, err, { defaultStatus: 500, fallbackMessage: 'Could not record the proposal.', tags: { module: 'settings' } })
    }
  },
)

settingsRouter.post(
  '/finance/rollout/:module/decision',
  requireRole(['high_rank']),
  async (req, res) => {
    const mod = RolloutModuleSchema.safeParse(req.params['module'])
    if (!mod.success) return res.status(400).json({ error: 'Unknown finance module.' })
    const parsed = RolloutDecisionSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' })
    try {
      const result = await settingsService.decideFinanceV2Proposal(
        { module: mod.data, ...parsed.data },
        { uid: req.user!.uid, role: req.user!.role },
      )
      return res.json(result)
    } catch (err) {
      return sendError(res, err, { defaultStatus: 500, fallbackMessage: 'Could not record the decision.', tags: { module: 'settings' } })
    }
  },
)

// ─────────────────────────────────────────────────────────────────────────────
// HR SETTINGS  (admin | hr | high_rank) — production fix, 2026-07-27
// ─────────────────────────────────────────────────────────────────────────────
// Department -> job-title taxonomy. Goes through settingsService.get()/set()
// directly (not the readSettings/writeSettings string-map helpers above) —
// this value is a real JSON object (Record<department, title[]>), not a flat
// scalar, and settingsService.set() carries its own Zod validation
// (SETTING_VALUE_SCHEMAS) which the generic helpers don't apply.
// Leave settings: the field the form sends -> the setting it is saved under.
const LEAVE_FIELD_KEYS = {
  annualDays:       SETTING_KEYS.HR_ANNUAL_LEAVE_DAYS,
  sickFullDays:     SETTING_KEYS.HR_SICK_LEAVE_DAYS,
  sickHalfDays:     SETTING_KEYS.HR_SICK_HALF_PAY_DAYS,
  emergencyDays:    SETTING_KEYS.HR_EMERGENCY_LEAVE_DAYS,
  maternityDays:    SETTING_KEYS.HR_MATERNITY_LEAVE_DAYS,
  paternityDays:    SETTING_KEYS.HR_PATERNITY_LEAVE_DAYS,
  studyDays:        SETTING_KEYS.HR_STUDY_LEAVE_DAYS,
  maxConcurrentPct: SETTING_KEYS.HR_MAX_CONCURRENT_LEAVE_PCT,
  payPercent:       SETTING_KEYS.HR_LEAVE_PAY_PERCENT,
} as const
const LEAVE_SETTING_KEYS = Object.values(LEAVE_FIELD_KEYS)

settingsRouter
  .route('/hr')
  .get(requireRole(['admin', 'hr', 'high_rank']), async (req, res) => {
    const [departmentTitles, retirementAge, leave] = await Promise.all([
      settingsService.get(SETTING_KEYS.HR_DEPARTMENT_TITLES),
      settingsService.get(SETTING_KEYS.HR_RETIREMENT_AGE),
      settingsService.getMany(LEAVE_SETTING_KEYS),
    ])
    return res.json({
      departmentTitles,
      retirementAge,
      leave: {
        annualDays:      leave[SETTING_KEYS.HR_ANNUAL_LEAVE_DAYS],
        sickFullDays:    leave[SETTING_KEYS.HR_SICK_LEAVE_DAYS],
        sickHalfDays:    leave[SETTING_KEYS.HR_SICK_HALF_PAY_DAYS],
        emergencyDays:   leave[SETTING_KEYS.HR_EMERGENCY_LEAVE_DAYS],
        maternityDays:   leave[SETTING_KEYS.HR_MATERNITY_LEAVE_DAYS],
        paternityDays:   leave[SETTING_KEYS.HR_PATERNITY_LEAVE_DAYS],
        studyDays:       leave[SETTING_KEYS.HR_STUDY_LEAVE_DAYS],
        maxConcurrentPct: leave[SETTING_KEYS.HR_MAX_CONCURRENT_LEAVE_PCT],
        payPercent:      leave[SETTING_KEYS.HR_LEAVE_PAY_PERCENT],
      },
    })
  })
  .patch(requireRole(['admin', 'hr', 'high_rank']), async (req, res) => {
    // Either field may be sent on its own (the department editor and the
    // retirement-age card save independently), but at least one is required.
    const { departmentTitles, retirementAge, leave } = req.body as {
      departmentTitles?: unknown
      retirementAge?: unknown
      leave?: Record<string, unknown>
    }
    const hasTitles = departmentTitles !== undefined
    const hasAge    = retirementAge !== undefined
    const hasLeave  = leave !== undefined
    if (!hasTitles && !hasAge && !hasLeave) {
      return res.status(400).json({ error: 'departmentTitles, retirementAge or leave is required.' })
    }
    if (hasLeave && (!leave || typeof leave !== 'object')) {
      return res.status(400).json({ error: 'leave must be an object.' })
    }
    if (hasTitles && (!departmentTitles || typeof departmentTitles !== 'object')) {
      return res.status(400).json({ error: 'departmentTitles must be an object.' })
    }
    if (hasAge && typeof retirementAge !== 'number') {
      return res.status(400).json({ error: 'retirementAge must be a number.' })
    }
    try {
      if (hasTitles) {
        await settingsService.set(SETTING_KEYS.HR_DEPARTMENT_TITLES, departmentTitles as DepartmentTitles, req.user!.uid)
      }
      // settingsService.set() validates against SETTING_VALUE_SCHEMAS (50-75, whole number).
      if (hasAge) {
        await settingsService.set(SETTING_KEYS.HR_RETIREMENT_AGE, retirementAge as number, req.user!.uid)
      }
      // Leave days and leave pay. Each value is validated by its own schema in
      // settingsService.set(); then this year's balances are rebuilt so the new
      // days apply to everyone straight away (used / pending days are kept).
      if (hasLeave && leave) {
        const map: Array<[keyof typeof LEAVE_FIELD_KEYS, SettingKey]> = Object.entries(LEAVE_FIELD_KEYS) as never
        const entries = map.filter(([field]) => leave[field] !== undefined)
        for (const [field, key] of entries) {
          await settingsService.set(key, leave[field] as never, req.user!.uid)
        }
        if (entries.length > 0) await hrService.refreshLeaveBalances()
      }
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Invalid HR settings.', tags: { module: 'settings' } })
    }
    return res.json({ ok: true })
  })

  
// ─────────────────────────────────────────────────────────────────────────────
// ID NUMBER FORMATS  (admin | hr | high_rank) — 2026-11-21
// ─────────────────────────────────────────────────────────────────────────────
// How new employee numbers and student registration numbers are laid out, e.g.
// 'EMP-{YYYY}-000'. Staff and student numbers are generated from these (see
// hrService.createStaff and studentService.nextRegistrationNo); records that
// already have a number are never changed. Either field may be sent alone.
settingsRouter
  .route('/id-numbers')
  .get(requireRole(['admin', 'hr', 'high_rank']), async (_req, res) => {
    const [employeeNoFormat, studentRegistrationNoFormat] = await Promise.all([
      settingsService.get(SETTING_KEYS.HR_EMPLOYEE_NO_FORMAT),
      settingsService.get(SETTING_KEYS.STUDENT_REGISTRATION_NO_FORMAT),
    ])
    return res.json({ employeeNoFormat, studentRegistrationNoFormat })
  })
  .patch(requireRole(['admin', 'hr', 'high_rank']), async (req, res) => {
    const { employeeNoFormat, studentRegistrationNoFormat } = req.body as {
      employeeNoFormat?: unknown
      studentRegistrationNoFormat?: unknown
    }
    const updates: Array<[typeof SETTING_KEYS.HR_EMPLOYEE_NO_FORMAT | typeof SETTING_KEYS.STUDENT_REGISTRATION_NO_FORMAT, unknown]> = []
    if (employeeNoFormat !== undefined) updates.push([SETTING_KEYS.HR_EMPLOYEE_NO_FORMAT, employeeNoFormat])
    if (studentRegistrationNoFormat !== undefined) updates.push([SETTING_KEYS.STUDENT_REGISTRATION_NO_FORMAT, studentRegistrationNoFormat])
    if (updates.length === 0) {
      return res.status(400).json({ error: 'employeeNoFormat or studentRegistrationNoFormat is required.' })
    }
    for (const [, value] of updates) {
      if (typeof value !== 'string') return res.status(400).json({ error: 'The format must be text.' })
      const problem = validateIdFormat(value)
      if (problem) return res.status(400).json({ error: problem })
    }
    try {
      for (const [key, value] of updates) {
        await settingsService.set(key, (value as string).trim(), req.user!.uid)
      }
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Invalid ID number format.', tags: { module: 'settings' } })
    }
    return res.json({ ok: true })
  })


// ─────────────────────────────────────────────────────────────────────────────
// SCHOOL IDENTITY SETTINGS  (admin | hr | high_rank) — production fix, 2026-07-28
// ─────────────────────────────────────────────────────────────────────────────
// [PRODUCTION FIX 2026-07-28] SCHOOL_NAME/SLOGAN/VISION/MISSION/etc. were all
// real, publicly-read SETTING_KEYS with sensible defaults — but genuinely no
// route or UI anywhere ever let an admin change them. This is the missing
// write path. Scalar string fields go through the generic readSettings/
// writeSettings helpers; coreValues and leadershipTeam are real JSON
// arrays and go through settingsService.get/set directly (typed, with its
// own Zod validation), same split as the /hr route above.

const SCHOOL_SCALAR_KEYS = [
  SETTING_KEYS.SCHOOL_NAME,
  SETTING_KEYS.SCHOOL_SLOGAN,
  SETTING_KEYS.SCHOOL_SYSTEM_TAGLINE,
  SETTING_KEYS.SCHOOL_HERO_SUBTITLE,
  SETTING_KEYS.SCHOOL_VISION,
  SETTING_KEYS.SCHOOL_MISSION,
  SETTING_KEYS.SCHOOL_ADDRESS,
  SETTING_KEYS.SCHOOL_PHONE,
  SETTING_KEYS.SCHOOL_EMAIL,
  SETTING_KEYS.SOCIAL_FACEBOOK_URL,
  SETTING_KEYS.SOCIAL_TWITTER_URL,
  SETTING_KEYS.SOCIAL_INSTAGRAM_URL,
  SETTING_KEYS.SOCIAL_YOUTUBE_URL,
  SETTING_KEYS.SOCIAL_LINKEDIN_URL,
]

settingsRouter
  .route('/school')
  .get(requireRole(['admin', 'hr', 'high_rank']), async (req, res) => {
    const [scalars, coreValues, leadershipTeam, discoverCards, foundedYear] = await Promise.all([
      readSettings(SCHOOL_SCALAR_KEYS),
      settingsService.get(SETTING_KEYS.SCHOOL_CORE_VALUES),
      settingsService.get(SETTING_KEYS.SCHOOL_LEADERSHIP_TEAM),
      // [NEW] Discover-section card preview photos — same JSON-array/
      // typed-settingsService split as coreValues/leadershipTeam above.
      settingsService.get(SETTING_KEYS.SCHOOL_DISCOVER_CARDS),
      // [PRODUCTION FIX 2026-07-28] The "Years of excellence" figure on the
      // landing page is genuinely computed live from this setting — but the
      // setting itself had no write path anywhere, so in practice it was
      // stuck at its default forever. A number, so it goes through the
      // typed settingsService (like coreValues/leadershipTeam) rather than
      // the generic string-only readSettings/writeSettings helpers.
      settingsService.get(SETTING_KEYS.SCHOOL_FOUNDED_YEAR),
    ])
    // [NEW] Resolve each member's photoKey to a displayable URL for the
    // editor preview — same getPublicViewUrl() resolution as
    // /public/leadership, just also exposed here so the admin form doesn't
    // need to duplicate that logic client-side.
    const leadershipTeamWithPhotos = await Promise.all(
      leadershipTeam.map(async (m) => ({
        ...m,
        photoUrl: m.photoKey ? await getPublicViewUrl(m.photoKey) : null,
      })),
    )
    // [NEW] Same photoKey -> photoUrl resolution, for the Discover Cards
    // editor preview.
    const discoverCardsWithPhotos = await Promise.all(
      discoverCards.map(async (c) => ({
        ...c,
        photoUrl: c.photoKey ? await getPublicViewUrl(c.photoKey) : null,
      })),
    )
    return res.json({
      ...scalars,
      coreValues,
      leadershipTeam: leadershipTeamWithPhotos,
      discoverCards: discoverCardsWithPhotos,
      foundedYear,
    })
  })
  .patch(requireRole(['admin', 'hr', 'high_rank']), async (req, res) => {
    const body = req.body as Record<string, unknown>
    const scalarUpdates = Object.fromEntries(
      Object.entries(body as Record<string, string>)
        .filter(([k]) => SCHOOL_SCALAR_KEYS.includes(k as never)),
    )
    if (Object.keys(scalarUpdates).length > 0) {
      await writeSettings(scalarUpdates, req.user!.uid)
    }
    try {
      if (body.coreValues !== undefined) {
        await settingsService.set(SETTING_KEYS.SCHOOL_CORE_VALUES, body.coreValues as never, req.user!.uid)
      }
      if (body.leadershipTeam !== undefined) {
        await settingsService.set(SETTING_KEYS.SCHOOL_LEADERSHIP_TEAM, body.leadershipTeam as never, req.user!.uid)
      }
      if (body.discoverCards !== undefined) {
        await settingsService.set(SETTING_KEYS.SCHOOL_DISCOVER_CARDS, body.discoverCards as never, req.user!.uid)
      }
      if (body.foundedYear !== undefined) {
        await settingsService.set(SETTING_KEYS.SCHOOL_FOUNDED_YEAR, Number(body.foundedYear) as never, req.user!.uid)
      }
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Invalid school identity data.', tags: { module: 'settings' } })
    }
    return res.json({ ok: true })
  })

// POST /settings/leadership-photo/upload-ticket
// [PRODUCTION FIX] Was multer-based, going through this app's own Vercel
// function for the raw file bytes — hitting the same two hard limits as
// every other upload in this codebase (Vercel's 4.5MB request-body cap,
// and no retry on a dropped connection mid-upload). Same "upload first,
// get back a fileId, then include that id in the JSON PATCH" pattern as
// before — the client now uploads straight to R2 and only calls
// this to get authorized first. Same admin/hr/high_rank gating as
// GET/PATCH /school itself.
settingsRouter.post(
  '/leadership-photo/upload-ticket',
  requireRole(['admin', 'hr', 'high_rank']),
  rateLimit('upload-ticket'),
  async (req, res) => {
    try {
      const ticket = await createDirectUploadTicket(FILE_PREFIX.LEADERSHIP_PHOTO, req.body)
      res.json(ticket)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'settings', route: 'leadership-photo-ticket' } })
    }
  },
)

// POST /settings/discover-photo/upload-ticket
// [NEW] Same direct-to-R2 ticket pattern as leadership-photo above,
// for the four Discover-section card preview photos — FILE_PREFIX.DISCOVER_PHOTO
// instead of LEADERSHIP_PHOTO, same admin/hr/high_rank gating as GET/PATCH
// /school (this is a School Identity field, not a separate permission).
settingsRouter.post(
  '/discover-photo/upload-ticket',
  requireRole(['admin', 'hr', 'high_rank']),
  rateLimit('upload-ticket'),
  async (req, res) => {
    try {
      const ticket = await createDirectUploadTicket(FILE_PREFIX.DISCOVER_PHOTO, req.body)
      res.json(ticket)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'settings', route: 'discover-photo-ticket' } })
    }
  },
)

// ─────────────────────────────────────────────────────────────────────────────
// LIBRARY SETTINGS  (admin | library)
// ─────────────────────────────────────────────────────────────────────────────

const LIBRARY_KEYS = [
  'max_borrow_days_student', 'max_borrow_days_staff',
  'max_books_student',       'max_books_staff',
  'fine_grace_days',
  'max_fine_per_book_mwk',   'allow_student_upload',
  'require_approval',
]

settingsRouter
  .route('/library')
  .get(requireRole(['admin', 'library']), async (req, res) => {
    const [raw, finePerDay] = await Promise.all([
      readSettings(LIBRARY_KEYS),
      settingsService.get(SETTING_KEYS.LIBRARY_FINE_PER_DAY),
    ])
    return res.json({ ...raw, fine_per_day_mwk: String(finePerDay) })
  })
  .patch(requireRole(['admin', 'library']), async (req, res) => {
    const body = req.body as Record<string, string>
    const allowed = Object.fromEntries(
      Object.entries(body).filter(([k]) => LIBRARY_KEYS.includes(k)),
    )
    const writes: Promise<unknown>[] = [writeSettings(allowed, req.user!.uid)]
    if (body.fine_per_day_mwk !== undefined) {
      const n = Number(body.fine_per_day_mwk)
      if (!Number.isFinite(n) || n < 0) {
        return res.status(400).json({ error: 'fine_per_day_mwk must be a non-negative number.' })
      }
      writes.push(settingsService.set(SETTING_KEYS.LIBRARY_FINE_PER_DAY, n, req.user!.uid))
    }
    await Promise.all(writes)
    return res.json({ ok: true })
  })

// ─────────────────────────────────────────────────────────────────────────────
// CLASSROOM SETTINGS  (academic — per-user)
// ─────────────────────────────────────────────────────────────────────────────

const CLASSROOM_KEYS = [
  'default_assignment_days',  'marks_entry_reminder_hrs',
  'show_class_averages',      'lab_booking_advance_days',
  'default_exam_duration_min',
]

settingsRouter
  .route('/classroom')
  .get(requireRole(['academic', 'admin']), async (req, res) => {
    return res.json(await readUserSettings(req.user!.uid, CLASSROOM_KEYS))
  })
  .patch(requireRole(['academic', 'admin']), async (req, res) => {
    const allowed = Object.fromEntries(
      Object.entries(req.body as Record<string, string>)
        .filter(([k]) => CLASSROOM_KEYS.includes(k)),
    )
    await writeUserSettings(req.user!.uid, allowed, req.user!.uid)
    return res.json({ ok: true })
  })

// ─────────────────────────────────────────────────────────────────────────────
// NOTIFICATION PREFERENCES  (all roles — per-user)
// ─────────────────────────────────────────────────────────────────────────────

const NOTIF_KEYS = [
  'notif_announcements_push',    'notif_announcements_email',
  'notif_results_released_push', 'notif_results_released_email',
  'notif_fees_due_push',         'notif_fees_due_email',
  'notif_leave_status_push',     'notif_leave_status_email',
  'notif_library_overdue_push',  'notif_library_overdue_email',
  'notif_payslip_ready_push',    'notif_payslip_ready_email',
  'notif_pending_actions_push',  'notif_pending_actions_email',
  'notif_system_alerts_push',    'notif_system_alerts_email',
]

settingsRouter
  .route('/notifications')
  .get(async (req, res) => {
    const raw = await readUserSettings(req.user!.uid, NOTIF_KEYS)
    // Parse stored "true"/"false" strings → booleans
    const parsed: Record<string, boolean> = {}
    for (const k of NOTIF_KEYS) {
      parsed[k] = raw[k] !== 'false'   // default true if not set
    }
    return res.json(parsed)
  })
  .patch(async (req, res) => {
    const body    = req.body as Record<string, boolean>
    const allowed = Object.fromEntries(
      Object.entries(body)
        // [Issue 7] only declared keys AND real booleans — anything else is dropped
        .filter(([k, v]) => NOTIF_KEYS.includes(k) && typeof v === 'boolean')
        .map(([k, v]) => [k, String(v)]),
    )
    await writeUserSettings(req.user!.uid, allowed, req.user!.uid)
    return res.json({ ok: true })
  })
// ─────────────────────────────────────────────────────────────────────────────
// SINGLE SETTING BY KEY  (R15 — must stay the LAST route in this file so the
// param pattern never shadows the named routes above)
//
// W/hooks/useSettings.ts's useSetting()/useAcademicSettings() have always
// called GET /settings/{key}, but no such route existed — every single-key
// read (including the SETTING_KEYS.CURRENT_ACADEMIC_YEAR /
// SETTING_KEYS.CURRENT_TERM reads R15's PageHeader term badge and dashboard
// year/term wiring depend on) fell through to the 404 handler. Access is
// metadata-driven: SETTING_META[key].isPublic keys are readable by any
// authenticated user (verifyAuth is applied at the /settings mount); all
// other keys require admin or high_rank, matching the category routes above.
// Per-user (`{uid}:{key}`) settings are not reachable here — the key must be
// a declared SettingKey, and those keys never contain a ':' prefix.
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// GET /settings/public — every isPublic setting's value in one object.
//
// usePublicSettings() (W/hooks/useSettings.ts) reads this to learn the school's
// CURRENT_ACADEMIC_YEAR + CURRENT_TERM (both isPublic), which the Reports page
// and other period-scoped screens gate on (periodReady). This route MUST be
// registered BEFORE the '/:key' catch-all below — otherwise Express parses
// 'public' as a setting key, isDeclaredKey('public') fails, and the request
// 404s. That 404 leaves the client's `year` undefined, so every NON-admin
// Reports view falls through to the "academic year is not configured" empty
// state — i.e. the whole tab looks dead for most roles. Only isPublic values
// are ever returned, so this is readable by any authenticated user.
// ─────────────────────────────────────────────────────────────────────────────
settingsRouter.get('/public', async (_req, res) => {
  const publicKeys = (Object.keys(SETTING_META) as SettingKey[])
    .filter((k) => SETTING_META[k].isPublic)
  const values = await settingsService.getMany(publicKeys)
  return res.json(values)
})

settingsRouter.get('/:key', async (req, res) => {
  const rawKey = String(req.params['key'] ?? '')

  // Only declared setting keys are readable — anything else (including
  // per-user prefixed keys) is a 404, not a metadata leak.
  const isDeclaredKey = (k: string): k is SettingKey =>
    Object.prototype.hasOwnProperty.call(SETTING_META, k)

  if (!isDeclaredKey(rawKey)) {
    return res.status(404).json({ error: 'Unknown setting key.' })
  }

  const meta = SETTING_META[rawKey]
  if (!meta.isPublic) {
    const role = req.user?.role
    if (role !== 'admin' && role !== 'high_rank') {
      return res.status(403).json({ error: 'Access denied for your role' })
    }
  }

  const value = await settingsService.get(rawKey)
  return res.json({
    key:      rawKey,
    value,
    category: meta.category,
    isPublic: meta.isPublic,
  })
})