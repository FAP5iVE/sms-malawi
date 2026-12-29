'use client'

/**
 * apps/web/src/components/history/StudentDocumentsList.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.3.
 * [PURPOSE]: The report cards and transcripts issued to one student. A current copy that no longer says what the
 *   record says can be issued again; earlier copies stay readable.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api-client'
import { openPdfPreview } from '@/lib/pdfPreview'
import type { StudentDocumentEntry } from '@/server/services/history/documentList'

export const studentDocumentsKey = (studentId: string) => ['history', 'documents', studentId] as const

const name = (d: StudentDocumentEntry) =>
  d.kind === 'TRANSCRIPT' ? 'Transcript' : `Report card, Term ${d.term}, ${d.academicYear}`

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Blantyre' })

const state = (d: StudentDocumentEntry) => {
  if (d.status === 'SUPERSEDED') return 'Replaced by a newer copy'
  if (d.onHold) return 'Results reopened: it cannot be issued again yet'
  return d.outdated ? 'Out of date' : 'Current'
}

const buttonCls = 'min-h-11 rounded-xl border border-base px-3 text-sm font-medium text-body hover:bg-page disabled:opacity-60'

export function StudentDocumentsList({ studentId }: { studentId: string }) {
  const queryClient = useQueryClient()
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: studentDocumentsKey(studentId),
    queryFn: () => apiFetch<StudentDocumentEntry[]>(`/students/${studentId}/documents`),
  })
  const [busyId, setBusyId] = useState<string | null>(null)

  const reissue = useMutation({
    mutationFn: async (d: StudentDocumentEntry) => {
      const result = d.kind === 'TRANSCRIPT'
        ? await apiFetch<{ error?: string }>('/exams/transcript', { method: 'POST', body: JSON.stringify({ studentId }) })
        : await apiFetch<{ error?: string }>('/exams/report-card', {
          method: 'POST', body: JSON.stringify({ studentId, academicYear: d.academicYear, term: d.term }),
        })
      if (result.error) throw new Error(result.error)
    },
    onSuccess: () => toast.success('A new copy has been issued.'),
    onError: (err: unknown) => toast.error(err instanceof Error ? err.message : 'Could not issue a new copy.'),
    onSettled: () => {
      setBusyId(null)
      return queryClient.invalidateQueries({ queryKey: studentDocumentsKey(studentId) })
    },
  })

  if (isPending) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading documents…
      </p>
    )
  }
  if (isError) {
    return (
      <div className="space-y-1">
        <p role="alert" className="text-sm text-tone-coral">The documents could not be loaded. {error.message}</p>
        <button type="button" className={buttonCls} onClick={() => refetch()}>Try again</button>
      </div>
    )
  }
  if (data.length === 0) {
    return <p className="text-sm text-muted">Nothing has been issued to this student yet.</p>
  }
  return (
    <ul className="divide-y divide-base">
      {data.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-2 py-2">
          <div className="min-w-0 flex-1">
            <p className="text-sm text-body">{name(d)}</p>
            <p className={`text-xs ${d.outdated ? 'text-tone-amber' : 'text-muted'}`}>{`Issued ${day(d.issuedAt)} · ${state(d)}`}</p>
          </div>
          <button
            type="button"
            className={buttonCls}
            aria-label={`Open ${name(d)}, issued ${day(d.issuedAt)}`}
            onClick={() => {
              openPdfPreview(d.url).catch((err: unknown) => {
                toast.error(err instanceof Error ? err.message : 'Could not open this document.')
              })
            }}
          >
            Open
          </button>
          {d.outdated && (
            <button
              type="button"
              className={buttonCls}
              disabled={busyId !== null}
              aria-label={`Issue ${name(d)} again`}
              onClick={() => { setBusyId(d.id); reissue.mutate(d) }}
            >
              {busyId === d.id ? 'Issuing…' : 'Re-issue'}
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}
