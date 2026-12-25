'use client'

/**
 * apps/web/src/components/history/AttendanceCorrectionDialog.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.2 (Part 6 row A3; decision HD-17).
 * [PURPOSE]: Asks why a past day's marks are changing. One tap saves; the reason covers every change in the list.
 */
import { useState } from 'react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import {
  ATTENDANCE_CORRECTION_REASONS, ATTENDANCE_REASON_LABELS, CORRECTION_NOTE_MAX, type CorrectionReason,
} from '@shared/schemas/history'

const CHOICE =
  'w-full min-h-11 rounded-xl border border-base px-4 text-left text-sm font-semibold text-body hover:bg-page disabled:opacity-60'

interface Props {
  day: string
  changes: string[]
  /** Resolves when saved; rejects when it was not. */
  onSave: (reason: CorrectionReason) => Promise<void>
  onCancel: () => void
}

export function AttendanceCorrectionDialog({ day, changes, onSave, onCancel }: Props) {
  const [other, setOther] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function save(reason: CorrectionReason) {
    setBusy(true)
    setFailed(false)
    try {
      await onSave(reason)
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Why is this changing?"
      description={`The register for ${day} is from a past day, so the reason is kept with the change.`}
      size="sm"
      busy={busy}
      onClose={onCancel}
      footer={<button type="button" className={MODAL_BTN_SECONDARY} disabled={busy} onClick={onCancel}>Keep it as it was</button>}
    >
      <ul className="mb-4 space-y-1 text-sm text-body">
        {changes.map((line) => <li key={line}>{line}</li>)}
      </ul>

      <div className="space-y-2">
        {ATTENDANCE_CORRECTION_REASONS.map((code) => (
          <button
            key={code}
            type="button"
            className={CHOICE}
            disabled={busy}
            aria-expanded={code === 'OTHER' ? other : undefined}
            onClick={() => (code === 'OTHER' ? setOther(true) : void save({ reasonCode: code }))}
          >
            {ATTENDANCE_REASON_LABELS[code]}
          </button>
        ))}
      </div>

      {other && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (note.trim()) void save({ reasonCode: 'OTHER', reasonText: note.trim() })
          }}
        >
          <label className="block text-xs font-semibold text-muted">
            What is the reason?
            <input
              autoFocus
              value={note}
              maxLength={CORRECTION_NOTE_MAX}
              onChange={(e) => setNote(e.target.value)}
              className="mt-1 w-full min-h-11 rounded-lg border border-base bg-page px-3 text-sm font-normal text-body"
            />
          </label>
          <button type="submit" className={`${MODAL_BTN_PRIMARY} w-full`} disabled={busy || !note.trim()}>Save change</button>
        </form>
      )}

      {failed && <p className="mt-3 text-sm text-tone-coral" role="alert">Not saved. Please try again.</p>}
    </Modal>
  )
}
