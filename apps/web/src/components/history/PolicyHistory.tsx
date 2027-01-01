'use client'

/*
 * apps/web/src/components/history/PolicyHistory.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.3; Part 6 row A6. Shown in a drawer by components/settings/ExamGradingSettings.tsx.
 * [PURPOSE]: Every version of the grading scale, promotion rules and continuous-assessment settings: when it was
 *   saved, by whom, why, what changed, and the whole of that version.
 */

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import type { PolicyKind, PolicyRevisionView } from '@shared/schemas/history'

const KINDS: Array<[PolicyKind, string]> = [
  ['GRADING_SCALE', 'Grading scale'],
  ['PROMOTION_RULES', 'Promotion rules'],
  ['CA_CONFIG', 'Continuous assessment'],
]

const linkCls = 'min-h-11 text-sm font-heading font-semibold text-tone-teal app-action'

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Blantyre',
  })

/** A version with no author was already in use when it was put on file. */
function author(version: PolicyRevisionView): string {
  if (version.byName) return `Changed by ${version.byName}`
  return version.changes.length ? 'Changed outside these settings' : 'Already in use before changes were recorded'
}

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; versions: PolicyRevisionView[] }

export function PolicyHistory() {
  const [kind, setKind] = useState<PolicyKind>('GRADING_SCALE')
  const [attempt, setAttempt] = useState(0)
  const request = `${kind}#${attempt}`
  const [result, setResult] = useState<{ request: string; load: Load }>()
  const load: Load = result?.request === request ? result.load : { state: 'loading' }

  useEffect(() => {
    // Only the newest request may fill the list.
    let current = true
    apiFetch<PolicyRevisionView[]>(`/grading/policy-revisions?kind=${kind}`).then(
      (versions) => { if (current) setResult({ request, load: { state: 'ready', versions } }) },
      (err: unknown) => {
        if (current) setResult({ request, load: { state: 'error', message: err instanceof Error ? err.message : 'Failed to load' } })
      },
    )
    return () => { current = false }
  }, [kind, request])

  return (
    <div className="space-y-4 max-w-2xl mx-auto">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Choose which history to show">
        {KINDS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={kind === key}
            onClick={() => setKind(key)}
            className={`min-h-11 px-3 rounded-xl text-xs font-heading font-semibold border transition-colors ${
              kind === key ? 'bg-brand-navy text-white border-brand-navy' : 'bg-surface border-base text-muted hover:text-body'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {load.state === 'loading' && (
        <div className="flex items-center gap-2 text-muted text-sm">
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> <span>Loading history…</span>
        </div>
      )}

      {load.state === 'error' && (
        <div className="space-y-1">
          <p role="alert" className="text-sm text-tone-coral">The history could not be loaded. {load.message}</p>
          <button type="button" className={linkCls} onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </div>
      )}

      {load.state === 'ready' && load.versions.length === 0 && (
        <p className="text-sm text-muted">
          No changes recorded yet. The first change you save will appear here, along with what was in use before it.
        </p>
      )}

      {load.state === 'ready' && load.versions.length > 0 && (
        <ol className="space-y-3">
          {load.versions.map((version) => (
            <li key={version.id} className="rounded-xl border border-base p-3 space-y-1.5 break-words">
              <p className="text-sm font-heading font-semibold text-body">
                {version.byName ? when(version.at) : `Recorded ${when(version.at)}`}
              </p>
              <p className="text-xs text-muted">{author(version)}</p>
              {version.reason && <p className="text-sm text-body">{`Reason: ${version.reason}`}</p>}
              {version.changes.length > 0 && (
                <ul className="list-disc pl-5 text-sm text-body">
                  {version.changes.map((line) => <li key={line}>{line}</li>)}
                </ul>
              )}
              <details>
                <summary className="min-h-11 flex items-center cursor-pointer text-sm font-heading font-semibold text-tone-teal">
                  See the full version
                </summary>
                <div className="space-y-3">
                  {version.sections.map((section) => (
                    <div key={section.title}>
                      <p className="text-xs font-heading font-semibold text-muted">{section.title}</p>
                      <ul className="text-sm text-body">
                        {section.lines.map((line) => <li key={line}>{line}</li>)}
                      </ul>
                    </div>
                  ))}
                </div>
              </details>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
