/**
 * apps/web/src/components/finances/TransfersTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-01 (Part 5 §4.12; SM-16; PR-26, PR-34). Shown only while cash
 *   control is on.
 * [PURPOSE]: Cash & banks, Transfers. Money moving between the school's own payment accounts: a wallet settled to the bank,
 *   cash deposited or withdrawn, cleared cheques moved. Finance starts it, High Rank approves it when it is above the
 *   approval amount, Finance records that the money left and then what arrived. The difference is the provider's charge.
 *   Which buttons show follows the server's own rules; the server decides every request either way.
 */
'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_DANGER, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import {
  TRANSFER_PAGE_SIZE, useAccountTransfers, useReceiveTransfer, useSendTransfer, useStartTransfer, useTransferAccounts,
  useTransferDecision, type AccountTransferRow, type TransferAccountOption, type TransferDecision,
} from '@/hooks/useAccountTransfers'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { notifyError } from '@/lib/feedback'
import { openFinancePdf } from '@/lib/openFinancePdf'
import { useAuthStore } from '@/store/authStore'
import { formatMWK } from '@shared/constants/malawi'
import type { AccountTransferStatus } from '@shared/schemas/finance'

const STATUS: Record<AccountTransferStatus, { word: string; tone: StatusTone }> = {
  DRAFT: { word: 'Draft', tone: 'neutral' },
  PENDING_APPROVAL: { word: 'Waiting for approval', tone: 'warning' },
  APPROVED: { word: 'Ready to send', tone: 'info' },
  IN_TRANSIT: { word: 'On its way', tone: 'info' },
  COMPLETED: { word: 'Completed', tone: 'success' },
  REJECTED: { word: 'Rejected', tone: 'neutral' },
  CANCELLED: { word: 'Withdrawn', tone: 'neutral' },
  REVERSED: { word: 'Reversed', tone: 'neutral' },
}
const FILTER_STATUSES: AccountTransferStatus[] = ['PENDING_APPROVAL', 'APPROVED', 'IN_TRANSIT', 'COMPLETED', 'REJECTED', 'CANCELLED', 'REVERSED']

const today = () => new Date().toLocaleDateString('en-CA')
const day = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const toCents = (value: string | number) => Math.round(Number(value) * 100)
/** The server takes amounts as text with two decimals, so no float travels. */
const asAmount = (value: string | number) => (toCents(value) / 100).toFixed(2)

/** What the source account's own rule expects the provider to take. */
export function expectedCharge(rule: TransferAccountOption['expectedFeeRule'], amount: number): number {
  if (!rule || !Number.isFinite(amount) || amount <= 0) return 0
  return Math.round((amount * (rule.percent ?? 0)) + (rule.flatAmount ?? 0) * 100) / 100
}

const accountName = (a: { displayName: string; accountNumberMasked: string | null }) =>
  a.accountNumberMasked ? `${a.displayName} (${a.accountNumberMasked})` : a.displayName

const LABEL = 'block text-sm font-medium mb-1.5'
const ROW_BUTTON = 'text-xs font-medium app-action min-h-11 disabled:opacity-40'

const Spinner = () => <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />

// ─── NEW TRANSFER ────────────────────────────────────────────────────────────

interface Prefill { fromAccountId: string; toAccountId: string; amount: string }

function NewTransferDialog({ accounts, prefill, onClose }: { accounts: TransferAccountOption[]; prefill: Prefill | null; onClose: () => void }) {
  const [fromId, setFromId] = useState(prefill?.fromAccountId ?? '')
  const [toId, setToId] = useState(prefill?.toAccountId ?? '')
  const [amount, setAmount] = useState(prefill?.amount ?? '')
  const [charge, setCharge] = useState<string | null>(null)
  const [arrives, setArrives] = useState<'' | 'now' | 'later'>('')
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const start = useStartTransfer()

  const from = accounts.find((a) => a.id === fromId)
  const destinations = accounts.filter((a) => a.id !== fromId && a.category !== 'CLEARING')
  const to = destinations.find((a) => a.id === toId)
  const number = Number(amount)
  const suggested = expectedCharge(from?.expectedFeeRule ?? null, number)
  const chargeValue = charge === null ? suggested : Number(charge)
  const inTransit = arrives === '' ? (from?.settlementDelayDays ?? 0) > 0 : arrives === 'later'
  const overBalance = from !== undefined && number > 0 && toCents(amount) > toCents(from.ledgerBalance)
  const ready = !!from && !!to && Number.isFinite(number) && number > 0
    && Number.isFinite(chargeValue) && chargeValue >= 0 && chargeValue < number

  function submit() {
    if (!ready || !from || !to) return
    start.mutate(
      {
        fromAccountId: from.id, toAccountId: to.id, amountSent: asAmount(number), expectedFeeAmount: asAmount(chargeValue), inTransit,
        ...(reference.trim() ? { sentReference: reference.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      },
      { onSuccess: onClose },
    )
  }

  return (
    <Modal
      title="New transfer" size="m" onClose={onClose} busy={start.isPending}
      onSubmit={(e) => { e.preventDefault(); submit() }} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={start.isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={!ready || start.isPending} className={MODAL_BTN_PRIMARY}>
            {start.isPending ? <><Spinner /> Starting…</> : 'Start transfer'}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">No money is booked yet. You record it when the money leaves. A larger amount waits for another person to approve it first.</p>
      <div>
        <label htmlFor="tr-from" className={LABEL}>From</label>
        <select id="tr-from" value={fromId} onChange={(e) => { setFromId(e.target.value); setCharge(null) }} className="input w-full">
          <option value="">Choose the account the money leaves</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{accountName(a)}</option>)}
        </select>
        {from && <p className="text-xs text-muted mt-1">The ledger shows {formatMWK(Number(from.ledgerBalance))} in this account.</p>}
      </div>
      <div>
        <label htmlFor="tr-to" className={LABEL}>To</label>
        <select id="tr-to" value={to?.id ?? ''} onChange={(e) => setToId(e.target.value)} className="input w-full">
          <option value="">Choose the account the money reaches</option>
          {destinations.map((a) => <option key={a.id} value={a.id}>{accountName(a)}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="tr-amount" className={LABEL}>Amount sent (MWK)</label>
        <input id="tr-amount" type="number" inputMode="decimal" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="input w-full" />
        {overBalance && <p className="text-xs text-status-warning mt-1">This is more than the ledger shows in the account. Check the amount.</p>}
      </div>
      <div>
        <label htmlFor="tr-charge" className={LABEL}>Expected charge (MWK)</label>
        <input id="tr-charge" type="number" inputMode="decimal" min={0} step="0.01" value={charge ?? String(suggested)} onChange={(e) => setCharge(e.target.value)} className="input w-full" />
        {number > 0 && chargeValue >= number && <p className="text-xs text-status-warning mt-1">The charge must be smaller than the amount sent.</p>}
      </div>
      <div>
        <label htmlFor="tr-arrives" className={LABEL}>When does it arrive?</label>
        <select id="tr-arrives" value={inTransit ? 'later' : 'now'} onChange={(e) => setArrives(e.target.value as 'now' | 'later')} className="input w-full">
          <option value="now">As soon as it is sent</option>
          <option value="later">Later, and I record it when it arrives</option>
        </select>
      </div>
      <div>
        <label htmlFor="tr-reference" className={LABEL}>Reference (optional for now)</label>
        <input id="tr-reference" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} className="input w-full" />
      </div>
      <div>
        <label htmlFor="tr-note" className={LABEL}>Note (optional)</label>
        <textarea id="tr-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} className="input w-full" />
      </div>
    </Modal>
  )
}

// ─── SEND AND RECEIVE ────────────────────────────────────────────────────────

const needsNoReference = (row: AccountTransferRow) => row.from.category === 'CASH' && row.to.category === 'CASH'

function SendDialog({ row, onClose }: { row: AccountTransferRow; onClose: () => void }) {
  const [sentDate, setSentDate] = useState(today)
  const [reference, setReference] = useState(row.sentReference ?? '')
  const [received, setReceived] = useState(() => String((toCents(row.amountSent) - toCents(row.expectedFeeAmount)) / 100))
  const [receivedReference, setReceivedReference] = useState('')
  const send = useSendTransfer()

  const direct = !row.inTransit
  const number = Number(received)
  const charge = (toCents(row.amountSent) - toCents(received || 0)) / 100
  const amountOk = !direct || (Number.isFinite(number) && number > 0 && charge >= 0)
  const referenceOk = direct
    ? needsNoReference(row) || reference.trim() !== '' || receivedReference.trim() !== ''
    : row.from.category === 'CASH' || reference.trim() !== ''
  const ready = sentDate !== '' && amountOk && referenceOk
  const title = direct ? `Record transfer ${row.transferNumber}` : `Record sending of ${row.transferNumber}`

  function submit() {
    if (!ready) return
    send.mutate(
      {
        id: row.id, sentDate,
        ...(reference.trim() ? { sentReference: reference.trim() } : {}),
        ...(direct ? { amountReceived: asAmount(number), ...(receivedReference.trim() ? { receivedReference: receivedReference.trim() } : {}) } : {}),
      },
      { onSuccess: onClose },
    )
  }

  return (
    <Modal
      title={title} size="m" onClose={onClose} busy={send.isPending}
      onSubmit={(e) => { e.preventDefault(); submit() }} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={send.isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={!ready || send.isPending} className={MODAL_BTN_PRIMARY}>
            {send.isPending ? <><Spinner /> Recording…</> : direct ? 'Record transfer' : 'Record sending'}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">{formatMWK(Number(row.amountSent))} from {row.from.displayName} to {row.to.displayName}.</p>
      <div>
        <label htmlFor="tr-sent-date" className={LABEL}>Date sent</label>
        <input id="tr-sent-date" type="date" max={today()} value={sentDate} onChange={(e) => setSentDate(e.target.value)} className="input w-full" />
      </div>
      <div>
        <label htmlFor="tr-sent-reference" className={LABEL}>Bank, mobile money or slip reference</label>
        <input id="tr-sent-reference" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} className="input w-full" />
      </div>
      {direct && (
        <>
          <div>
            <label htmlFor="tr-received" className={LABEL}>Amount that arrived (MWK)</label>
            <input id="tr-received" type="number" inputMode="decimal" min={0} step="0.01" value={received} onChange={(e) => setReceived(e.target.value)} className="input w-full" />
            <p className={`text-xs mt-1 ${charge < 0 ? 'text-status-warning' : 'text-muted'}`}>
              {charge < 0 ? 'More cannot arrive than was sent.' : `Charge: ${formatMWK(charge)}`}
            </p>
          </div>
          <div>
            <label htmlFor="tr-received-reference" className={LABEL}>Reference at the receiving account (optional)</label>
            <input id="tr-received-reference" value={receivedReference} onChange={(e) => setReceivedReference(e.target.value)} maxLength={100} className="input w-full" />
          </div>
        </>
      )}
    </Modal>
  )
}

function ReceiveDialog({ row, onClose }: { row: AccountTransferRow; onClose: () => void }) {
  const [receivedDate, setReceivedDate] = useState(today)
  const [received, setReceived] = useState(() => String((toCents(row.amountSent) - toCents(row.expectedFeeAmount)) / 100))
  const [reference, setReference] = useState('')
  const receive = useReceiveTransfer()

  const number = Number(received)
  const charge = (toCents(row.amountSent) - toCents(received || 0)) / 100
  const referenceOk = needsNoReference(row) || !!row.sentReference || reference.trim() !== ''
  const ready = receivedDate !== '' && Number.isFinite(number) && number > 0 && charge >= 0 && referenceOk

  function submit() {
    if (!ready) return
    receive.mutate(
      { id: row.id, receivedDate, amountReceived: asAmount(number), ...(reference.trim() ? { receivedReference: reference.trim() } : {}) },
      { onSuccess: onClose },
    )
  }

  return (
    <Modal
      title={`Record arrival of ${row.transferNumber}`} size="m" onClose={onClose} busy={receive.isPending}
      onSubmit={(e) => { e.preventDefault(); submit() }} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={receive.isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={!ready || receive.isPending} className={MODAL_BTN_PRIMARY}>
            {receive.isPending ? <><Spinner /> Recording…</> : 'Record arrival'}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">
        {formatMWK(Number(row.amountSent))} left {row.from.displayName}{row.sentDate ? ` on ${day(row.sentDate)}` : ''} for {row.to.displayName}.
      </p>
      <div>
        <label htmlFor="tr-arrival-date" className={LABEL}>Date it arrived</label>
        <input id="tr-arrival-date" type="date" min={row.sentDate ?? undefined} max={today()} value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} className="input w-full" />
      </div>
      <div>
        <label htmlFor="tr-arrival-amount" className={LABEL}>Amount that arrived (MWK)</label>
        <input id="tr-arrival-amount" type="number" inputMode="decimal" min={0} step="0.01" value={received} onChange={(e) => setReceived(e.target.value)} className="input w-full" />
        <p className={`text-xs mt-1 ${charge < 0 ? 'text-status-warning' : 'text-muted'}`}>
          {charge < 0 ? 'More cannot arrive than was sent.' : `Charge: ${formatMWK(charge)}`}
        </p>
      </div>
      <div>
        <label htmlFor="tr-arrival-reference" className={LABEL}>
          {row.sentReference ? 'Reference at the receiving account (optional)' : 'Deposit slip or receiving reference'}
        </label>
        <input id="tr-arrival-reference" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} className="input w-full" />
      </div>
    </Modal>
  )
}

// ─── REJECT, WITHDRAW, REVERSE ───────────────────────────────────────────────

type ReasonDecision = Exclude<TransferDecision, 'approve'>

const REASON_TEXT: Record<ReasonDecision, { title: string; action: string; busy: string; question: string }> = {
  reject: { title: 'Reject this transfer?', action: 'Reject transfer', busy: 'Rejecting…', question: 'Why is it rejected?' },
  cancel: { title: 'Withdraw this transfer?', action: 'Withdraw transfer', busy: 'Withdrawing…', question: 'Why is it withdrawn?' },
  reverse: { title: 'Reverse this transfer?', action: 'Reverse transfer', busy: 'Reversing…', question: 'Why is it reversed?' },
}

function ReasonDialog({ row, decision, onClose }: { row: AccountTransferRow; decision: ReasonDecision; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const decide = useTransferDecision(decision)
  const text = REASON_TEXT[decision]
  const ready = reason.trim().length >= 3

  return (
    <Modal
      title={text.title} size="s" onClose={onClose} busy={decide.isPending}
      onSubmit={(e) => { e.preventDefault(); if (ready) decide.mutate({ id: row.id, reason: reason.trim() }, { onSuccess: onClose }) }}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={decide.isPending} className={MODAL_BTN_SECONDARY}>Keep transfer</button>
          <button type="submit" disabled={!ready || decide.isPending} className={MODAL_BTN_DANGER}>
            {decide.isPending ? <><Spinner /> {text.busy}</> : text.action}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">
        {row.transferNumber}: {formatMWK(Number(row.amountSent))} from {row.from.displayName} to {row.to.displayName}.{' '}
        {decision === 'reverse'
          ? 'The ledger puts the money back where it came from. Do this only if the money did not move or has come back.'
          : 'No money has been booked. The transfer cannot be used again.'}
      </p>
      <div>
        <label htmlFor="tr-reason" className={LABEL}>{text.question}</label>
        <textarea id="tr-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className="input w-full" />
      </div>
    </Modal>
  )
}

// ─── ONE ROW ─────────────────────────────────────────────────────────────────

type Open =
  | { kind: 'send'; row: AccountTransferRow }
  | { kind: 'receive'; row: AccountTransferRow }
  | { kind: ReasonDecision; row: AccountTransferRow }

function TransferRow({ row, uid, canManage, canApprove, onOpen }: {
  row: AccountTransferRow; uid: string | undefined; canManage: boolean; canApprove: boolean; onOpen: (open: Open) => void
}) {
  const approve = useTransferDecision('approve')
  const mine = uid !== undefined && row.initiatedByUid === uid
  const status = STATUS[row.status]
  const hasAdvice = ['APPROVED', 'IN_TRANSIT', 'COMPLETED', 'REVERSED'].includes(row.status)
  const references = [row.sentReference, row.receivedReference].filter(Boolean).join(', ')

  async function advice() {
    try {
      await openFinancePdf(`/finances/transfers/${row.id}/advice`)
    } catch (err) {
      notifyError('Could not open the transfer advice', err)
    }
  }

  return (
    <li className="py-3 space-y-1" data-testid="transfer-row">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="font-semibold text-body">{row.transferNumber}</span>
        <span className="text-body">{row.from.displayName} to {row.to.displayName}</span>
        <span className="font-heading font-bold text-brand-navy tabular">{formatMWK(Number(row.amountSent))}</span>
        <span className="ml-auto"><StatusText tone={status.tone}>{status.word}</StatusText></span>
      </div>
      <p className="text-xs text-muted">
        {row.sentDate ? `Sent ${day(row.sentDate)}` : `Started ${day(row.initiatedAt)}${row.initiatedByName ? ` by ${row.initiatedByName}` : ''}`}
        {row.receivedDate ? ` · arrived ${day(row.receivedDate)}` : ''}
        {row.status === 'IN_TRANSIT' ? ` · ${formatMWK((toCents(row.amountSent) - toCents(row.expectedFeeAmount)) / 100)} expected to arrive` : ''}
        {row.amountReceived !== null ? ` · ${formatMWK(Number(row.amountReceived))} received, ${formatMWK(Number(row.feeAmount ?? 0))} charge` : ''}
        {row.feeAmount !== null && toCents(row.feeAmount) !== toCents(row.expectedFeeAmount)
          ? ` (${formatMWK(Number(row.expectedFeeAmount))} charge was expected)` : ''}
        {references ? ` · reference ${references}` : ''}
        {row.approvedByName ? ` · approved by ${row.approvedByName}` : ''}
        {row.closedReason ? ` · ${row.closedReason}` : ''}
        {row.reversalReason ? ` · reversed: ${row.reversalReason}` : ''}
      </p>
      {row.note && <p className="text-xs text-muted">{row.note}</p>}
      <div className="flex flex-wrap items-center gap-x-5">
        {row.status === 'PENDING_APPROVAL' && canApprove && !mine && (
          <>
            <button type="button" className={ROW_BUTTON} disabled={approve.isPending} onClick={() => approve.mutate({ id: row.id })}
              aria-label={`Approve transfer ${row.transferNumber}`}>{approve.isPending ? 'Approving…' : 'Approve transfer'}</button>
            <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'reject', row })} aria-label={`Reject transfer ${row.transferNumber}`}>Reject</button>
          </>
        )}
        {row.status === 'PENDING_APPROVAL' && mine && <span className="text-xs text-muted min-h-11 inline-flex items-center">Someone else approves this.</span>}
        {row.status === 'APPROVED' && canManage && (
          <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'send', row })} aria-label={`Record sending of ${row.transferNumber}`}>
            {row.inTransit ? 'Record sending' : 'Record transfer'}
          </button>
        )}
        {row.status === 'IN_TRANSIT' && canManage && (
          <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'receive', row })} aria-label={`Record arrival of ${row.transferNumber}`}>Record arrival</button>
        )}
        {(row.status === 'PENDING_APPROVAL' || row.status === 'APPROVED') && canManage && (
          <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'cancel', row })} aria-label={`Withdraw transfer ${row.transferNumber}`}>Withdraw</button>
        )}
        {(row.status === 'IN_TRANSIT' || row.status === 'COMPLETED') && canApprove && !mine && (
          <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'reverse', row })} aria-label={`Reverse transfer ${row.transferNumber}`}>Reverse</button>
        )}
        {hasAdvice && (
          <button type="button" className={ROW_BUTTON} onClick={() => void advice()} aria-label={`Transfer advice for ${row.transferNumber}`}>Advice (PDF)</button>
        )}
      </div>
    </li>
  )
}

// ─── THE TAB ─────────────────────────────────────────────────────────────────

export function TransfersTab() {
  const access = useFinanceAccess()
  const uid = useAuthStore((s) => s.user?.uid)
  const canManage = access.can('transfer.manage')
  const canApprove = access.can('transfer.approve')

  const [status, setStatus] = useState('')
  const [accountId, setAccountId] = useState('')
  const [page, setPage] = useState(1)
  const [creating, setCreating] = useState<{ prefill: Prefill | null } | null>(null)
  const [open, setOpen] = useState<Open | null>(null)

  const list = useAccountTransfers({ status, accountId, page })
  const accountsQuery = useTransferAccounts()
  const accounts = accountsQuery.data ?? []
  const rows = list.data?.rows ?? []
  const total = list.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / TRANSFER_PAGE_SIZE))
  const filtered = status !== '' || accountId !== ''

  // Wallets and clearing accounts still holding money that belongs in the account they settle into.
  const toSettle = accounts.flatMap((from) => {
    if (from.category !== 'MOBILE_MONEY' && from.category !== 'CLEARING') return []
    const to = accounts.find((a) => a.id === from.settlementAccountId)
    return to && toCents(from.ledgerBalance) > 0 ? [{ from, to, cheques: from.supportedMethods.includes('CHEQUE') }] : []
  })

  const choose = (set: (value: string) => void) => (value: string) => { set(value); setPage(1) }

  return (
    <div className="space-y-5">
      {canManage && toSettle.length > 0 && (
        <section aria-label="Money waiting to be settled" className="space-y-2">
          <h2 className="font-heading font-semibold text-sm text-body">Waiting to be settled</h2>
          <ul className="grid gap-2 md:grid-cols-2">
            {toSettle.map(({ from, to, cheques }) => (
              <li key={from.id} className="app-tint rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-body">
                  {from.displayName} holds <span className="font-semibold tabular">{formatMWK(Number(from.ledgerBalance))}</span>
                </span>
                <button
                  type="button" className={ROW_BUTTON}
                  onClick={() => setCreating({ prefill: { fromAccountId: from.id, toAccountId: to.id, amount: cheques ? '' : from.ledgerBalance } })}
                >
                  {cheques ? `Move cleared cheques to ${to.displayName}` : `Settle to ${to.displayName}`}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="tr-filter-status" className="block text-xs text-muted mb-1">Status</label>
          <select id="tr-filter-status" value={status} onChange={(e) => choose(setStatus)(e.target.value)} className="input min-h-11">
            <option value="">All</option>
            {FILTER_STATUSES.map((s) => <option key={s} value={s}>{STATUS[s].word}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="tr-filter-account" className="block text-xs text-muted mb-1">Account</label>
          <select id="tr-filter-account" value={accountId} onChange={(e) => choose(setAccountId)(e.target.value)} className="input min-h-11">
            <option value="">All accounts</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
          </select>
        </div>
        {canManage && (
          <button type="button" className={`${MODAL_BTN_PRIMARY} ml-auto`} disabled={accounts.length < 2} onClick={() => setCreating({ prefill: null })}>
            Start transfer
          </button>
        )}
      </div>

      {canManage && accountsQuery.isSuccess && accounts.length < 2 && (
        <p className="text-sm text-muted">A transfer needs two payment accounts that allow transfers. Add them under Settings, Finance, Payment accounts.</p>
      )}

      {list.isError ? (
        <p role="alert" className="text-sm text-status-danger">
          Could not load the transfers.{' '}
          <button type="button" className="app-action min-h-11" onClick={() => void list.refetch()}>Try again</button>
        </p>
      ) : list.isLoading ? (
        <p role="status" className="text-sm text-muted">Loading transfers…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">
          {filtered ? 'No transfers match these choices. ' : 'No transfers yet. Start one when money moves between two of the school’s accounts.'}
          {filtered && (
            <button type="button" className="app-action min-h-11" onClick={() => { setStatus(''); setAccountId(''); setPage(1) }}>Show all transfers</button>
          )}
        </p>
      ) : (
        <>
          <ul className="divide-y divide-[var(--border)]">
            {rows.map((row) => <TransferRow key={row.id} row={row} uid={uid} canManage={canManage} canApprove={canApprove} onOpen={setOpen} />)}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <span>{total} {total === 1 ? 'transfer' : 'transfers'}</span>
            {pages > 1 && (
              <span className="inline-flex items-center gap-4">
                <button type="button" className={ROW_BUTTON} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <span>Page {page} of {pages}</span>
                <button type="button" className={ROW_BUTTON} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
              </span>
            )}
          </div>
        </>
      )}

      {creating && <NewTransferDialog accounts={accounts} prefill={creating.prefill} onClose={() => setCreating(null)} />}
      {open?.kind === 'send' && <SendDialog row={open.row} onClose={() => setOpen(null)} />}
      {open?.kind === 'receive' && <ReceiveDialog row={open.row} onClose={() => setOpen(null)} />}
      {(open?.kind === 'reject' || open?.kind === 'cancel' || open?.kind === 'reverse') && (
        <ReasonDialog row={open.row} decision={open.kind} onClose={() => setOpen(null)} />
      )}
    </div>
  )
}
