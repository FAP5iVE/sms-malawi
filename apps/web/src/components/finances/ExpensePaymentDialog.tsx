/**
 * apps/web/src/components/finances/ExpensePaymentDialog.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-03 (A1-F9). Shown only while finance.v2.expenses is on.
 * [PURPOSE]: Prepare a payment voucher for an approved expense: how much (at most what is still owed), from which payment account,
 *   by which method, with which reference and date, and the file that proves it (transfer slip, wallet message, signed cash
 *   voucher). The voucher then waits for an approver who is not the person who prepared it; money is booked when it is approved.
 */
'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { useRecordExpensePayment } from '@/hooks/useFinances'
import { useSelectableAccounts } from '@/hooks/useFinancialAccounts'
import { formatMWK } from '@shared/constants/malawi'
import type { ApiExpense } from '@shared/types/api'

const METHODS: Array<{ value: string; label: string }> = [
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CASH', label: 'Cash' },
  { value: 'AIRTEL_MONEY', label: 'Airtel Money' },
  { value: 'TNM_MPAMBA', label: 'TNM Mpamba' },
  { value: 'POS_CARD', label: 'Card (POS)' },
]
const PROOF_KINDS: Array<{ value: string; label: string }> = [
  { value: 'BANK_SLIP', label: 'Bank transfer slip' },
  { value: 'MOBILE_MONEY_SMS', label: 'Wallet message' },
  { value: 'RECEIPT', label: 'Signed cash voucher or receipt' },
  { value: 'OTHER', label: 'Other proof' },
]

/** What is still owed on an expense: its amount less what is paid and what waits for approval. */
export function outstandingOf(expense: Pick<ApiExpense, 'amount' | 'paidTotal' | 'heldTotal'>): number {
  const left = Number(expense.amount) - Number(expense.paidTotal ?? 0) - Number(expense.heldTotal ?? 0)
  return Math.max(0, Math.round(left * 100) / 100)
}

export function ExpensePaymentDialog({ expense, onClose }: { expense: ApiExpense; onClose: () => void }) {
  const owed = outstandingOf(expense)
  const [amount, setAmount] = useState(String(owed))
  const [method, setMethod] = useState('BANK_TRANSFER')
  const [accountId, setAccountId] = useState('')
  const [reference, setReference] = useState('')
  const [paidAt, setPaidAt] = useState(() => new Date().toISOString().slice(0, 10))
  const [payeeName, setPayeeName] = useState('')
  const [proofKind, setProofKind] = useState('BANK_SLIP')
  const [proof, setProof] = useState<File | null>(null)

  const accounts = useSelectableAccounts(expense.supplierId ? 'PAY_SUPPLIERS' : 'PAY_EXPENSES', method)
  const { mutate: record, isPending } = useRecordExpensePayment()

  const number = Number(amount)
  const needsPayee = !expense.supplierId && !expense.payeeName
  const ready = Number.isFinite(number) && number > 0 && number <= owed && accountId !== '' && proof !== null
    && (method === 'CASH' || reference.trim() !== '') && (!needsPayee || payeeName.trim() !== '')

  function submit() {
    if (!ready || !proof) return
    record(
      {
        expenseId: expense.id, amount: number, method, financialAccountId: accountId,
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        paidAt, ...(payeeName.trim() ? { payeeName: payeeName.trim() } : {}),
        evidenceKind: proofKind, evidence: proof,
      },
      { onSuccess: onClose },
    )
  }

  return (
    <Modal
      title="Record payment"
      size="md"
      onClose={onClose}
      busy={isPending}
      onSubmit={(event) => { event.preventDefault(); submit() }}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={!ready || isPending} className={MODAL_BTN_PRIMARY}>
            {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            Send for approval
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">
        {expense.description}. {formatMWK(owed)} is still unpaid. The payment is booked when another person approves it.
      </p>
      <div>
        <label htmlFor="pay-amount" className="block text-sm font-medium mb-1.5">Amount (MWK)</label>
        <input id="pay-amount" type="number" min={0} max={owed} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="input w-full" />
      </div>
      <div>
        <label htmlFor="pay-method" className="block text-sm font-medium mb-1.5">Method</label>
        <select id="pay-method" value={method} onChange={(e) => { setMethod(e.target.value); setAccountId('') }} className="input w-full">
          {METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="pay-account" className="block text-sm font-medium mb-1.5">Paid from</label>
        <select id="pay-account" value={accountId} onChange={(e) => setAccountId(e.target.value)} className="input w-full">
          <option value="">{accounts.isLoading ? 'Loading accounts…' : 'Choose a payment account'}</option>
          {(accounts.data ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.displayName}{a.accountNumberMasked ? ` (${a.accountNumberMasked})` : ''}
            </option>
          ))}
        </select>
        {!accounts.isLoading && (accounts.data ?? []).length === 0 && (
          <p className="text-xs text-tone-amber mt-1">No payment account is set up for this method. Ask Finance to add one under Settings, Payment accounts.</p>
        )}
      </div>
      <div>
        <label htmlFor="pay-reference" className="block text-sm font-medium mb-1.5">
          Reference {method === 'CASH' ? '(optional)' : '(transfer, wallet or slip number)'}
        </label>
        <input id="pay-reference" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} className="input w-full" />
      </div>
      <div>
        <label htmlFor="pay-date" className="block text-sm font-medium mb-1.5">Date paid</label>
        <input id="pay-date" type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} className="input w-full" />
      </div>
      {needsPayee && (
        <div>
          <label htmlFor="pay-payee" className="block text-sm font-medium mb-1.5">Who is paid</label>
          <input id="pay-payee" value={payeeName} onChange={(e) => setPayeeName(e.target.value)} maxLength={200} className="input w-full" />
        </div>
      )}
      <div>
        <label htmlFor="pay-proof-kind" className="block text-sm font-medium mb-1.5">Proof of payment</label>
        <select id="pay-proof-kind" value={proofKind} onChange={(e) => setProofKind(e.target.value)} className="input w-full mb-2">
          {PROOF_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
        <input
          type="file" accept="application/pdf,image/*" aria-label="Proof of payment file"
          onChange={(e) => setProof(e.target.files?.[0] ?? null)} className="input w-full"
        />
      </div>
    </Modal>
  )
}
