'use client'

/**
 * apps/web/src/components/finances/RecordHistoryButton.tsx
 *
 * The timeline of one record: everything the financial audit trail holds under its document number, newest first.
 * Shown only to people who may read the trail.
 */
import { useState } from 'react'
import { History } from 'lucide-react'
import { Modal, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { useAuditTrail } from '@/hooks/useFinanceControl'
import { useFinanceAccess } from '@/hooks/usePermissions'

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** 'finance.payment_reversal_requested' reads "Payment reversal requested". */
const actionWord = (action: string) => {
  const words = action.slice(action.indexOf('.') + 1).replace(/[._]/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function Timeline({ number, onClose }: { number: string; onClose: () => void }) {
  const trail = useAuditTrail({ documentNumber: number }, true)
  const rows = trail.data?.pages.flatMap((p) => p.rows) ?? []
  return (
    <Modal title={`History of ${number}`} size="m" onClose={onClose} bodyClassName="space-y-3"
      footer={<button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose}>Close</button>}>
      {trail.isError ? (
        <p role="alert" className="text-sm text-status-danger">
          Could not load the history. <button type="button" className="app-action min-h-11" onClick={() => void trail.refetch()}>Try again</button>
        </p>
      ) : !trail.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">Nothing is on the audit trail for this record.</p>
      ) : (
        <ol className="space-y-3 border-l-2 border-base pl-4">
          {rows.map((row) => (
            <li key={row.seq} className="text-sm">
              <span className="block font-semibold text-body">{actionWord(row.action)}</span>
              <span className="block text-xs text-muted">{when(row.occurredAt)} · {row.actorName ?? 'Former staff member'}</span>
              {row.reason && <span className="block text-muted break-words">{row.reason}</span>}
            </li>
          ))}
        </ol>
      )}
      {trail.hasNextPage && (
        <button type="button" className="app-action min-h-11 text-sm" onClick={() => void trail.fetchNextPage()}>Load older entries</button>
      )}
    </Modal>
  )
}

export function RecordHistoryButton({ number, className }: { number: string | null | undefined; className?: string }) {
  const access = useFinanceAccess()
  const [open, setOpen] = useState(false)
  if (!number || !access.can('auditTrail.view')) return null
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={`History of ${number}`}
        className={className ?? 'inline-flex items-center gap-1 text-xs font-medium text-muted app-action min-h-11'}>
        <History className="w-3.5 h-3.5" aria-hidden="true" /> History
      </button>
      {open && <Timeline number={number} onClose={() => setOpen(false)} />}
    </>
  )
}
