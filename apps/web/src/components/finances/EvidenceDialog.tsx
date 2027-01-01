'use client'

/**
 * apps/web/src/components/finances/EvidenceDialog.tsx
 *
 * Every file of one record, current and replaced, with a button to open each.
 */
import { format } from 'date-fns'
import { Modal, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { useEvidenceList, useOpenFile } from '@/hooks/useEvidence'

const KIND_LABELS: Record<string, string> = {
  RECEIPT: 'Receipt', BANK_SLIP: 'Bank slip', MOBILE_MONEY_SMS: 'Mobile money message', APPROVAL_DOC: 'Approval document',
  OTHER: 'Other',
}

export function EvidenceDialog({
  title, listPath, filePath, onAdd, onClose,
}: {
  title: string
  listPath: string
  /** The API path that answers with the link to one file. */
  filePath: (id: string) => string
  /** Offered where another file may be attached to the record. */
  onAdd?: () => void
  onClose: () => void
}) {
  const { data = [], isLoading, isError } = useEvidenceList(listPath)
  const open = useOpenFile()

  return (
    <Modal
      title={title}
      onClose={onClose}
      size="md"
      footer={(
        <>
          {onAdd && <button type="button" className={MODAL_BTN_SECONDARY} onClick={onAdd}>Attach another file</button>}
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose}>Close</button>
        </>
      )}
    >
      {isLoading ? (
        <p className="text-sm text-muted">Loading files…</p>
      ) : isError ? (
        <p className="text-sm text-status-danger">Could not load the files.</p>
      ) : data.length === 0 ? (
        <p className="text-sm text-muted">No files have been attached.</p>
      ) : (
        <ul className="divide-y divide-base">
          {data.map((f) => (
            <li key={f.id} className="py-2.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-body break-words">{f.fileName}</p>
                <p className="text-xs text-muted">
                  {f.about ? `${f.about} · ` : ''}{KIND_LABELS[f.kind] ?? f.kind} · {format(new Date(f.uploadedAt), 'dd MMM yyyy, HH:mm')}
                  {f.current ? '' : ' · replaced'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => open.mutate(filePath(f.id))}
                disabled={open.isPending}
                className="shrink-0 rounded-lg border border-base px-3 py-1.5 text-xs font-semibold min-h-11"
                aria-label={`Open ${f.fileName}`}
              >
                Open
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
