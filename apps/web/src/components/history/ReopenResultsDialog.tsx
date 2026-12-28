'use client'

/**
 * apps/web/src/components/history/ReopenResultsDialog.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.1; Part 4 §1, parity row A9.
 * [PURPOSE]: "Reopen marks": asks why before an exam's confirmed marks go back to the teacher. The reason is kept
 *   with the version of the results that replaces the one already published.
 */
import { useState, type FormEvent } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal } from '@/components/shared/Modal'
import { apiFetch } from '@/lib/api-client'
import { getErrorMessage, notifySuccess } from '@/lib/feedback'
import { REOPEN_REASON_MAX, REOPEN_REASON_MIN } from '@shared/schemas/history'

interface Props {
  exam: { id: string; title: string }
  onClose: () => void
  /** Called after the marks were reopened. */
  onReopened: () => void
}

export function ReopenResultsDialog({ exam, onClose, onReopened }: Props) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const text = reason.trim()
    if (text.length < REOPEN_REASON_MIN) {
      setError('Say why these marks are being reopened.')
      return
    }
    setError(null)
    setSaving(true)
    try {
      await apiFetch(`/exams/${exam.id}/unlock`, { method: 'POST', body: JSON.stringify({ reason: text }) })
      notifySuccess('Marks reopened')
      onReopened()
      onClose()
    } catch (err) {
      setError(getErrorMessage(err, 'Could not reopen the marks.'))
      setSaving(false)
    }
  }

  return (
    <Modal
      title="Reopen marks"
      description={`${exam.title} goes back to mark entry. A version already published stays on record. Release the results again once the marks are right.`}
      onClose={onClose}
      busy={saving}
      onSubmit={submit}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" className="min-h-[44px] px-4 rounded-xl border border-base text-sm font-semibold" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="min-h-[44px] px-4 rounded-xl bg-brand-deep text-white text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-1.5" disabled={saving}>
            {saving && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />} Reopen
          </button>
        </>
      }
    >
      <div>
        <label className="block text-xs font-heading font-semibold text-muted mb-1.5" htmlFor="reopen-reason">Reason for reopening</label>
        <textarea
          id="reopen-reason"
          rows={3}
          maxLength={REOPEN_REASON_MAX}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25 focus:border-brand-teal"
        />
      </div>
      {error && <p className="text-sm text-tone-coral" role="alert">{error}</p>}
    </Modal>
  )
}
