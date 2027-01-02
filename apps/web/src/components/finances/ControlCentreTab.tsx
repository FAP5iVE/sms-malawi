'use client'

/**
 * apps/web/src/components/finances/ControlCentreTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-04 (Part 5 §4.14 Control Centre; §4.15 audit trail; PR-37).
 * [PURPOSE]: Accounting, Control centre. One place to see whether the books can be trusted: the headline numbers, the
 *   financial problems that need a person (with Mark as seen, Resolve and Retry posting), and the audit trail with a
 *   check that its chain is unbroken. An Admin can switch on a technical view that shows the identifiers.
 * [API]: see hooks/useFinanceControl.ts
 */

import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import {
  fetchWholeTrail, useAcknowledgeException, useAuditChain, useAuditTrail, useAuditTrailOptions, useControlExceptions, useControlSummary,
  useResolveException, useRetryPosting, type AuditTrailFilter, type ExceptionView,
} from '@/hooks/useFinanceControl'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { useApprovalBadge } from '@/hooks/useApprovals'
import { GoLivePanel } from '@/components/finances/GoLivePanel' // [P9-06]
import { useAuthStore } from '@/store/authStore'
import { csvFilename, downloadCsv } from '@/lib/csv'
import { notifyError } from '@/lib/feedback'
import { toast } from 'sonner'
import type { ApiPostingException } from '@shared/types/api'
import type { ControlCentreSummary } from '@shared/types/finance-control'
import { ErrorNote, btnQuiet, inputCls, labelCls, money } from '@/components/settings/finance/PaymentAccountsShared'

const SEVERITY: Record<ApiPostingException['severity'], { word: string; tone: StatusTone }> = {
  CRITICAL: { word: 'Critical', tone: 'danger' },
  ERROR: { word: 'Serious', tone: 'danger' },
  WARNING: { word: 'Check', tone: 'warning' },
  INFO: { word: 'For information', tone: 'info' },
}

const STATE_WORD: Record<ApiPostingException['status'], string> = {
  OPEN: 'New', ACKNOWLEDGED: 'Seen', RESOLVED: 'Resolved', ACCEPTED: 'Accepted as it is',
}

const KIND_WORD: Record<string, string> = {
  MISSING_JOURNAL: 'Record with no ledger entry',
  POSTING_FAILED: 'Ledger posting failed',
  UNBALANCED_ENTRY: 'Ledger entry does not balance',
  INVARIANT_VIOLATION: 'Figures disagree',
  ORPHAN_SOURCE: 'Ledger entry with no source record',
  DUPLICATE_SOURCE: 'Posted more than once',
}

const SOURCE_WORD: Record<string, string> = {
  INVOICE: 'Invoice', PAYMENT: 'Payment', FINANCIAL_TRANSACTION: 'Register row', JOURNAL_ENTRY: 'Ledger entry',
  JOURNAL_REFERENCE: 'Ledger reference', EXPENSE: 'Expense', PAYROLL_RUN: 'Payroll run', TRANSFER: 'Transfer',
}

const day = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function Card({ label, value, tone, note, href, go }: { label: string; value: string; tone: StatusTone; note?: string; href?: string; go?: string }) {
  return (
    <div className="border border-base rounded-2xl p-4 space-y-1.5">
      <p className="text-xs font-heading font-semibold text-muted">{label}</p>
      <p><StatusText tone={tone} size="md">{value}</StatusText></p>
      {note && <p className="text-sm text-muted">{note}</p>}
      {href && <Link href={href} className="inline-flex items-center min-h-11 text-sm font-semibold text-brand-teal underline">{go}</Link>}
    </div>
  )
}

const counted = (n: number, one: string, many: string) => (n === 0 ? 'None' : plural(n, one, many))

/** What is waiting on somebody, each with a way to the screen that deals with it. */
function Waiting({ data }: { data: ControlCentreSummary['waiting'] }) {
  const approvals = useApprovalBadge().data?.awaitingMyReview
  const { postings, bank, statutory, payroll, missingEvidence } = data
  const tone = (n: number): StatusTone => (n === 0 ? 'success' : 'warning')
  return (
    <section aria-labelledby="control-waiting" className="space-y-3">
      <h2 id="control-waiting" className="font-heading font-semibold text-base text-brand-navy">Waiting</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {approvals !== undefined && (
          <Card label="Waiting for your approval" value={counted(approvals, 'request', 'requests')} tone={tone(approvals)}
            href="/approvals" go="Open approvals" />
        )}
        <Card label="Postings waiting" value={counted(postings, 'entry', 'entries')} tone={tone(postings)}
          href="/finances?tab=register" go="Open the register" {...(postings > 0 ? { note: 'Not in the ledger yet.' } : {})} />
        {bank && (
          <>
            <Card label="Unmatched bank lines" value={counted(bank.unmatchedLines, 'line', 'lines')} tone={tone(bank.unmatchedLines)}
              href="/finances?tab=reconciliation" go="Open reconciliation" />
            <Card label="Unreconciled accounts" value={counted(bank.unreconciledAccounts, 'account', 'accounts')} tone={tone(bank.unreconciledAccounts)}
              note={`Checked up to ${day(bank.through)}.`} href="/finances?tab=reconciliation" go="Reconcile" />
          </>
        )}
        <Card label="Statutory payments due" value={counted(statutory.open, 'payment', 'payments')}
          tone={statutory.overdue > 0 ? 'danger' : tone(statutory.open)}
          {...(statutory.open > 0 ? { note: `${money(statutory.amount)} to pay${statutory.overdue > 0 ? `, ${statutory.overdue} overdue` : ''}.` } : {})}
          href="/finances?tab=payroll" go="Open payroll" />
        {payroll && (
          <Card label="Payroll awaiting payment" value={counted(payroll.runs, 'run', 'runs')} tone={tone(payroll.runs)}
            {...(payroll.runs > 0 ? { note: `${money(payroll.amount)} of salaries not confirmed paid.` } : {})}
            href="/finances?tab=payroll" go="Pay salaries" />
        )}
        <Card label="Expenses missing evidence" value={counted(missingEvidence, 'expense', 'expenses')} tone={tone(missingEvidence)}
          {...(missingEvidence > 0 ? { note: 'Above the amount that needs a receipt, with none attached.' } : {})}
          href="/finances?tab=expenses" go="Open expenses" />
      </div>
    </section>
  )
}

function Headlines({ data }: { data: ControlCentreSummary }) {
  const { exceptions, integrity, ledger, controlAccounts, periods } = data
  const ledgerOk = ledger.trialBalanced && ledger.balanceSheetBalanced
  const ledgerNote = ledgerOk
    ? 'Total debits equal total credits, and assets equal liabilities plus equity.'
    : [
        !ledger.trialBalanced ? `Trial balance is out by ${money(ledger.trialDifference)}.` : '',
        !ledger.balanceSheetBalanced ? `Balance sheet is out by ${money(ledger.balanceSheetDifference)}.` : '',
      ].filter(Boolean).join(' ')
  const periodWord = periods.current ? { OPEN: 'Open', SOFT_CLOSED: 'Being closed', CLOSED: 'Closed' }[periods.current.status] : 'No months set up'
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Card
        label="Problems waiting"
        value={exceptions.total === 0 ? 'None' : plural(exceptions.total, 'problem', 'problems')}
        tone={exceptions.total === 0 ? 'success' : (exceptions.bySeverity.CRITICAL ?? 0) > 0 ? 'danger' : 'warning'}
        note={exceptions.total === 0 ? 'Nothing needs a person right now.' : 'Listed below.'}
      />
      <Card
        label="Last overnight check"
        value={integrity.lastRunAt === null ? 'Has not run yet' : integrity.problemsFound === 0 ? 'Found nothing wrong' : `Found ${plural(integrity.problemsFound ?? 0, 'problem', 'problems')}`}
        tone={integrity.lastRunAt === null ? 'neutral' : integrity.problemsFound === 0 ? 'success' : 'warning'}
        {...(integrity.lastRunAt ? { note: when(integrity.lastRunAt) } : {})}
      />
      <Card label="Ledger balanced" value={ledgerOk ? 'Yes' : 'No'} tone={ledgerOk ? 'success' : 'danger'} note={ledgerNote} />
      <Card
        label="Control accounts"
        value={controlAccounts.differing > 0 ? `${controlAccounts.differing} differ` : controlAccounts.checked === 0 ? 'Not checked' : 'All agree'}
        tone={controlAccounts.differing > 0 ? (controlAccounts.accruing ? 'danger' : 'warning') : controlAccounts.checked === 0 ? 'neutral' : 'success'}
        note={controlAccounts.differing > 0 && !controlAccounts.accruing ? 'Expected while the new receivables rules are off.' : `${plural(controlAccounts.checked, 'account', 'accounts')} checked against their subsidiary records.`}
      />
      <Card
        label="This month"
        value={periodWord ?? ''}
        tone={periods.current?.status === 'CLOSED' ? 'success' : 'neutral'}
      />
      <Card
        label="Months to close"
        value={periods.overdueToClose === 0 ? 'None overdue' : `${periods.overdueToClose} overdue`}
        tone={periods.overdueToClose === 0 ? 'success' : 'warning'}
        note={periods.overdueToClose === 0 ? undefined : 'These months have ended and are not closed.'}
      />
    </div>
  )
}

function ResolveDialog({ item, onClose }: { item: ApiPostingException; onClose: () => void }) {
  const resolve = useResolveException()
  const [note, setNote] = useState('')
  const [accept, setAccept] = useState(false)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    resolve.mutate({ id: item.id, note: note.trim(), ...(accept ? { accept: true } : {}) }, { onSuccess: onClose })
  }
  return (
    <Modal
      title="Record what was done" description="This is kept on the audit trail." onClose={onClose} size="md"
      busy={resolve.isPending} onSubmit={submit} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={resolve.isPending}>Cancel</button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={note.trim().length < 5 || resolve.isPending}>
            {resolve.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Save
          </button>
        </>
      }
    >
      <div>
        <label htmlFor="resolve-note" className={labelCls}>What was done about it</label>
        <textarea id="resolve-note" className={inputCls} rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
      </div>
      <label className="flex items-start gap-2 text-sm text-body">
        <input type="checkbox" className="mt-1" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
        <span>Leave it as it is for good. Later checks will not list it again.</span>
      </label>
      <ErrorNote error={resolve.error} fallback="Could not record this." />
    </Modal>
  )
}

function ExceptionRow({ item, canAct, technical }: { item: ApiPostingException; canAct: boolean; technical: boolean }) {
  const acknowledge = useAcknowledgeException()
  const retry = useRetryPosting()
  const [resolving, setResolving] = useState(false)
  const severity = SEVERITY[item.severity]
  const unresolved = item.status === 'OPEN' || item.status === 'ACKNOWLEDGED'
  const transactionId = item.kind === 'POSTING_FAILED' && typeof item.detail.transactionId === 'string' ? item.detail.transactionId : null
  const error = typeof item.detail.error === 'string' ? item.detail.error : null
  const amount = typeof item.detail.amount === 'string' ? item.detail.amount : null
  const retried = retry.data

  return (
    <li className="border border-base rounded-2xl p-4 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusText tone={severity.tone}>{severity.word}</StatusText>
        <span className="font-heading font-semibold text-sm text-brand-navy">{KIND_WORD[item.kind] ?? 'Other problem'}</span>
        <span className="text-sm text-muted">{SOURCE_WORD[item.sourceType] ?? 'Record'}{amount ? `, ${money(amount)}` : ''}</span>
        <span className="text-sm text-muted ml-auto">{STATE_WORD[item.status]}, found {when(item.detectedAt)}</span>
      </div>
      {error && <p className="text-sm text-body">{error}</p>}
      {item.autoRetry && unresolved && <p className="text-sm text-muted">The system will try again by itself.</p>}
      {item.resolutionNote && <p className="text-sm text-muted">Note: {item.resolutionNote}</p>}
      {retried && !retried.posted && <p className="text-sm text-tone-coral" role="status">Still not posted: {retried.error}</p>}
      {retried?.posted && <p className="text-sm text-body" role="status">Posted as ledger entry for {retried.transactionNumber}.</p>}
      {technical && (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer min-h-11 inline-flex items-center">Technical details</summary>
          <p>Source: {item.sourceType} {item.sourceId}. Kind: {item.kind}. Item: {item.id}</p>
          <pre className="mt-1 overflow-x-auto bg-page rounded-xl p-2">{JSON.stringify(item.detail, null, 2)}</pre>
        </details>
      )}
      {canAct && unresolved && (
        <div className="flex flex-wrap gap-2 pt-1">
          {item.status === 'OPEN' && (
            <button type="button" className={btnQuiet} disabled={acknowledge.isPending} onClick={() => acknowledge.mutate(item.id)}>
              {acknowledge.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Mark as seen
            </button>
          )}
          {transactionId && (
            <button type="button" className={btnQuiet} disabled={retry.isPending} onClick={() => retry.mutate(transactionId)}>
              {retry.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Retry posting
            </button>
          )}
          <button type="button" className={btnQuiet} onClick={() => setResolving(true)}>Resolve</button>
        </div>
      )}
      <ErrorNote error={acknowledge.error ?? retry.error} fallback="That did not work." />
      {resolving && <ResolveDialog item={item} onClose={() => setResolving(false)} />}
    </li>
  )
}

const VIEWS: { id: ExceptionView; label: string }[] = [
  { id: 'unresolved', label: 'Waiting' }, { id: 'RESOLVED', label: 'Resolved' }, { id: 'ACCEPTED', label: 'Accepted' },
]

function Problems({ canAct, technical }: { canAct: boolean; technical: boolean }) {
  const [view, setView] = useState<ExceptionView>('unresolved')
  const list = useControlExceptions(view)
  return (
    <section aria-labelledby="cc-problems" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="cc-problems" className="font-heading font-semibold text-base text-brand-navy">Problems</h3>
        <div role="group" aria-label="Which problems to show" className="flex gap-2">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" aria-pressed={view === v.id} onClick={() => setView(v.id)}
              className={`${btnQuiet} ${view === v.id ? 'bg-page' : ''}`}>{v.label}</button>
          ))}
        </div>
      </div>
      {list.isLoading && <div aria-busy="true" aria-label="Loading the problems" className="h-24 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />}
      <ErrorNote error={list.error} fallback="Could not load the problems." />
      {list.data && list.data.items.length === 0 && (
        <p className="text-sm text-muted">{view === 'unresolved' ? 'No problems are waiting. The overnight check looks again every day.' : 'Nothing here yet.'}</p>
      )}
      {list.data && list.data.items.length > 0 && (
        <ul className="space-y-3">
          {list.data.items.map((item) => <ExceptionRow key={item.id} item={item} canAct={canAct} technical={technical} />)}
        </ul>
      )}
    </section>
  )
}

function ChainCheck() {
  const [asked, setAsked] = useState(false)
  const chain = useAuditChain(asked)
  const v = chain.data
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className={btnQuiet} disabled={chain.isFetching} onClick={() => (asked ? void chain.refetch() : setAsked(true))}>
        {chain.isFetching && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Check the trail is unbroken
      </button>
      {v?.ok && <StatusText tone="success" size="md">Unbroken: {plural(v.checked, 'entry', 'entries')} checked</StatusText>}
      {v && !v.ok && (
        <StatusText tone="danger" size="md">
          Broken at entry {v.brokenAt}. {v.reason === 'GAP' ? 'An entry is missing.' : v.reason === 'LINK' ? 'An entry no longer follows the one before it.' : 'An entry was changed after it was written.'}
        </StatusText>
      )}
      <ErrorNote error={chain.error} fallback="Could not check the trail." />
    </div>
  )
}

/** 'SupplierInvoice' reads "Supplier invoice". */
const recordWord = (type: string) => {
  const spaced = type.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

const NO_FILTER = { action: '', actorUid: '', entityType: '', documentNumber: '', from: '', to: '' }

function ExportTrail({ filter }: { filter: AuditTrailFilter }) {
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try {
      const { rows, more } = await fetchWholeTrail(filter)
      const saved = downloadCsv(csvFilename('audit-trail'), rows, [
        { label: 'Entry', value: (r) => r.seq }, { label: 'When', value: (r) => r.occurredAt },
        { label: 'Who', value: (r) => r.actorName ?? r.actorUid }, { label: 'Role', value: (r) => r.actorRole },
        { label: 'Action', value: (r) => r.action }, { label: 'Record', value: (r) => r.entityType }, { label: 'Record id', value: (r) => r.entityId },
        { label: 'Why', value: (r) => r.reason ?? '' },
        { label: 'Before', value: (r) => (r.before == null ? '' : JSON.stringify(r.before)) },
        { label: 'After', value: (r) => (r.after == null ? '' : JSON.stringify(r.after)) },
      ])
      if (!saved) toast.error('There is nothing to export.')
      else if (more) toast.message(`The file holds the newest ${rows.length} entries. Narrow the dates to export older ones.`)
    } catch (err) {
      notifyError('Could not export the trail', err)
    } finally {
      setBusy(false)
    }
  }
  return (
    <button type="button" className={btnQuiet} disabled={busy} onClick={() => void save()}>
      {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Export CSV
    </button>
  )
}

function AuditTrail({ technical }: { technical: boolean }) {
  const [draft, setDraft] = useState(NO_FILTER)
  const [filter, setFilter] = useState<AuditTrailFilter>({})
  const options = useAuditTrailOptions()
  const trail = useAuditTrail(filter, true)
  const rows = trail.data?.pages.flatMap((p) => p.rows) ?? []
  const apply = (e: FormEvent) => {
    e.preventDefault()
    setFilter(Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value.trim()]).filter(([, value]) => value)))
  }
  return (
    <section aria-labelledby="cc-trail" className="space-y-3">
      <h3 id="cc-trail" className="font-heading font-semibold text-base text-brand-navy">Audit trail</h3>
      <ChainCheck />
      <form onSubmit={apply} className="grid gap-3 sm:grid-cols-4 items-end">
        <div>
          <label htmlFor="trail-person" className={labelCls}>Person</label>
          <select id="trail-person" className={inputCls} value={draft.actorUid} onChange={(e) => setDraft({ ...draft, actorUid: e.target.value })}>
            <option value="">Anyone</option>
            {options.data?.people?.map((p) => <option key={p.uid} value={p.uid}>{p.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="trail-record" className={labelCls}>Kind of record</label>
          <select id="trail-record" className={inputCls} value={draft.entityType} onChange={(e) => setDraft({ ...draft, entityType: e.target.value })}>
            <option value="">Any record</option>
            {options.data?.recordTypes?.map((t) => <option key={t} value={t}>{recordWord(t)}</option>)}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="trail-number" className={labelCls}>Document number</label>
          <input id="trail-number" className={inputCls} value={draft.documentNumber} placeholder="Receipt, invoice, voucher or transfer number"
            onChange={(e) => setDraft({ ...draft, documentNumber: e.target.value })} />
        </div>
        <div>
          <label htmlFor="trail-action" className={labelCls}>Action starts with</label>
          <input id="trail-action" className={inputCls} value={draft.action} placeholder="finance.period" onChange={(e) => setDraft({ ...draft, action: e.target.value })} />
        </div>
        <div>
          <label htmlFor="trail-from" className={labelCls}>From</label>
          <input id="trail-from" type="date" className={inputCls} value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        </div>
        <div>
          <label htmlFor="trail-to" className={labelCls}>Up to, not including</label>
          <input id="trail-to" type="date" className={inputCls} value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        </div>
        <span className="flex flex-wrap gap-2">
          <button type="submit" className={btnQuiet}>Show</button>
          <ExportTrail filter={filter} />
        </span>
      </form>
      {trail.isLoading && <div aria-busy="true" aria-label="Loading the trail" className="h-24 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />}
      <ErrorNote error={trail.error} fallback="Could not load the audit trail." />
      {trail.data && rows.length === 0 && <p className="text-sm text-muted">Nothing on the trail matches.</p>}
      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Financial audit trail, newest first</caption>
            <thead>
              <tr className="text-left text-xs font-heading font-semibold text-muted">
                <th scope="col" className="py-2 pr-3">When</th>
                <th scope="col" className="py-2 pr-3">Who</th>
                <th scope="col" className="py-2 pr-3">What</th>
                <th scope="col" className="py-2">Why</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.seq} className="border-t border-base align-top">
                  <td className="py-2 pr-3 whitespace-nowrap">{when(row.occurredAt)}</td>
                  <td className="py-2 pr-3">{row.actorName ?? 'Former staff member'}</td>
                  <td className="py-2 pr-3">
                    {row.action}
                    <span className="block text-muted">{row.entityType}{technical ? ` ${row.entityId}` : ''}</span>
                    {technical && (
                      <details className="text-xs text-muted">
                        <summary className="cursor-pointer min-h-11 inline-flex items-center">Before and after</summary>
                        <pre className="overflow-x-auto bg-page rounded-xl p-2">{JSON.stringify({ before: row.before, after: row.after }, null, 2)}</pre>
                      </details>
                    )}
                  </td>
                  <td className="py-2 text-muted">{row.reason ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {trail.hasNextPage && (
        <button type="button" className={btnQuiet} disabled={trail.isFetchingNextPage} onClick={() => void trail.fetchNextPage()}>
          {trail.isFetchingNextPage && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Load older entries
        </button>
      )}
    </section>
  )
}

export function ControlCentreTab() {
  const finance = useFinanceAccess()
  const role = useAuthStore((s) => s.role)
  const summary = useControlSummary()
  const [technical, setTechnical] = useState(false)
  const isAdmin = role === 'admin'

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-sm text-muted max-w-prose">Whether the books can be trusted, and what needs a person.</p>
        {isAdmin && (
          <label className="flex items-center gap-2 text-sm text-body min-h-11">
            <input type="checkbox" checked={technical} onChange={(e) => setTechnical(e.target.checked)} />
            Technical view
          </label>
        )}
      </div>
      {summary.isLoading && <div aria-busy="true" aria-label="Loading the summary" className="h-32 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />}
      <ErrorNote error={summary.error} fallback="Could not load the summary." />
      {summary.data && <Headlines data={summary.data} />}
      {summary.data && <Waiting data={summary.data.waiting} />}
      <Problems canAct={finance.can('exception.resolve')} technical={technical} />
      {finance.can('auditTrail.view') && <AuditTrail technical={technical} />}
      {finance.can('goLive.view') && <GoLivePanel />}
    </div>
  )
}
