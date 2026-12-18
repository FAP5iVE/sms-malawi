/**
 * apps/web/src/components/finances/PaymentVerification.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-05 (A1-EV-D, A2-MC-04). Shown only while cash control is on.
 * [PURPOSE]: Two pieces. `PaymentVerificationControls` sits on a payment in a student's payment history: what is known about
 *   it (verified on a statement, not yet verified, disputed and why) and, for Finance, marking it disputed or clearing the
 *   dispute with a reason. `PaymentVerificationReport` is the report on the Reconciliation tab: recorded money split into
 *   verified, not yet verified and disputed, per payment account, and the list of open disputes.
 */
'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_DANGER, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { useChangeDispute, usePaymentVerificationReport, type DisputeAction } from '@/hooks/usePaymentVerification'
import { formatMWK } from '@shared/constants/malawi'
import { schoolDayOf } from '@shared/utils/assignment'

const LABEL = 'block text-sm font-medium mb-1.5'
const ROW_BUTTON = 'text-xs font-medium app-action min-h-11 disabled:opacity-40'
const Spinner = () => <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
const day = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const toCents = (value: string | number) => Math.round(Number(value) * 100)
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

export interface VerifiablePayment {
  id: string
  paymentNumber?: string | null
  amount: string | number
  method: string
  status?: 'RECORDED' | 'REVERSED'
  verificationStatus?: 'UNVERIFIED' | 'MATCHED' | 'DISPUTED'
  disputeReason?: string | null
}

/** The words for what is known about a payment. Cash is checked by counting the box, so it is never "not yet verified". */
export function verificationWords(payment: Pick<VerifiablePayment, 'method' | 'verificationStatus'>): { word: string; tone: StatusTone } | null {
  switch (payment.verificationStatus) {
    case 'MATCHED': return { word: 'Verified on a statement', tone: 'success' }
    case 'DISPUTED': return { word: 'Disputed', tone: 'danger' }
    case 'UNVERIFIED': return payment.method === 'CASH' ? { word: 'Cash, checked by counting', tone: 'neutral' } : { word: 'Not yet verified', tone: 'warning' }
    default: return null
  }
}

function DisputeDialog({ payment, action, onClose }: { payment: VerifiablePayment; action: DisputeAction; onClose: () => void }) {
  const change = useChangeDispute(action)
  const [reason, setReason] = useState('')
  const ready = reason.trim().length >= 3
  const dispute = action === 'dispute'
  const label = payment.paymentNumber ?? 'this payment'
  return (
    <Modal
      title={dispute ? 'Dispute this payment?' : 'Clear this dispute?'} size="s" onClose={onClose} busy={change.isPending}
      onSubmit={(e) => { e.preventDefault(); if (ready) change.mutate({ paymentId: payment.id, reason: reason.trim() }, { onSuccess: onClose }) }}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={change.isPending} className={MODAL_BTN_SECONDARY}>{dispute ? 'Keep as it is' : 'Keep disputed'}</button>
          <button type="submit" disabled={!ready || change.isPending} className={dispute ? MODAL_BTN_DANGER : MODAL_BTN_PRIMARY}>
            {change.isPending ? <><Spinner /> {dispute ? 'Marking…' : 'Clearing…'}</> : dispute ? 'Mark as disputed' : 'Clear dispute'}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">
        {dispute
          ? `${label} (${formatMWK(Number(payment.amount))}) stays recorded and keeps paying the invoice. It is shown as disputed in the payment history and the verification report until the dispute is cleared. The family is not told.`
          : `${label} goes back to verified if statement lines cover all of it, and to not yet verified if they do not.`}
      </p>
      {!dispute && payment.disputeReason && <p className="text-sm text-body">Disputed because: {payment.disputeReason}</p>}
      <div>
        <label htmlFor="pv-reason" className={LABEL}>{dispute ? 'What does not agree with the bank or provider?' : 'Why is the dispute cleared?'}</label>
        <textarea id="pv-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className="input w-full" />
      </div>
    </Modal>
  )
}

export function PaymentVerificationControls({ payment }: { payment: VerifiablePayment }) {
  const access = useFinanceAccess()
  const [dialog, setDialog] = useState<DisputeAction | null>(null)
  if (!access.cashControlOn || !access.can('paymentVerification.view') || payment.status === 'REVERSED') return null
  const words = verificationWords(payment)
  if (!words) return null
  const canChange = access.can('paymentVerification.dispute')
  const disputed = payment.verificationStatus === 'DISPUTED'
  const number = payment.paymentNumber ?? 'payment'
  return (
    <div className="text-left sm:text-right mb-1" data-testid={`payment-verification-${payment.id}`}>
      <StatusText tone={words.tone}>{words.word}</StatusText>
      {disputed && payment.disputeReason && <p className="text-xs text-muted mt-0.5">{payment.disputeReason}</p>}
      {canChange && (
        <button
          type="button" className={`${ROW_BUTTON} block sm:ml-auto`} onClick={() => setDialog(disputed ? 'clear-dispute' : 'dispute')}
          aria-label={disputed ? `Clear the dispute on ${number}` : `Dispute ${number}`}
        >
          {disputed ? 'Clear dispute' : 'Dispute'}
        </button>
      )}
      {dialog && <DisputeDialog payment={payment} action={dialog} onClose={() => setDialog(null)} />}
    </div>
  )
}

// ─── REPORT ──────────────────────────────────────────────────────────────────

export function PaymentVerificationReport() {
  const today = schoolDayOf(new Date())
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  const [to, setTo] = useState(today)
  const [clearing, setClearing] = useState<{ id: string; paymentNumber: string | null; amount: string; method: string; disputeReason: string | null } | null>(null)
  const access = useFinanceAccess()
  const report = usePaymentVerificationReport(from, to)
  const data = report.data
  const backwards = from !== '' && to !== '' && from > to
  const canChange = access.can('paymentVerification.dispute')

  const tiles = data ? ([
    ['Recorded', data.totals.recorded, data.totals.recordedCount, 'text-body'],
    ['Verified on a statement', data.totals.verified, data.totals.verifiedCount, 'text-status-success'],
    ['Not yet verified', data.totals.notVerified, data.totals.notVerifiedCount, 'text-status-warning'],
    ['Cash, checked by counting', data.totals.cash, data.totals.cashCount, 'text-body'],
    ['Disputed', data.totals.disputed, data.totals.disputedCount, 'text-status-danger'],
  ] as const) : []

  return (
    <section aria-label="Payment verification" className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <h3 className="font-heading font-semibold text-sm text-body mr-auto">Payment verification</h3>
        <div>
          <label htmlFor="pv-from" className="block text-xs text-muted mb-1">Paid from</label>
          <input id="pv-from" type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} className="input min-h-11" />
        </div>
        <div>
          <label htmlFor="pv-to" className="block text-xs text-muted mb-1">Paid to</label>
          <input id="pv-to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="input min-h-11" />
        </div>
      </div>
      <p className="text-xs text-muted">
        A payment is recorded when the school keys it in. It is verified when statement lines account for all of it. Cash is checked by counting the box, so it has its own column instead of counting as not yet verified.
      </p>

      {backwards || !from || !to ? (
        <p role="alert" className="text-sm text-status-warning">{backwards ? 'The first day must not be after the last day.' : 'Choose both days of the period.'}</p>
      ) : report.isError ? (
        <p role="alert" className="text-sm text-status-danger">
          Could not load the report. <button type="button" className="app-action min-h-11" onClick={() => void report.refetch()}>Try again</button>
        </p>
      ) : !data ? (
        <p role="status" className="text-sm text-muted">Loading the report…</p>
      ) : (
        <>
          <dl className="app-tint rounded-xl p-4 grid gap-x-6 gap-y-3 grid-cols-2 md:grid-cols-5 text-sm">
            {tiles.map(([label, value, count, tone]) => (
              <div key={label}>
                <dt className="text-xs text-muted">{label}</dt>
                <dd className={`font-heading font-semibold tabular ${tone}`}>{formatMWK(Number(value))}</dd>
                <dd className="text-xs text-muted">{plural(count, 'payment', 'payments')}</dd>
              </div>
            ))}
          </dl>

          {data.accounts.length === 0 ? (
            <p className="text-sm text-muted">No student payments were recorded between {day(from)} and {day(to)}.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[40rem]">
                <caption className="sr-only">Recorded, verified, not yet verified, cash and disputed payments per payment account</caption>
                <thead>
                  <tr className="text-xs text-muted">
                    <th scope="col" className="text-left font-medium py-2 pr-3">Account</th>
                    <th scope="col" className="text-right font-medium py-2 pr-3">Recorded</th>
                    <th scope="col" className="text-right font-medium py-2 pr-3">Verified</th>
                    <th scope="col" className="text-right font-medium py-2 pr-3">Not yet verified</th>
                    <th scope="col" className="text-right font-medium py-2 pr-3">Cash counted</th>
                    <th scope="col" className="text-right font-medium py-2">Disputed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {data.accounts.map((a) => (
                    <tr key={a.financialAccountId ?? 'none'} data-testid="verification-account">
                      <td className="py-2 pr-3 text-body">
                        {a.accountName}
                      </td>
                      <td className="py-2 pr-3 text-right tabular">{formatMWK(Number(a.recorded))}</td>
                      <td className="py-2 pr-3 text-right tabular">{formatMWK(Number(a.verified))}</td>
                      <td className="py-2 pr-3 text-right tabular">{formatMWK(Number(a.notVerified))}</td>
                      <td className="py-2 pr-3 text-right tabular">{formatMWK(Number(a.cash))}</td>
                      <td className="py-2 text-right tabular">{formatMWK(Number(a.disputed))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data.disputedTotal > 0 && (
            <div className="space-y-2" role="region" aria-label="Open disputes">
              <h4 className="font-heading font-semibold text-sm text-body">Open disputes ({data.disputedTotal})</h4>
              <ul className="divide-y divide-[var(--border)]">
                {data.disputed.map((p) => (
                  <li key={p.id} className="py-3 space-y-1" data-testid="open-dispute">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                      <span className="font-semibold text-body">{p.paymentNumber ?? 'Payment'}</span>
                      {p.studentName && <span className="text-body">{p.studentName}</span>}
                      <span className="text-muted tabular">{day(p.paidAt)}</span>
                      <span className="ml-auto font-semibold tabular">{formatMWK(Number(p.amount))}</span>
                    </div>
                    <p className="text-xs text-muted">
                      {p.accountName ?? 'No account recorded'}{p.reference ? ` · reference ${p.reference}` : ''}{p.payerName ? ` · paid by ${p.payerName}` : ''}
                    </p>
                    <p className="text-xs text-muted">
                      Disputed{p.disputedAt ? ` ${day(p.disputedAt)}` : ''}{p.disputedByName ? ` by ${p.disputedByName}` : ''}: {p.disputeReason}
                    </p>
                    {canChange && (
                      <button
                        type="button" className={ROW_BUTTON}
                        onClick={() => setClearing({ id: p.id, paymentNumber: p.paymentNumber, amount: p.amount, method: '', disputeReason: p.disputeReason })}
                        aria-label={`Clear the dispute on ${p.paymentNumber ?? 'payment'}`}
                      >
                        Clear dispute
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {data.disputedTotal > data.disputed.length && (
                <p className="text-xs text-muted">Showing the latest {data.disputed.length} of {data.disputedTotal} open disputes.</p>
              )}
            </div>
          )}
        </>
      )}
      {clearing && <DisputeDialog payment={clearing} action="clear-dispute" onClose={() => setClearing(null)} />}
    </section>
  )
}
