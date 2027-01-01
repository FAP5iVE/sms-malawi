'use client'

/**
 * apps/web/src/components/exams/PromotionEngine.tsx — Phase D1
 *
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R8 — Academics IV: Report Cards, Transcripts, Promotion &
 *   Risk Assessment
 * [PURPOSE]: Wired into the Exams module (exams/page.tsx, this same
 *   phase, as a dedicated "Promotion" tab reachable from app navigation —
 *   nothing linked to this component before). Replaced the raw fetch() +
 *   `dynamic import('@/lib/firebase')` token-retrieval pattern with the
 *   R1-consolidated apiFetch, which already resolves the current user's ID
 *   token internally — removing both the manual token plumbing and the
 *   missing `?? ''` fallback on the NEXT_PUBLIC_API_URL template literal
 *   every other call site in the codebase already has (apiFetch owns that
 *   concern once, not per-caller). Replaced the hardcoded academicYear =
 *   '2025/2026' default with usePublicSchoolInfo()'s currentYear, the same
 *   live source R5 established for exactly this purpose.
 * [DEPENDS ON]: apps/web/src/hooks/usePublic.ts (usePublicSchoolInfo)
 *
 * Full-page UI for the student promotion engine.
 *
 * Flow:
 *   1. Select academic year → click "Run Preview"
 *   2. Preview results table renders (per-student outcome badges)
 *   3. Review summary stats (promoted / repeated / awaiting MANEB / skipped)
 *   4. Click "Commit Promotion" → confirmation dialog → API call → done
 *
 * Access: exam_officer, admin
 *
 * API calls:
 *   POST /promotion/:year/preview  → PromotionPreview
 *   POST /promotion/:year/commit   → { committed: number }
 *   GET  /promotion/:year          → existing PromotionRun
 */

import { STUDENT_STATUS_LABELS } from '@shared/schemas/student'
import type { ApiPromotionDrift, ApiPromotionPlacementState } from '@shared/types/api'
import { Button } from '@/components/ui/button'
import { useState, useCallback, useEffect } from 'react'
import { AnimatePresence, motion }     from 'framer-motion'
import {
  CheckCircle2,
  XCircle,
  Clock,
  AlertTriangle,
  Loader2,
  PlayCircle,
  Lock,
}                                      from 'lucide-react'
import { useAuthStore }                from '@/store/authStore'
import { useMotionEnabled }            from '@/store/motionStore'
import { apiFetch, ApiError }          from '@/lib/api-client'
import { usePublicSchoolInfo }         from '@/hooks/usePublic'
import {
  LIST_CONTAINER_VARIANTS,
  LIST_ITEM_VARIANTS,
  reducedMotionVariants,
  reducedMotionTransition,
  DURATION,
  EASE,
}                                      from '@/lib/motion'
import type { PromotionPreview, StudentPromotionResult, PromotionOutcome, PromotionEligibility } from '@/server/services/promotionService'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

const OUTCOME_CONFIG: Record<PromotionOutcome, {
  label: string
  icon:  React.ElementType
  chip:  string
}> = {
  PROMOTED:        { label: 'Promoted',         icon: CheckCircle2,  chip: 'text-tone-teal' },
  REPEATED:        { label: 'Repeats',          icon: XCircle,       chip: 'text-tone-coral' },
  AWAITING_MANEB:  { label: 'Awaiting MANEB',  icon: Clock,         chip: 'text-tone-amber' },
  ALREADY_AWAITING:{ label: 'Already waiting', icon: Clock,         chip: 'bg-base text-muted border-base' },
  SKIPPED_NO_RESULT:{ label: 'Skipped',        icon: AlertTriangle, chip: 'bg-base text-muted border-base' },
}

function OutcomeBadge({ outcome }: { outcome: PromotionOutcome }) {
  const { label, icon: Icon, chip } = OUTCOME_CONFIG[outcome]
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-semibold ${chip}`}>
      <Icon className="w-3 h-3" aria-hidden />
      {label}
    </span>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// CONFIRM DIALOG
// ─────────────────────────────────────────────────────────────────────────────

interface ConfirmDialogProps {
  preview:     PromotionPreview
  onConfirm:   () => void
  onCancel:    () => void
  committing:  boolean
}

function ConfirmDialog({ preview, onConfirm, onCancel, committing }: ConfirmDialogProps) {
  return (
    <Modal
      title="Confirm promotion"
      description={`Academic year ${preview.academicYear}`}
      onClose={onCancel}
      size="m"
      busy={committing}
      bodyClassName="space-y-5"
      footer={
        <>
        <button
          type="button"
          onClick={onCancel}
          disabled={committing}
          className={MODAL_BTN_SECONDARY}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={committing}
          className={MODAL_BTN_PRIMARY}
        >
          {committing && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}
          {committing ? 'Committing…' : 'Yes, Commit'}
        </button>
        </>
      }
    >
    <p className="text-sm text-body leading-relaxed">
      This will permanently update student records. Specifically:
    </p>

    <div className="grid grid-cols-3 gap-3 text-center">
      {[
        { label: 'Promoted',      value: preview.promoted,      color: 'text-emerald-600' },
        { label: 'Repeating',     value: preview.repeated,      color: 'text-tone-coral' },
        { label: 'Await MANEB',   value: preview.awaitingManeb, color: 'text-tone-amber' },
      ].map(({ label, value, color }) => (
        <div key={label} className="app-tint rounded-xl p-3">
          <p className={`text-xl font-bold font-heading ${color}`}>{value}</p>
          <p className="text-xs text-muted mt-0.5">{label}</p>
        </div>
      ))}
    </div>

    <p className="text-xs text-muted bg-brand-amber/8 border border-brand-amber/20 rounded-xl px-3 py-2">
      This action cannot be undone. Ensure all Term 3 results are released before committing.
    </p>
    </Modal>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// PROMOTION ENGINE
// ─────────────────────────────────────────────────────────────────────────────

function describePlacement(state: ApiPromotionPlacementState): string {
  const status = STUDENT_STATUS_LABELS[state.status as keyof typeof STUDENT_STATUS_LABELS] ?? 'Unknown status'
  return `${status}, ${state.className ?? 'no class'}`
}

export function PromotionEngine() {
  const { role }         = useAuthStore()
  const motionEnabled    = useMotionEnabled()
  const { data: schoolInfo } = usePublicSchoolInfo()

  const [academicYear, setAcademicYear] = useState('')
  const [preview,      setPreview]      = useState<PromotionPreview | null>(null)
  const [committed,    setCommitted]    = useState(false)
  const [loading,      setLoading]      = useState(false)
  const [committing,   setCommitting]   = useState(false)
  const [error,        setError]        = useState<string | null>(null)
  const [showConfirm,  setShowConfirm]  = useState(false)
  const [eligibility,  setEligibility]  = useState<PromotionEligibility | null>(null)
  // SIS-1.7: students who changed after the preview. Commit stays unavailable
  // until a fresh preview has been run.
  const [drift,        setDrift]        = useState<ApiPromotionDrift[] | null>(null)
  const [filterOutcome, setFilterOutcome] = useState<PromotionOutcome | 'ALL'>('ALL')
  const [search,       setSearch]       = useState('')

  const effectiveAcademicYear = academicYear || schoolInfo?.currentYear || ''
  const canCommit = role === 'admin' || role === 'exam_officer'

  // PR-2: promotion is only runnable in Term 3 once all Term 3 end-of-term
  // results are released. Fetch eligibility so the controls can disable and
  // explain why (the server enforces the same rule regardless).
  useEffect(() => {
    if (!effectiveAcademicYear) return
    let cancelled = false
    const encoded = encodeURIComponent(effectiveAcademicYear)
    apiFetch<PromotionEligibility>(`/promotion/${encoded}/eligibility`)
      .then((e) => { if (!cancelled) setEligibility(e) })
      .catch(() => { if (!cancelled) setEligibility(null) })
    return () => { cancelled = true }
  }, [effectiveAcademicYear])

  const blockedReason = eligibility && !eligibility.eligible ? eligibility.reason : null

  // ── API calls ─────────────────────────────────────────────────────────────

  const handlePreview = useCallback(async () => {
    if (!effectiveAcademicYear) return
    setLoading(true)
    setError(null)
    setDrift(null)
    setPreview(null)
    setCommitted(false)
    try {
      const encoded = encodeURIComponent(effectiveAcademicYear)
      const result = await apiFetch<PromotionPreview>(`/promotion/${encoded}/preview`, { method: 'POST' })
      setPreview(result)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error')
    } finally {
      setLoading(false)
    }
  }, [effectiveAcademicYear])

  const handleCommit = useCallback(async () => {
    if (!preview || !effectiveAcademicYear) return
    setCommitting(true)
    setError(null)
    try {
      const encoded = encodeURIComponent(effectiveAcademicYear)
      await apiFetch<{ committed: number }>(`/promotion/${encoded}/commit`, { method: 'POST' })
      setCommitted(true)
      setShowConfirm(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error')
      const changed = e instanceof ApiError ? (e.details as { drift?: ApiPromotionDrift[] } | undefined)?.drift : undefined
      if (changed?.length) {
        setDrift(changed)
        setShowConfirm(false)
      }
    } finally {
      setCommitting(false)
    }
  }, [effectiveAcademicYear, preview])

  // ── Filtered students ─────────────────────────────────────────────────────

  const filteredStudents: StudentPromotionResult[] = (preview?.students ?? []).filter((s) => {
    const matchSearch = !search || s.fullName.toLowerCase().includes(search.toLowerCase()) || s.registrationNo.includes(search)
    const matchOutcome = filterOutcome === 'ALL' || s.outcome === filterOutcome
    return matchSearch && matchOutcome
  })

  const containerVariants = reducedMotionVariants(motionEnabled, LIST_CONTAINER_VARIANTS)
  const itemVariants = reducedMotionVariants(motionEnabled, LIST_ITEM_VARIANTS)
  const itemTransition = reducedMotionTransition(motionEnabled, { duration: DURATION.fast, ease: EASE.out })

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6">

      {/* Header */}
      <div>
        <h1 className="font-heading text-2xl font-bold text-brand-navy">Promotion engine</h1>
        <p className="text-sm text-muted mt-0.5">
          End-of-year student promotion: Form 1→2→3→4 and Form 4 to MANEB awaiting status.
        </p>
      </div>

      {/* Controls */}
      <div className="flex items-end gap-4 flex-wrap">
        <div>
          <label className="block text-xs font-heading font-semibold text-muted mb-1.5">
            Academic year
          </label>
          <input
            value={effectiveAcademicYear}
            onChange={(e) => setAcademicYear(e.target.value)}
            placeholder="2025/2026"
            className="border border-base rounded-xl px-4 py-2.5 text-sm bg-page text-body w-40 focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
          />
        </div>

        <button
          type="button"
          onClick={handlePreview}
          disabled={loading || committed || Boolean(blockedReason)}
          title={blockedReason ?? undefined}
          className="flex items-center gap-2 min-h-[44px] px-6 rounded-xl text-sm font-heading font-semibold bg-brand-deep text-white hover:brightness-110 transition-colors disabled:opacity-60"
        >
          {loading
            ? <><Loader2 className="w-4 h-4 animate-spin" /> Generating…</>
            : <><PlayCircle className="w-4 h-4" /> Run Preview</>}
        </button>

        {preview && !drift && canCommit && !committed && (eligibility?.eligible ?? true) && (
          <button
            type="button"
            onClick={() => setShowConfirm(true)}
            className="flex items-center gap-2 min-h-[44px] px-6 rounded-xl text-sm font-heading font-semibold bg-btn-brand text-btn-brand-fg hover:bg-btn-brand-hover transition-colors"
          >
            <Lock className="w-4 h-4" />
            Commit promotion
          </button>
        )}

        {committed && (
          <div className="flex items-center gap-2 text-emerald-600 font-heading font-semibold text-sm">
            <CheckCircle2 className="w-5 h-5" />
            Promotion committed for {effectiveAcademicYear}
          </div>
        )}
      </div>

      {/* PR-2 eligibility notice */}
      {blockedReason && (
        <div role="status" className="flex items-start gap-2 bg-brand-amber/8 border border-brand-amber/20 rounded-xl px-4 py-3 text-sm text-body">
          <Lock className="w-4 h-4 shrink-0 mt-0.5 text-tone-amber" aria-hidden />
          <span>Promotion is locked: {blockedReason}</span>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="bg-brand-coral/8 border border-brand-coral/25 rounded-xl px-4 py-3 text-sm text-tone-coral">
          {error}
        </div>
      )}

      {drift && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h3 className="font-heading text-sm font-semibold text-body">Students changed since the preview</h3>
            <Button variant="outline" className="min-h-11" loading={loading} onClick={() => void handlePreview()}>
              Re-run preview
            </Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="border-b border-base">
                  {['Student', 'At preview', 'Now'].map((h) => (
                    <th key={h} className="py-2 pr-4 text-left text-xs font-heading font-semibold text-muted">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-base">
                {drift.map((d) => (
                  <tr key={d.studentId}>
                    <td className="py-2 pr-4">{d.fullName} <span className="text-xs text-muted">{d.registrationNo}</span></td>
                    <td className="py-2 pr-4">{describePlacement(d.expected)}</td>
                    <td className="py-2 pr-4">{d.actual ? describePlacement(d.actual) : 'Record removed'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Summary cards */}
      {preview && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[
            { label: 'Promoted',      value: preview.promoted,       color: 'text-tone-teal', bg: '', outcome: 'PROMOTED' as PromotionOutcome },
            { label: 'Repeating',     value: preview.repeated,       color: 'text-tone-coral',  bg: '', outcome: 'REPEATED' as PromotionOutcome },
            { label: 'Await MANEB',   value: preview.awaitingManeb,  color: 'text-tone-amber',  bg: '', outcome: 'AWAITING_MANEB' as PromotionOutcome },
            { label: 'Skipped',       value: preview.skipped,        color: 'text-muted',         bg: 'bg-page', outcome: 'SKIPPED_NO_RESULT' as PromotionOutcome },
          ].map(({ label, value, color, outcome }) => (
            <button
              key={label}
              type="button"
              onClick={() => setFilterOutcome(filterOutcome === outcome ? 'ALL' : outcome)}
              className={`text-left rounded-xl p-4 transition-colors app-tint hover:bg-brand-teal/10 ${
                filterOutcome === outcome ? 'ring-2 ring-brand-teal' : ''
              }`}
            >
              <p className={`text-2xl font-bold font-heading ${color}`}>{value}</p>
              <p className="text-xs text-muted mt-1">{label}</p>
            </button>
          ))}
        </div>
      )}

      {/* Filters */}
      {preview && (
        <div className="flex items-center gap-3 flex-wrap">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or reg no…"
            className="border border-base rounded-xl px-4 py-2.5 text-sm bg-page text-body flex-1 min-w-48 focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
          />
          {filterOutcome !== 'ALL' && (
            <button
              type="button"
              onClick={() => setFilterOutcome('ALL')}
              className="text-xs text-tone-teal font-heading font-semibold app-action"
            >
              Clear filter
            </button>
          )}
          <p className="text-xs text-muted">{filteredStudents.length} student(s)</p>
        </div>
      )}

      {/* Student list */}
      {preview && filteredStudents.length > 0 && (
        <>
          {/* Desktop table — [PRODUCTION FIX] was its own bordered card,
             redundant nested inside ModuleSurface's panel. */}
          <div className="hidden md:block overflow-hidden">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-page border-b border-base">
                  {['Reg No.', 'Name', 'Current Form', 'Average', 'Passes', 'Outcome', 'Next Class'].map((h) => (
                    <th key={h} className="px-4 py-3 text-left text-xs font-heading font-semibold text-muted ">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <motion.tbody
                key={`tbody-${filteredStudents.length}`}
                initial="hidden"
                animate="visible"
                variants={reducedMotionVariants(motionEnabled, {
                  hidden: {},
                  visible: { transition: { staggerChildren: filteredStudents.length <= 15 ? 0.025 : 0 } },
                })}
                className="divide-y divide-base"
              >
                {filteredStudents.map((s) => (
                  <motion.tr
                    key={s.studentId}
                    variants={reducedMotionVariants(motionEnabled, {
                      hidden:   { opacity: 0, y: 4 },
                      visible:  { opacity: 1, y: 0, transition: { duration: 0.15, ease: 'easeOut' } },
                    })}
                    className="hover:bg-page transition-colors"
                  >
                    <td className="px-4 py-3 font-mono text-xs">{s.registrationNo}</td>
                    <td className="px-4 py-3 font-medium">{s.fullName}</td>
                    <td className="px-4 py-3">Form {s.currentForm} ({s.currentClass})</td>
                    <td className="px-4 py-3 tabular">{s.annualAverage.toFixed(1)}%</td>
                    <td className="px-4 py-3 text-center">{s.subjectPasses}</td>
                    <td className="px-4 py-3"><OutcomeBadge outcome={s.outcome} /></td>
                    <td className="px-4 py-3 text-muted text-xs">{s.nextClassName ?? '—'}</td>
                  </motion.tr>
                ))}
              </motion.tbody>
            </table>
          </div>

          {/* Mobile card list */}
          <motion.ul
            key={`mobile-list-${filteredStudents.length}`}
            variants={containerVariants}
            initial="hidden"
            animate="visible"
            className="space-y-2 md:hidden"
          >
            {filteredStudents.map((s) => (
              <motion.li
                key={s.studentId}
                variants={itemVariants}
                transition={itemTransition}
                className="border-b border-base py-3 last:border-b-0 space-y-1.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-heading font-semibold text-sm text-body">{s.fullName}</p>
                    <p className="text-xs text-muted">{s.registrationNo} · Form {s.currentForm}</p>
                  </div>
                  <OutcomeBadge outcome={s.outcome} />
                </div>
                <div className="flex gap-3 text-xs text-muted">
                  <span>Avg: <strong className="text-body">{s.annualAverage.toFixed(1)}%</strong></span>
                  <span>Passes: <strong className="text-body">{s.subjectPasses}</strong></span>
                  {s.nextClassName && <span>→ <strong className="text-body">{s.nextClassName}</strong></span>}
                </div>
                <p className="text-xs text-muted italic">{s.reason}</p>
              </motion.li>
            ))}
          </motion.ul>
        </>
      )}

      {preview && filteredStudents.length === 0 && (
        <div className="text-center py-16 text-muted text-sm">
          No students match the current filter.
        </div>
      )}

      {/* Confirmation dialog */}
      <AnimatePresence>
        {showConfirm && preview && (
          <ConfirmDialog
            preview={preview}
            onConfirm={handleCommit}
            onCancel={() => setShowConfirm(false)}
            committing={committing}
          />
        )}
      </AnimatePresence>
    </div>
  )
}