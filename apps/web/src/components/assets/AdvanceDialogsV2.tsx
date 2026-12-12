/**
 * apps/web/src/components/assets/AdvanceDialogsV2.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-08 (A1-EV-B, OP-16/17; PR-14, PR-15; SoD-08). Shown only while finance.v2.expenses is on.
 * [PURPOSE]: Pay an advance to a supplier from a payment account with proof (the money is booked at once), and account for it in
 *   itemised steps: spent, returned to a payment account, or written off by High Rank with a reason. Whoever paid the advance out
 *   cannot account for it (the server enforces this).
 */
'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { useSelectableAccounts } from '@/hooks/useFinancialAccounts'
import { useReconcileAdvanceItems, useRecordAdvanceV2 } from '@/hooks/useAdvancesV2'
import { useSuppliers } from '@/hooks/useProcurement'
import { formatMWK } from '@shared/constants/malawi'
import type { ApiAssetAdvance } from '@shared/types/api'

const METHODS = [
  { value: 'BANK_TRANSFER', label: 'Bank transfer' }, { value: 'CASH', label: 'Cash' },
  { value: 'AIRTEL_MONEY', label: 'Airtel Money' }, { value: 'TNM_MPAMBA', label: 'TNM Mpamba' },
]
const PROOF = [
  { value: 'BANK_SLIP', label: 'Bank transfer slip' }, { value: 'MOBILE_MONEY_SMS', label: 'Wallet message' },
  { value: 'RECEIPT', label: 'Signed cash voucher or receipt' }, { value: 'OTHER', label: 'Other proof' },
]

export function RecordAdvanceV2Dialog({ requestId, onClose }: { requestId: string; onClose: () => void }) {
  const { data: suppliers = [] } = useSuppliers()
  const [supplierId, setSupplierId] = useState('')
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('BANK_TRANSFER')
  const [accountId, setAccountId] = useState('')
  const [reference, setReference] = useState('')
  const [proofKind, setProofKind] = useState('BANK_SLIP')
  const [proof, setProof] = useState<File | null>(null)
  const [notes, setNotes] = useState('')
  const accounts = useSelectableAccounts('PAY_SUPPLIERS', method)
  const { mutate: record, isPending } = useRecordAdvanceV2()
  const n = Number(amount)
  const ready = supplierId !== '' && Number.isFinite(n) && n > 0 && accountId !== '' && proof !== null && (method === 'CASH' || reference.trim() !== '')

  function submit() {
    if (!ready || !proof) return
    record(
      {
        requestId, supplierId, amount: n, financialAccountId: accountId, method,
        ...(reference.trim() ? { paymentReference: reference.trim() } : {}),
        evidenceKind: proofKind, ...(notes.trim() ? { notes: notes.trim() } : {}), evidence: proof,
      },
      { onSuccess: onClose },
    )
  }

  return (
    <Modal
      title="Record advance" size="md" onClose={onClose} busy={isPending} bodyClassName="space-y-4"
      onSubmit={(e) => { e.preventDefault(); submit() }}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={!ready || isPending} className={MODAL_BTN_PRIMARY}>
            {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Pay advance
          </button>
        </>
      }
    >
      <div>
        <label htmlFor="adv-supplier" className="block text-sm font-medium mb-1.5">Supplier</label>
        <select id="adv-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className="input w-full">
          <option value="">Choose a supplier</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="adv-amount" className="block text-sm font-medium mb-1.5">Amount (MWK)</label>
        <input id="adv-amount" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="input w-full" />
      </div>
      <div>
        <label htmlFor="adv-method" className="block text-sm font-medium mb-1.5">Method</label>
        <select id="adv-method" value={method} onChange={(e) => { setMethod(e.target.value); setAccountId('') }} className="input w-full">
          {METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="adv-account" className="block text-sm font-medium mb-1.5">Paid from</label>
        <select id="adv-account" value={accountId} onChange={(e) => setAccountId(e.target.value)} className="input w-full">
          <option value="">{accounts.isLoading ? 'Loading accounts…' : 'Choose a payment account'}</option>
          {(accounts.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.displayName}{a.accountNumberMasked ? ` (${a.accountNumberMasked})` : ''}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="adv-ref" className="block text-sm font-medium mb-1.5">Reference {method === 'CASH' ? '(optional)' : '(transfer, wallet or slip number)'}</label>
        <input id="adv-ref" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} className="input w-full" />
      </div>
      <div>
        <label htmlFor="adv-proof-kind" className="block text-sm font-medium mb-1.5">Proof of payment</label>
        <select id="adv-proof-kind" value={proofKind} onChange={(e) => setProofKind(e.target.value)} className="input w-full mb-2">
          {PROOF.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
        <input type="file" accept="application/pdf,image/*" aria-label="Proof of payment file" onChange={(e) => setProof(e.target.files?.[0] ?? null)} className="input w-full" />
      </div>
      <div>
        <label htmlFor="adv-notes" className="block text-sm font-medium mb-1.5">Notes (optional)</label>
        <input id="adv-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} className="input w-full" />
      </div>
    </Modal>
  )
}

type Step = 'spent' | 'returned' | 'writeoff'

export function ReconcileAdvanceDialog({
  advance, canWriteOff, canReconcile, onClose,
}: { advance: ApiAssetAdvance; canWriteOff: boolean; canReconcile: boolean; onClose: () => void }) {
  const [step, setStep] = useState<Step>(canReconcile ? 'spent' : 'writeoff')
  const [amount, setAmount] = useState('')
  const [returnAccountId, setReturnAccountId] = useState('')
  const [reference, setReference] = useState('')
  const [reason, setReason] = useState('')
  const accounts = useSelectableAccounts(step === 'returned' ? 'PAY_EXPENSES' : null)
  const { mutate: reconcile, isPending } = useReconcileAdvanceItems()
  const n = Number(amount)
  const ready = Number.isFinite(n) && n > 0
    && (step !== 'returned' || returnAccountId !== '') && (step !== 'writeoff' || reason.trim() !== '')

  function submit() {
    if (!ready) return
    reconcile(
      {
        advanceId: advance.id,
        ...(step === 'spent' ? { actualExpenditure: n } : {}),
        ...(step === 'returned' ? { returnedAmount: n, returnAccountId, ...(reference.trim() ? { returnReference: reference.trim() } : {}) } : {}),
        ...(step === 'writeoff' ? { writtenOffAmount: n, writeOffReason: reason.trim() } : {}),
      },
      { onSuccess: onClose },
    )
  }

  return (
    <Modal
      title={`Account for the advance to ${advance.supplier}`} size="md" onClose={onClose} busy={isPending} bodyClassName="space-y-4"
      onSubmit={(e) => { e.preventDefault(); submit() }}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={!ready || isPending} className={MODAL_BTN_PRIMARY}>
            {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Save
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">The advance was {formatMWK(advance.amount)}. Record what was spent, what came back, or what is written off. Each step is booked on its own.</p>
      <div className="flex gap-2" role="tablist" aria-label="What happened to the money">
        {canReconcile && <button type="button" role="tab" aria-selected={step === 'spent'} onClick={() => setStep('spent')} className={step === 'spent' ? MODAL_BTN_PRIMARY : MODAL_BTN_SECONDARY}>Spent</button>}
        {canReconcile && <button type="button" role="tab" aria-selected={step === 'returned'} onClick={() => setStep('returned')} className={step === 'returned' ? MODAL_BTN_PRIMARY : MODAL_BTN_SECONDARY}>Returned</button>}
        {canWriteOff && <button type="button" role="tab" aria-selected={step === 'writeoff'} onClick={() => setStep('writeoff')} className={step === 'writeoff' ? MODAL_BTN_PRIMARY : MODAL_BTN_SECONDARY}>Write off</button>}
      </div>
      <div>
        <label htmlFor="rec-amount" className="block text-sm font-medium mb-1.5">Amount (MWK)</label>
        <input id="rec-amount" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="input w-full" />
      </div>
      {step === 'returned' && (
        <>
          <div>
            <label htmlFor="rec-account" className="block text-sm font-medium mb-1.5">Paid back into</label>
            <select id="rec-account" value={returnAccountId} onChange={(e) => setReturnAccountId(e.target.value)} className="input w-full">
              <option value="">Choose a payment account</option>
              {(accounts.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="rec-ref" className="block text-sm font-medium mb-1.5">Reference (optional)</label>
            <input id="rec-ref" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} className="input w-full" />
          </div>
        </>
      )}
      {step === 'writeoff' && (
        <div>
          <label htmlFor="rec-reason" className="block text-sm font-medium mb-1.5">Why is it written off?</label>
          <input id="rec-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="input w-full" />
        </div>
      )}
    </Modal>
  )
}
