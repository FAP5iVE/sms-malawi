'use client'

/**
 * apps/web/src/components/shared/ReasonDialog.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening decision I-207: a proper dialog asks why something is returned or rejected, in place of the
 *   browser's prompt box.
 * [USE]: const { ask, dialog } = useReasonDialog(); render {dialog}; `const reason = await ask('Why …?')` gives the
 *   trimmed reason, or '' when the person cancels.
 */

import { useCallback, useState, type FormEvent } from 'react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'

interface Question { text: string; resolve: (reason: string) => void }

function ReasonDialog({ text, onDone }: { text: string; onDone: (reason: string) => void }) {
  const [reason, setReason] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (reason.trim()) onDone(reason.trim())
  }
  return (
    <Modal
      title="Give a reason" description="It is kept with the record." onClose={() => onDone('')} size="md" onSubmit={submit}
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={() => onDone('')}>Cancel</button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={!reason.trim()}>Confirm</button>
        </>
      }
    >
      <label className="block text-sm text-body">
        <span className="block mb-1">{text}</span>
        <textarea
          className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25"
          rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)}
        />
      </label>
    </Modal>
  )
}

export function useReasonDialog() {
  const [question, setQuestion] = useState<Question | null>(null)
  const ask = useCallback((text: string) => new Promise<string>((resolve) => setQuestion({ text, resolve })), [])
  const dialog = question && (
    <ReasonDialog text={question.text} onDone={(reason) => { setQuestion(null); question.resolve(reason) }} />
  )
  return { ask, dialog }
}
