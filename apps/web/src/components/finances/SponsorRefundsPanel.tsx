/**
 * apps/web/src/components/finances/SponsorRefundsPanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3 follow-up (I-153): giving a sponsor's advance back.
 * [PURPOSE]: On a sponsor's page: ask to give back money a sponsor paid ahead and has not been used (Finance), approve or reject it
 *   (High Rank, not the person who asked, here or in Approvals), pay it (Finance, not the person who approved).
 *   Same three steps and the same rules as a student refund.
 */
'use client'

import { useState } from 'react'
import { formatMWK, PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import { REFUND_METHODS } from '@shared/schemas/finance'
import type { ApiSponsorPayment, ApiSponsorRefund } from '@shared/types/api'
import { useFinanceAccess, usePermissions } from '@/hooks/usePermissions'
import {
  useApproveSponsorRefund, useCancelSponsorRefund, usePaySponsorRefund, useRejectSponsorRefund, useRequestSponsorRefund, useSponsorRefunds,
} from '@/hooks/useFinances'
import { useSelectableAccounts } from '@/hooks/useFinancialAccounts'
import { useAuthStore } from '@/store/authStore'
import { StatusText } from '@/components/shared/StatusText'

const label = (m: string) => (PAYMENT_METHOD_LABELS as Record<string, string>)[m] ?? m
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—')
const field = 'mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body'
const STATUS_WORD: Record<ApiSponsorRefund['status'], string> = {
  REQUESTED: 'Waiting for approval', APPROVED: 'Approved, waiting to be paid', PAID: 'Paid', REJECTED: 'Rejected', CANCELLED: 'Withdrawn',
}

/** Money still held in advance on a payment. */
export const advanceLeft = (p: Pick<ApiSponsorPayment, 'amount' | 'allocatedAmount' | 'refundedAmount'>) =>
  Math.round((p.amount - p.allocatedAmount - p.refundedAmount) * 100) / 100

export function RequestSponsorRefundForm({ payment, onDone }: { payment: ApiSponsorPayment; onDone: () => void }) {
  const left = advanceLeft(payment)
  const [amount, setAmount] = useState(String(left))
  const [method, setMethod] = useState<string>('BANK_TRANSFER')
  const [accountId, setAccountId] = useState('')
  const [reason, setReason] = useState('')
  const accounts = useSelectableAccounts('REFUNDS', method)
  const request = useRequestSponsorRefund()
  const options = accounts.data ?? []
  const chosen = options.find((a) => a.id === accountId)?.id ?? options[0]?.id ?? ''
  const value = Number(amount)
  const valid = Number.isFinite(value) && value > 0 && value <= left + 0.005 && !!chosen && reason.trim().length >= 5
  return (
    <div className="mt-2 rounded-lg border border-base app-tint p-3 space-y-2 text-xs" data-testid="sponsor-refund-form">
      <p className="font-semibold text-body">Give back up to {formatMWK(left)} of {payment.paymentNumber}</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="block"><span className="text-muted">Amount (MWK)</span>
          <input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={field} /></label>
        <label className="block"><span className="text-muted">Pay by</span>
          <select value={method} onChange={(e) => { setMethod(e.target.value); setAccountId('') }} className={field}>
            {REFUND_METHODS.map((m) => <option key={m} value={m}>{label(m)}</option>)}
          </select></label>
        <label className="block"><span className="text-muted">Pay from account</span>
          <select value={chosen} onChange={(e) => setAccountId(e.target.value)} disabled={options.length === 0} className={field}>
            {options.length === 0 && <option value="">No account can pay refunds by this method</option>}
            {options.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
          </select></label>
      </div>
      <label className="block"><span className="text-muted">Reason (at least 5 characters)</span>
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} className={field} /></label>
      <p className="text-muted">A High Rank approver other than you approves it. The money leaves the sponsor&apos;s advance when they approve.</p>
      <div className="flex gap-3">
        <button type="button" className="app-action" disabled={!valid || request.isPending}
          onClick={() => request.mutate({ sponsorPaymentId: payment.id, amount: value, method, financialAccountId: chosen, reason: reason.trim() }, { onSuccess: onDone })}>
          {request.isPending ? 'Sending…' : 'Send for approval'}
        </button>
        <button type="button" className="text-muted app-action" onClick={onDone}>Cancel</button>
      </div>
    </div>
  )
}

function PayForm({ refund, onDone }: { refund: ApiSponsorRefund; onDone: () => void }) {
  const [reference, setReference] = useState('')
  const [accountId, setAccountId] = useState('')
  const accounts = useSelectableAccounts('REFUNDS', refund.method)
  const pay = usePaySponsorRefund()
  const options = accounts.data ?? []
  const chosen = options.find((a) => a.id === accountId)?.id ?? options.find((a) => a.id === refund.financialAccountId)?.id ?? options[0]?.id ?? ''
  const needsReference = refund.method !== 'CASH'
  const valid = !!chosen && (!needsReference || reference.trim().length > 0)
  return (
    <div className="mt-2 rounded-lg border border-base app-tint p-3 space-y-2 text-xs" data-testid="sponsor-refund-pay-form">
      <p className="font-semibold text-body">Pay {formatMWK(refund.amount)} by {label(refund.method)}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block"><span className="text-muted">Paid from</span>
          <select value={chosen} onChange={(e) => setAccountId(e.target.value)} className={field}>
            {options.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
          </select></label>
        <label className="block"><span className="text-muted">{needsReference ? 'Bank / mobile money / cheque reference' : 'Reference (optional)'}</span>
          <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} className={field} /></label>
      </div>
      <div className="flex gap-3">
        <button type="button" className="app-action" disabled={!valid || pay.isPending}
          onClick={() => pay.mutate({ id: refund.id, financialAccountId: chosen, ...(reference.trim() ? { reference: reference.trim() } : {}) }, { onSuccess: onDone })}>
          {pay.isPending ? 'Recording…' : 'Record payment'}
        </button>
        <button type="button" className="text-muted app-action" onClick={onDone}>Cancel</button>
      </div>
    </div>
  )
}

function RefundRow({ refund, uid }: { refund: ApiSponsorRefund; uid: string | undefined }) {
  const { can } = usePermissions()
  const finance = useFinanceAccess()
  const canApprove = finance.offers('sponsorRefund.approve', can('finance.approveRefund'))
  const canPay = finance.offers('sponsorRefund.pay', can('finance.payRefund'))
  const canRequest = finance.offers('sponsorRefund.request', can('finance.manageRefunds'))
  const approve = useApproveSponsorRefund()
  const reject = useRejectSponsorRefund()
  const cancel = useCancelSponsorRefund()
  const [paying, setPaying] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [why, setWhy] = useState('')
  const mine = uid !== undefined && refund.requestedByUid === uid
  const approver = uid !== undefined && refund.approvedByUid === uid
  return (
    <li className="py-2 space-y-1" data-testid="sponsor-refund-row">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="font-semibold text-body">{refund.refundNumber}</span>
        <span className="text-muted">of {refund.paymentNumber}</span>
        <span className="font-heading font-bold text-brand-navy tabular">{formatMWK(refund.amount)}</span>
        <span className="text-muted">{label(refund.method)} · {refund.financialAccountName}</span>
        <span className="ml-auto"><StatusText tone={refund.status === 'PAID' ? 'success' : refund.status === 'REJECTED' || refund.status === 'CANCELLED' ? 'neutral' : 'warning'}>{STATUS_WORD[refund.status]}</StatusText></span>
      </div>
      <p className="text-xs text-muted">
        {refund.reason} · asked {day(refund.requestedAt)}
        {refund.approvedAt ? ` · approved ${day(refund.approvedAt)}` : ''}
        {refund.paidAt ? ` · paid ${day(refund.paidAt)}${refund.reference ? ` (ref ${refund.reference})` : ''}` : ''}
        {refund.decisionNotes && (refund.status === 'REJECTED' || refund.status === 'CANCELLED') ? ` · ${refund.decisionNotes}` : ''}
      </p>
      <div className="flex flex-wrap gap-4 text-xs">
        {refund.status === 'REQUESTED' && canApprove && !mine && (
          <>
            <button type="button" className="font-semibold text-tone-teal app-action disabled:opacity-40" disabled={approve.isPending} onClick={() => approve.mutate({ id: refund.id })}>Approve</button>
            <button type="button" className="text-muted app-action" onClick={() => setRejecting((v) => !v)}>Reject</button>
          </>
        )}
        {refund.status === 'REQUESTED' && mine && canRequest && (
          <button type="button" className="text-muted app-action disabled:opacity-40" disabled={cancel.isPending} onClick={() => cancel.mutate({ id: refund.id })}>Withdraw request</button>
        )}
        {refund.status === 'REQUESTED' && mine && <span className="text-muted">Waiting for someone else to approve.</span>}
        {refund.status === 'APPROVED' && canPay && !approver && (
          <button type="button" className="font-semibold text-tone-teal app-action" onClick={() => setPaying((v) => !v)}>Pay</button>
        )}
        {refund.status === 'APPROVED' && approver && <span className="text-muted">You approved this, so someone else pays it.</span>}
      </div>
      {rejecting && (
        <div className="flex gap-2 items-center text-xs">
          <input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why is it rejected?" maxLength={500}
            className="flex-1 border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body" />
          <button type="button" className="font-semibold text-tone-teal app-action disabled:opacity-40" disabled={!why.trim() || reject.isPending}
            onClick={() => reject.mutate({ id: refund.id, notes: why.trim() }, { onSuccess: () => setRejecting(false) })}>Reject</button>
        </div>
      )}
      {paying && <PayForm refund={refund} onDone={() => setPaying(false)} />}
    </li>
  )
}

export function SponsorRefundList({ sponsorId }: { sponsorId: string }) {
  const { data = [] } = useSponsorRefunds(sponsorId)
  const uid = useAuthStore((s) => s.user?.uid)
  if (data.length === 0) return null
  return (
    <div data-testid="sponsor-refunds">
      <p className="text-xs font-semibold text-body pb-1">Money given back</p>
      <ul className="divide-y divide-[var(--border)]">{data.map((r) => <RefundRow key={r.id} refund={r} uid={uid} />)}</ul>
    </div>
  )
}
