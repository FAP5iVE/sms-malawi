/**
 * apps/web/src/components/finances/CashbookTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-04 (Part 4 §11.5; Part 5 §4.12; PR-30; A2-MC-02).
 *   Shown only while cash control is on.
 * [PURPOSE]: Cash & banks, Cashbook. Two things: the cashbook of one payment account (every posted line of a period with
 *   the balance after it, and a CSV download), and cash counts. Finance counts a cash box with a witness; a count that
 *   agrees with the books is kept as it is, one that differs waits for High Rank, who was neither the counter nor the
 *   witness, to approve the difference or reject the count.
 */
'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_DANGER, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import {
  CASHBOOK_PAGE_SIZE, CASH_COUNT_PAGE_SIZE, useCashbook, useCashbookAccounts, useCashbookExport, useCashCountOptions,
  useCashCounts, useDecideCashCount, useRecordCashCount, type CashbookLine, type CashCountRow,
} from '@/hooks/useCashbook'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { csvFilename, downloadCsv, type CsvColumn } from '@/lib/csv'
import { useAuthStore } from '@/store/authStore'
import { formatMWK } from '@shared/constants/malawi'
import type { CashCountStatus } from '@shared/schemas/finance'
import { schoolDayOf } from '@shared/utils/assignment'

const COUNT_STATUS: Record<CashCountStatus, { word: string; tone: StatusTone }> = {
  BALANCED: { word: 'Agrees with the books', tone: 'success' },
  IN_REVIEW: { word: 'Waiting for approval', tone: 'warning' },
  APPROVED: { word: 'Difference approved', tone: 'success' },
  REJECTED: { word: 'Rejected', tone: 'danger' },
  CANCELLED: { word: 'Withdrawn', tone: 'neutral' },
}

const LABEL = 'block text-sm font-medium mb-1.5'
const ROW_BUTTON = 'text-xs font-medium app-action min-h-11 disabled:opacity-40'
const Spinner = () => <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />

const day = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const toCents = (value: string | number) => Math.round(Number(value) * 100)
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** "MWK 250 short" or "MWK 250 over". Below zero is cash missing. */
function varianceWords(variance: string | number): string {
  const cents = toCents(variance)
  return `${formatMWK(Math.abs(cents) / 100)} ${cents < 0 ? 'short' : 'over'}`
}

function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  if (pages <= 1) return null
  return (
    <span className="inline-flex items-center gap-4">
      <button type="button" className={ROW_BUTTON} disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button type="button" className={ROW_BUTTON} disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </span>
  )
}

// ─── CASHBOOK ────────────────────────────────────────────────────────────────

const CSV_COLUMNS: Array<CsvColumn<CashbookLine>> = [
  { label: 'Date', value: (r) => r.date },
  { label: 'Entry', value: (r) => r.entryNumber },
  { label: 'Transaction', value: (r) => r.transactionNumber },
  { label: 'Reference', value: (r) => r.reference },
  { label: 'Description', value: (r) => r.description },
  { label: 'Money in', value: (r) => (toCents(r.moneyIn) ? r.moneyIn : '') },
  { label: 'Money out', value: (r) => (toCents(r.moneyOut) ? r.moneyOut : '') },
  { label: 'Balance', value: (r) => r.balance },
]

function lineNote(line: CashbookLine): string {
  if (line.reversal) return 'Reverses an earlier entry'
  if (line.reversed) return 'Reversed later'
  return ''
}

function CashbookSection() {
  const today = schoolDayOf(new Date())
  const [chosen, setChosen] = useState('')
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  const [to, setTo] = useState(today)
  const [page, setPage] = useState(1)
  const [emptyFile, setEmptyFile] = useState(false)
  const accountsQuery = useCashbookAccounts()
  const accounts = accountsQuery.data ?? []
  const accountId = chosen || accounts[0]?.id || ''
  const book = useCashbook(accountId, from, to, page)
  const download = useCashbookExport()

  const data = book.data
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / CASHBOOK_PAGE_SIZE))
  const backwards = from !== '' && to !== '' && from > to
  const restart = () => { setPage(1); setEmptyFile(false) }

  function exportFile() {
    setEmptyFile(false)
    download.mutate({ accountId, from, to }, {
      onSuccess: (period) => {
        const saved = downloadCsv(csvFilename(`cashbook ${period.account.displayName} ${period.from} to ${period.to}`), period.rows, CSV_COLUMNS)
        setEmptyFile(!saved)
      },
    })
  }

  if (accountsQuery.isError) {
    return (
      <p role="alert" className="text-sm text-status-danger">
        Could not load the payment accounts. <button type="button" className="app-action min-h-11" onClick={() => void accountsQuery.refetch()}>Try again</button>
      </p>
    )
  }
  if (accountsQuery.isLoading) return <p role="status" className="text-sm text-muted">Loading payment accounts…</p>
  if (accounts.length === 0) {
    return <p className="text-sm text-muted">A cashbook appears here for each payment account in use. Add one under Settings, Finance, Payment accounts.</p>
  }

  return (
    <section aria-label="Cashbook" className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="cb-account" className="block text-xs text-muted mb-1">Account</label>
          <select id="cb-account" value={accountId} onChange={(e) => { setChosen(e.target.value); restart() }} className="input min-h-11">
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.displayName}{a.status === 'ARCHIVED' ? ' (archived)' : ''}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="cb-from" className="block text-xs text-muted mb-1">From</label>
          <input id="cb-from" type="date" value={from} max={to || today} onChange={(e) => { setFrom(e.target.value); restart() }} className="input min-h-11" />
        </div>
        <div>
          <label htmlFor="cb-to" className="block text-xs text-muted mb-1">To</label>
          <input id="cb-to" type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); restart() }} className="input min-h-11" />
        </div>
        <button type="button" className={`${MODAL_BTN_SECONDARY} ml-auto`} disabled={!data || data.total === 0 || download.isPending} onClick={exportFile}>
          {download.isPending ? <><Spinner /> Preparing…</> : 'Download (CSV)'}
        </button>
      </div>
      {emptyFile && <p role="status" className="text-xs text-muted">There are no lines in this period to download.</p>}

      {backwards || !from || !to ? (
        <p role="alert" className="text-sm text-status-warning">{backwards ? 'The first day must not be after the last day.' : 'Choose both days of the period.'}</p>
      ) : book.isError ? (
        <p role="alert" className="text-sm text-status-danger">
          Could not load the cashbook. <button type="button" className="app-action min-h-11" onClick={() => void book.refetch()}>Try again</button>
        </p>
      ) : !data ? (
        <p role="status" className="text-sm text-muted">Loading the cashbook…</p>
      ) : (
        <>
          <dl className="app-tint rounded-xl p-4 grid gap-x-6 gap-y-2 grid-cols-2 md:grid-cols-4 text-sm">
            {([['Balance at the start', data.openingBalance], ['Money in', data.moneyIn], ['Money out', data.moneyOut], ['Balance at the end', data.closingBalance]] as const).map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="font-heading font-semibold tabular text-body">{formatMWK(Number(value))}</dd>
              </div>
            ))}
          </dl>
          {data.total === 0 ? (
            <p className="text-sm text-muted">Nothing was posted to this account between {day(from)} and {day(to)}.</p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm min-w-[40rem]">
                  <caption className="sr-only">Cashbook lines, oldest first, with the balance after each line</caption>
                  <thead>
                    <tr className="text-xs text-muted">
                      <th scope="col" className="text-left font-medium py-2 pr-3">Date</th>
                      <th scope="col" className="text-left font-medium py-2 pr-3">Details</th>
                      <th scope="col" className="text-right font-medium py-2 pr-3">Money in</th>
                      <th scope="col" className="text-right font-medium py-2 pr-3">Money out</th>
                      <th scope="col" className="text-right font-medium py-2">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {data.rows.map((line) => (
                      <tr key={line.id} data-testid="cashbook-line">
                        <td className="py-2 pr-3 text-muted tabular whitespace-nowrap align-top">{day(line.date)}</td>
                        <td className="py-2 pr-3 text-body align-top">
                          {line.description || line.reference}
                          <span className="block text-xs text-muted">
                            {[line.entryNumber, line.transactionNumber, line.reference !== line.description ? line.reference : '', lineNote(line)].filter(Boolean).join(' · ')}
                          </span>
                        </td>
                        <td className="py-2 pr-3 text-right tabular align-top">{toCents(line.moneyIn) ? formatMWK(Number(line.moneyIn)) : ''}</td>
                        <td className="py-2 pr-3 text-right tabular align-top">{toCents(line.moneyOut) ? formatMWK(Number(line.moneyOut)) : ''}</td>
                        <td className="py-2 text-right tabular font-semibold text-body align-top">{formatMWK(Number(line.balance))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <span>{plural(data.total, 'line', 'lines')}</span>
                <Pager page={page} pages={pages} onPage={setPage} />
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}

// ─── COUNT THE CASH ──────────────────────────────────────────────────────────

const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/

function RecordDialog({ onClose }: { onClose: () => void }) {
  const options = useCashCountOptions()
  const record = useRecordCashCount()
  const [chosen, setChosen] = useState('')
  const [counted, setCounted] = useState('')
  const [witness, setWitness] = useState('')
  const [reason, setReason] = useState('')

  const accounts = options.data?.accounts ?? []
  const accountId = chosen || (accounts.length === 1 ? accounts[0]!.id : '')
  const account = accounts.find((a) => a.id === accountId)
  const typed = counted.trim()
  const valid = AMOUNT.test(typed)
  const difference = account && valid ? toCents(typed) - toCents(account.bookBalance) : null
  const differs = difference !== null && difference !== 0
  const ready = !!account && valid && witness !== '' && (!differs || reason.trim().length >= 3)

  function submit() {
    if (!ready || !account) return
    record.mutate(
      { financialAccountId: account.id, countedAmount: typed, witnessUid: witness, ...(differs ? { varianceReason: reason.trim() } : {}) },
      { onSuccess: onClose },
    )
  }

  return (
    <Modal
      title="Count the cash" size="m" onClose={onClose} busy={record.isPending}
      onSubmit={(e) => { e.preventDefault(); submit() }} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={record.isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={!ready || record.isPending} className={MODAL_BTN_PRIMARY}>
            {record.isPending ? <><Spinner /> Recording…</> : differs ? 'Send for approval' : 'Record count'}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">Count with someone watching, then type what is in the box now. A recorded count cannot be edited.</p>
      {options.isError ? (
        <p role="alert" className="text-sm text-status-danger">
          Could not load the cash boxes. <button type="button" className="app-action min-h-11" onClick={() => void options.refetch()}>Try again</button>
        </p>
      ) : options.isLoading ? (
        <p role="status" className="text-sm text-muted">Loading the cash boxes…</p>
      ) : accounts.length === 0 ? (
        <p className="text-sm text-muted">There is no cash box to count. Add a cash account under Settings, Finance, Payment accounts.</p>
      ) : (
        <>
          <div>
            <label htmlFor="cc-account" className={LABEL}>Cash box</label>
            <select id="cc-account" value={accountId} onChange={(e) => setChosen(e.target.value)} className="input w-full">
              <option value="">Choose the cash box</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
            </select>
            {account && <p className="text-xs text-muted mt-1.5">The books say it holds {formatMWK(Number(account.bookBalance))}.</p>}
          </div>
          <div>
            <label htmlFor="cc-counted" className={LABEL}>Cash counted (MWK)</label>
            <input id="cc-counted" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} className="input w-full" />
            {typed && !valid && <p role="alert" className="text-xs text-status-warning mt-1.5">Type the amount as a number with at most 2 decimal places.</p>}
          </div>
          <div>
            <label htmlFor="cc-witness" className={LABEL}>Who watched the count?</label>
            <select id="cc-witness" value={witness} onChange={(e) => setWitness(e.target.value)} className="input w-full">
              <option value="">Choose a member of staff</option>
              {(options.data?.witnesses ?? []).map((w) => <option key={w.uid} value={w.uid}>{w.name}</option>)}
            </select>
          </div>
          {difference === 0 && <p role="status" className="text-sm text-status-success">The count agrees with the books.</p>}
          {differs && (
            <div>
              <p role="status" className="text-sm text-status-warning mb-2">
                The box is {varianceWords(difference / 100)}. Count again. If it is the same, say why: High Rank decides whether the difference is posted.
              </p>
              <label htmlFor="cc-reason" className={LABEL}>Why do they differ?</label>
              <textarea id="cc-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className="input w-full" />
            </div>
          )}
        </>
      )}
    </Modal>
  )
}

// ─── DECIDE ──────────────────────────────────────────────────────────────────

function ApproveDialog({ row, onClose }: { row: CashCountRow; onClose: () => void }) {
  const approve = useDecideCashCount('approve')
  const [notes, setNotes] = useState('')
  const short = toCents(row.variance) < 0
  return (
    <Modal
      title="Approve this difference?" size="s" onClose={onClose} busy={approve.isPending}
      onSubmit={(e) => {
        e.preventDefault()
        approve.mutate({ id: row.id, body: notes.trim() ? { notes: notes.trim() } : {} }, { onSuccess: onClose })
      }}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={approve.isPending} className={MODAL_BTN_SECONDARY}>Not yet</button>
          <button type="submit" disabled={approve.isPending} className={MODAL_BTN_PRIMARY}>
            {approve.isPending ? <><Spinner /> Approving…</> : 'Approve difference'}
          </button>
        </>
      }
    >
      <p className="text-sm text-body">
        {row.accountName} was {varianceWords(row.variance)} on {day(row.countDate)}: {formatMWK(Number(row.countedAmount))} counted,{' '}
        {formatMWK(Number(row.ledgerBalance))} in the books.
      </p>
      {row.varianceReason && <p className="text-sm text-body">Reason given: {row.varianceReason}</p>}
      <p className="text-sm text-muted">
        The ledger will {short ? 'take the missing amount out of' : 'add the extra amount to'} this cash box, against Reconciliation Differences, so the books hold what was counted.
      </p>
      <div>
        <label htmlFor="cc-notes" className={LABEL}>Note (optional)</label>
        <textarea id="cc-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} rows={2} className="input w-full" />
      </div>
    </Modal>
  )
}

function ReasonDialog({ row, decision, onClose }: { row: CashCountRow; decision: 'reject' | 'cancel'; onClose: () => void }) {
  const change = useDecideCashCount(decision)
  const [reason, setReason] = useState('')
  const ready = reason.trim().length >= 3
  const words = decision === 'reject'
    ? { title: 'Reject this count?', about: 'Nothing is posted. Finance can count the box again.', question: 'What is wrong with it?', action: 'Reject count', busy: 'Rejecting…', keep: 'Keep waiting' }
    : { title: 'Withdraw this count?', about: 'Nothing is posted. You can count the box again.', question: 'Why is it withdrawn?', action: 'Withdraw count', busy: 'Withdrawing…', keep: 'Keep it sent' }
  return (
    <Modal
      title={words.title} size="s" onClose={onClose} busy={change.isPending}
      onSubmit={(e) => { e.preventDefault(); if (ready) change.mutate({ id: row.id, body: { reason: reason.trim() } }, { onSuccess: onClose }) }}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={change.isPending} className={MODAL_BTN_SECONDARY}>{words.keep}</button>
          <button type="submit" disabled={!ready || change.isPending} className={decision === 'reject' ? MODAL_BTN_DANGER : MODAL_BTN_PRIMARY}>
            {change.isPending ? <><Spinner /> {words.busy}</> : words.action}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">{words.about}</p>
      <div>
        <label htmlFor="cc-decision-reason" className={LABEL}>{words.question}</label>
        <textarea id="cc-decision-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className="input w-full" />
      </div>
    </Modal>
  )
}

// ─── CASH COUNTS ─────────────────────────────────────────────────────────────

type OpenDialog =
  | { kind: 'record' }
  | { kind: 'approve' | 'reject' | 'cancel'; row: CashCountRow }

function CountRow({ row, uid, canRecord, canApprove, onOpen }: {
  row: CashCountRow; uid: string | undefined; canRecord: boolean; canApprove: boolean; onOpen: (dialog: OpenDialog) => void
}) {
  const status = COUNT_STATUS[row.status]
  const waiting = row.status === 'IN_REVIEW'
  const counter = uid !== undefined && uid === row.countedByUid
  const witness = uid !== undefined && uid === row.witnessUid
  return (
    <li className="py-3 space-y-1" data-testid="cash-count-row">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="font-semibold text-body">{row.countNumber}</span>
        <span className="text-body">{row.accountName}</span>
        <span className="text-muted tabular">{day(row.countDate)}</span>
        <span className="ml-auto"><StatusText tone={status.tone}>{status.word}</StatusText></span>
      </div>
      <p className="text-xs text-muted">
        Counted {formatMWK(Number(row.countedAmount))}, books {formatMWK(Number(row.ledgerBalance))}
        {toCents(row.variance) !== 0 ? `, ${varianceWords(row.variance)}` : ''}
        {row.countedByName ? ` · counted by ${row.countedByName}` : ''}{row.witnessName ? ` · watched by ${row.witnessName}` : ''}
      </p>
      {row.varianceReason && <p className="text-xs text-muted">Reason: {row.varianceReason}</p>}
      {row.status === 'APPROVED' && row.approvedAt && (
        <p className="text-xs text-muted">Approved {day(row.approvedAt)}{row.approvedByName ? ` by ${row.approvedByName}` : ''}{row.approvalNote ? `: ${row.approvalNote}` : ''}</p>
      )}
      {(row.status === 'REJECTED' || row.status === 'CANCELLED') && row.closedAt && (
        <p className="text-xs text-muted">{status.word} {day(row.closedAt)}{row.closedByName ? ` by ${row.closedByName}` : ''}{row.closedReason ? `: ${row.closedReason}` : ''}</p>
      )}
      {waiting && canApprove && (counter || witness) && (
        <p className="text-xs text-muted">You {counter ? 'counted this cash' : 'watched this count'}, so someone else approves the difference.</p>
      )}
      {waiting && (
        <div className="flex flex-wrap items-center gap-x-5">
          {canApprove && !counter && !witness && (
            <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'approve', row })} aria-label={`Approve the difference on ${row.countNumber}`}>Approve difference</button>
          )}
          {canApprove && !counter && (
            <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'reject', row })} aria-label={`Reject ${row.countNumber}`}>Reject</button>
          )}
          {canRecord && counter && (
            <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'cancel', row })} aria-label={`Withdraw ${row.countNumber}`}>Withdraw</button>
          )}
        </div>
      )}
    </li>
  )
}

function CashCountsSection({ canRecord, canApprove }: { canRecord: boolean; canApprove: boolean }) {
  const uid = useAuthStore((s) => s.user?.uid)
  const [page, setPage] = useState(1)
  const [dialog, setDialog] = useState<OpenDialog | null>(null)
  const list = useCashCounts(page)
  const rows = list.data?.rows ?? []
  const total = list.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / CASH_COUNT_PAGE_SIZE))
  const close = () => setDialog(null)

  return (
    <section aria-label="Cash counts" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-heading font-semibold text-sm text-body">Cash counts</h3>
        {canRecord && <button type="button" className={MODAL_BTN_PRIMARY} onClick={() => setDialog({ kind: 'record' })}>Count the cash</button>}
      </div>
      {list.isError ? (
        <p role="alert" className="text-sm text-status-danger">
          Could not load the cash counts. <button type="button" className="app-action min-h-11" onClick={() => void list.refetch()}>Try again</button>
        </p>
      ) : list.isLoading ? (
        <p role="status" className="text-sm text-muted">Loading cash counts…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">No cash has been counted yet.</p>
      ) : (
        <>
          <ul className="divide-y divide-[var(--border)]">
            {rows.map((row) => <CountRow key={row.id} row={row} uid={uid} canRecord={canRecord} canApprove={canApprove} onOpen={setDialog} />)}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <span>{plural(total, 'count', 'counts')}</span>
            <Pager page={page} pages={pages} onPage={setPage} />
          </div>
        </>
      )}
      {dialog?.kind === 'record' && <RecordDialog onClose={close} />}
      {dialog?.kind === 'approve' && <ApproveDialog row={dialog.row} onClose={close} />}
      {(dialog?.kind === 'reject' || dialog?.kind === 'cancel') && <ReasonDialog row={dialog.row} decision={dialog.kind} onClose={close} />}
    </section>
  )
}

// ─── THE TAB ─────────────────────────────────────────────────────────────────

export function CashbookTab() {
  const access = useFinanceAccess()
  return (
    <div className="space-y-8">
      {access.can('cashbook.view') && <CashbookSection />}
      {access.can('cashCount.view') && <CashCountsSection canRecord={access.can('cashCount.record')} canApprove={access.can('cashCount.approve')} />}
    </div>
  )
}
