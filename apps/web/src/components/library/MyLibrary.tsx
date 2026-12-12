'use client'

/**
 * apps/web/src/components/library/MyLibrary.tsx
 *
 * What a person who has NO library-desk permissions (every student, teacher, finance,
 * HR … — anyone who is not library staff or a headteacher) sees on the Library page:
 *
 *   <MyBorrowingsPanel>        the books THEY have borrowed — now and in the past — with
 *                              due dates, what came back damaged or lost, and any late
 *                              fee building up or already charged.
 *   <FineWaiverRequestPanel>   the fines THEY owe (late, damaged and lost) so a waiver is
 *                              requested by picking a fine, not by typing a fine id.
 *
 * Both read GET /library/my/* — scoped on the server to the signed-in person — and are
 * styled like the rest of the Library page (flat lists / tables on the module panel).
 */

import { useState, type FormEvent } from 'react'
import { formatMWK, PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import type { ApiLibraryFineKind, ApiMyBorrowing, ApiMyFine } from '@shared/types/api'
import { fineOutstanding } from '@shared/schemas/finance'
import { useCreateFineWaiver, useMyBorrowings, useMyFines, useMyFinesOverview, useRequestFineCancel, useWithdrawFineWaiver } from '@/hooks/useLibrary'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'

const DAY_MS = 86_400_000
const DUE_SOON_DAYS = 3

export const FINE_KIND_LABEL: Record<ApiLibraryFineKind, string> = {
  LATE: 'Late return',
  DAMAGED: 'Damaged book',
  LOST: 'Lost book',
  OTHER: 'Other',
}

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

// ─── My borrowings ──────────────────────────────────────────────────────────

type DisplayStatus = 'OVERDUE' | 'DUE_SOON' | 'ON_LOAN' | 'RETURNED' | 'RETURNED_DAMAGED' | 'LOST'

function displayStatus(b: ApiMyBorrowing): DisplayStatus {
  if (b.status === 'LOST') return 'LOST'
  if (b.status === 'RETURNED') return b.condition === 'DAMAGED' ? 'RETURNED_DAMAGED' : 'RETURNED'
  if (b.status === 'OVERDUE') return 'OVERDUE'
  const left = new Date(b.dueDate).getTime() - Date.now()
  return left <= DUE_SOON_DAYS * DAY_MS ? 'DUE_SOON' : 'ON_LOAN'
}

const STATUS_LABEL: Record<DisplayStatus, string> = {
  OVERDUE: 'Overdue',
  DUE_SOON: 'Due soon',
  ON_LOAN: 'On loan',
  RETURNED: 'Returned',
  RETURNED_DAMAGED: 'Returned damaged',
  LOST: 'Lost',
}

const STATUS_TONE: Record<DisplayStatus, string> = {
  OVERDUE: 'text-status-danger',
  DUE_SOON: 'text-status-warning',
  ON_LOAN: 'text-status-success',
  RETURNED: 'text-muted',
  RETURNED_DAMAGED: 'text-status-warning',
  LOST: 'text-status-danger',
}

/** The due / returned line under a loan. */
function whenLabel(b: ApiMyBorrowing): string {
  if (b.returnedAt) return `${b.status === 'LOST' ? 'Recorded lost' : 'Returned'} ${fmtDate(b.returnedAt)}`
  if (b.status === 'OVERDUE') return `Due ${fmtDate(b.dueDate)} · ${b.daysOverdue} day${b.daysOverdue === 1 ? '' : 's'} overdue`
  const days = Math.ceil((new Date(b.dueDate).getTime() - Date.now()) / DAY_MS)
  return `Due ${fmtDate(b.dueDate)}${days >= 0 ? ` · ${days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`}` : ''}`
}

/** The charges cell: a late fee still building up, or what was charged when it came back. */
function Charges({ b }: { b: ApiMyBorrowing }) {
  if (b.accruedLateFee > 0) {
    return (
      <span className="text-status-danger">
        {formatMWK(b.accruedLateFee)} so far <span className="text-muted">· charged when you return it</span>
      </span>
    )
  }
  if (b.chargedTotal > 0) {
    return (
      <span className="text-body">
        {formatMWK(b.chargedTotal)} charged
        {b.chargedPending > 0 && b.chargedPending < b.chargedTotal ? <span className="text-muted"> · {formatMWK(b.chargedPending)} to pay</span> : null}
        {b.chargedPending === 0 ? <span className="text-muted"> · settled</span> : null}
      </span>
    )
  }
  return <span className="text-muted">-</span>
}

type LoanFilter = 'current' | 'past' | 'all'

export function MyBorrowingsPanel() {
  const { data, isLoading, isError, refetch } = useMyBorrowings()
  const [filter, setFilter] = useState<LoanFilter>('current')

  const loans = data?.loans ?? []
  const isOpen = (b: ApiMyBorrowing) => b.returnedAt === null && b.status !== 'LOST'
  const shown = loans.filter((b) => (filter === 'all' ? true : filter === 'current' ? isOpen(b) : !isOpen(b)))
  const accruing = loans.reduce((sum, b) => sum + b.accruedLateFee, 0)

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="font-heading font-semibold text-sm text-body">My borrowings</h3>
          <p className="text-xs text-muted">
            Books you have borrowed from the library
            {data ? ` · a late book costs ${formatMWK(data.finePerDay)} for each full day it is overdue, added when you return it` : ''}
          </p>
        </div>
        <div className="flex items-center gap-1.5 bg-page rounded-xl p-1">
          {([['current', 'On loan'], ['past', 'Past'], ['all', 'All']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${filter === id ? 'bg-brand-deep text-white' : 'text-muted hover:text-body'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {accruing > 0 && (
        <p role="note" className="text-xs rounded-lg px-3 py-2 bg-brand-coral/10 border border-brand-coral/25 text-tone-coral">
          {formatMWK(accruing)} in late fees is building up on books you still have. Return them to stop it growing.
        </p>
      )}

      {isLoading ? (
        <div className="space-y-2" role="status" aria-label="My borrowings: loading">
          {[1, 2, 3].map((i) => <div key={i} className="skeleton h-12 w-full rounded-lg" aria-hidden />)}
        </div>
      ) : isError ? (
        <div role="alert" className="text-sm text-muted">
          Your borrowings could not be loaded.{' '}
          <button type="button" onClick={() => void refetch()} className="font-semibold text-tone-teal underline min-h-11">Retry</button>
        </div>
      ) : shown.length === 0 ? (
        <p className="text-center py-10 text-muted text-sm">
          {loans.length === 0 ? 'You have not borrowed any books yet.' : filter === 'current' ? 'You have no books out right now.' : 'No past borrowings.'}
        </p>
      ) : (
        <>
          {/* Mobile list */}
          <ul className="divide-y divide-base md:hidden">
            {shown.map((b) => {
              const st = displayStatus(b)
              return (
                <li key={b.id} className="py-3 space-y-0.5">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-heading font-semibold text-sm text-body">{b.bookTitle}</p>
                    <span className={`text-xs font-semibold shrink-0 ${STATUS_TONE[st]}`}>{STATUS_LABEL[st]}</span>
                  </div>
                  <p className="text-xs text-muted">{b.author} · borrowed {fmtDate(b.issuedAt)}</p>
                  <p className={`text-xs ${st === 'OVERDUE' ? 'text-tone-coral' : 'text-muted'}`}>{whenLabel(b)}</p>
                  <p className="text-xs"><Charges b={b} /></p>
                </li>
              )
            })}
          </ul>

          {/* Desktop table */}
          <table className="w-full text-sm border-collapse hidden md:table">
            <thead>
              <tr className="bg-page border-b border-base">
                {['Book', 'Borrowed', 'Due / Returned', 'Status', 'Late fee & charges'].map((h) => (
                  <th key={h} scope="col" className="px-4 py-3 text-left text-xs font-heading font-semibold text-muted">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-base">
              {shown.map((b) => {
                const st = displayStatus(b)
                return (
                  <tr key={b.id} className="hover:bg-page">
                    <td className="px-4 py-3">
                      <p className="text-body font-medium">{b.bookTitle}</p>
                      <p className="text-xs text-muted">{b.author}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted">{fmtDate(b.issuedAt)}</td>
                    <td className={`px-4 py-3 text-xs ${st === 'OVERDUE' ? 'text-tone-coral' : 'text-muted'}`}>{whenLabel(b)}</td>
                    <td className="px-4 py-3"><span className={`text-xs font-semibold ${STATUS_TONE[st]}`}>{STATUS_LABEL[st]}</span></td>
                    <td className="px-4 py-3 text-xs"><Charges b={b} /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </>
      )}
    </div>
  )
}

// ─── My fines → request a waiver ────────────────────────────────────────────

const FINE_STATUS_LABEL: Record<ApiMyFine['status'], string> = {
  PENDING: 'To pay', PARTIALLY_PAID: 'Part paid', PAID: 'Paid', WAIVED: 'Waived', CANCELLED: 'Cancelled',
}
const FINE_STATUS_TONE: Record<ApiMyFine['status'], string> = {
  PENDING: 'text-status-warning',
  PARTIALLY_PAID: 'text-status-warning',
  PAID: 'text-status-success',
  WAIVED: 'text-muted',
  CANCELLED: 'text-muted',
}

function WaiverState({ fine }: { fine: ApiMyFine }) {
  const w = fine.waiver
  if (!w) return null
  const what = w.requestKind === 'CANCEL' ? 'Cancellation' : 'Waiver'
  if (w.status === 'PENDING') return <span className="text-xs font-semibold text-status-warning">{what} requested: waiting for review</span>
  if (w.status === 'APPROVED') return <span className="text-xs font-semibold text-status-success">{what} approved</span>
  if (w.status === 'WITHDRAWN') return <span className="text-xs text-muted">{what} request withdrawn</span>
  return (
    <span className="text-xs text-tone-coral">
      <span className="font-semibold">{what} declined</span>{w.reviewNotes ? ` - ${w.reviewNotes}` : ''}
    </span>
  )
}

export function FineWaiverRequestPanel() {
  const { data: fines = [], isLoading, isError, refetch } = useMyFines()
  const createWaiver = useCreateFineWaiver()
  const withdraw = useWithdrawFineWaiver()
  // [P1-10] Under finance.v2.permissions the library no longer decides waivers.
  const { permissionsV2 } = useFinanceAccess()
  const [openFineId, setOpenFineId] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [message, setMessage] = useState<string | null>(null)

  // A fine can be sent for review while it is unpaid and has no request waiting.
  const canRequest = (f: ApiMyFine) => fineOutstanding(f) > 0 && f.waiver?.status !== 'PENDING'

  function submit(fine: ApiMyFine) {
    const text = reason.trim()
    if (!text) return
    setMessage(null)
    createWaiver.mutate({ fineId: fine.id, reason: text }, {
      onSuccess: () => {
        setOpenFineId(null)
        setReason('')
        setMessage(permissionsV2
          ? 'Waiver request sent for approval.'
          : 'Waiver request sent. Library staff will review it.')
      },
    })
  }

  const owed = fines.reduce((sum, f) => sum + fineOutstanding(f), 0)

  return (
    <div className="space-y-3 pb-4 border-b border-base">
      <div>
        <h3 className="font-heading font-semibold text-sm text-body">Request a fine waiver</h3>
        <p className="text-xs text-muted">
          These are the library fines charged to you, including damaged and lost books.
          Choose the one you would like reviewed and tell us why.
          {owed > 0 ? ` You currently owe ${formatMWK(owed)}.` : ''}
        </p>
      </div>

      {message && <p role="status" className="text-sm text-tone-teal">{message}</p>}

      {isLoading ? (
        <div className="space-y-2" role="status" aria-label="My fines: loading">
          {[1, 2].map((i) => <div key={i} className="skeleton h-14 w-full rounded-lg" aria-hidden />)}
        </div>
      ) : isError ? (
        <div role="alert" className="text-sm text-muted">
          Your fines could not be loaded.{' '}
          <button type="button" onClick={() => void refetch()} className="font-semibold text-tone-teal underline min-h-11">Retry</button>
        </div>
      ) : fines.length === 0 ? (
        <p className="text-sm text-muted py-4">You have no library fines.</p>
      ) : (
        <ul className="divide-y divide-base">
          {fines.map((f) => {
            const open = openFineId === f.id
            return (
              <li key={f.id} className="py-3 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-body">
                      {f.bookTitle}
                      <span className="ml-2 text-xs font-semibold text-muted">{FINE_KIND_LABEL[f.kind]}</span>
                    </p>
                    <p className="text-xs text-muted">
                      {f.fineNumber ? `${f.fineNumber} · ` : ''}{f.reason} · {fmtDate(f.createdAt)}
                    </p>
                    <WaiverState fine={f} />
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-sm font-semibold text-body">{formatMWK(f.amount)}</p>
                    <p className={`text-xs font-semibold ${FINE_STATUS_TONE[f.status]}`}>{FINE_STATUS_LABEL[f.status]}</p>
                    {f.status === 'PARTIALLY_PAID' && <p className="text-xs text-muted">{formatMWK(fineOutstanding(f))} left</p>}
                    {f.waiver?.status === 'PENDING' && f.waiver.requestedByMe && (
                      <button
                        type="button"
                        onClick={() => withdraw.mutate(f.waiver!.id)}
                        disabled={withdraw.isPending}
                        className="mt-1 text-xs font-semibold text-muted underline min-h-11 disabled:opacity-60"
                      >
                        Withdraw request
                      </button>
                    )}
                    {canRequest(f) && !open && (
                      <button
                        type="button"
                        onClick={() => { setOpenFineId(f.id); setReason(''); setMessage(null); createWaiver.reset() }}
                        className="mt-1 text-xs font-semibold text-tone-teal underline min-h-11"
                      >
                        {f.waiver?.status === 'REJECTED' ? 'Ask again' : 'Request waiver'}
                      </button>
                    )}
                  </div>
                </div>

                {open && (
                  <div className="space-y-2">
                    <label htmlFor={`waiver-reason-${f.id}`} className="block text-xs font-heading font-semibold text-muted">
                      Why should this fine be waived?
                    </label>
                    <textarea
                      id={`waiver-reason-${f.id}`}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      rows={2}
                      placeholder="Explain the circumstance (for example financial hardship, verified flood damage, medical leave)…"
                      className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
                    />
                    {createWaiver.error && (
                      <p role="alert" className="text-sm text-tone-coral">
                        {createWaiver.error instanceof Error ? createWaiver.error.message : 'Something went wrong.'}
                      </p>
                    )}
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => submit(f)}
                        disabled={createWaiver.isPending || !reason.trim()}
                        className="min-h-11 px-5 rounded-xl text-sm font-heading font-semibold bg-brand-deep text-white hover:brightness-110 transition-colors disabled:opacity-60"
                      >
                        {createWaiver.isPending ? 'Submitting…' : 'Submit Waiver Request'}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setOpenFineId(null); setReason('') }}
                        className="min-h-11 px-4 rounded-xl text-sm text-muted hover:text-body"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

// ─── Staff: ask for a fine to be waived ─────────────────────────────────────

/**
 * [P1-09] A fine is waived only through a request that another person approves. Used by the library's fines ledger and
 * by Finance's library fines tab.
 */
export function RequestWaiverDialog({ fine, onClose }: {
  fine: { id: string; borrower: string; bookTitle: string; amount: number }
  onClose: () => void
}) {
  const createWaiver = useCreateFineWaiver()
  const [reason, setReason] = useState('')
  const trimmed = reason.trim()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!trimmed) return
    createWaiver.mutate({ fineId: fine.id, reason: trimmed }, { onSuccess: onClose })
  }

  return (
    <Modal
      title="Request a waiver" size="s" onClose={onClose} busy={createWaiver.isPending} onSubmit={submit} bodyClassName="space-y-3"
      description={`${fine.borrower} · ${fine.bookTitle} · ${formatMWK(fine.amount)}`}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={createWaiver.isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={createWaiver.isPending || !trimmed} className={MODAL_BTN_PRIMARY}>
            {createWaiver.isPending ? 'Sending…' : 'Send request'}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">The fine stays owed until another person approves the request.</p>
      <div>
        <label htmlFor={`request-waiver-${fine.id}`} className="block text-xs font-medium text-body mb-1">
          Why should this fine be waived? <span className="text-tone-coral" aria-hidden>*</span>
        </label>
        <textarea
          id={`request-waiver-${fine.id}`} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} aria-required
          className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
        />
      </div>
      {createWaiver.error && (
        <p role="alert" className="text-sm text-tone-coral">
          {createWaiver.error instanceof Error ? createWaiver.error.message : 'Something went wrong.'}
        </p>
      )}
    </Modal>
  )
}

/**
 * [P6-03] The Library asks for a fine raised in error to be cancelled. Only for a fine nobody has paid anything against;
 * High Rank decides it with the waiver requests.
 */
export function RequestCancelDialog({ fine, onClose }: {
  fine: { id: string; borrower: string; bookTitle: string; amount: number }
  onClose: () => void
}) {
  const requestCancel = useRequestFineCancel()
  const [reason, setReason] = useState('')
  const trimmed = reason.trim()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (trimmed.length < 3) return
    requestCancel.mutate({ fineId: fine.id, reason: trimmed }, { onSuccess: onClose })
  }

  return (
    <Modal
      title="Ask to cancel this fine" size="s" onClose={onClose} busy={requestCancel.isPending} onSubmit={submit} bodyClassName="space-y-3"
      description={`${fine.borrower} · ${fine.bookTitle} · ${formatMWK(fine.amount)}`}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={requestCancel.isPending} className={MODAL_BTN_SECONDARY}>Close</button>
          <button type="submit" disabled={requestCancel.isPending || trimmed.length < 3} className={MODAL_BTN_PRIMARY}>
            {requestCancel.isPending ? 'Sending…' : 'Send request'}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">
        Use this when the fine should never have been raised (the wrong student or book, for example). The fine stays owed
        until a High Rank user approves. A fine with a payment against it cannot be cancelled: reverse the payment first.
      </p>
      <div>
        <label htmlFor={`request-cancel-${fine.id}`} className="block text-xs font-medium text-body mb-1">
          Why was this fine raised in error? <span className="text-tone-coral" aria-hidden>*</span>
        </label>
        <textarea
          id={`request-cancel-${fine.id}`} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} aria-required
          className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
        />
      </div>
      {requestCancel.error && (
        <p role="alert" className="text-sm text-tone-coral">
          {requestCancel.error instanceof Error ? requestCancel.error.message : 'Something went wrong.'}
        </p>
      )}
    </Modal>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// HOW TO PAY AND MY RECEIPTS [P6-04]: the money side of "My library fines", for students and staff alike.
// Fines are paid at the Finance office; the library desk does not take money. Only masked numbers are shown.
// ─────────────────────────────────────────────────────────────────────────────

export function HowToPayPanel() {
  const { data, isLoading, isError } = useMyFinesOverview()
  if (isLoading || isError || !data) return null

  const receipts = data.fines.flatMap((f) => f.payments.map((p) => ({ ...p, fineNumber: f.fineNumber, bookTitle: f.bookTitle })))
  const pay = data.howToPay
  if (!pay && receipts.length === 0) return null

  return (
    <div className="space-y-4 pb-4 border-b border-base">
      {pay && (
        <section aria-label="How to pay" className="space-y-2">
          <div>
            <h3 className="font-heading font-semibold text-sm text-body">How to pay</h3>
            <p className="text-xs text-muted">
              You owe {formatMWK(data.owed)}. Pay at the Finance office; the library desk cannot take fine payments.
              {pay.allowPartial ? ' You may pay part of a fine now and the rest later.' : ' Each fine is paid in full.'}
            </p>
          </div>
          {pay.instructions && <p className="text-sm text-body whitespace-pre-line">{pay.instructions}</p>}
          {pay.accounts.length === 0 ? (
            <p className="text-sm text-muted">Ask the Finance office which account to use.</p>
          ) : (
            <ul className="divide-y divide-base border border-base rounded-xl">
              {pay.accounts.map((a) => (
                <li key={a.id} className="px-3 py-2.5 text-sm">
                  <span className="block font-medium text-body">{a.displayName}</span>
                  <span className="block text-xs text-muted">
                    {[a.providerName, a.accountNumberMasked].filter(Boolean).join(' · ')}
                    {a.supportedMethods.length > 0 && ` · ${a.supportedMethods.map((m) => PAYMENT_METHOD_LABELS[m as keyof typeof PAYMENT_METHOD_LABELS] ?? m).join(', ')}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted">Keep your mobile money or bank reference. Finance asks for it and gives you a receipt.</p>
        </section>
      )}

      {receipts.length > 0 && (
        <section aria-label="My fine receipts" className="space-y-2">
          <h3 className="font-heading font-semibold text-sm text-body">My receipts</h3>
          <ul className="divide-y divide-base">
            {receipts.map((r) => (
              <li key={r.id} className="py-2 flex items-start justify-between gap-3 text-sm">
                <span className="min-w-0">
                  <span className="block font-medium text-body">{r.paymentNumber}</span>
                  <span className="block text-xs text-muted">
                    {r.fineNumber ? `${r.fineNumber} · ` : ''}{r.bookTitle} · {fmtDate(r.paidAt)} · {r.accountName}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block font-semibold text-body">{formatMWK(r.amount)}</span>
                  {r.status === 'REVERSED' && <span className="block text-xs text-tone-coral">Reversed</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
