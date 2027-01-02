/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: apps/web/src/components/finances/LibraryFinesTab.tsx
 * [R-PHASE]: R10 — Finance II: Payroll, Forecasting & the Finance↔Library
 *   Reconciliation (originally R1 — API Client & Query-Key Singleton
 *   Consolidation)
 * [PURPOSE]:
 *   1. Added the fine's associated student name to the display — the
 *      most severe variant of the "raw ID instead of name" defect family
 *      confirmed in this audit: studentId existed on the interface but
 *      was never rendered in any form (absent entirely, not merely
 *      truncated). Uses ApiLibraryFine.student, joined server-side this
 *      phase (finances.ts's GET /library-fines).
 *   2. The single `isFinance` gate (role === 'admin' | 'finance' |
 *      'high_rank') controlled both Pay and Waive actions together, and
 *      was wrong for both: admin holds neither finance.clearLibraryFine
 *      nor finance.waiveFine; library holds both but was excluded
 *      entirely, meaning a library-role user could never see these
 *      actions even though R10's corrected backend now permits library
 *      to use both. Split into two permission-based gates matching the
 *      backend's real, verified authorization exactly:
 *      usePermissions().can('finance.clearLibraryFine') for Pay,
 *      can('finance.waiveFine') for Waive.
 * [DEPENDS ON]: W/lib/api-client.ts, W/hooks/usePermissions.ts
 */
/*
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R15 — UI/UX Polish: Shared Components, Dashboards,
 *   Confirmation Dialogs & Data-Display Consistency
 * [PURPOSE]: The Waive action — one unconfirmed tap permanently writing
 *   off a real receivable — now routes through the shared ConfirmDialog
 *   naming the student, book and amount being waived.
 * [DEPENDS ON]: W/components/shared/ConfirmDialog.tsx (same phase)
 */
/*
 * Finance Hardening Plan
 *   P1-08: paying a fine sends the action's idempotency key.
 *   P1-09: "Waive" became "Request waiver" (the direct waive route is closed);
 *   another person approves the request.
 *   P6-02: with finance.v2.fines on, "Mark paid" is replaced by "Receive payment" (account, method, reference, date),
 *   each payment prints as an LFP receipt, and Finance can ask for a payment to be reversed while High Rank decides.
 *   The Library role sees no payment action (D-07). Filters: status, payer, kind, account and dates.
 */

'use client'

import { useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { formatMWK, PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import { CheckCircle, XCircle, AlertTriangle, Loader2, Printer, ChevronDown } from 'lucide-react'
import { usePermissions, useFinanceAccess } from '@/hooks/usePermissions'
import { apiAction, queryKeys } from '@/lib/api-client'
import { RequestWaiverDialog } from '@/components/library/MyLibrary'
import { useFineWaivers, useApproveFineWaiver, useRejectFineWaiver } from '@/hooks/useLibrary'
import type { ApiLibraryFine, ApiFineWaiverRequest } from '@shared/types/api'
import { fineOutstanding } from '@shared/schemas/finance'
import { StatusText } from '@/components/shared/StatusText'
import { statusWord } from '@/lib/hills/statusWord'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import { PrintLetterhead } from '@/components/shared/PrintLetterhead'
import { formatDate } from '@/lib/reportFormat'
import { useSelectableAccounts, type SelectableFinancialAccount } from '@/hooks/useFinancialAccounts'
import { openDocument } from '@/lib/openFinancePdf'
import {
  useFineReports, useFinanceLibraryFines, useFinePaymentOptions, useFinePayments, useFinePaymentReceipt, useReceiveFinePayment,
  useRequestFinePaymentReversal, useDecideFinePaymentReversal, type ApiFinePayment, type FineListFilters,
} from '@/hooks/useFinances'

function fineBorrowerName(fine: ApiLibraryFine): string {
  if (fine.borrowerName) return fine.borrowerName
  return fine.student ? `${fine.student.firstName} ${fine.student.lastName}` : '—'
}

const INPUT = 'w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25'
const SELECT = 'border border-base rounded-xl px-3 py-2 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25 min-h-[44px]'
const ICON_BTN = 'p-1 transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center disabled:opacity-50'
const TEXT_BTN = 'text-xs font-medium text-brand-teal hover:underline min-h-[44px] px-2 disabled:opacity-50'

/** The methods a counter payment can use, in the order Finance expects them. */
const COUNTER_METHODS = ['CASH', 'BANK_TRANSFER', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'CHEQUE', 'POS_CARD'] as const

function todayInput(): string {
  return new Date().toLocaleDateString('en-CA')
}

/** The accounts that may take a fine: those flagged for fines, and general receipt accounts, without repeats. */
function useReceivingAccounts(method: string): { accounts: SelectableFinancialAccount[]; isLoading: boolean } {
  const fines = useSelectableAccounts('RECEIVE_FINES', method)
  const general = useSelectableAccounts('RECEIVE_STUDENT_PAYMENTS', method)
  const seen = new Set<string>()
  const accounts = [...(fines.data ?? []), ...(general.data ?? [])].filter((a) => !seen.has(a.id) && !!seen.add(a.id))
  return { accounts, isLoading: fines.isLoading || general.isLoading }
}

// ─────────────────────────────────────────────────────────────────────────────
// RECEIVE PAYMENT
// ─────────────────────────────────────────────────────────────────────────────

function ReceivePaymentDialog({ fine, allowPartial, onClose }: { fine: ApiLibraryFine; allowPartial: boolean; onClose: () => void }) {
  const receive = useReceiveFinePayment()
  const owed = fineOutstanding(fine)
  const [method, setMethod] = useState<string>('CASH')
  const [accountId, setAccountId] = useState('')
  const [amount, setAmount] = useState(owed.toFixed(2))
  const [reference, setReference] = useState('')
  const [paidAt, setPaidAt] = useState(todayInput())
  const { accounts, isLoading } = useReceivingAccounts(method)
  const chosen = accounts.find((a) => a.id === accountId) ?? (accounts.length === 1 ? accounts[0] : undefined)
  const needsReference = method !== 'CASH'
  const amountNumber = Number(amount)
  const amountOk = Number.isFinite(amountNumber) && amountNumber > 0 && amountNumber <= owed && (allowPartial || amountNumber === owed)
  const ready = !!chosen && amountOk && (!needsReference || reference.trim().length > 0) && !!paidAt

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!ready || !chosen) return
    receive.mutate(
      {
        fineId: fine.id,
        body: {
          amount: amountNumber, method, financialAccountId: chosen.id, paidAt,
          ...(needsReference ? { reference: reference.trim() } : {}),
        },
      },
      { onSuccess: onClose },
    )
  }

  return (
    <Modal
      title="Receive payment" size="m" onClose={onClose} busy={receive.isPending} onSubmit={submit} bodyClassName="space-y-3"
      description={`${fineBorrowerName(fine)} · ${fine.fineNumber ?? fine.bookTitle} · ${formatMWK(owed)} owed`}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={receive.isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={receive.isPending || !ready} className={MODAL_BTN_PRIMARY}>
            {receive.isPending ? 'Recording…' : 'Record payment'}
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="fine-pay-method" className="block text-xs font-medium text-body mb-1">Method</label>
          <select id="fine-pay-method" value={method} onChange={(e) => { setMethod(e.target.value); setAccountId('') }} className={INPUT}>
            {COUNTER_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="fine-pay-account" className="block text-xs font-medium text-body mb-1">
            Paid into <span className="text-tone-coral" aria-hidden>*</span>
          </label>
          <select id="fine-pay-account" value={chosen?.id ?? ''} onChange={(e) => setAccountId(e.target.value)} className={INPUT} aria-required disabled={isLoading}>
            {accounts.length !== 1 && <option value="">{isLoading ? 'Loading accounts…' : 'Choose an account'}</option>}
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}{a.accountNumberMasked ? ` · ${a.accountNumberMasked}` : ''}
              </option>
            ))}
          </select>
          {!isLoading && accounts.length === 0 && (
            <p className="text-xs text-tone-coral mt-1">No active account takes {PAYMENT_METHOD_LABELS[method as keyof typeof PAYMENT_METHOD_LABELS]} for library fines. Ask a finance administrator to flag one.</p>
          )}
        </div>
        <div>
          <label htmlFor="fine-pay-amount" className="block text-xs font-medium text-body mb-1">Amount (MWK)</label>
          <input
            id="fine-pay-amount" type="number" inputMode="decimal" step="0.01" min="0.01" max={owed}
            value={amount} onChange={(e) => setAmount(e.target.value)} readOnly={!allowPartial} className={INPUT}
          />
          <p className="text-xs text-muted mt-1">
            {allowPartial ? `Up to ${formatMWK(owed)}. A smaller amount leaves the rest owed.` : 'The fine is paid in full.'}
          </p>
        </div>
        <div>
          <label htmlFor="fine-pay-date" className="block text-xs font-medium text-body mb-1">Date received</label>
          <input id="fine-pay-date" type="date" value={paidAt} max={todayInput()} onChange={(e) => setPaidAt(e.target.value)} className={INPUT} />
        </div>
      </div>
      {needsReference && (
        <div>
          <label htmlFor="fine-pay-reference" className="block text-xs font-medium text-body mb-1">
            Slip, cheque or transaction reference <span className="text-tone-coral" aria-hidden>*</span>
          </label>
          <input id="fine-pay-reference" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} aria-required className={INPUT} />
          <p className="text-xs text-muted mt-1">A reference can be used for one payment only.</p>
        </div>
      )}
      {receive.error && (
        <p role="alert" className="text-sm text-tone-coral">
          {receive.error instanceof Error ? receive.error.message : 'Something went wrong.'}
        </p>
      )}
    </Modal>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// REASON DIALOG (asking for a reversal, refusing one)
// ─────────────────────────────────────────────────────────────────────────────

function ReasonDialog({ title, label, submitLabel, busy, error, onSubmit, onClose }: {
  title: string; label: string; submitLabel: string; busy: boolean; error: unknown
  onSubmit: (reason: string) => void; onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const trimmed = reason.trim()
  return (
    <Modal
      title={title} size="s" onClose={onClose} busy={busy} bodyClassName="space-y-3"
      onSubmit={(e: FormEvent) => { e.preventDefault(); if (trimmed.length >= 3) onSubmit(trimmed) }}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={busy || trimmed.length < 3} className={MODAL_BTN_PRIMARY}>{busy ? 'Sending…' : submitLabel}</button>
        </>
      }
    >
      <label htmlFor="fine-reason" className="block text-xs font-medium text-body mb-1">{label} <span className="text-tone-coral" aria-hidden>*</span></label>
      <textarea id="fine-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} aria-required className={INPUT} />
      {!!error && <p role="alert" className="text-sm text-tone-coral">{error instanceof Error ? error.message : 'Something went wrong.'}</p>}
    </Modal>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// RECEIPT (LFP)
// ─────────────────────────────────────────────────────────────────────────────

function ReceiptDialog({ paymentId, onClose }: { paymentId: string; onClose: () => void }) {
  const { data: r, isLoading, error } = useFinePaymentReceipt(paymentId)
  const rows: Array<[string, string]> = r
    ? [
        ['Paid by', `${r.borrower.name}${r.borrower.number ? ` (${r.borrower.number})` : ''}`],
        ['For', `${r.fine.fineNumber ?? 'Library fine'} · ${r.fine.bookTitle} — ${r.fine.reason}`],
        ['Amount received', formatMWK(r.amount)],
        ['Still owed on this fine', formatMWK(r.fine.balance)],
        ['Method', PAYMENT_METHOD_LABELS[r.method as keyof typeof PAYMENT_METHOD_LABELS] ?? r.method],
        ['Paid into', `${r.account.name}${r.account.last4 ? ` · ending ${r.account.last4}` : ''}`],
        ...(r.reference ? [['Reference', r.reference] as [string, string]] : []),
        ['Date received', formatDate(r.paidAt)],
        ['Received by', r.receivedBy ?? '—'],
      ]
    : []
  return (
    <Modal
      title={r ? `Receipt ${r.paymentNumber}` : 'Receipt'} size="m" onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={MODAL_BTN_SECONDARY}>Close</button>
          <button type="button" onClick={() => window.print()} disabled={!r} className={MODAL_BTN_PRIMARY}>
            <Printer className="w-4 h-4 inline mr-1" aria-hidden /> Print
          </button>
        </>
      }
    >
      {isLoading && <p className="text-sm text-muted">Loading receipt…</p>}
      {!!error && <p role="alert" className="text-sm text-tone-coral">{error instanceof Error ? error.message : 'Could not load the receipt.'}</p>}
      {r && (
        <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-2 text-sm">
          {r.status === 'REVERSED' && <><dt className="text-muted">Status</dt><dd><StatusText tone="danger">Reversed</StatusText></dd></>}
          {rows.map(([k, v]) => (<><dt key={`${k}-t`} className="text-muted">{k}</dt><dd key={`${k}-d`} className="text-body">{v}</dd></>))}
        </dl>
      )}
      {/* Printed copy: a portal of its own, shown only when printing, while print CSS hides the rest of the page. */}
      {r && typeof document !== 'undefined' && createPortal(
        <div id="fine-receipt-print-root" className="hidden print:block text-body">
          <style>{'@media print { body > *:not(#fine-receipt-print-root) { display: none !important; } }'}</style>
          <PrintLetterhead title="Library fine receipt" subtitle={r.paymentNumber} />
          <table className="w-full text-sm border-collapse mt-4">
            <tbody>
              {r.status === 'REVERSED' && <tr><th className="text-left py-1.5 pr-4 align-top">Status</th><td className="py-1.5">REVERSED. This receipt is no longer valid</td></tr>}
              {rows.map(([k, v]) => (<tr key={k}><th className="text-left py-1.5 pr-4 align-top font-medium">{k}</th><td className="py-1.5">{v}</td></tr>))}
            </tbody>
          </table>
        </div>,
        document.body,
      )}
    </Modal>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// A FINE'S PAYMENTS
// ─────────────────────────────────────────────────────────────────────────────

function PaymentsPanel({ fine, canReverse, canDecide }: { fine: ApiLibraryFine; canReverse: boolean; canDecide: boolean }) {
  const { data: payments = [], isLoading, error } = useFinePayments(fine.id)
  const requestReversal = useRequestFinePaymentReversal()
  const decide = useDecideFinePaymentReversal()
  const [receiptFor, setReceiptFor] = useState<string | null>(null)
  const [reverseFor, setReverseFor] = useState<ApiFinePayment | null>(null)
  const [approveFor, setApproveFor] = useState<ApiFinePayment | null>(null)
  const [rejectFor, setRejectFor] = useState<ApiFinePayment | null>(null)

  if (isLoading) return <p className="px-5 pb-3 text-xs text-muted">Loading payments…</p>
  if (error) return <p role="alert" className="px-5 pb-3 text-xs text-tone-coral">Could not load the payments.</p>
  if (payments.length === 0) return <p className="px-5 pb-3 text-xs text-muted">No payments recorded through the Finance counter.</p>

  return (
    <div className="px-5 pb-3 space-y-2">
      <ul className="divide-y divide-base border border-base rounded-xl">
        {payments.map((p) => {
          const asked = p.status === 'RECORDED' && !!p.reversalRequestedAt
          return (
            <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-xs">
              <span className="font-medium text-body">{p.paymentNumber}</span>
              <span className="text-body">{formatMWK(p.amount)}</span>
              <span className="text-muted">{PAYMENT_METHOD_LABELS[p.method as keyof typeof PAYMENT_METHOD_LABELS] ?? p.method} · {p.accountName}{p.reference ? ` · ${p.reference}` : ''}</span>
              <span className="text-muted">{formatDate(p.paidAt)}</span>
              <StatusText tone={p.status === 'REVERSED' ? 'danger' : asked ? 'warning' : 'success'}>
                {p.status === 'REVERSED' ? 'Reversed' : asked ? 'Reversal requested' : 'Recorded'}
              </StatusText>
              <span className="ml-auto flex flex-wrap items-center">
                <button type="button" className={TEXT_BTN} onClick={() => setReceiptFor(p.id)}>Receipt</button>
                {canReverse && p.status === 'RECORDED' && !asked && (
                  <button type="button" className={TEXT_BTN} onClick={() => setReverseFor(p)}>Request reversal</button>
                )}
                {canDecide && asked && (
                  <>
                    <button type="button" className={TEXT_BTN} onClick={() => setApproveFor(p)}>Approve reversal</button>
                    <button type="button" className={TEXT_BTN} onClick={() => setRejectFor(p)}>Refuse</button>
                  </>
                )}
              </span>
              {asked && p.reversalReason && <span className="basis-full text-muted">Reason given: {p.reversalReason}</span>}
            </li>
          )
        })}
      </ul>

      {receiptFor && <ReceiptDialog paymentId={receiptFor} onClose={() => setReceiptFor(null)} />}
      {reverseFor && (
        <ReasonDialog
          title="Ask to reverse this payment" label="Why should it be reversed?" submitLabel="Send request"
          busy={requestReversal.isPending} error={requestReversal.error}
          onSubmit={(reason) => requestReversal.mutate({ paymentId: reverseFor.id, reason }, { onSuccess: () => setReverseFor(null) })}
          onClose={() => setReverseFor(null)}
        />
      )}
      {rejectFor && (
        <ReasonDialog
          title="Refuse the reversal" label="Why is it refused?" submitLabel="Refuse"
          busy={decide.isPending} error={decide.error}
          onSubmit={(reason) => decide.mutate({ paymentId: rejectFor.id, approve: false, reason }, { onSuccess: () => setRejectFor(null) })}
          onClose={() => setRejectFor(null)}
        />
      )}
      <ConfirmDialog
        open={!!approveFor}
        title="Reverse this payment?"
        description={approveFor ? `${approveFor.paymentNumber} · ${formatMWK(approveFor.amount)} into ${approveFor.accountName}. The money booked into the account is reversed and the fine is owed again. This cannot be undone.` : ''}
        confirmLabel="Reverse payment"
        confirming={decide.isPending}
        destructive
        onConfirm={() => approveFor && decide.mutate({ paymentId: approveFor.id, approve: true }, { onSettled: () => setApproveFor(null) })}
        onCancel={() => setApproveFor(null)}
      />
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// WAIVER INBOX [P6-03]: High Rank decides waivers and cancellations here (also in the approvals inbox).
// ─────────────────────────────────────────────────────────────────────────────

function WaiverInbox() {
  const { data: requests = [], isLoading } = useFineWaivers('PENDING')
  const approve = useApproveFineWaiver()
  const reject = useRejectFineWaiver()
  const [approveFor, setApproveFor] = useState<ApiFineWaiverRequest | null>(null)
  const [rejectFor, setRejectFor] = useState<ApiFineWaiverRequest | null>(null)
  const cancelling = (r: ApiFineWaiverRequest) => r.requestKind === 'CANCEL'

  if (isLoading) return null
  return (
    <section aria-label="Waiver and cancellation requests" className="border border-base rounded-xl">
      <h4 className="px-4 py-3 text-sm font-heading font-semibold text-brand-navy">
        Waiver and cancellation requests <span className="text-muted font-normal">({requests.length} waiting)</span>
      </h4>
      {requests.length === 0 ? (
        <p className="px-4 pb-3 text-sm text-muted">Nothing is waiting for a decision.</p>
      ) : (
        <ul className="divide-y divide-base border-t border-base">
          {requests.map((r) => (
            <li key={r.id} className="px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-body">
                  {r.borrowerName ?? 'Borrower'} · {r.bookTitle ?? 'Book'}
                  <span className="ml-2 text-xs font-semibold text-muted">{cancelling(r) ? 'Cancel the fine' : 'Waive what is owed'}</span>
                </span>
                <span className="block text-xs text-muted">
                  {formatMWK(r.outstandingNow ?? r.amount)} {cancelling(r) ? 'would be cancelled' : 'would be waived'}
                  {r.fineAmountPaid ? `; ${formatMWK(r.fineAmountPaid)} already paid is kept` : ''}. Reason given: {r.reason}
                </span>
              </span>
              <button type="button" className={TEXT_BTN} onClick={() => setApproveFor(r)}>Approve</button>
              <button type="button" className={TEXT_BTN} onClick={() => setRejectFor(r)}>Refuse</button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={!!approveFor}
        title={approveFor && cancelling(approveFor) ? 'Cancel this fine?' : 'Waive this fine?'}
        description={approveFor
          ? `${approveFor.borrowerName ?? 'Borrower'} · ${approveFor.bookTitle ?? ''}. ${formatMWK(approveFor.outstandingNow ?? approveFor.amount)} ${cancelling(approveFor) ? 'is taken off what the school is owed and out of library fine income' : 'is written off'}. ${approveFor.fineAmountPaid ? `The ${formatMWK(approveFor.fineAmountPaid)} already paid is kept. ` : ''}This cannot be undone.`
          : ''}
        confirmLabel={approveFor && cancelling(approveFor) ? 'Cancel fine' : 'Waive fine'}
        confirming={approve.isPending}
        destructive
        onConfirm={() => approveFor && approve.mutate(approveFor.id, { onSettled: () => setApproveFor(null) })}
        onCancel={() => setApproveFor(null)}
      />
      {rejectFor && (
        <ReasonDialog
          title="Refuse this request" label="Why is it refused?" submitLabel="Refuse"
          busy={reject.isPending} error={reject.error}
          onSubmit={(reason) => reject.mutate({ id: rejectFor.id, reason }, { onSuccess: () => setRejectFor(null) })}
          onClose={() => setRejectFor(null)}
        />
      )}
    </section>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// FINE REPORTS [P6-04]: ageing tied to account 1110, collected, waived, owed by staff, and who assessed, collected
// and approved. Read only.
// ─────────────────────────────────────────────────────────────────────────────

function ReportTable({ title, rows, total }: { title: string; rows: Array<{ key: string; label: string; count: number; amount: number }>; total?: number }) {
  return (
    <div>
      <h5 className="text-xs font-semibold text-muted mb-1">{title}</h5>
      {rows.length === 0 ? <p className="text-sm text-muted">None.</p> : (
        <table className="w-full text-sm">
          <tbody className="divide-y divide-base">
            {rows.map((r) => (
              <tr key={r.key}>
                <td className="py-1.5 text-body">{PAYMENT_METHOD_LABELS[r.key as keyof typeof PAYMENT_METHOD_LABELS] ?? r.label}</td>
                <td className="py-1.5 text-right text-muted">{r.count}</td>
                <td className="py-1.5 text-right font-medium text-body">{formatMWK(r.amount)}</td>
              </tr>
            ))}
            {total !== undefined && (
              <tr><td className="py-1.5 font-semibold text-body">Total</td><td /><td className="py-1.5 text-right font-semibold text-body">{formatMWK(total)}</td></tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  )
}

function FineReportsPanel() {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const ready = (from === '' && to === '') || (from !== '' && to !== '')
  const { data, isLoading, isError } = useFineReports({ from, to }, { enabled: ready })

  return (
    <div className="space-y-4 border border-base rounded-xl p-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted">From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={`${INPUT} mt-1`} />
        </label>
        <label className="text-xs text-muted">To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={`${INPUT} mt-1`} />
        </label>
        <p className="text-xs text-muted pb-2">Collected, waived and the listing follow these dates. Leave both empty for all time. Ageing is as of today.</p>
      </div>
      {!ready ? <p className="text-sm text-muted">Choose both dates, or clear them.</p>
        : isLoading ? <p className="text-sm text-muted">Loading the reports...</p>
        : isError || !data ? <p role="alert" className="text-sm text-muted">The reports could not be loaded.</p>
        : (
          <>
            <div className="grid sm:grid-cols-2 gap-6">
              <div>
                <ReportTable title="Owed, by age" rows={data.ageing.buckets} total={data.ageing.booked} />
                <p className="mt-2 text-xs text-muted">
                  Account {data.ageing.ledgerAccountCode} holds {data.ageing.ledgerBalance === null ? 'an unknown amount' : formatMWK(data.ageing.ledgerBalance)}.{' '}
                  {data.ageing.difference === null ? '' : data.ageing.difference === 0 ? 'It agrees with the fines.' : `It differs from the fines by ${formatMWK(Math.abs(data.ageing.difference))}.`}
                  {data.ageing.unbookedCount > 0 ? ` ${data.ageing.unbookedCount} older fine${data.ageing.unbookedCount === 1 ? '' : 's'} (${formatMWK(data.ageing.unbooked)}) were never booked as owed and are not in the account.` : ''}
                </p>
              </div>
              <ReportTable title="Collected, by account" rows={data.collected.byAccount} total={data.collected.total} />
              <ReportTable title="Collected, by method" rows={data.collected.byMethod} />
              <ReportTable title="Collected, by payer" rows={data.collected.byPayerType} />
            </div>

            <div>
              <h5 className="text-xs font-semibold text-muted mb-1">Waived ({formatMWK(data.waived.total)})</h5>
              {data.waived.rows.length === 0 ? <p className="text-sm text-muted">None.</p> : (
                <ul className="divide-y divide-base text-sm">
                  {data.waived.rows.map((w) => (
                    <li key={w.id} className="py-1.5 flex justify-between gap-3">
                      <span className="min-w-0">
                        <span className="block text-body">{w.fineNumber ?? w.bookTitle} · {w.borrowerName ?? 'Borrower'}</span>
                        <span className="block text-xs text-muted">Approved by {w.approvedBy ?? 'unknown'}{w.approvedAt ? ` on ${formatDate(w.approvedAt)}` : ''}. {w.reason}</span>
                      </span>
                      <span className="shrink-0 font-medium text-body">{formatMWK(w.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h5 className="text-xs font-semibold text-muted mb-1">Staff who owe fines (for HR clearance)</h5>
              {data.outstandingByStaff.length === 0 ? <p className="text-sm text-muted">No staff member owes a fine.</p> : (
                <ul className="divide-y divide-base text-sm">
                  {data.outstandingByStaff.map((s) => (
                    <li key={s.staffId} className="py-1.5 flex justify-between gap-3">
                      <span className="text-body">{s.staffName} <span className="text-xs text-muted">({s.openFines} fine{s.openFines === 1 ? '' : 's'})</span></span>
                      <span className="font-medium text-body">{formatMWK(s.outstanding)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h5 className="text-xs font-semibold text-muted mb-1">Who assessed, collected and approved</h5>
              {data.oversight.length === 0 ? <p className="text-sm text-muted">No fines in this period.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead><tr className="text-left text-xs text-muted"><th className="py-1 pr-3 font-medium">Fine</th><th className="py-1 pr-3 font-medium">Assessed by</th><th className="py-1 pr-3 font-medium">Collected by</th><th className="py-1 font-medium">Approved by</th></tr></thead>
                    <tbody className="divide-y divide-base">
                      {data.oversight.map((o) => (
                        <tr key={o.id}>
                          <td className="py-1.5 pr-3 text-body">{o.fineNumber ?? o.bookTitle}<span className="block text-xs text-muted">{o.borrowerName ?? 'Borrower'} · {formatMWK(o.amount)}</span></td>
                          <td className="py-1.5 pr-3 text-body">{o.assessedBy ?? 'Unknown'}</td>
                          <td className="py-1.5 pr-3 text-body">{o.collectedBy.join(', ') || 'None'}</td>
                          <td className="py-1.5 text-body">{o.approvedBy.join(', ') || 'None'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// THE TAB
// ─────────────────────────────────────────────────────────────────────────────

const STATUS_FILTERS: Array<[string, string]> = [['OPEN', 'Owed'], ['ALL', 'All'], ['PAID', 'Paid'], ['WAIVED', 'Waived'], ['CANCELLED', 'Cancelled']]

export function LibraryFinesTab() {
  const qc = useQueryClient()
  const { can } = usePermissions()
  const finance = useFinanceAccess()
  const { data: options } = useFinePaymentOptions()
  const finesV2 = options?.finesV2 === true
  // [P1-10] With finance.v2.permissions off these are the checks used before.
  const canPayOld = finance.offers('libraryFine.receive', can('finance.clearLibraryFine'))
  const canWaive = finance.offers('fineWaiver.requestForOthers', can('library.requestFineWaiver'))
  // [P6-03] High Rank decides waivers and cancellations.
  const canDecideWaivers = finance.offers('fineWaiver.decide', can('finance.approveFineWaiver'))
  // [P6-02] The new workflow: Finance receives and asks for reversals, High Rank decides. Library has none of these.
  const canReceive = finance.can('libraryFine.receivePayment')
  const canReverse = finance.can('libraryFine.reversePayment')
  const canDecide = finance.can('libraryFine.decideReversal')
  const canSeeReports = finance.can('libraryFine.fineReports')
  const [showReports, setShowReports] = useState(false)

  const [filters, setFilters] = useState<FineListFilters>({ status: 'OPEN' })
  const [waiverFor, setWaiverFor] = useState<ApiLibraryFine | null>(null)
  const [receiveFor, setReceiveFor] = useState<ApiLibraryFine | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const accountFilter = useSelectableAccounts('RECEIVE_FINES')

  const { data: fines = [], isLoading } = useFinanceLibraryFines(filters)
  const set = (patch: FineListFilters) => setFilters((f) => ({ ...f, ...patch }))

  const markPaid = useMutation({
    meta: { successMessage: 'Fine marked as paid', failureTitle: 'Could not mark the fine as paid' },
    mutationFn: (id: string) => apiAction(`fine-pay:${id}`, `/finances/library-fines/${id}/pay`, { method: 'PATCH' }),
    // Also after a refusal: "already paid" means this list is out of date.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: queryKeys.finances.libraryFines() })
      qc.invalidateQueries({ queryKey: ['library', 'fines'] })
    },
  })

  if (isLoading) return <div className="p-6 text-center text-muted text-sm">Loading fines…</div>

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 mb-4">
        <AlertTriangle className="w-4 h-4 text-tone-amber" />
        <h3 className="font-heading font-semibold text-brand-navy">Library fines</h3>
        <span className="text-xs text-muted ml-auto">
          {fines.filter((f) => fineOutstanding(f) > 0).length} owed
        </span>
      </div>

      {canDecideWaivers && <WaiverInbox />}

      {canSeeReports && (
        <div className="space-y-2">
          <button type="button" className={TEXT_BTN} aria-expanded={showReports} onClick={() => setShowReports((v) => !v)}>
            {showReports ? 'Hide fine reports' : 'Show fine reports'}
          </button>
          {showReports && <FineReportsPanel />}
        </div>
      )}

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter the fines">
        <select aria-label="Status" value={filters.status ?? 'OPEN'} onChange={(e) => set({ status: e.target.value })} className={SELECT}>
          {STATUS_FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <select aria-label="Who owes it" value={filters.payerType ?? ''} onChange={(e) => set({ payerType: e.target.value })} className={SELECT}>
          <option value="">Students and staff</option>
          <option value="STUDENT">Students</option>
          <option value="STAFF">Staff</option>
        </select>
        <select aria-label="Kind" value={filters.kind ?? ''} onChange={(e) => set({ kind: e.target.value })} className={SELECT}>
          <option value="">All kinds</option>
          <option value="LATE">Late return</option>
          <option value="DAMAGED">Damaged</option>
          <option value="LOST">Lost</option>
          <option value="OTHER">Other</option>
        </select>
        {finesV2 && (
          <select aria-label="Paid into" value={filters.accountId ?? ''} onChange={(e) => set({ accountId: e.target.value })} className={SELECT}>
            <option value="">Any account</option>
            {(accountFilter.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
          </select>
        )}
        <input type="date" aria-label="Raised from" value={filters.from ?? ''} onChange={(e) => set({ from: e.target.value, to: filters.to || e.target.value })} className={SELECT} />
        <input type="date" aria-label="Raised to" value={filters.to ?? ''} onChange={(e) => set({ to: e.target.value, from: filters.from || e.target.value })} className={SELECT} />
      </div>

      {fines.length === 0 ? (
        <p className="text-center text-muted text-sm py-8">No library fines match these filters.</p>
      ) : (
        <div className="divide-y divide-base overflow-hidden">
          {fines.map((fine) => {
            const owed = fineOutstanding(fine)
            const showReceive = finesV2 && canReceive && !fine.isOwnFine && owed > 0
            const showOldPay = !finesV2 && canPayOld && fine.status === 'PENDING'
            const showWaive = canWaive && fine.status === 'PENDING'
            const hasPayments = finesV2 && Number(fine.amountPaid) > 0
            return (
              <div key={fine.id}>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                  <div className="flex-1 min-w-[10rem]">
                    <p className="text-sm font-medium text-body truncate">
                      {fineBorrowerName(fine)}
                      <span className="text-xs text-muted font-normal"> · {fine.payerType === 'STAFF' ? 'Staff' : 'Student'}</span>
                    </p>
                    <p className="text-xs text-muted truncate">
                      {fine.fineNumber ? `${fine.fineNumber} · ` : ''}{fine.bookTitle} - {fine.reason}
                    </p>
                    {fine.isOwnFine && owed > 0 && (
                      <p className="text-xs text-muted">This is your own fine. Another Finance user must take the payment.</p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-heading font-bold text-brand-navy">{formatMWK(fine.amount)}</p>
                    {Number(fine.amountPaid) > 0 && fine.status !== 'PAID' && (
                      <p className="text-xs text-muted">{formatMWK(Number(fine.amountPaid))} paid · {formatMWK(owed)} left</p>
                    )}
                  </div>
                  <StatusText tone={fine.status === 'PAID' ? 'success' : fine.status === 'WAIVED' || fine.status === 'CANCELLED' ? 'neutral' : 'warning'} className="shrink-0">{statusWord(fine.status)}</StatusText>
                  <div className="flex items-center gap-1 shrink-0">
                    {showReceive && (
                      <button type="button" onClick={() => setReceiveFor(fine)} className={TEXT_BTN}>Receive payment</button>
                    )}
                    {showOldPay && (
                      <button
                        onClick={() => markPaid.mutate(fine.id)}
                        disabled={markPaid.isPending}
                        aria-busy={markPaid.isPending && markPaid.variables === fine.id}
                        className={`${ICON_BTN} text-tone-teal hover:text-brand-teal-light`}
                        aria-label="Mark as paid"
                        title="Mark paid"
                      >
                        {markPaid.isPending && markPaid.variables === fine.id
                          ? <Loader2 className="w-4 h-4 animate-spin" />
                          : <CheckCircle className="w-4 h-4" />}
                      </button>
                    )}
                    {showWaive && (
                      <button
                        type="button"
                        onClick={() => setWaiverFor(fine)}
                        className={`${ICON_BTN} text-muted hover:text-body`}
                        aria-label="Request waiver"
                        title="Request waiver"
                      >
                        <XCircle className="w-4 h-4" />
                      </button>
                    )}
                    {fine.status === 'WAIVED' && (
                      <button type="button" className={TEXT_BTN} onClick={() => void openDocument(`/finances/library-fines/${fine.id}/waiver-note`, 'the waiver note')}>Waiver note</button>
                    )}
                    {hasPayments && (
                      <button
                        type="button" onClick={() => setOpen(open === fine.id ? null : fine.id)}
                        aria-expanded={open === fine.id} className={`${ICON_BTN} text-muted hover:text-body`} aria-label="Show the payments of this fine" title="Payments"
                      >
                        <ChevronDown className={`w-4 h-4 transition-transform ${open === fine.id ? 'rotate-180' : ''}`} />
                      </button>
                    )}
                  </div>
                </div>
                {hasPayments && open === fine.id && <PaymentsPanel fine={fine} canReverse={canReverse} canDecide={canDecide} />}
              </div>
            )
          })}
        </div>
      )}

      {receiveFor && <ReceivePaymentDialog fine={receiveFor} allowPartial={options?.allowPartial === true} onClose={() => setReceiveFor(null)} />}
      {waiverFor && (
        <RequestWaiverDialog
          fine={{ id: waiverFor.id, borrower: fineBorrowerName(waiverFor), bookTitle: waiverFor.bookTitle, amount: Number(waiverFor.amount) }}
          onClose={() => setWaiverFor(null)}
        />
      )}
    </div>
  )
}
