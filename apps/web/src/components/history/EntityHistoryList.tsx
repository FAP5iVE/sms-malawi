'use client'

/*
 * apps/web/src/components/history/EntityHistoryList.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-3.1; Part 4 §3 "History tab", Part 6 rows A16 to A19, B12 and B14.
 * [PURPOSE]: The change history of a staff member, a user account or an asset: newest first, with who made each
 *   change, when, what changed, and older entries on request. The server decides what may be shown.
 */

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import type { EntityHistoryEntry, EntityHistoryPage } from '@shared/schemas/history'

const linkCls = 'min-h-11 text-sm font-heading font-semibold text-tone-teal app-action disabled:opacity-60'
const chipCls = 'inline-block rounded-lg border border-base px-2 py-0.5'

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Blantyre',
  })

interface Loaded {
  request: string
  entries: EntityHistoryEntry[]
  nextCursor: string | null
  /** Set when the first page could not be read. */
  failed?: { message: string; denied: boolean }
}

const failure = (err: unknown) => ({
  message: err instanceof Error ? err.message : 'Failed to load',
  denied: (err as { status?: number } | null)?.status === 403,
})

/** `url` is the history endpoint of one record, for example "/assets/abc/history". */
export function EntityHistoryList({ url }: { url: string }) {
  const [attempt, setAttempt] = useState(0)
  const request = `${url}#${attempt}`
  const [loaded, setLoaded] = useState<Loaded>()
  const [older, setOlder] = useState<{ request: string; busy: boolean; error?: string }>()
  const current = loaded?.request === request ? loaded : undefined
  const olderState = older?.request === request ? older : undefined

  useEffect(() => {
    // Only the newest request may fill the list.
    let live = true
    apiFetch<EntityHistoryPage>(url).then(
      (page) => { if (live) setLoaded({ request, ...page }) },
      (err: unknown) => { if (live) setLoaded({ request, entries: [], nextCursor: null, failed: failure(err) }) },
    )
    return () => { live = false }
  }, [url, request])

  async function loadOlder(cursor: string) {
    setOlder({ request, busy: true })
    try {
      const page = await apiFetch<EntityHistoryPage>(`${url}?before=${encodeURIComponent(cursor)}`)
      // A page that answers after the record on screen has changed is dropped.
      setLoaded((shown) => (shown?.request === request
        ? { request, entries: [...shown.entries, ...page.entries], nextCursor: page.nextCursor }
        : shown))
      setOlder({ request, busy: false })
    } catch (err) {
      setOlder({ request, busy: false, error: failure(err).message })
    }
  }

  if (!current) {
    return (
      <div className="flex items-center gap-2 text-muted text-sm">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> <span>Loading history…</span>
      </div>
    )
  }

  if (current.failed?.denied) {
    return <p className="text-sm text-muted">You do not have permission to see this history.</p>
  }

  if (current.failed) {
    return (
      <div className="space-y-1">
        <p role="alert" className="text-sm text-tone-coral">The history could not be loaded. {current.failed.message}</p>
        <button type="button" className={linkCls} onClick={() => setAttempt((n) => n + 1)}>Try again</button>
      </div>
    )
  }

  if (current.entries.length === 0) return <p className="text-sm text-muted">Nothing recorded yet.</p>

  const { nextCursor } = current
  return (
    <div className="space-y-3">
      <ol className="divide-y divide-base">
        {current.entries.map((entry) => (
          <li key={entry.id} className="py-3 space-y-1.5 wrap-break-word">
            <p className="text-sm font-medium text-body">{entry.sentence}</p>
            <p className="text-xs text-muted">
              {entry.by}{entry.byRole ? `, ${entry.byRole}` : ''} · {when(entry.at)}
            </p>
            {entry.changes.map((change) => (
              <p key={change.field} className="flex flex-wrap items-center gap-1.5 text-xs text-body">
                <span className="text-muted">{change.label}: </span>
                {change.from !== null && (
                  <>
                    <span className={`${chipCls} text-muted`}>{change.from}</span>
                    <span aria-hidden>→</span>
                    <span className="sr-only"> changed to </span>
                  </>
                )}
                <span className={`${chipCls} font-semibold`}>{change.to}</span>
              </p>
            ))}
          </li>
        ))}
      </ol>
      {olderState?.error && (
        <p role="alert" className="text-sm text-tone-coral">Older entries could not be loaded. {olderState.error}</p>
      )}
      {nextCursor && (
        <button type="button" className={linkCls} disabled={olderState?.busy} onClick={() => loadOlder(nextCursor)}>
          {olderState?.busy ? 'Loading…' : 'Load older'}
        </button>
      )}
    </div>
  )
}
