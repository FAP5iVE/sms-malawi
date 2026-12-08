'use client'

/**
 * apps/web/src/components/finances/payroll/FineDeductionsTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-08 (D-23, OQ-12). OFF by default.
 * [PURPOSE]: Consent to take a staff member's library fine from their salary: Finance records the signed consent, HR
 *   approves it, and payroll takes the fine whole in the next run (never more than the school's cap on net pay). While
 *   the school has not switched the channel on, this screen says so and offers nothing.
 */
import { useState } from 'react'
import { formatMWK } from '@shared/constants/malawi'
import { usePermissions } from '@/hooks/usePermissions'
import { useDecideFineConsent, useFineDeductions, useRecordFineConsent, type FineConsentRow } from '@/hooks/usePayrollPayments'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'

const FIELD = 'w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25'

function RecordDialog({ onClose }: { onClose: () => void }) {
  const record = useRecordFineConsent()
  const [fineId, setFineId] = useState('')
  const [maxAmount, setMaxAmount] = useState('')
  const [day, setDay] = useState(new Date().toISOString().slice(0, 10))
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const valid = fineId.trim() !== '' && /^\d{1,8}(\.\d{1,2})?$/.test(maxAmount) && Number(maxAmount) > 0 && !!file
  return (
    <Modal
      title="Record consent to deduct a fine" size="s" onClose={onClose} busy={record.isPending}
      description="The staff member agreed in writing that this fine may be taken from their salary. Attach the signed consent. HR approves it next."
      footer={
        <>
          <button type="button" onClick={onClose} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="button" disabled={!valid || record.isPending} className={MODAL_BTN_PRIMARY}
            onClick={() => { if (file) { setError(null); record.mutateAsync({ fineId: fineId.trim(), maxAmount, consentedAt: day, file }).then(onClose).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not record the consent')) } }}>
            Record consent
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div><label className="block text-xs font-heading font-semibold text-muted mb-1" htmlFor="fd-fine">Fine reference</label>
          <input id="fd-fine" className={FIELD} value={fineId} onChange={(e) => setFineId(e.target.value)} /></div>
        <div><label className="block text-xs font-heading font-semibold text-muted mb-1" htmlFor="fd-max">Most that may be taken (MWK, at least the fine)</label>
          <input id="fd-max" inputMode="decimal" className={FIELD} value={maxAmount} onChange={(e) => setMaxAmount(e.target.value.trim())} /></div>
        <div><label className="block text-xs font-heading font-semibold text-muted mb-1" htmlFor="fd-day">Date signed</label>
          <input id="fd-day" type="date" className={FIELD} value={day} onChange={(e) => setDay(e.target.value)} /></div>
        <div><label className="block text-xs font-heading font-semibold text-muted mb-1" htmlFor="fd-file">Signed consent (up to 4 MB)</label>
          <input id="fd-file" type="file" className={FIELD} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></div>
        {error && <p role="alert" className="text-sm text-tone-coral">{error}</p>}
      </div>
    </Modal>
  )
}

export function FineDeductionsTab() {
  const { can } = usePermissions()
  const { data, isLoading } = useFineDeductions()
  const decide = useDecideFineConsent()
  const [recording, setRecording] = useState(false)
  const canRecord = can('finance.receiveLibraryFine')
  const canApprove = can('hr.approveLoan')

  if (isLoading || !data) return <p className="text-sm text-muted">Loading…</p>
  if (!data.active) {
    return (
      <p className="text-sm text-muted max-w-xl">
        Taking library fines from salary is switched off at this school. It needs the setting for it, and &quot;Payroll&quot; and
        &quot;Fines&quot; turned on under Settings → Finance → Rollout.
      </p>
    )
  }
  const rows: FineConsentRow[] = data.consents
  return (
    <div className="space-y-4">
      {canRecord && (
        <button type="button" onClick={() => setRecording(true)} className="min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold bg-btn-brand text-btn-brand-fg">Record consent</button>
      )}
      {rows.length === 0 ? <p className="text-sm text-muted">No consents yet.</p> : (
        <ul className="divide-y divide-[var(--color-border,#e5e7eb)]">
          {rows.map((c) => (
            <li key={c.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
              <div>
                <p className="font-semibold text-body">{c.staffName}</p>
                <p className="text-xs text-muted">{c.fine ? `${c.fine.bookTitle} · ${formatMWK(Number(c.fine.amount))}` : 'Fine not found'} · up to {formatMWK(Number(c.maxAmount))} · {c.status}</p>
              </div>
              <div className="flex gap-2">
                {c.status === 'REQUESTED' && canApprove && (
                  <button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ id: c.id, action: 'approve' })} className="min-h-[36px] px-3 rounded-lg text-xs font-heading font-semibold border border-base text-body">Approve</button>
                )}
                {(c.status === 'REQUESTED' || c.status === 'APPROVED') && (canApprove || canRecord) && (
                  <button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ id: c.id, action: 'revoke' })} className="min-h-[36px] px-3 rounded-lg text-xs font-heading font-semibold border border-base text-tone-coral">Withdraw</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {recording && <RecordDialog onClose={() => setRecording(false)} />}
    </div>
  )
}
