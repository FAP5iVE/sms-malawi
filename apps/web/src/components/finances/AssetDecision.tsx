'use client'

/**
 * apps/web/src/components/finances/AssetDecision.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-05 / P8-06.
 * [PURPOSE]: Approve and Reject for something waiting on a decision. Rejecting asks for a reason first. The server refuses the
 *   person who asked (SoD-01); this component only shows the buttons to people who hold the approve right.
 */

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { ErrorNote, btnPrimary, btnQuiet, inputCls } from '@/components/settings/finance/PaymentAccountsShared'

interface Props {
  /** What is being decided, in words, for the screen reader ("Opening balance for Desk"). */
  what: string
  pending: boolean
  error: unknown
  onDecide: (decision: 'approve' | 'reject', note?: string) => void
}

export function AssetDecision({ what, pending, error, onDecide }: Props) {
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  return (
    <div className="space-y-2">
      {rejecting ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex-1 min-w-48">
            <span className="block text-xs font-heading font-semibold text-muted mb-1.5">Why is this rejected? ({what})</span>
            <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </label>
          <button type="button" className={btnPrimary} disabled={pending || note.trim().length < 3} onClick={() => onDecide('reject', note.trim())}>
            {pending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Reject
          </button>
          <button type="button" className={btnQuiet} disabled={pending} onClick={() => { setRejecting(false); setNote('') }}>Cancel</button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnPrimary} disabled={pending} aria-label={`Approve ${what}`} onClick={() => onDecide('approve')}>
            {pending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Approve
          </button>
          <button type="button" className={btnQuiet} disabled={pending} aria-label={`Reject ${what}`} onClick={() => setRejecting(true)}>Reject</button>
        </div>
      )}
      <ErrorNote error={error} fallback="Could not record the decision." />
    </div>
  )
}
