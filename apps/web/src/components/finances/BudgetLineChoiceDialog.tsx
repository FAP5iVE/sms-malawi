'use client'

/**
 * apps/web/src/components/finances/BudgetLineChoiceDialog.tsx
 *
 * Asked when more than one budget line covers an expense: the approver names the line that pays, or splits the amount.
 */
import { useState } from 'react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { formatMWK } from '@shared/constants/malawi'

export interface BudgetLineChoice {
  id: string
  department: string
  term: number | null
  available?: number | string
}

export interface BudgetShare { budgetId: string; amount: number }

const cents = (value: string | number) => Math.round((Number(value) || 0) * 100)

export function BudgetLineChoiceDialog({
  amount, lines, busy, onChoose, onClose,
}: {
  amount: number
  lines: BudgetLineChoice[]
  busy: boolean
  onChoose: (shares: BudgetShare[]) => void
  onClose: () => void
}) {
  const [entered, setEntered] = useState<Record<string, string>>({})
  const shares = lines
    .map((line) => ({ budgetId: line.id, amount: cents(entered[line.id] ?? '') / 100 }))
    .filter((share) => share.amount > 0)
  const assigned = shares.reduce((sum, share) => sum + cents(share.amount), 0)
  const complete = assigned === cents(amount)

  return (
    <Modal
      title="Which budget line pays for this?"
      size="s"
      onClose={onClose}
      busy={busy}
      onSubmit={(event) => { event.preventDefault(); if (complete) onChoose(shares) }}
      bodyClassName="space-y-3"
      footer={(
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={busy || !complete}>Approve</button>
        </>
      )}
    >
      <p className="text-sm text-muted">
        {lines.length} budget lines cover this expense of {formatMWK(amount)}. Give it all to one line, or split it.
      </p>
      {lines.map((line) => {
        const name = `${line.department} (${line.term ? `Term ${line.term}` : 'Full year'})`
        return (
          <div key={line.id} className="rounded-xl border border-base p-3 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-body break-words">{name}</p>
                {line.available !== undefined && (
                  <p className="text-xs text-muted">{formatMWK(Number(line.available))} available</p>
                )}
              </div>
              <button
                type="button"
                className="shrink-0 rounded-lg border border-base px-3 text-xs font-semibold min-h-11"
                onClick={() => setEntered({ [line.id]: String(amount) })}
                aria-label={`Charge all to ${name}`}
              >
                All
              </button>
            </div>
            <input
              type="number"
              min="0"
              step="0.01"
              className="input w-full"
              value={entered[line.id] ?? ''}
              onChange={(event) => setEntered((now) => ({ ...now, [line.id]: event.target.value }))}
              aria-label={`Amount from ${name}`}
              placeholder="0"
            />
          </div>
        )
      })}
      <p className="text-sm text-muted" role="status">{formatMWK(assigned / 100)} of {formatMWK(amount)} assigned</p>
    </Modal>
  )
}
