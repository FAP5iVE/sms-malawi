'use client'

/*
 * apps/web/src/components/settings/ExamGradingSettings.tsx — Phase D15 / D4
 *
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R8 — Academics IV: Report Cards, Transcripts, Promotion &
 *   Risk Assessment
 * [PURPOSE]: Repointed `import { apiClient } from '@/lib/api-client'` — no
 *   such export has ever existed in that file (only apiFetch, the R1
 *   canonical client) — a confirmed build-breaking error, not merely a
 *   style inconsistency. Every call site in this file already used the
 *   correct method/body signature apiFetch expects, so the fix is the
 *   import and the function name only. The promotion-threshold fields
 *   already read/write the same key names (promotion_min_average/
 *   promotion_required_passes) that promotionService.ts (this same phase)
 *   now reads through settingsService.get() — GET/PATCH /settings/exam
 *   (this same phase) is what makes the two sides of this path agree; no
 *   further change needed here.
 *
 * Admin and High Rank interface for configuring the grading scale.
 * Reads from and writes to the `grading_scales` table via gradeService.
 * Calls invalidateGradeCache() on save to flush the server-side cache.
 *
 * Exam types managed:
 *   MSCE          — Form 4 MANEB national (grades 1–9)
 *   JCE           — Form 2 MANEB national (grades A–F)
 *   INTERNAL_F1F2 — Internal exams Forms 1 & 2
 *   INTERNAL_F3F4 — Internal exams Forms 3 & 4
 *
 * Also manages:
 *   - Promotion thresholds (min average %, min subject passes) — informational
 *     context surfaced to admins; the real promotion determinant is the
 *     subject-count/English/distinction-tier MANEB rule in promotionService.ts
 *   - Results release policy (auto vs manual)
 */
/*
 * [CHANGE TYPE]: TARGETED EDIT
 * [PLAN]: Historical Continuity HC-1.3.
 * [PURPOSE]: One save is one version in the policy history: every changed row of every exam type goes in one
 *   request (before, only the tab showing was saved and each row was its own request), only the promotion and
 *   continuous-assessment fields that changed are sent, with an optional reason. Adds the Policy history drawer.
 */
/*
 * [MAINT 2026-10-22 — Continuous Assessment]: adds the "Continuous
 *   Assessment" section — an on/off switch for aggregating continuous
 *   assessments into the end-of-term result, how many there are, and each
 *   one's weight (percent of the final term mark). The end-of-term exam
 *   carries the remainder, shown live. Validated with the same
 *   validateCaConfig() the server runs, so what saves is exactly what the
 *   term-results calculation accepts. Replaces the old, unused C.A./Exam
 *   weight fields on the Academic Policy screen.
 */
/*
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R15 — UI/UX Polish: Shared Components, Dashboards,
 *   Confirmation Dialogs & Data-Display Consistency
 * [PURPOSE]: handleReset()'s blocking, non-accessible window.confirm() is
 *   replaced by the shared ConfirmDialog (same phase) — focus-trapped,
 *   Escape-dismissable, Cancel-focused by default, reduced-motion
 *   compliant.
 * [DEPENDS ON]: W/components/shared/ConfirmDialog.tsx (same phase)
 */

import { useState, useEffect }   from 'react'
import { PolicyHistory }         from '@/components/history/PolicyHistory'
import { MotionBottomSheet }     from '@/components/shared/MotionBottomSheet'
import { StatusText } from '@/components/shared/StatusText'
import { Loader2, Save, RotateCcw, AlertTriangle, History } from 'lucide-react'
import { ApiError, apiFetch }    from '@/lib/api-client'
import { POLICY_REASON_MAX }     from '@shared/schemas/history'
import ConfirmDialog             from '@/components/shared/ConfirmDialog'
import {
  EXAM_TYPE_LABELS, type ExamTypeKey,
  CA_MAX_COUNT, validateCaConfig, totalCaWeight, examWeightFor,
} from '@shared/constants/exams'

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

interface GradeRow {
  id:           string
  examType:     string
  grade:        string
  minPercent:   number
  maxPercent:   number
  pass:         boolean
  label:        string | null
  displayOrder: number
}

interface ExamForm {
  promotionMin:    number
  promotionPasses: number
  caEnabled:       boolean
  caCount:         number
  caWeights:       string[]
}

const gradeValues = (r: GradeRow) => ({ minPercent: r.minPercent, maxPercent: r.maxPercent, pass: r.pass, label: r.label || null })

/** The rows that differ from what was loaded, each with what was loaded. */
function gradeChanges(rows: GradeRow[], loaded: GradeRow[]) {
  const before = new Map(loaded.map((r) => [r.id, r]))
  return rows.flatMap((r) => {
    const was = before.get(r.id)
    if (!was || JSON.stringify(gradeValues(was)) === JSON.stringify(gradeValues(r))) return []
    return [{ examType: r.examType, change: { id: r.id, ...gradeValues(r), expected: gradeValues(was) } }]
  })
}

/** Only the exam settings that differ from what was loaded, so a save cannot undo someone else's other fields. */
function examChanges(now: ExamForm, was: ExamForm) {
  const weights = now.caWeights.map((w) => (w.trim() === '' ? NaN : Number(w)))
  const promotion = {
    ...(now.promotionMin !== was.promotionMin ? { promotion_min_average: now.promotionMin } : {}),
    ...(now.promotionPasses !== was.promotionPasses ? { promotion_required_passes: now.promotionPasses } : {}),
  }
  const switched = now.caEnabled !== was.caEnabled
  const edited = now.caCount !== was.caCount || now.caWeights.join() !== was.caWeights.join()
  // count/weights are only sent when valid, so a half-edited (but switched-off) form can never overwrite the stored
  // good values. Switching on sends them too: what is on the screen is what takes effect.
  const sendWeights = (edited || (switched && now.caEnabled)) && !validateCaConfig({ count: now.caCount, weights })
  const ca = {
    ...(switched ? { ca_aggregate_enabled: now.caEnabled } : {}),
    ...(sendWeights ? { ca_count: now.caCount, ca_weights: weights } : {}),
  }
  return { promotion, ca }
}


// ─────────────────────────────────────────────────────────────────────────────
// GRADE SCALE TABLE (editable)
// ─────────────────────────────────────────────────────────────────────────────

function GradeScaleTable({
  rows,
  onUpdate,
}: {
  rows:     GradeRow[]
  onUpdate: (id: string, field: 'minPercent' | 'maxPercent' | 'pass' | 'label', value: number | boolean | string) => void
}) {
  if (rows.length === 0) return null

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="bg-page border-b border-base">
            {['Grade', 'Min %', 'Max %', 'Label', 'Pass?'].map((h) => (
              <th key={h} className="px-3 py-2.5 text-left text-xs font-heading font-semibold text-muted">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-base">
          {rows.map((row) => (
            <tr key={row.id} className="hover:bg-page">
              <td className="px-3 py-2.5 font-bold font-heading text-brand-navy">{row.grade}</td>
              <td className="px-3 py-2">
                <input
                  type="number"
                  min={0} max={100}
                  value={row.minPercent}
                  aria-label={`Grade ${row.grade} lowest mark`}
                  onChange={(e) => onUpdate(row.id, 'minPercent', Number(e.target.value))}
                  className="w-16 min-h-9 border border-base rounded-lg px-2 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
                />
              </td>
              <td className="px-3 py-2">
                <input
                  type="number"
                  min={0} max={100}
                  value={row.maxPercent}
                  aria-label={`Grade ${row.grade} highest mark`}
                  onChange={(e) => onUpdate(row.id, 'maxPercent', Number(e.target.value))}
                  className="w-16 min-h-9 border border-base rounded-lg px-2 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
                />
              </td>
              <td className="px-3 py-2">
                <input
                  value={row.label ?? ''}
                  aria-label={`Grade ${row.grade} label`}
                  onChange={(e) => onUpdate(row.id, 'label', e.target.value)}
                  className="w-28 min-h-9 border border-base rounded-lg px-2 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
                />
              </td>
              <td className="px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={row.pass}
                  onChange={(e) => onUpdate(row.id, 'pass', e.target.checked)}
                  className="w-4 h-4 accent-brand-teal"
                  aria-label={`Grade ${row.grade} passes`}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// EXAM GRADING SETTINGS
// ─────────────────────────────────────────────────────────────────────────────

export function ExamGradingSettings() {
  const [scales,       setScales]       = useState<GradeRow[]>([])
  const [activeType,   setActiveType]   = useState<ExamTypeKey>('MSCE')
  const [promotionMin, setPromotionMin] = useState(35)
  const [promotionPasses, setPromotionPasses] = useState(4)
  // Continuous assessment. caWeights is kept as strings so a field can be
  // cleared mid-edit; it is parsed + validated before save.
  const [caEnabled, setCaEnabled] = useState(false)
  const [caCount,   setCaCount]   = useState(2)
  const [caWeights, setCaWeights] = useState<string[]>(['15', '15'])
  const [loading,      setLoading]      = useState(true)
  const [saving,       setSaving]       = useState(false)
  const [notice,       setNotice]       = useState<'saved' | 'unchanged' | null>(null)
  const [resetting,    setResetting]    = useState(false)
  const [confirmResetOpen, setConfirmResetOpen] = useState(false)
  const [error,        setError]        = useState<string | null>(null)
  const [conflict,     setConflict]     = useState(false)
  const [loadFailed,   setLoadFailed]   = useState(false)
  /** What the server holds, to send only what differs from it. */
  const [loadedScales, setLoadedScales] = useState<GradeRow[]>([])
  const [loadedExam,   setLoadedExam]   = useState<ExamForm>({ promotionMin: 35, promotionPasses: 4, caEnabled: false, caCount: 2, caWeights: ['15', '15'] })
  const [reason,       setReason]       = useState('')
  const [historyOpen,  setHistoryOpen]  = useState(false)
  /** Bumped by "Reload settings". */
  const [attempt,      setAttempt]      = useState(0)

  // R19 — `loading` now starts `true` above (the effect below always fetches
  // immediately on mount), so no setState is needed before starting the
  // request — the `.then/.catch/.finally` chain that follows was already
  // correctly deferred and never flagged.
  useEffect(() => {
    Promise.all([
      apiFetch<GradeRow[]>('/settings/grading-scales'),
      apiFetch<{
        promotion_min_average: number; promotion_required_passes: number
        ca_aggregate_enabled?: boolean; ca_count?: number; ca_weights?: number[]
      }>('/settings/exam'),
    ])
      .then(([scaleData, examSettings]) => {
        const caStored = !!examSettings.ca_count && examSettings.ca_weights?.length === examSettings.ca_count
        const form: ExamForm = {
          promotionMin:    examSettings.promotion_min_average,
          promotionPasses: examSettings.promotion_required_passes,
          caEnabled:       examSettings.ca_aggregate_enabled ?? false,
          caCount:         caStored ? examSettings.ca_count! : 2,
          caWeights:       caStored ? examSettings.ca_weights!.map(String) : ['15', '15'],
        }
        setScales(scaleData)
        setLoadedScales(scaleData)
        setPromotionMin(form.promotionMin)
        setPromotionPasses(form.promotionPasses)
        setCaEnabled(form.caEnabled)
        setCaCount(form.caCount)
        setCaWeights(form.caWeights)
        setLoadedExam(form)
      })
      // No defaults in place of what could not be read: a save would then write them over the real settings.
      .catch((e) => {
        setLoadFailed(true)
        setError(e instanceof Error ? e.message : 'Failed to load settings')
      })
      .finally(() => setLoading(false))
  }, [attempt])

  function reload() {
    setError(null)
    setConflict(false)
    setLoadFailed(false)
    setLoading(true)
    setAttempt((n) => n + 1)
  }

  function updateRow(
    id:    string,
    field: 'minPercent' | 'maxPercent' | 'pass' | 'label',
    value: number | boolean | string,
  ) {
    setScales((prev) =>
      prev.map((r) => r.id === id ? { ...r, [field]: value } : r),
    )
  }

  // Live view of the continuous-assessment form. NaN/blank => invalid.
  const caWeightNums = caWeights.map((w) => (w.trim() === '' ? NaN : Number(w)))
  const caProblem    = validateCaConfig({ count: caCount, weights: caWeightNums })
  const caTotal      = totalCaWeight(caWeightNums.map((n) => (Number.isFinite(n) ? n : 0)))
  const caExamShare  = examWeightFor(caWeightNums.map((n) => (Number.isFinite(n) ? n : 0)))

  function changeCaCount(next: number) {
    const n = Math.max(1, Math.min(CA_MAX_COUNT, Math.round(Number.isFinite(next) ? next : 1)))
    setCaCount(n)
    // Keep existing weights; pad new slots with an even-ish default.
    setCaWeights((prev) => Array.from({ length: n }, (_, i) => prev[i] ?? String(Math.max(1, Math.floor(30 / n)))))
  }

  const examForm: ExamForm = { promotionMin, promotionPasses, caEnabled, caCount, caWeights }
  const changedRows = gradeChanges(scales, loadedScales)
  const changedExam = examChanges(examForm, loadedExam)
  const unsaved = [
    ...(Object.entries(EXAM_TYPE_LABELS) as [ExamTypeKey, string][])
      .filter(([key]) => changedRows.some((r) => r.examType === key))
      .map(([, label]) => label),
    ...(Object.keys(changedExam.ca).length ? ['Continuous assessment'] : []),
    ...(Object.keys(changedExam.promotion).length ? ['Promotion thresholds'] : []),
  ]

  function announce(next: 'saved' | 'unchanged') {
    setNotice(next)
    setTimeout(() => setNotice(null), 3000)
  }

  async function handleSave() {
    // Block a save that would be rejected (or worse, accepted but unusable).
    if (caEnabled && caProblem) {
      setError(caProblem)
      return
    }
    setError(null)
    setConflict(false)
    setNotice(null)
    const changes = changedRows.map((r) => r.change)
    const exam = { ...changedExam.promotion, ...changedExam.ca }
    if (changes.length === 0 && Object.keys(exam).length === 0) {
      announce('unchanged')
      return
    }
    const why = reason.trim() || undefined
    setSaving(true)
    try {
      if (changes.length) {
        const fresh = await apiFetch<GradeRow[]>('/settings/grading-scales', {
          method: 'PATCH',
          body:   JSON.stringify({ changes, reason: why }),
        })
        setScales(fresh)
        setLoadedScales(fresh)
      }
      if (Object.keys(exam).length) {
        await apiFetch('/settings/exam', { method: 'PATCH', body: JSON.stringify({ ...exam, reason: why }) })
        setLoadedExam(examForm)
      }
      setReason('')
      announce('saved')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save settings')
      setConflict(e instanceof ApiError && e.status === 409)
    } finally {
      setSaving(false)
    }
  }

  async function handleReset() {
    // R15: confirmation moved to the shared ConfirmDialog — the button now
    // opens it, and this runs only from the dialog's onConfirm.
    setConfirmResetOpen(false)
    setResetting(true)
    setError(null)
    setNotice(null)
    try {
      const fresh = await apiFetch<GradeRow[]>('/settings/grading-scales/reset', {
        method: 'POST',
        body:   JSON.stringify({ reason: reason.trim() || undefined }),
      })
      setScales(fresh)
      setLoadedScales(fresh)
      setReason('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Reset failed')
    } finally {
      setResetting(false)
    }
  }

  const visibleRows = scales.filter((r) => r.examType === activeType)

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-heading font-bold text-lg text-brand-navy">Exam and grading configuration</h2>
        <p className="text-sm text-muted mt-0.5">Configure grade boundaries and promotion thresholds.</p>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 bg-brand-coral/8 border border-brand-coral/25 rounded-xl px-4 py-3 text-sm text-tone-coral">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
          {error}
          {(conflict || loadFailed) && (
            <button type="button" onClick={reload} className="min-h-11 text-sm font-heading font-semibold underline">
              Reload settings
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-muted text-sm">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading settings…
        </div>
      ) : loadFailed ? null : ( // Nothing to edit or reset until the real values are on screen.
        <>
          {/* Exam type tabs */}
          <div className="flex gap-2 flex-wrap">
            {(Object.entries(EXAM_TYPE_LABELS) as [ExamTypeKey, string][]).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveType(key)}
                className={`px-3 py-2 rounded-xl text-xs font-heading font-semibold border transition-colors min-h-9 ${
                  activeType === key
                    ? 'bg-brand-navy text-white border-brand-navy'
                    : 'bg-surface border-base text-muted hover:border-brand-navy/30 hover:text-body'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Grade scale table */}
          {/* Locked while saving or resetting: the reply replaces the rows. */}
          <fieldset disabled={saving || resetting} className="min-w-0">
            <GradeScaleTable rows={visibleRows} onUpdate={updateRow} />
          </fieldset>

          {/* Continuous assessment */}
          <div className="pt-4 border-t border-base">
            <h3 className="font-heading font-semibold text-sm text-body mb-1">
              Continuous assessment
            </h3>
            <p className="text-xs text-muted mb-4 max-w-xl">
              Choose whether tests, quizzes, assignments and midterms (continuous assessments) are
              added into each subject&apos;s end-of-term result. When off, the end-of-term result is the
              end-of-term exam alone.
            </p>

            <label className="flex items-start gap-3 cursor-pointer mb-4">
              <input
                type="checkbox"
                checked={caEnabled}
                onChange={(e) => setCaEnabled(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-brand-teal"
              />
              <span className="text-sm font-medium text-body">
                Aggregate continuous assessments into the end-of-term result
              </span>
            </label>

            {caEnabled && (
              <div className="space-y-4 max-w-md">
                <div>
                  <label className="block text-xs font-heading font-semibold text-muted mb-1.5">
                    Number of continuous assessments per term
                  </label>
                  <input
                    type="number" min={1} max={CA_MAX_COUNT}
                    value={caCount}
                    onChange={(e) => changeCaCount(Number(e.target.value))}
                    className="w-24 min-h-11 border border-base rounded-xl px-3 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
                  />
                </div>

                <div>
                  <p className="block text-xs font-heading font-semibold text-muted mb-1.5">
                    Weight of each (% of the final term mark)
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {caWeights.map((w, i) => (
                      <div key={i}>
                        <label className="block text-xs text-muted mb-1">CA {i + 1}</label>
                        <input
                          type="number" min={1} max={99} step={1}
                          value={w}
                          onChange={(e) => setCaWeights((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
                          aria-label={`CA ${i + 1} weight percent`}
                          className="w-full min-h-11 border border-base rounded-xl px-3 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className={`rounded-xl border px-4 py-3 text-sm ${caProblem ? 'border-brand-coral/30 bg-brand-coral/5' : 'border-base bg-page'}`}>
                  <p className="text-body">
                    Continuous assessments: <span className="font-semibold">{caTotal}%</span>
                    {' · '}
                    End-of-term exam: <span className="font-semibold">{caProblem ? '-' : `${caExamShare}%`}</span>
                    {' · '}
                    Total: <span className="font-semibold">{caProblem ? '-' : '100%'}</span>
                  </p>
                  {caProblem && <p className="text-xs text-tone-coral mt-1">{caProblem}</p>}
                </div>
              </div>
            )}
          </div>

          {/* Promotion thresholds */}
          <div className="pt-4 border-t border-base">
            <h3 className="font-heading font-semibold text-sm text-body mb-4">
              Promotion thresholds
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 max-w-sm">
              <div>
                <label htmlFor="promotion-min-average" className="block text-xs font-heading font-semibold text-muted mb-1.5">
                  Minimum average (%)
                </label>
                <input
                  id="promotion-min-average"
                  type="number" min={0} max={100}
                  value={promotionMin}
                  onChange={(e) => setPromotionMin(Number(e.target.value))}
                  className="w-full min-h-11 border border-base rounded-xl px-3 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
                />
              </div>
              <div>
                <label htmlFor="promotion-required-passes" className="block text-xs font-heading font-semibold text-muted mb-1.5">
                  Min subject passes
                </label>
                <input
                  id="promotion-required-passes"
                  type="number" min={0} max={20}
                  value={promotionPasses}
                  onChange={(e) => setPromotionPasses(Number(e.target.value))}
                  className="w-full min-h-11 border border-base rounded-xl px-3 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
                />
              </div>
            </div>
          </div>

          {/* Reason and what is waiting to be saved */}
          <div className="pt-4 border-t border-base space-y-2 max-w-xl">
            <label htmlFor="exam-policy-reason" className="block text-xs font-heading font-semibold text-muted">
              Reason for change (optional)
            </label>
            <input
              id="exam-policy-reason"
              value={reason}
              maxLength={POLICY_REASON_MAX}
              disabled={saving || resetting}
              onChange={(e) => setReason(e.target.value)}
              className="w-full min-h-11 border border-base rounded-xl px-3 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
            />
            {unsaved.length > 0 && <p className="text-xs text-muted">{`Not saved yet: ${unsaved.join(', ')}`}</p>}
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || resetting}
              className="min-h-11 px-5 rounded-xl text-sm font-heading font-semibold bg-brand-navy text-white hover:bg-brand-navy/90 transition-colors disabled:opacity-60 flex items-center gap-2"
            >
              {saving
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</>
                : <><Save className="w-4 h-4" /> Save Settings</>}
            </button>
            {notice === 'saved' && <StatusText tone="success" size="md">Saved</StatusText>}
            {notice === 'unchanged' && <StatusText tone="neutral" size="md">No changes to save</StatusText>}
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="min-h-11 px-4 rounded-xl text-sm font-heading font-semibold border border-base text-muted hover:bg-page hover:text-body transition-colors flex items-center gap-2"
            >
              <History className="w-4 h-4" aria-hidden />
              Policy history
            </button>
            <button
              type="button"
              onClick={() => setConfirmResetOpen(true)}
              disabled={saving || resetting}
              className="min-h-11 px-4 rounded-xl text-sm font-heading font-semibold border border-base text-muted hover:bg-page hover:text-body transition-colors disabled:opacity-60 flex items-center gap-2 ml-auto"
            >
              {resetting
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : <RotateCcw className="w-4 h-4" />}
              Reset to MANEB defaults
            </button>
          </div>
        </>
      )}

      {/* R15 — shared confirmation dialog replaces window.confirm() */}
      <ConfirmDialog
        open={confirmResetOpen}
        title="Reset grading scales?"
        description="All grading scales will be restored to the MANEB defaults. Any custom grade boundaries will be replaced. The scale in use now is kept in Policy history."
        confirmLabel="Reset to defaults"
        destructive
        onConfirm={() => void handleReset()}
        onCancel={() => setConfirmResetOpen(false)}
      />

      <MotionBottomSheet open={historyOpen} onClose={() => setHistoryOpen(false)} title="Policy history" maxHeight="70dvh">
        <PolicyHistory />
      </MotionBottomSheet>
    </div>
  )
}