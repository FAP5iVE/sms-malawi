'use client'

/*
 * apps/web/src/components/history/AcademicTermsTable.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.1; Part 6 row B1. Hosted by components/settings/AcademicPolicySettings.tsx.
 * [PURPOSE]: The dates of each term, per academic year. Attendance totals on report cards, transcripts and student
 *   summaries are counted between these dates. A term nobody has entered uses the built-in default dates.
 *   The table opens on the saved current academic year and follows it when it is saved as a different one, waiting
 *   while there are unsaved dates so nothing typed is lost.
 */

import { useCallback, useEffect, useState } from 'react'
import { Loader2, Save } from 'lucide-react'
import { AcademicYearSelect } from '@/components/shared/AcademicYearSelect'
import { StatusText } from '@/components/shared/StatusText'
import { ApiError, apiFetch } from '@/lib/api-client'
import { getAcademicYearForDate } from '@shared/constants/malawi'
import type { AcademicTermCalendar, AcademicTermView } from '@shared/schemas/history'

const inputCls = 'w-full min-h-11 border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25'
const linkCls = 'min-h-11 text-sm font-heading font-semibold text-brand-teal hover:underline disabled:opacity-60'

const path = (year: string) => `/settings/academic-terms?year=${encodeURIComponent(year)}`
const entered = (terms: AcademicTermView[]) =>
  terms.filter((t) => t.source === 'entered').map((t) => ({ term: t.term, startDate: t.startDate, endDate: t.endDate }))

type Load = { state: 'loading' } | { state: 'denied' } | { state: 'error'; message: string } | { state: 'ready' }

export function AcademicTermsTable({ currentYear }: { currentYear: string }) {
  const [year, setYear] = useState(() => currentYear || getAcademicYearForDate())
  /** The current year the table last moved to. */
  const [followed, setFollowed] = useState(currentYear)
  /** Bumped by "Try again", so the same year is asked for again. */
  const [attempt, setAttempt] = useState(0)
  const request = `${year}#${attempt}`
  const [result, setResult] = useState<{ request: string; load: Load }>()
  /** Loading until the answer to the current request has arrived. */
  const load: Load = result?.request === request ? result.load : { state: 'loading' }
  const [stored, setStored] = useState<AcademicTermView[]>([])
  const [draft, setDraft] = useState<AcademicTermView[]>([])
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<{ message: string; conflict: boolean } | null>(null)

  const show = useCallback((calendar: AcademicTermCalendar) => {
    setStored(calendar.terms)
    setDraft(calendar.terms)
  }, [])

  useEffect(() => {
    // Only the newest request may fill the table.
    let current = true
    apiFetch<AcademicTermCalendar>(path(year)).then(
      (calendar) => {
        if (!current) return
        show(calendar)
        setResult({ request, load: { state: 'ready' } })
      },
      (err: unknown) => {
        if (!current) return
        setResult({
          request,
          load: err instanceof ApiError && err.status === 403
            ? { state: 'denied' }
            : { state: 'error', message: err instanceof Error ? err.message : 'Failed to load' },
        })
      },
    )
    return () => { current = false }
  }, [year, request, show])

  function startOver(next: () => void) {
    setSaved(false)
    setSaveError(null)
    next()
  }

  const dirty = JSON.stringify(entered(draft)) !== JSON.stringify(entered(stored))

  // Adjusting state while rendering, not in an effect, so the old year is never shown for a frame.
  if (currentYear !== followed && !dirty && !saving) {
    setFollowed(currentYear)
    if (currentYear && currentYear !== year) startOver(() => setYear(currentYear))
  }

  function change(term: number, patch: Partial<AcademicTermView>) {
    setSaved(false)
    setDraft((rows) => rows.map((r) => (r.term === term ? { ...r, ...patch } : r)))
  }

  async function handleSave() {
    setSaving(true)
    setSaved(false)
    setSaveError(null)
    try {
      show(await apiFetch<AcademicTermCalendar>(path(year), { method: 'PUT', body: JSON.stringify({ terms: entered(draft), expected: entered(stored) }) }))
      setSaved(true)
    } catch (err) {
      setSaveError({
        message: err instanceof Error ? err.message : 'Save failed',
        conflict: err instanceof ApiError && err.status === 409,
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-labelledby="academic-terms-heading" className="space-y-4 border-t border-base pt-5">
      <div>
        <h3 id="academic-terms-heading" className="font-heading font-semibold text-sm text-body">Academic term dates by year</h3>
        <p className="text-xs text-muted mt-0.5">
          Attendance totals on report cards, transcripts and student summaries are counted between these dates.
        </p>
      </div>

      {load.state === 'denied' ? (
        <p className="text-sm text-muted">You do not have access to term dates.</p>
      ) : (
        <>
          <div className="max-w-xs">
            <label htmlFor="academic-terms-year" className="block text-xs font-heading font-semibold text-muted mb-1.5">
              Academic year for term dates
            </label>
            <AcademicYearSelect
              id="academic-terms-year"
              value={year}
              onChange={(e) => startOver(() => setYear(e.target.value))}
              optionsConfig={{ back: 6, forward: 2 }}
              className={inputCls}
              disabled={dirty || saving}
            />
            {dirty && <p className="text-xs text-muted mt-1">Save or undo your changes to choose another year.</p>}
          </div>

          {load.state === 'loading' && (
            <div className="flex items-center gap-2 text-muted text-sm">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> <span>Loading term dates…</span>
            </div>
          )}

          {load.state === 'error' && (
            <div className="space-y-1">
              <p role="alert" className="text-sm text-tone-coral">Term dates could not be loaded. {load.message}</p>
              <button type="button" onClick={() => startOver(() => setAttempt((n) => n + 1))} className={linkCls}>Try again</button>
            </div>
          )}

          {load.state === 'ready' && (
            <>
              {entered(stored).length === 0 && (
                <p className="text-sm text-muted">No dates entered for {year}. The default dates below are in use.</p>
              )}
              <ul className="space-y-3">
                {draft.map((row) => {
                  const before = stored.find((s) => s.term === row.term)
                  const changed = !before || before.source !== row.source || before.startDate !== row.startDate || before.endDate !== row.endDate
                  return (
                    <li key={row.term} className="rounded-xl border border-base p-3">
                      <div className="flex items-center justify-between gap-3 mb-2">
                        <span className="text-sm font-heading font-semibold text-body">Term {row.term}</span>
                        {changed
                          ? <StatusText tone="warning">Not saved</StatusText>
                          : row.source === 'entered'
                            ? <StatusText tone="success">Entered</StatusText>
                            : <StatusText tone="neutral">Default</StatusText>}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {(['startDate', 'endDate'] as const).map((key) => {
                          const id = `academic-term-${row.term}-${key}`
                          return (
                            <div key={key}>
                              <label htmlFor={id} className="block text-xs font-heading font-semibold text-muted mb-1.5">
                                {key === 'startDate' ? 'Start date' : 'End date'}
                              </label>
                              <input
                                id={id}
                                aria-label={`Term ${row.term} ${key === 'startDate' ? 'start' : 'end'} date`}
                                type="date"
                                value={row[key]}
                                disabled={saving}
                                onChange={(e) => change(row.term, { [key]: e.target.value, source: 'entered' })}
                                className={inputCls}
                              />
                            </div>
                          )
                        })}
                      </div>
                      {row.source === 'entered' ? (
                        <button
                          type="button" className={linkCls} disabled={saving}
                          onClick={() => change(row.term, { source: 'default', startDate: row.defaultStartDate, endDate: row.defaultEndDate })}
                        >
                          Use default dates<span className="sr-only"> for Term {row.term}</span>
                        </button>
                      ) : (
                        <button type="button" className={linkCls} disabled={saving} onClick={() => change(row.term, { source: 'entered' })}>
                          Confirm dates<span className="sr-only"> for Term {row.term}</span>
                        </button>
                      )}
                    </li>
                  )
                })}
              </ul>

              {saveError && (
                <div className="space-y-1">
                  <p role="alert" className="text-sm text-tone-coral">{saveError.message}</p>
                  {saveError.conflict && (
                    <button type="button" className={linkCls} onClick={() => startOver(() => setAttempt((n) => n + 1))}>
                      Reload term dates
                    </button>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={!dirty || saving}
                  className="min-h-11 px-5 rounded-xl text-sm font-heading font-semibold bg-brand-deep text-white hover:brightness-110 transition-colors disabled:opacity-60 flex items-center gap-2"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Save className="w-4 h-4" aria-hidden />}
                  Save term dates
                </button>
                {dirty && (
                  <button type="button" className={linkCls} disabled={saving} onClick={() => { setDraft(stored); setSaveError(null) }}>
                    Undo changes
                  </button>
                )}
                {saved && <StatusText tone="success" size="md">Saved</StatusText>}
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}
