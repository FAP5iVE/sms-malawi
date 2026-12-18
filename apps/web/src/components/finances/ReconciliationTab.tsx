/**
 * apps/web/src/components/finances/ReconciliationTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-02 (Part 5 §4.12; SM-20; PR-27, PR-30; A1-§10F, A2-MC-01).
 *   Shown only while cash control is on.
 * [PURPOSE]: Cash & banks, Reconciliation. Choose a bank or mobile money account, import its statement (CSV or XLSX, with
 *   the column choice remembered), then work through the lines: automatic matches are already done, the rest are matched by
 *   hand against what the books recorded, divided, excluded with a reason, or booked as a bank charge or an unidentified
 *   receipt. The summary box shows whether the statement and the books explain each other.
 *   [P7-03] Sign-off (SM-17): when every line is dealt with, Finance sends the statement for approval (a difference that
 *   remains needs a reason and is written off at approval). Someone else in High Rank approves, which locks the statement:
 *   matching is switched off here and the server refuses changes. High Rank can reopen a locked one with a reason. The
 *   report is a PDF.
 */
'use client'

import { useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_DANGER, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import {
  IMPORT_PAGE_SIZE, MOVEMENT_PAGE_SIZE, SIGN_OFF_PAGE_SIZE, STATEMENT_PAGE_SIZE, useAdjustLine, useDecideReconciliation, useExcludeLine,
  useImportStatement, useLineSuggestions, useMatchLine, usePreviewStatement, useReconciliations, useReconciliationSummary,
  useRematchStatement, useRemoveStatement, useRestoreLine, useSendReconciliation, useSplitLine, useStatementAccounts,
  useStatementImport, useStatementImports, useStatementLines, useStatementSignOff, useUndoAdjustment, useUnmatchLine,
  useUnmatchedMovements, type MovementRow, type ReconciliationSignOffRow, type StatementImportResult,
  type StatementImportRow, type StatementLineRow, type StatementPreview, type SuggestionRow,
} from '@/hooks/useReconciliation'
import { PaymentVerificationReport } from '@/components/finances/PaymentVerification' // [P7-05]
import { useFinanceAccess } from '@/hooks/usePermissions'
import { notifyError } from '@/lib/feedback'
import { openFinancePdf } from '@/lib/openFinancePdf'
import { useAuthStore } from '@/store/authStore'
import { formatMWK } from '@shared/constants/malawi'
import type {
  ReconciliationAdjustmentKind, ReconciliationStatus, StatementColumnMapping, StatementDateOrder, StatementLineStatus,
} from '@shared/schemas/finance'

const LINE_STATUS: Record<StatementLineStatus, { word: string; tone: StatusTone }> = {
  UNMATCHED: { word: 'Not matched', tone: 'warning' },
  SUGGESTED: { word: 'Possible match', tone: 'info' },
  MATCHED: { word: 'Matched', tone: 'success' },
  EXCLUDED: { word: 'Excluded', tone: 'neutral' },
  ADJUSTED: { word: 'Booked', tone: 'success' },
}
const FILTER_STATUSES: StatementLineStatus[] = ['UNMATCHED', 'SUGGESTED', 'MATCHED', 'ADJUSTED', 'EXCLUDED']

const REASON_WORDS: Record<SuggestionRow['reason'], string> = {
  REFERENCE: 'Same reference',
  REFERENCE_IN_DESCRIPTION: 'Reference in the description',
  AMOUNT_AND_DATE: 'Same amount, close date',
  AMOUNT: 'Same amount',
}

const ADJUSTMENT_WORDS: Record<ReconciliationAdjustmentKind, { action: string; title: string; busy: string; about: string }> = {
  BANK_CHARGE: {
    action: 'Book bank charge', title: 'Book this as a bank charge?', busy: 'Booking…',
    about: 'The ledger records an expense on the day of the line and takes the same amount out of this account.',
  },
  UNIDENTIFIED_RECEIPT: {
    action: 'Hold in suspense', title: 'Hold this receipt in suspense?', busy: 'Booking…',
    about: 'The ledger records the money in this account and holds it in suspense. When the receipt is recorded, undo this booking and match the line to it.',
  },
}

const SIGN_OFF_STATUS: Record<ReconciliationStatus, { word: string; tone: StatusTone }> = {
  DRAFT: { word: 'Draft', tone: 'neutral' },
  IN_REVIEW: { word: 'Waiting for approval', tone: 'warning' },
  APPROVED: { word: 'Approved', tone: 'success' },
  LOCKED: { word: 'Approved and locked', tone: 'success' },
  REJECTED: { word: 'Rejected', tone: 'danger' },
  CANCELLED: { word: 'Withdrawn', tone: 'neutral' },
  REOPENED: { word: 'Reopened', tone: 'info' },
}

const LABEL = 'block text-sm font-medium mb-1.5'
const ROW_BUTTON = 'text-xs font-medium app-action min-h-11 disabled:opacity-40'
const Spinner = () => <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />

const day = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const toCents = (value: string | number) => Math.round(Number(value) * 100)
const asAmount = (value: string | number) => (toCents(value) / 100).toFixed(2)
const BALANCE = /^-?\d{1,10}(\.\d{1,2})?$/
const lineAmount = (line: StatementLineRow) => (toCents(line.credit) > 0 ? line.credit : line.debit)
const lineIn = (line: StatementLineRow) => toCents(line.credit) > 0
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

// ─── IMPORT ──────────────────────────────────────────────────────────────────

const DATE_ORDERS: Array<{ value: StatementDateOrder; label: string }> = [
  { value: 'DMY', label: 'Day, month, year (31/12/2026)' },
  { value: 'MDY', label: 'Month, day, year (12/31/2026)' },
  { value: 'YMD', label: 'Year, month, day (2026-12-31)' },
]

/** The saved column choice, when this file still has every one of those headings. */
export function usableMapping(saved: StatementColumnMapping | null, headers: string[]): StatementColumnMapping | null {
  if (!saved) return null
  const known = new Set(headers.map((h) => h.trim().replace(/\s+/g, ' ').toLowerCase()))
  const names = [saved.date, saved.description, saved.reference, saved.moneyIn, saved.moneyOut, saved.amount, saved.balance]
  return names.every((name) => !name || known.has(name.trim().replace(/\s+/g, ' ').toLowerCase())) ? saved : null
}

function ColumnSelect({ id, label, headers, value, onChange, optional = false }: {
  id: string; label: string; headers: string[]; value: string; onChange: (value: string) => void; optional?: boolean
}) {
  return (
    <div>
      <label htmlFor={id} className={LABEL}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="input w-full">
        <option value="">{optional ? 'None' : 'Choose a column'}</option>
        {headers.map((h) => <option key={h} value={h}>{h}</option>)}
      </select>
    </div>
  )
}

function ImportDialog({ accounts, accountId, onClose, onImported }: {
  accounts: Array<{ id: string; displayName: string }>; accountId: string; onClose: () => void; onImported: (result: StatementImportResult) => void
}) {
  const [account, setAccount] = useState(accountId)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<StatementPreview | null>(null)
  const [layout, setLayout] = useState<'split' | 'single'>('split')
  const [map, setMap] = useState({ date: '', description: '', reference: '', moneyIn: '', moneyOut: '', amount: '', balance: '' })
  const [dateOrder, setDateOrder] = useState<StatementDateOrder>('DMY')
  const [periodStart, setPeriodStart] = useState('')
  const [periodEnd, setPeriodEnd] = useState('')
  const [opening, setOpening] = useState('')
  const [closing, setClosing] = useState('')
  const read = usePreviewStatement()
  const importing = useImportStatement()
  const today = new Date().toLocaleDateString('en-CA')

  function chooseFile(next: File | null) {
    setFile(next)
    setPreview(null)
  }

  function readFile() {
    if (!file || !account) return
    read.mutate({ file, financialAccountId: account }, {
      onSuccess: (result) => {
        setPreview(result)
        const saved = usableMapping(result.savedMapping, result.headers)
        if (saved) {
          setMap({
            date: saved.date, description: saved.description, reference: saved.reference ?? '', moneyIn: saved.moneyIn ?? '',
            moneyOut: saved.moneyOut ?? '', amount: saved.amount ?? '', balance: saved.balance ?? '',
          })
          setLayout(saved.amount ? 'single' : 'split')
          setDateOrder(saved.dateOrder)
        }
      },
    })
  }

  const mapping: StatementColumnMapping | null = useMemo(() => {
    if (!map.date || !map.description) return null
    const amounts = layout === 'single' ? (map.amount ? { amount: map.amount } : null) : (map.moneyIn && map.moneyOut ? { moneyIn: map.moneyIn, moneyOut: map.moneyOut } : null)
    if (!amounts) return null
    return {
      date: map.date, description: map.description, dateOrder, ...amounts,
      ...(map.reference ? { reference: map.reference } : {}), ...(map.balance ? { balance: map.balance } : {}),
    }
  }, [map, layout, dateOrder])

  const ready = !!file && !!preview && !!mapping && !!periodStart && !!periodEnd && periodStart <= periodEnd
    && periodEnd <= today && BALANCE.test(opening.trim()) && BALANCE.test(closing.trim())
  const set = (field: keyof typeof map) => (value: string) => setMap((m) => ({ ...m, [field]: value }))

  function submit() {
    if (!ready || !file || !mapping) return
    importing.mutate(
      { file, financialAccountId: account, periodStart, periodEnd, openingBalance: opening.trim(), closingBalance: closing.trim(), mapping },
      { onSuccess: (result) => onImported(result) },
    )
  }

  return (
    <Modal
      title="Import a statement" size="l" onClose={onClose} busy={importing.isPending || read.isPending}
      onSubmit={(e) => { e.preventDefault(); submit() }} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={importing.isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={!ready || importing.isPending} className={MODAL_BTN_PRIMARY}>
            {importing.isPending ? <><Spinner /> Importing…</> : 'Import statement'}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">
        Use the statement the bank or mobile money provider issued, as CSV or XLSX. The lines must add up from the opening balance to the closing balance.
        The same file cannot be imported twice.
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <label htmlFor="rc-account" className={LABEL}>Account</label>
          <select id="rc-account" value={account} onChange={(e) => { setAccount(e.target.value); setPreview(null) }} className="input w-full">
            <option value="">Choose the account</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="rc-file" className={LABEL}>Statement file</label>
          <input id="rc-file" type="file" accept=".csv,.xlsx" onChange={(e) => chooseFile(e.target.files?.[0] ?? null)} className="input w-full" />
        </div>
      </div>
      {!preview && (
        <button type="button" className={MODAL_BTN_SECONDARY} disabled={!file || !account || read.isPending} onClick={readFile}>
          {read.isPending ? <><Spinner /> Reading…</> : 'Read the file'}
        </button>
      )}

      {preview && (
        <>
          <p className="text-sm text-muted">
            {preview.savedMapping && usableMapping(preview.savedMapping, preview.headers)
              ? 'The columns are the ones you chose last time for this account. Check them against the sample below.'
              : 'Say which column holds what. The choice is remembered for this account.'}
          </p>
          <div className="overflow-x-auto" aria-label="First rows of the file">
            <table className="text-xs w-full">
              <thead><tr>{preview.headers.map((h) => <th key={h} scope="col" className="text-left font-medium text-muted pr-4 pb-1">{h}</th>)}</tr></thead>
              <tbody>
                {preview.sampleRows.map((row, i) => (
                  <tr key={i}>{row.map((cell, c) => <td key={c} className="pr-4 py-0.5 text-body whitespace-nowrap">{cell}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <ColumnSelect id="rc-date" label="Date column" headers={preview.headers} value={map.date} onChange={set('date')} />
            <div>
              <label htmlFor="rc-order" className={LABEL}>How dates are written</label>
              <select id="rc-order" value={dateOrder} onChange={(e) => setDateOrder(e.target.value as StatementDateOrder)} className="input w-full">
                {DATE_ORDERS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <ColumnSelect id="rc-description" label="Description column" headers={preview.headers} value={map.description} onChange={set('description')} />
            <ColumnSelect id="rc-reference" label="Reference column" headers={preview.headers} value={map.reference} onChange={set('reference')} optional />
            <div>
              <label htmlFor="rc-layout" className={LABEL}>Amounts</label>
              <select id="rc-layout" value={layout} onChange={(e) => setLayout(e.target.value as 'split' | 'single')} className="input w-full">
                <option value="split">Separate money in and money out columns</option>
                <option value="single">One amount column, money out is negative</option>
              </select>
            </div>
            <ColumnSelect id="rc-balance" label="Balance column" headers={preview.headers} value={map.balance} onChange={set('balance')} optional />
            {layout === 'split' ? (
              <>
                <ColumnSelect id="rc-in" label="Money in column" headers={preview.headers} value={map.moneyIn} onChange={set('moneyIn')} />
                <ColumnSelect id="rc-out" label="Money out column" headers={preview.headers} value={map.moneyOut} onChange={set('moneyOut')} />
              </>
            ) : (
              <ColumnSelect id="rc-amount" label="Amount column" headers={preview.headers} value={map.amount} onChange={set('amount')} />
            )}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="rc-start" className={LABEL}>Statement starts</label>
              <input id="rc-start" type="date" max={today} value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} className="input w-full" />
            </div>
            <div>
              <label htmlFor="rc-end" className={LABEL}>Statement ends</label>
              <input id="rc-end" type="date" min={periodStart || undefined} max={today} value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} className="input w-full" />
            </div>
            <div>
              <label htmlFor="rc-opening" className={LABEL}>Opening balance (MWK)</label>
              <input id="rc-opening" inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} className="input w-full" />
            </div>
            <div>
              <label htmlFor="rc-closing" className={LABEL}>Closing balance (MWK)</label>
              <input id="rc-closing" inputMode="decimal" value={closing} onChange={(e) => setClosing(e.target.value)} className="input w-full" />
            </div>
          </div>
          {((opening && !BALANCE.test(opening.trim())) || (closing && !BALANCE.test(closing.trim()))) && (
            <p role="alert" className="text-xs text-status-warning">Type each balance as a number with at most 2 decimal places. A balance below zero starts with a minus sign.</p>
          )}
        </>
      )}
    </Modal>
  )
}

// ─── ONE REASON ──────────────────────────────────────────────────────────────

interface ReasonConfig {
  title: string
  about: string
  question: string
  action: string
  busy: string
  keep: string
  danger: boolean
  run: (reason: string, done: () => void) => void
  pending: boolean
}

function ReasonDialog({ config, onClose }: { config: ReasonConfig; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const ready = reason.trim().length >= 3
  return (
    <Modal
      title={config.title} size="s" onClose={onClose} busy={config.pending}
      onSubmit={(e) => { e.preventDefault(); if (ready) config.run(reason.trim(), onClose) }} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={config.pending} className={MODAL_BTN_SECONDARY}>{config.keep}</button>
          <button type="submit" disabled={!ready || config.pending} className={config.danger ? MODAL_BTN_DANGER : MODAL_BTN_PRIMARY}>
            {config.pending ? <><Spinner /> {config.busy}</> : config.action}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">{config.about}</p>
      <div>
        <label htmlFor="rc-reason" className={LABEL}>{config.question}</label>
        <textarea id="rc-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className="input w-full" />
      </div>
    </Modal>
  )
}

// ─── MATCH ───────────────────────────────────────────────────────────────────

function MovementChoice({ movement, reason, chosen, amount, onToggle, onAmount }: {
  movement: MovementRow; reason?: string; chosen: boolean; amount: string; onToggle: () => void; onAmount: (value: string) => void
}) {
  const id = `rc-move-${movement.transactionId}`
  return (
    <li className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      <input id={id} type="checkbox" checked={chosen} onChange={onToggle} className="w-5 h-5" />
      <label htmlFor={id} className="text-sm text-body flex-1 min-w-[12rem]">
        <span className="font-medium">{movement.transactionNumber}</span> · {movement.label}{movement.who ? `, ${movement.who}` : ''}
        <span className="block text-xs text-muted">
          {day(movement.date)}{movement.references.length ? ` · reference ${movement.references.join(', ')}` : ''}
          {reason ? ` · ${reason}` : ''}
        </span>
      </label>
      <span className="text-sm font-semibold tabular">{formatMWK(Number(movement.remaining))}</span>
      {chosen && (
        <span>
          <label htmlFor={`${id}-amount`} className="sr-only">Amount to match from {movement.transactionNumber}</label>
          <input
            id={`${id}-amount`} inputMode="decimal" value={amount} onChange={(e) => onAmount(e.target.value)}
            className="input w-28 text-right tabular" aria-label={`Amount to match from ${movement.transactionNumber}`}
          />
        </span>
      )}
    </li>
  )
}

function MatchDialog({ line, accountId, onClose }: { line: StatementLineRow; accountId: string; onClose: () => void }) {
  const total = toCents(lineAmount(line))
  const direction = lineIn(line) ? 'IN' : 'OUT'
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const suggestions = useLineSuggestions(line.id)
  const movements = useUnmatchedMovements(accountId, search, direction, page)
  const match = useMatchLine()

  const suggested = suggestions.data ?? []
  const suggestedIds = new Set(suggested.map((s) => s.transactionId))
  const others = (movements.data?.rows ?? []).filter((m) => !suggestedIds.has(m.transactionId))
  const pages = Math.max(1, Math.ceil((movements.data?.total ?? 0) / MOVEMENT_PAGE_SIZE))
  const covered = Object.values(chosen).reduce((sum, value) => sum + (Number.isFinite(Number(value)) ? toCents(value) : 0), 0)
  const ready = Object.keys(chosen).length > 0 && covered === total && Object.values(chosen).every((v) => toCents(v) > 0)

  function toggle(movement: MovementRow) {
    setChosen((current) => {
      if (movement.transactionId in current) {
        const { [movement.transactionId]: _gone, ...rest } = current
        return rest
      }
      const left = total - Object.values(current).reduce((sum, v) => sum + toCents(v), 0)
      return { ...current, [movement.transactionId]: asAmount(Math.max(0, Math.min(toCents(movement.remaining), left)) / 100) }
    })
  }

  function submit() {
    if (!ready) return
    match.mutate(
      { lineId: line.id, items: Object.entries(chosen).map(([transactionId, amount]) => ({ transactionId, amount: asAmount(amount) })) },
      { onSuccess: onClose },
    )
  }

  const rowProps = (m: MovementRow) => ({
    movement: m, chosen: m.transactionId in chosen, amount: chosen[m.transactionId] ?? '',
    onToggle: () => toggle(m), onAmount: (value: string) => setChosen((c) => ({ ...c, [m.transactionId]: value })),
  })

  return (
    <Modal
      title="Match this line" size="l" onClose={onClose} busy={match.isPending}
      onSubmit={(e) => { e.preventDefault(); submit() }} bodyClassName="space-y-4"
      footer={
        <>
          <span className={`mr-auto text-sm tabular ${covered === total ? 'text-status-success' : 'text-muted'}`} role="status">
            Chosen {formatMWK(covered / 100)} of {formatMWK(total / 100)}
          </span>
          <button type="button" onClick={onClose} disabled={match.isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={!ready || match.isPending} className={MODAL_BTN_PRIMARY}>
            {match.isPending ? <><Spinner /> Matching…</> : 'Match line'}
          </button>
        </>
      }
    >
      <p className="text-sm text-body">
        {day(line.lineDate)} · {line.description || 'No description'}{line.reference ? ` · reference ${line.reference}` : ''} ·{' '}
        <span className="font-semibold tabular">{formatMWK(total / 100)}</span> money {lineIn(line) ? 'in' : 'out'}
      </p>
      <p className="text-xs text-muted">Choose the recorded movements this line is. Their amounts must add up to the line, and one movement can be shared by several lines.</p>

      {suggested.length > 0 && (
        <section aria-label="Suggested movements" className="space-y-1">
          <h3 className="text-sm font-semibold text-body">Suggested</h3>
          <ul className="divide-y divide-[var(--border)]">
            {suggested.map((s) => <MovementChoice key={s.transactionId} {...rowProps(s)} reason={REASON_WORDS[s.reason]} />)}
          </ul>
        </section>
      )}

      <section aria-label="Recorded movements" className="space-y-2">
        <h3 className="text-sm font-semibold text-body">Other movements not on any statement</h3>
        <div>
          <label htmlFor="rc-move-search" className="sr-only">Search movements</label>
          <input
            id="rc-move-search" type="search" value={search} placeholder="Search by number, name, reference or amount"
            onChange={(e) => { setSearch(e.target.value); setPage(1) }} className="input w-full"
          />
        </div>
        {movements.isError ? (
          <p role="alert" className="text-sm text-status-danger">
            Could not load the movements. <button type="button" className="app-action min-h-11" onClick={() => void movements.refetch()}>Try again</button>
          </p>
        ) : movements.isLoading ? (
          <p role="status" className="text-sm text-muted">Loading movements…</p>
        ) : others.length === 0 ? (
          <p className="text-sm text-muted">{search ? 'No movements match this search.' : `No recorded money ${lineIn(line) ? 'in' : 'out'} is waiting to be matched.`}</p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">{others.map((m) => <MovementChoice key={m.transactionId} {...rowProps(m)} />)}</ul>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-between text-xs text-muted">
            <button type="button" className={ROW_BUTTON} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span>Page {page} of {pages}</span>
            <button type="button" className={ROW_BUTTON} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </section>
    </Modal>
  )
}

// ─── DIVIDE ──────────────────────────────────────────────────────────────────

function SplitDialog({ line, onClose }: { line: StatementLineRow; onClose: () => void }) {
  const total = toCents(lineAmount(line))
  const [parts, setParts] = useState([{ amount: '', note: '' }, { amount: '', note: '' }])
  const split = useSplitLine()
  const sum = parts.reduce((s, p) => s + (Number.isFinite(Number(p.amount)) ? toCents(p.amount) : 0), 0)
  const ready = parts.length >= 2 && parts.every((p) => toCents(p.amount) > 0) && sum === total
  const edit = (i: number, patch: Partial<{ amount: string; note: string }>) =>
    setParts((current) => current.map((p, at) => (at === i ? { ...p, ...patch } : p)))

  return (
    <Modal
      title="Divide this line" size="m" onClose={onClose} busy={split.isPending}
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) split.mutate({ lineId: line.id, parts: parts.map((p) => ({ amount: asAmount(p.amount), ...(p.note.trim() ? { note: p.note.trim() } : {}) })) }, { onSuccess: onClose })
      }}
      bodyClassName="space-y-4"
      footer={
        <>
          <span className={`mr-auto text-sm tabular ${sum === total ? 'text-status-success' : 'text-muted'}`} role="status">
            Parts add up to {formatMWK(sum / 100)} of {formatMWK(total / 100)}
          </span>
          <button type="button" onClick={onClose} disabled={split.isPending} className={MODAL_BTN_SECONDARY}>Keep line whole</button>
          <button type="submit" disabled={!ready || split.isPending} className={MODAL_BTN_PRIMARY}>
            {split.isPending ? <><Spinner /> Dividing…</> : 'Divide line'}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">
        Use this when one line on the statement is several recorded movements, such as a single deposit of many payments. Each part is matched on its own.
      </p>
      <ul className="space-y-3">
        {parts.map((part, i) => (
          <li key={i} className="grid gap-2 md:grid-cols-[10rem_1fr_auto] items-end">
            <div>
              <label htmlFor={`rc-part-${i}`} className={LABEL}>Part {i + 1} amount (MWK)</label>
              <input id={`rc-part-${i}`} inputMode="decimal" value={part.amount} onChange={(e) => edit(i, { amount: e.target.value })} className="input w-full" />
            </div>
            <div>
              <label htmlFor={`rc-part-note-${i}`} className={LABEL}>Note (optional)</label>
              <input id={`rc-part-note-${i}`} value={part.note} maxLength={200} onChange={(e) => edit(i, { note: e.target.value })} className="input w-full" />
            </div>
            {parts.length > 2 && (
              <button type="button" className={ROW_BUTTON} onClick={() => setParts((c) => c.filter((_, at) => at !== i))} aria-label={`Remove part ${i + 1}`}>Remove part</button>
            )}
          </li>
        ))}
      </ul>
      {parts.length < 20 && (
        <button type="button" className={ROW_BUTTON} onClick={() => setParts((c) => [...c, { amount: '', note: '' }])}>Add a part</button>
      )}
    </Modal>
  )
}

// ─── ONE LINE ────────────────────────────────────────────────────────────────

type OpenLine =
  | { kind: 'match' | 'split'; line: StatementLineRow }
  | { kind: 'exclude' | 'undo' | 'BANK_CHARGE' | 'UNIDENTIFIED_RECEIPT'; line: StatementLineRow }

function LineRow({ line, canMatch, onOpen }: { line: StatementLineRow; canMatch: boolean; onOpen: (open: OpenLine) => void }) {
  const unmatch = useUnmatchLine()
  const restore = useRestoreLine()
  const status = LINE_STATUS[line.matchStatus]
  const open = line.matchStatus === 'UNMATCHED' || line.matchStatus === 'SUGGESTED'
  const money = lineIn(line)

  return (
    <li className="py-3 space-y-1" data-testid="statement-line">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="text-muted tabular">{day(line.lineDate)}</span>
        <span className="text-body flex-1 min-w-[10rem]">{line.description || 'No description'}</span>
        <span className="font-heading font-bold text-brand-navy tabular">
          {formatMWK(Number(lineAmount(line)))} <span className="text-xs font-normal text-muted">{money ? 'in' : 'out'}</span>
        </span>
        <StatusText tone={status.tone}>{status.word}</StatusText>
      </div>
      <p className="text-xs text-muted">
        Row {line.lineNumber}{line.isPart ? ' · part of a divided line' : ''}{line.reference ? ` · reference ${line.reference}` : ''}
        {line.runningBalance !== null ? ` · balance ${formatMWK(Number(line.runningBalance))}` : ''}
        {line.excludeReason ? ` · excluded: ${line.excludeReason}` : ''}
        {line.booked ? ` · booked as ${line.booked.kind === 'BANK_CHARGE' ? 'a bank charge' : 'an unidentified receipt'}: ${line.booked.reason}` : ''}
      </p>
      {line.matches.filter((m) => m.movement).map((m) => (
        <p key={m.transactionId} className="text-xs text-muted">
          {m.method === 'AUTO' ? 'Matched automatically to' : 'Matched to'} {m.movement!.transactionNumber} · {m.movement!.label}
          {m.movement!.who ? `, ${m.movement!.who}` : ''} · {formatMWK(Number(m.amount))}
        </p>
      ))}
      {canMatch && (
        <div className="flex flex-wrap items-center gap-x-5">
          {open && (
            <>
              <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'match', line })} aria-label={`Match line ${line.lineNumber}`}>Match</button>
              <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'split', line })} aria-label={`Divide line ${line.lineNumber}`}>Divide</button>
              {money ? (
                <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'UNIDENTIFIED_RECEIPT', line })} aria-label={`Hold line ${line.lineNumber} in suspense`}>Hold in suspense</button>
              ) : (
                <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'BANK_CHARGE', line })} aria-label={`Book line ${line.lineNumber} as a bank charge`}>Book bank charge</button>
              )}
              <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'exclude', line })} aria-label={`Exclude line ${line.lineNumber}`}>Exclude</button>
            </>
          )}
          {line.matchStatus === 'MATCHED' && (
            <button type="button" className={ROW_BUTTON} disabled={unmatch.isPending} onClick={() => unmatch.mutate(line.id)} aria-label={`Unmatch line ${line.lineNumber}`}>
              {unmatch.isPending ? 'Unmatching…' : 'Unmatch'}
            </button>
          )}
          {line.matchStatus === 'EXCLUDED' && (
            <button type="button" className={ROW_BUTTON} disabled={restore.isPending} onClick={() => restore.mutate(line.id)} aria-label={`Bring back line ${line.lineNumber}`}>
              {restore.isPending ? 'Bringing back…' : 'Bring back'}
            </button>
          )}
          {line.matchStatus === 'ADJUSTED' && (
            <button type="button" className={ROW_BUTTON} onClick={() => onOpen({ kind: 'undo', line })} aria-label={`Undo the booking of line ${line.lineNumber}`}>Undo booking</button>
          )}
        </div>
      )}
    </li>
  )
}

// ─── SUMMARY ─────────────────────────────────────────────────────────────────

function SummaryBox({ importId }: { importId: string }) {
  const summary = useReconciliationSummary(importId)
  const s = summary.data
  if (summary.isError) {
    return (
      <p role="alert" className="text-sm text-status-danger">
        Could not load the summary. <button type="button" className="app-action min-h-11" onClick={() => void summary.refetch()}>Try again</button>
      </p>
    )
  }
  if (!s) return <p role="status" className="text-sm text-muted">Loading the summary…</p>
  const balanced = toCents(s.difference) === 0
  const rows: Array<[string, string, boolean]> = [
    ['Balance on the statement', s.statementBalance, true],
    ['Deposits recorded, not on the statement yet', s.depositsNotOnStatement, toCents(s.depositsNotOnStatement) !== 0],
    ['Payments recorded, not on the statement yet', s.paymentsNotOnStatement, toCents(s.paymentsNotOnStatement) !== 0],
    ['Balance in the books', s.bookBalance, true],
    ['Money in on the statement, not recorded', s.unrecordedIn, toCents(s.unrecordedIn) !== 0],
    ['Money out on the statement, not recorded', s.unrecordedOut, toCents(s.unrecordedOut) !== 0],
    ['Excluded lines, net', s.excludedNet, toCents(s.excludedNet) !== 0],
    ['Recorded after the statement ended, net', s.recordedLaterNet, toCents(s.recordedLaterNet) !== 0],
  ]
  return (
    <section aria-label="Reconciliation summary" className="app-tint rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-heading font-semibold text-sm text-body">Position on {day(s.asAt)}</h3>
        <StatusText tone={balanced ? 'success' : 'warning'}>
          {balanced ? 'Statement and books agree' : `Difference of ${formatMWK(Math.abs(Number(s.difference)))}`}
        </StatusText>
      </div>
      <dl className="grid gap-x-6 gap-y-1 md:grid-cols-2 text-sm">
        {rows.filter(([, , shown]) => shown).map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3"><dt className="text-muted">{label}</dt><dd className="tabular text-body">{formatMWK(Number(value))}</dd></div>
        ))}
      </dl>
      {!balanced && (
        <p className="text-xs text-muted">
          A difference means a line or a recorded movement is still unexplained. Match, divide, exclude or book the lines that are not matched until the difference is zero.
        </p>
      )}
    </section>
  )
}

// ─── SIGN-OFF (P7-03) ────────────────────────────────────────────────────────

async function openReport(row: ReconciliationSignOffRow) {
  try {
    await openFinancePdf(`/finances/reconciliations/${row.id}/pdf`)
  } catch (err) {
    notifyError('Could not open the reconciliation report', err)
  }
}

function SendDialog({ importId, todo, onClose }: { importId: string; todo: number; onClose: () => void }) {
  const summary = useReconciliationSummary(importId)
  const send = useSendReconciliation()
  const [reason, setReason] = useState('')
  const difference = summary.data ? toCents(summary.data.difference) : null
  const needsReason = difference !== null && difference !== 0
  const ready = summary.data !== undefined && todo === 0 && (!needsReason || reason.trim().length >= 3)
  return (
    <Modal
      title="Send for approval?" size="s" onClose={onClose} busy={send.isPending}
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) send.mutate({ statementImportId: importId, ...(needsReason ? { differenceReason: reason.trim() } : {}) }, { onSuccess: onClose })
      }}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={send.isPending} className={MODAL_BTN_SECONDARY}>Keep working</button>
          <button type="submit" disabled={!ready || send.isPending} className={MODAL_BTN_PRIMARY}>
            {send.isPending ? <><Spinner /> Sending…</> : 'Send for approval'}
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">
        Someone else in High Rank checks it. Once it is sent, the lines cannot be changed here until it is approved, rejected or withdrawn.
      </p>
      {summary.isError && <p role="alert" className="text-sm text-status-danger">Could not load the summary. Close this and try again.</p>}
      {todo > 0 && <p role="alert" className="text-sm text-status-warning">{plural(todo, 'line is', 'lines are')} still to do. Deal with every line before sending.</p>}
      {needsReason && todo === 0 && (
        <div>
          <p className="text-sm text-body mb-2">
            Statement and books still differ by {formatMWK(Math.abs(Number(summary.data!.difference)))}. When this is approved, the difference is written off to Reconciliation Differences.
          </p>
          <label htmlFor="rc-diff-reason" className={LABEL}>Why does the difference remain?</label>
          <textarea id="rc-diff-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className="input w-full" />
        </div>
      )}
      {difference === 0 && todo === 0 && <p className="text-sm text-body">Statement and books agree.</p>}
    </Modal>
  )
}

function SignOffPanel({ importId, todo, canPrepare, canApprove }: { importId: string; todo: number; canPrepare: boolean; canApprove: boolean }) {
  const uid = useAuthStore((s) => s.user?.uid)
  const current = useStatementSignOff(importId)
  const approve = useDecideReconciliation('approve')
  const reject = useDecideReconciliation('reject')
  const cancel = useDecideReconciliation('cancel')
  const reopen = useDecideReconciliation('reopen')
  const [dialog, setDialog] = useState<'send' | 'reject' | 'cancel' | 'reopen' | null>(null)
  const row = current.data ?? null

  if (current.isError) {
    return (
      <p role="alert" className="text-sm text-status-danger">
        Could not load the sign-off. <button type="button" className="app-action min-h-11" onClick={() => void current.refetch()}>Try again</button>
      </p>
    )
  }
  if (current.isLoading) return <p role="status" className="text-sm text-muted">Loading the sign-off…</p>

  const decisions: Record<'reject' | 'cancel' | 'reopen', { mutation: typeof reject; config: Omit<ReasonConfig, 'run' | 'pending'> }> = {
    reject: {
      mutation: reject,
      config: {
        title: 'Reject this reconciliation?', about: 'It goes back to Finance, who can fix the lines and send it again. Nothing is locked.',
        question: 'What needs fixing?', action: 'Reject reconciliation', busy: 'Rejecting…', keep: 'Keep waiting', danger: true,
      },
    },
    cancel: {
      mutation: cancel,
      config: {
        title: 'Withdraw this reconciliation?', about: 'It is taken back from High Rank and the lines can be changed again.',
        question: 'Why is it withdrawn?', action: 'Withdraw reconciliation', busy: 'Withdrawing…', keep: 'Keep it sent', danger: false,
      },
    },
    reopen: {
      mutation: reopen,
      config: {
        title: 'Reopen this reconciliation?', about: 'The statement is unlocked so lines can be changed, and it needs sending and approving again. A difference that was written off stays posted.',
        question: 'Why is it reopened?', action: 'Reopen reconciliation', busy: 'Reopening…', keep: 'Keep it locked', danger: true,
      },
    },
  }
  const chosen = dialog && dialog !== 'send' ? decisions[dialog] : null
  const mine = row !== null && uid !== undefined && row.preparedByUid === uid

  return (
    <section aria-label="Sign-off" className="app-tint rounded-xl p-4 space-y-2">
      {row === null ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-heading font-semibold text-sm text-body">Sign-off</h3>
            <StatusText tone="neutral">Not sent</StatusText>
          </div>
          {canPrepare ? (
            <>
              <p className="text-xs text-muted">
                {todo > 0
                  ? `${plural(todo, 'line is', 'lines are')} still to do. When every line is dealt with, send the statement for approval.`
                  : 'Every line is dealt with. Send the statement for approval to lock it.'}
              </p>
              <button type="button" className={MODAL_BTN_PRIMARY} disabled={todo > 0} onClick={() => setDialog('send')}>Send for approval</button>
            </>
          ) : (
            <p className="text-xs text-muted">Finance sends the statement for approval once every line is dealt with.</p>
          )}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-heading font-semibold text-sm text-body">{row.reconciliationNumber}</h3>
            <StatusText tone={SIGN_OFF_STATUS[row.status].tone}>{SIGN_OFF_STATUS[row.status].word}</StatusText>
          </div>
          <p className="text-xs text-muted">
            Sent {day(row.preparedAt)}{row.preparedByName ? ` by ${row.preparedByName}` : ''}
            {row.status === 'LOCKED' && row.lockedAt ? ` · approved and locked ${day(row.lockedAt)}${row.reviewedByName ? ` by ${row.reviewedByName}` : ''}` : ''}
            {toCents(row.adjustedDifference) !== 0 ? ` · ${formatMWK(Math.abs(Number(row.adjustedDifference)))} difference: ${row.differenceReason ?? ''}` : ''}
          </p>
          {row.status === 'IN_REVIEW' && mine && <p className="text-xs text-muted">Someone else approves this. Withdraw it to change the lines.</p>}
          {row.status === 'LOCKED' && <p className="text-xs text-muted">This statement is locked. Lines and the movements they count on cannot be changed.</p>}
          <div className="flex flex-wrap items-center gap-x-5">
            {row.status === 'IN_REVIEW' && canApprove && !mine && (
              <>
                <button type="button" className={ROW_BUTTON} disabled={approve.isPending} onClick={() => approve.mutate({ id: row.id })} aria-label={`Approve and lock ${row.reconciliationNumber}`}>
                  {approve.isPending ? 'Approving…' : 'Approve and lock'}
                </button>
                <button type="button" className={ROW_BUTTON} onClick={() => setDialog('reject')} aria-label={`Reject ${row.reconciliationNumber}`}>Reject</button>
              </>
            )}
            {row.status === 'IN_REVIEW' && canPrepare && (
              <button type="button" className={ROW_BUTTON} onClick={() => setDialog('cancel')} aria-label={`Withdraw ${row.reconciliationNumber}`}>Withdraw</button>
            )}
            {row.status === 'LOCKED' && canApprove && (
              <button type="button" className={ROW_BUTTON} onClick={() => setDialog('reopen')} aria-label={`Reopen ${row.reconciliationNumber}`}>Reopen</button>
            )}
            <button type="button" className={ROW_BUTTON} onClick={() => void openReport(row)} aria-label={`Report for ${row.reconciliationNumber}`}>Report (PDF)</button>
          </div>
        </>
      )}
      {dialog === 'send' && <SendDialog importId={importId} todo={todo} onClose={() => setDialog(null)} />}
      {chosen && row && (
        <ReasonDialog
          onClose={() => setDialog(null)}
          config={{
            ...chosen.config, pending: chosen.mutation.isPending,
            run: (reason, done) => chosen.mutation.mutate({ id: row.id, reason }, { onSuccess: done }),
          }}
        />
      )}
    </section>
  )
}

// ─── ONE STATEMENT ───────────────────────────────────────────────────────────

function Workspace({ importId, canMatch: mayMatch, canImport: mayImport, canPrepare, canApprove, onClose }: {
  importId: string; canMatch: boolean; canImport: boolean; canPrepare: boolean; canApprove: boolean; onClose: () => void
}) {
  const statement = useStatementImport(importId)
  const signOff = useStatementSignOff(importId)
  // While it waits for approval or is locked, the statement is read-only here (the server refuses changes too).
  const frozen = signOff.data?.status === 'IN_REVIEW' || signOff.data?.status === 'LOCKED'
  const canMatch = mayMatch && !frozen
  const canImport = mayImport && !frozen
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<OpenLine | null>(null)
  const [removing, setRemoving] = useState(false)
  const lines = useStatementLines(importId, status, page)
  const rematch = useRematchStatement()
  const exclude = useExcludeLine()
  const adjust = useAdjustLine()
  const undo = useUndoAdjustment()
  const remove = useRemoveStatement()

  const s = statement.data
  const rows = lines.data?.rows ?? []
  const total = lines.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / STATEMENT_PAGE_SIZE))

  function reasonConfig(): ReasonConfig | null {
    if (!open) return null
    const line = open.line
    const amount = formatMWK(Number(lineAmount(line)))
    if (open.kind === 'exclude') {
      return {
        title: 'Exclude this line?', about: `${amount} on ${day(line.lineDate)}. An excluded line is left out of the matching and is listed in the summary. You can bring it back later.`,
        question: 'Why is it left out?', action: 'Exclude line', busy: 'Excluding…', keep: 'Keep line', danger: false, pending: exclude.isPending,
        run: (reason, done) => exclude.mutate({ lineId: line.id, reason }, { onSuccess: done }),
      }
    }
    if (open.kind === 'undo') {
      return {
        title: 'Undo this booking?', about: `The ledger entry for ${amount} is reversed and the line is open to match again.`,
        question: 'Why is it undone?', action: 'Undo booking', busy: 'Undoing…', keep: 'Keep booking', danger: true, pending: undo.isPending,
        run: (reason, done) => undo.mutate({ lineId: line.id, reason }, { onSuccess: done }),
      }
    }
    if (open.kind === 'BANK_CHARGE' || open.kind === 'UNIDENTIFIED_RECEIPT') {
      const kind = open.kind
      const words = ADJUSTMENT_WORDS[kind]
      return {
        title: words.title, about: `${amount} on ${day(line.lineDate)}. ${words.about}`,
        question: kind === 'BANK_CHARGE' ? 'What is the charge for?' : 'What is known about this receipt?',
        action: words.action, busy: words.busy, keep: 'Keep line open', danger: false, pending: adjust.isPending,
        run: (reason, done) => adjust.mutate({ lineId: line.id, kind, reason }, { onSuccess: done }),
      }
    }
    return null
  }
  const config = reasonConfig()

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <button type="button" className={ROW_BUTTON} onClick={onClose}>Back to statements</button>
        {s && (
          <p className="text-sm text-body">
            <span className="font-semibold">{s.accountName}</span> · {day(s.periodStart)} to {day(s.periodEnd)} · {s.fileName}
          </p>
        )}
        {s && (
          <p className="text-xs text-muted w-full">
            Opening {formatMWK(Number(s.openingBalance))}, closing {formatMWK(Number(s.closingBalance))} · {plural(s.lineCount, 'line', 'lines')}
            {' · '}{s.counts.MATCHED + s.counts.ADJUSTED} done, {s.counts.UNMATCHED + s.counts.SUGGESTED} still to do{s.counts.EXCLUDED ? `, ${s.counts.EXCLUDED} excluded` : ''}
          </p>
        )}
      </div>

 <SummaryBox importId={importId} />

      {s && (
        <SignOffPanel
          importId={importId} todo={s.counts.UNMATCHED + s.counts.SUGGESTED} canPrepare={canPrepare} canApprove={canApprove}
        />
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="rc-filter" className="block text-xs text-muted mb-1">Lines</label>
          <select id="rc-filter" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }} className="input min-h-11">
            <option value="">All lines</option>
            {FILTER_STATUSES.map((v) => <option key={v} value={v}>{LINE_STATUS[v].word}</option>)}
          </select>
        </div>
        {canMatch && (
          <button type="button" className={`${MODAL_BTN_SECONDARY} ml-auto`} disabled={rematch.isPending} onClick={() => rematch.mutate(importId)}>
            {rematch.isPending ? <><Spinner /> Matching…</> : 'Match again'}
          </button>
        )}
        {canImport && (
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={() => setRemoving(true)}>Remove statement</button>
        )}
      </div>
      {rematch.isSuccess && (
        <p role="status" className="text-xs text-muted">
          {rematch.data.matched === 0 ? 'No new matches were found.' : `${plural(rematch.data.matched, 'line was', 'lines were')} matched.`}
        </p>
      )}

      {lines.isError ? (
        <p role="alert" className="text-sm text-status-danger">
          Could not load the lines. <button type="button" className="app-action min-h-11" onClick={() => void lines.refetch()}>Try again</button>
        </p>
      ) : lines.isLoading ? (
        <p role="status" className="text-sm text-muted">Loading lines…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">
          {status ? 'No lines are in this state. ' : 'This statement has no lines. '}
          {status && <button type="button" className="app-action min-h-11" onClick={() => setStatus('')}>Show all lines</button>}
        </p>
      ) : (
        <>
          <ul className="divide-y divide-[var(--border)]">
            {rows.map((line) => <LineRow key={line.id} line={line} canMatch={canMatch} onOpen={setOpen} />)}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <span>{plural(total, 'line', 'lines')}</span>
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

      {open?.kind === 'match' && s && <MatchDialog line={open.line} accountId={s.financialAccountId} onClose={() => setOpen(null)} />}
      {open?.kind === 'split' && <SplitDialog line={open.line} onClose={() => setOpen(null)} />}
      {config && <ReasonDialog config={config} onClose={() => setOpen(null)} />}
      {removing && (
        <ReasonDialog
          onClose={() => setRemoving(false)}
          config={{
            title: 'Remove this statement?',
            about: 'Every match made from it is released, so payments matched only here go back to not verified. It cannot be removed while anything is booked from it. Import it again afterwards if the columns were wrong.',
            question: 'Why is it removed?', action: 'Remove statement', busy: 'Removing…', keep: 'Keep statement', danger: true, pending: remove.isPending,
            run: (reason, done) => remove.mutate({ id: importId, reason }, { onSuccess: () => { done(); onClose() } }),
          }}
        />
      )}
    </div>
  )
}

// ─── THE TAB ─────────────────────────────────────────────────────────────────

function ImportRowItem({ row, onOpen }: { row: StatementImportRow; onOpen: () => void }) {
  const todo = row.counts.UNMATCHED + row.counts.SUGGESTED
  return (
    <li className="py-3 space-y-1" data-testid="statement-import">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="font-semibold text-body">{row.accountName}</span>
        <span className="text-body">{day(row.periodStart)} to {day(row.periodEnd)}</span>
        <span className="ml-auto">
          <StatusText tone={todo === 0 ? 'success' : 'warning'}>{todo === 0 ? 'All lines done' : `${plural(todo, 'line', 'lines')} to do`}</StatusText>
        </span>
      </div>
      <p className="text-xs text-muted">
        {row.fileName} · closing balance {formatMWK(Number(row.closingBalance))} · {plural(row.lineCount, 'line', 'lines')}
        {row.importedByName ? ` · imported by ${row.importedByName}` : ''}
      </p>
      <button type="button" className={ROW_BUTTON} onClick={onOpen} aria-label={`Open the statement ending ${day(row.periodEnd)}`}>Open statement</button>
    </li>
  )
}

export function ReconciliationTab() {
  const access = useFinanceAccess()
  const canImport = access.can('statement.import')
  const canMatch = access.can('statement.match')
  const canPrepare = access.can('reconciliation.prepare')
  const canApprove = access.can('reconciliation.approve')
  const canSeeSignOffs = access.can('reconciliation.view')
  const [accountId, setAccountId] = useState('')
  const [signOffPage, setSignOffPage] = useState(1)
  const [page, setPage] = useState(1)
  const [importing, setImporting] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [result, setResult] = useState<StatementImportResult | null>(null)

  const accountsQuery = useStatementAccounts()
  const accounts = accountsQuery.data ?? []
  const list = useStatementImports(accountId, page)
  const rows = list.data?.rows ?? []
  const total = list.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / IMPORT_PAGE_SIZE))
  const signOffs = useReconciliations('', signOffPage, canSeeSignOffs)
  const signOffRows = signOffs.data?.rows ?? []
  const signOffTotal = signOffs.data?.total ?? 0
  const signOffPages = Math.max(1, Math.ceil(signOffTotal / SIGN_OFF_PAGE_SIZE))

  if (openId) {
    return (
      <Workspace
        importId={openId} canMatch={canMatch} canImport={canImport} canPrepare={canPrepare} canApprove={canApprove}
        onClose={() => setOpenId(null)}
      />
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="rc-filter-account" className="block text-xs text-muted mb-1">Account</label>
          <select id="rc-filter-account" value={accountId} onChange={(e) => { setAccountId(e.target.value); setPage(1) }} className="input min-h-11">
            <option value="">All accounts</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
          </select>
        </div>
        {canImport && (
          <button type="button" className={`${MODAL_BTN_PRIMARY} ml-auto`} disabled={accounts.length === 0} onClick={() => setImporting(true)}>
            Import statement
          </button>
        )}
      </div>

      {canImport && accountsQuery.isSuccess && accounts.length === 0 && (
        <p className="text-sm text-muted">Statements are imported for bank and mobile money accounts. Add one under Settings, Finance, Payment accounts.</p>
      )}

      {result && (
        <section aria-label="Import result" className="app-tint rounded-xl p-3 space-y-1">
          <p role="status" className="text-sm text-body">
            Imported {plural(result.lineCount, 'line', 'lines')} for {result.accountName}. {plural(result.autoMatched, 'line was', 'lines were')} matched automatically
            {result.skippedRows > 0 ? `, and ${plural(result.skippedRows, 'row', 'rows')} without a movement ${result.skippedRows === 1 ? 'was' : 'were'} skipped` : ''}.
          </p>
          {result.warnings.map((w) => <p key={w} className="text-xs text-status-warning">{w}</p>)}
          <button type="button" className={ROW_BUTTON} onClick={() => { setOpenId(result.id); setResult(null) }}>Open the statement</button>
        </section>
      )}

      {list.isError ? (
        <p role="alert" className="text-sm text-status-danger">
          Could not load the statements. <button type="button" className="app-action min-h-11" onClick={() => void list.refetch()}>Try again</button>
        </p>
      ) : list.isLoading ? (
        <p role="status" className="text-sm text-muted">Loading statements…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">
          {accountId ? 'No statements are imported for this account yet.' : 'No statements are imported yet.'}
          {canImport && accounts.length > 0 ? ' Import the latest statement to check it against the books.' : ''}
        </p>
      ) : (
        <>
          <ul className="divide-y divide-[var(--border)]">
            {rows.map((row) => <ImportRowItem key={row.id} row={row} onOpen={() => setOpenId(row.id)} />)}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <span>{plural(total, 'statement', 'statements')}</span>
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

      {canSeeSignOffs && signOffRows.length > 0 && (
        <section aria-label="Sign-offs" className="space-y-2">
          <h3 className="font-heading font-semibold text-sm text-body">Sign-offs</h3>
          <ul className="divide-y divide-[var(--border)]">
            {signOffRows.map((row) => (
              <li key={row.id} className="py-3 space-y-1" data-testid="sign-off-row">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <span className="font-semibold text-body">{row.reconciliationNumber}</span>
                  <span className="text-body">{row.accountName}</span>
                  <span className="text-body">Ends {day(row.periodEnd)}</span>
                  <span className="ml-auto"><StatusText tone={SIGN_OFF_STATUS[row.status].tone}>{SIGN_OFF_STATUS[row.status].word}</StatusText></span>
                </div>
                <p className="text-xs text-muted">
                  Sent {day(row.preparedAt)}{row.preparedByName ? ` by ${row.preparedByName}` : ''}
                  {row.reviewedByName ? ` · decided by ${row.reviewedByName}` : ''}
                  {row.closedReason ? ` · ${row.closedReason}` : row.reviewNote ? ` · ${row.reviewNote}` : ''}
                </p>
                <div className="flex flex-wrap items-center gap-x-5">
                  <button type="button" className={ROW_BUTTON} onClick={() => setOpenId(row.statementImportId)} aria-label={`Open the statement for ${row.reconciliationNumber}`}>Open statement</button>
                  {(row.status === 'IN_REVIEW' || row.status === 'LOCKED' || row.status === 'REOPENED') && (
                    <button type="button" className={ROW_BUTTON} onClick={() => void openReport(row)} aria-label={`Report for ${row.reconciliationNumber}`}>Report (PDF)</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {signOffPages > 1 && (
            <div className="flex items-center justify-end gap-4 text-xs text-muted">
              <button type="button" className={ROW_BUTTON} disabled={signOffPage <= 1} onClick={() => setSignOffPage(signOffPage - 1)}>Previous</button>
              <span>Page {signOffPage} of {signOffPages}</span>
              <button type="button" className={ROW_BUTTON} disabled={signOffPage >= signOffPages} onClick={() => setSignOffPage(signOffPage + 1)}>Next</button>
            </div>
          )}
        </section>
      )}

      {access.can('paymentVerification.view') && <PaymentVerificationReport />}

      {importing && (
        <ImportDialog
          accounts={accounts} accountId={accountId} onClose={() => setImporting(false)}
          onImported={(r) => { setImporting(false); setResult(r) }}
        />
      )}
    </div>
  )
}
