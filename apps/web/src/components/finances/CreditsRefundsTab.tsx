/**
 * apps/web/src/components/finances/CreditsRefundsTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-07 (Part 5 §4.5 "Credits & refunds"; SM-15; SoD-03).
 * [PURPOSE]: A student's credit and the refunds made from it.
 *   - Pick a student: their credit rows (what they started with, what is left, what was refunded) and their refunds.
 *   - "Request refund" on a credit that still has money (Finance). Another person approves (here or in Approvals).
 *   - "Pay" on an approved refund (Finance, not the person who approved): a reference unless it is cash, from an account that
 *     is allowed to pay refunds.
 *   - Without a student picked, the list is every refund, so the refunds waiting to be paid are in one place.
 *   Only with finance.v2.receivables on; before that it says so and does nothing.
 */
'use client'

import { useMemo, useState } from 'react'
import { formatMWK, PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import { REFUND_METHODS } from '@shared/schemas/finance'
import type { ApiRefund, ApiRefundStatus, ApiStudentCredit, ApiStudent } from '@shared/types/api'
import { usePermissions, useFinanceAccess } from '@/hooks/usePermissions'
import { useReceivablesV2 } from '@/hooks/useReceivables'
import { useStudents } from '@/hooks/useStudents'
import {
  useApproveRefund, useCancelRefund, usePayRefund, useRefunds, useRejectRefund, useRequestRefund, useStudentCredits,
} from '@/hooks/useFinances'
import { useSelectableAccounts } from '@/hooks/useFinancialAccounts'
import { useAuthStore } from '@/store/authStore'
import { StatusText } from '@/components/shared/StatusText'
import { notifyError } from '@/lib/feedback'
import { openFinancePdf } from '@/lib/openFinancePdf'

const label = (m: string) => (PAYMENT_METHOD_LABELS as Record<string, string>)[m] ?? m
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—')
const STEPS: ApiRefundStatus[] = ['REQUESTED', 'APPROVED', 'PAID']
const STEP_WORD: Record<ApiRefundStatus, string> = {
  REQUESTED: 'Requested', APPROVED: 'Approved', PAID: 'Paid', REJECTED: 'Rejected', CANCELLED: 'Withdrawn',
}

/** Requested → Approved → Paid. A rejected or withdrawn refund shows as one word instead. */
function Progress({ status }: { status: ApiRefundStatus }) {
  if (status === 'REJECTED' || status === 'CANCELLED') {
    return <StatusText tone="neutral">{STEP_WORD[status]}</StatusText>
  }
  const at = STEPS.indexOf(status)
  return (
    <ol className="flex items-center gap-1 text-xs" aria-label={`Refund status: ${STEP_WORD[status]}`}>
      {STEPS.map((s, i) => (
        <li key={s} className={i <= at ? 'font-semibold text-tone-teal' : 'text-muted'}>
          {STEP_WORD[s]}{i < STEPS.length - 1 ? ' →' : ''}
        </li>
      ))}
    </ol>
  )
}

function RequestRefundForm({ credit, onDone }: { credit: ApiStudentCredit; onDone: () => void }) {
  const [amount, setAmount] = useState(String(credit.amount))
  const [method, setMethod] = useState<string>('BANK_TRANSFER')
  const [accountId, setAccountId] = useState('')
  const [reason, setReason] = useState('')
  const accounts = useSelectableAccounts('REFUNDS', method)
  const request = useRequestRefund()
  const options = accounts.data ?? []
  const chosen = options.find((a) => a.id === accountId)?.id ?? options[0]?.id ?? ''
  const value = Number(amount)
  const valid = value > 0 && value <= credit.amount && !!chosen && reason.trim().length >= 5

  return (
    <div className="mt-2 rounded-lg border border-base app-tint p-3 space-y-2 text-xs" data-testid="refund-request-form">
      <p className="font-semibold text-body">Request a refund of up to {formatMWK(credit.amount)}</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="block">
          <span className="text-muted">Amount (MWK)</span>
          <input
            type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)}
            className="mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body"
          />
        </label>
        <label className="block">
          <span className="text-muted">Pay by</span>
          <select
            value={method} onChange={(e) => { setMethod(e.target.value); setAccountId('') }}
            className="mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body"
          >
            {REFUND_METHODS.map((m) => <option key={m} value={m}>{label(m)}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="text-muted">Pay from account</span>
          <select
            value={chosen} onChange={(e) => setAccountId(e.target.value)} disabled={options.length === 0}
            className="mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body"
          >
            {options.length === 0 && <option value="">No account can pay refunds by this method</option>}
            {options.map((a) => (
              <option key={a.id} value={a.id}>{a.displayName}{a.accountNumberMasked ? ` · ${a.accountNumberMasked}` : ''}</option>
            ))}
          </select>
        </label>
      </div>
      <label className="block">
        <span className="text-muted">Reason (at least 5 characters)</span>
        <textarea
          value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2}
          className="mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body"
        />
      </label>
      <p className="text-muted">A High Rank approver other than you approves it. The money leaves the credit when they approve.</p>
      <div className="flex gap-3">
        <button
          type="button" disabled={!valid || request.isPending}
          onClick={() => request.mutate(
            { studentCreditId: credit.id, amount: value, method, financialAccountId: chosen, reason: reason.trim() },
            { onSuccess: onDone },
          )}
          className="font-semibold text-tone-teal app-action disabled:opacity-40"
        >
          {request.isPending ? 'Sending…' : 'Send for approval'}
        </button>
        <button type="button" onClick={onDone} className="text-muted app-action">Cancel</button>
      </div>
    </div>
  )
}

function PayRefundForm({ refund, onDone }: { refund: ApiRefund; onDone: () => void }) {
  const [reference, setReference] = useState('')
  const [accountId, setAccountId] = useState('')
  const accounts = useSelectableAccounts('REFUNDS', refund.method)
  const pay = usePayRefund()
  const options = accounts.data ?? []
  const chosen = options.find((a) => a.id === accountId)?.id ?? options.find((a) => a.id === refund.financialAccountId)?.id ?? options[0]?.id ?? ''
  const needsReference = refund.method !== 'CASH'
  const valid = !!chosen && (!needsReference || reference.trim().length > 0)
  return (
    <div className="mt-2 rounded-lg border border-base app-tint p-3 space-y-2 text-xs" data-testid="refund-pay-form">
      <p className="font-semibold text-body">Pay {formatMWK(refund.amount)} by {label(refund.method)}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="text-muted">Paid from</span>
          <select
            value={chosen} onChange={(e) => setAccountId(e.target.value)}
            className="mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body"
          >
            {options.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="text-muted">{needsReference ? 'Bank / mobile money / cheque reference' : 'Reference (optional)'}</span>
          <input
            value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120}
            className="mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body"
          />
        </label>
      </div>
      <div className="flex gap-3">
        <button
          type="button" disabled={!valid || pay.isPending}
          onClick={() => pay.mutate(
            { id: refund.id, financialAccountId: chosen, ...(reference.trim() ? { reference: reference.trim() } : {}) },
            { onSuccess: onDone },
          )}
          className="font-semibold text-tone-teal app-action disabled:opacity-40"
        >
          {pay.isPending ? 'Recording…' : 'Record payment'}
        </button>
        <button type="button" onClick={onDone} className="text-muted app-action">Cancel</button>
      </div>
    </div>
  )
}

function RefundRow({ refund, uid }: { refund: ApiRefund; uid: string | undefined }) {
  const { can } = usePermissions()
  const finance = useFinanceAccess()
  const canApprove = finance.offers('refund.approve', can('finance.approveRefund'))
  const canPay = finance.offers('refund.pay', can('finance.payRefund'))
  const canRequest = finance.offers('refund.request', can('finance.manageRefunds'))
  const approve = useApproveRefund()
  const reject = useRejectRefund()
  const cancel = useCancelRefund()
  const [paying, setPaying] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [why, setWhy] = useState('')
  const mine = uid !== undefined && refund.requestedByUid === uid
  const approver = uid !== undefined && refund.approvedByUid === uid

  async function voucher() {
    try { await openFinancePdf(`/finances/refunds/${refund.id}/voucher`) } catch (err) { notifyError('Could not open the voucher', err) }
  }

  return (
    <li className="px-4 py-3 space-y-1" data-testid="refund-row">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="text-sm font-semibold text-body">{refund.refundNumber}</span>
        <span className="text-sm text-body">{refund.studentName}</span>
        <span className="text-sm font-heading font-bold text-brand-navy tabular">{formatMWK(refund.amount)}</span>
        <span className="text-xs text-muted">{label(refund.method)} · {refund.financialAccountName}</span>
        <span className="ml-auto"><Progress status={refund.status} /></span>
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
            <button type="button" disabled={approve.isPending} onClick={() => approve.mutate({ id: refund.id })} className="font-semibold text-tone-teal app-action disabled:opacity-40">
              Approve
            </button>
            <button type="button" onClick={() => setRejecting((v) => !v)} className="text-muted app-action">Reject</button>
          </>
        )}
        {refund.status === 'REQUESTED' && mine && canRequest && (
          <button type="button" disabled={cancel.isPending} onClick={() => cancel.mutate({ id: refund.id })} className="text-muted app-action disabled:opacity-40">
            Withdraw request
          </button>
        )}
        {refund.status === 'REQUESTED' && mine && <span className="text-muted">Waiting for someone else to approve.</span>}
        {refund.status === 'APPROVED' && canPay && !approver && (
          <button type="button" onClick={() => setPaying((v) => !v)} className="font-semibold text-tone-teal app-action">Pay</button>
        )}
        {refund.status === 'APPROVED' && approver && <span className="text-muted">You approved this, so someone else pays it.</span>}
        {(refund.status === 'APPROVED' || refund.status === 'PAID') && (
          <button type="button" onClick={() => void voucher()} className="text-tone-teal app-action">Voucher (PDF)</button>
        )}
      </div>
      {rejecting && (
        <div className="flex gap-2 items-center text-xs">
          <input
            value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why is it rejected?" maxLength={500}
            className="flex-1 border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body"
          />
          <button
            type="button" disabled={!why.trim() || reject.isPending}
            onClick={() => reject.mutate({ id: refund.id, notes: why.trim() }, { onSuccess: () => setRejecting(false) })}
            className="font-semibold text-tone-teal app-action disabled:opacity-40"
          >
            Reject
          </button>
        </div>
      )}
      {paying && <PayRefundForm refund={refund} onDone={() => setPaying(false)} />}
    </li>
  )
}

export function CreditsRefundsTab() {
  const v2 = useReceivablesV2()
  const { can } = usePermissions()
  const finance = useFinanceAccess()
  const canRequest = finance.offers('refund.request', can('finance.manageRefunds'))
  const uid = useAuthStore((s) => s.user?.uid)

  const [search, setSearch] = useState('')
  const [student, setStudent] = useState<ApiStudent | null>(null)
  const [requestFor, setRequestFor] = useState<string | null>(null)
  const { data: found } = useStudents({ search, status: 'ACTIVE' })
  const results = search.length >= 2 ? (found?.students ?? []) : []
  const { data: credits = [], isLoading: creditsLoading } = useStudentCredits(student?.id ?? '', v2 === true && !!student)
  const { data: refunds = [], isLoading: refundsLoading } = useRefunds(student?.id, v2 === true)

  const open = useMemo(() => credits.filter((c) => (c.status ?? 'OPEN') === 'OPEN' && c.amount > 0), [credits])
  const openTotal = open.reduce((sum, c) => sum + c.amount, 0)
  const waiting = refunds.filter((r) => r.status === 'APPROVED').length

  if (v2 === undefined) return <div className="p-6 text-center text-muted text-sm">Loading…</div>
  if (!v2) {
    return (
      <p className="p-6 text-sm text-muted" data-testid="refunds-off">
        Refunds are available once the new receivables rules are switched on in Settings.
      </p>
    )
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="credits-heading" className="space-y-3">
        <h3 id="credits-heading" className="font-heading font-semibold text-brand-navy">Credits &amp; refunds</h3>
        <div className="relative max-w-md">
          <input
            value={student ? `${student.firstName} ${student.lastName} (${student.registrationNo})` : search}
            onChange={(e) => { setStudent(null); setSearch(e.target.value) }}
            placeholder="Search a student by name or registration number"
            aria-label="Search a student"
            className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-surface text-body"
          />
          {!student && results.length > 0 && (
            <ul className="absolute z-10 mt-1 w-full max-h-56 overflow-auto rounded-lg border border-base bg-surface shadow">
              {results.map((s) => (
                <li key={s.id}>
                  <button
                    type="button" onClick={() => { setStudent(s); setSearch('') }}
                    className="w-full text-left px-3 py-2 text-sm hover:app-tint"
                  >
                    {s.firstName} {s.lastName} <span className="text-muted">({s.registrationNo})</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {student && (
          <div className="rounded-xl border border-base">
            <div className="flex items-baseline gap-3 px-4 py-3 border-b border-base">
              <span className="text-sm text-muted">Credit available</span>
              <span className="font-heading font-bold text-brand-navy tabular" data-testid="credit-total">{formatMWK(openTotal)}</span>
            </div>
            {creditsLoading ? (
              <p className="p-4 text-sm text-muted">Loading credit…</p>
            ) : credits.length === 0 ? (
              <p className="p-4 text-sm text-muted">This student has no credit. It builds up when a payment is more than the invoice.</p>
            ) : (
              <ul className="divide-y divide-base">
                {credits.map((c) => (
                  <li key={c.id} className="px-4 py-3 text-sm" data-testid="credit-row">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span className="text-muted">{day(c.createdAt)}</span>
                      <span>Started with <strong className="tabular">{formatMWK(c.originalAmount)}</strong></span>
                      <span>Left <strong className="tabular">{formatMWK(c.amount)}</strong></span>
                      {(c.refundedAmount ?? 0) > 0 && <span>Refunded <strong className="tabular">{formatMWK(c.refundedAmount ?? 0)}</strong></span>}
                      <StatusText tone={(c.status ?? 'OPEN') === 'OPEN' ? 'success' : 'neutral'}>{c.status ?? 'OPEN'}</StatusText>
                      {canRequest && (c.status ?? 'OPEN') === 'OPEN' && c.amount > 0 && (
                        <button type="button" onClick={() => setRequestFor(requestFor === c.id ? null : c.id)} className="ml-auto font-semibold text-tone-teal app-action text-xs">
                          Request refund
                        </button>
                      )}
                    </div>
                    {c.reason && <p className="text-xs text-muted mt-1">{c.reason}</p>}
                    {requestFor === c.id && <RequestRefundForm credit={c} onDone={() => setRequestFor(null)} />}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="refunds-heading" className="space-y-2">
        <div className="flex items-baseline gap-3">
          <h3 id="refunds-heading" className="font-heading font-semibold text-brand-navy">
            {student ? `Refunds for ${student.firstName}` : 'All refunds'}
          </h3>
          {waiting > 0 && <span className="text-xs text-tone-amber" data-testid="waiting-to-pay">{waiting} approved, waiting to be paid</span>}
        </div>
        {refundsLoading ? (
          <p className="text-sm text-muted">Loading refunds…</p>
        ) : refunds.length === 0 ? (
          <p className="text-sm text-muted">No refunds yet.</p>
        ) : (
          <ul className="divide-y divide-base rounded-xl border border-base">
            {refunds.map((r) => <RefundRow key={r.id} refund={r} uid={uid} />)}
          </ul>
        )}
      </section>
    </div>
  )
}
