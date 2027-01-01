'use client'

/**
 * apps/web/src/components/history/IdentityEditHistory.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.4; Part 4 §2, parity row A7.
 * [PURPOSE]: "Edit history" on a student's profile: what the identity details were before each change. Closed until
 *   asked for, and never printed, since it holds old addresses and phone numbers.
 */
import { useEffect, useState } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { statusWord } from '@/lib/hills/statusWord'
import { ADMISSION_TYPE_LABELS } from '@shared/constants/malawi'
import type { IdentityChange, IdentityRevisionView } from '@shared/schemas/history'

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Blantyre',
  })

function shown(field: IdentityChange['field'], value: string | null): string {
  if (value === null) return 'Not recorded'
  if (field === 'dateOfBirth') {
    return new Date(`${value}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  }
  if (field === 'sex') return statusWord(value)
  if (field === 'admissionType') return ADMISSION_TYPE_LABELS[value as keyof typeof ADMISSION_TYPE_LABELS] ?? value
  return value
}

function Line({ change }: { change: IdentityChange }) {
  if (change.field === 'nrbNumber') return <li>NRB number changed (the number is not kept here)</li>
  return (
    <li>
      {`${change.label}: ${shown(change.field, change.from)} `}
      <span aria-hidden>→</span>
      <span className="sr-only"> changed to</span>
      {` ${shown(change.field, change.to)}`}
    </li>
  )
}

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; revisions: IdentityRevisionView[] }

const linkCls = 'min-h-11 text-sm font-heading font-semibold text-tone-teal underline'

function Revisions({ studentId, updatedAt }: { studentId: string; updatedAt: string }) {
  const [attempt, setAttempt] = useState(0)
  const request = `${studentId}#${updatedAt}#${attempt}`
  const [result, setResult] = useState<{ request: string; load: Load }>()
  const load: Load = result?.request === request ? result.load : { state: 'loading' }

  useEffect(() => {
    // Only the newest request may fill the list.
    let current = true
    apiFetch<IdentityRevisionView[]>(`/students/${studentId}/identity-revisions`).then(
      (revisions) => { if (current) setResult({ request, load: { state: 'ready', revisions } }) },
      (err: unknown) => {
        if (current) setResult({ request, load: { state: 'error', message: err instanceof Error ? err.message : 'Failed to load' } })
      },
    )
    return () => { current = false }
  }, [studentId, request])

  if (load.state === 'loading') {
    return (
      <div className="flex items-center gap-2 text-muted text-sm">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> <span>Loading history…</span>
      </div>
    )
  }
  if (load.state === 'error') {
    return (
      <div className="space-y-1">
        <p role="alert" className="text-sm text-tone-coral">The history could not be loaded. {load.message}</p>
        <button type="button" className={linkCls} onClick={() => setAttempt((n) => n + 1)}>Try again</button>
      </div>
    )
  }
  if (load.revisions.length === 0) {
    return <p className="text-sm text-muted">No changes recorded yet. Changes to these details appear here from now on.</p>
  }
  return (
    <ol className="divide-y divide-base">
      {load.revisions.map((revision) => (
        <li key={revision.id} className="py-3 first:pt-0 space-y-1 break-words">
          <p className="text-xs text-muted">{`${when(revision.at)} · ${revision.by}`}</p>
          <ul className="text-sm text-body">
            {revision.changes.map((change) => <Line key={change.field} change={change} />)}
          </ul>
        </li>
      ))}
    </ol>
  )
}

export function IdentityEditHistory({ studentId, updatedAt }: { studentId: string; updatedAt: string }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="print:hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className="min-h-11 flex items-center gap-2 text-sm font-heading font-semibold text-body"
      >
        Edit history
        <ChevronDown className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && <Revisions studentId={studentId} updatedAt={updatedAt} />}
    </section>
  )
}
