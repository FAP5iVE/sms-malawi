'use client'

/**
 * apps/web/src/components/settings/finance/PeriodClosePanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-03 (Part 5 §4.3: close checklist with each item linking to its screen; Soft close,
 *   Close and Reopen actions).
 * [PURPOSE]: One month: what is still open before it can be closed, and the actions High Rank has on it.
 * [API]: GET /finance-ledger/periods/:id/checklist, POST /:id/soft-close, /close, /reopen, GET /:id/report.pdf
 */

import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import { CheckCircle2, CircleAlert, CircleDashed, Loader2, TriangleAlert } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText } from '@/components/shared/StatusText'
import { useFinanceAccess } from '@/hooks/usePermissions'
import {
  useClosePeriod, usePeriodChecklist, useReleaseDeferred, useReopenPeriod, useSoftClosePeriod, type FinancialPeriodRow,
} from '@/hooks/useFinanceLedger'
import { openFinancePdf } from '@/lib/openFinancePdf'
import type { CloseChecklistItem } from '@shared/types/finance-period-close'
import { ErrorNote, btnPrimary, btnQuiet, inputCls, labelCls, money } from './PaymentAccountsShared'

/** Where each item is put right. The periods screen is the one the checklist is on, so it has no link. */
const SCREENS: Record<CloseChecklistItem['screen'], { name: string; href: string } | null> = {
  reconciliation: { name: 'Reconciliation', href: '/finances?tab=reconciliation' },
  control: { name: 'Control centre', href: '/finances?tab=control' },
  receivables: { name: 'Invoices', href: '/finances?tab=invoices' },
  payroll: { name: 'Payroll', href: '/finances?tab=payroll' },
  ledger: { name: 'Ledger', href: '/finances?tab=ledger' },
  periods: null,
}

function ItemIcon({ status }: { status: CloseChecklistItem['status'] }) {
  if (status === 'PASS') return <CheckCircle2 className="w-4 h-4 text-tone-teal shrink-0 mt-0.5" aria-hidden="true" />
  if (status === 'FAIL') return <CircleAlert className="w-4 h-4 text-tone-coral shrink-0 mt-0.5" aria-hidden="true" />
  if (status === 'WARN') return <TriangleAlert className="w-4 h-4 text-tone-amber shrink-0 mt-0.5" aria-hidden="true" />
  return <CircleDashed className="w-4 h-4 text-muted shrink-0 mt-0.5" aria-hidden="true" />
}

const STATUS_WORD: Record<CloseChecklistItem['status'], string> = { PASS: 'Passed', FAIL: 'Not passed', WARN: 'Note', NOT_APPLICABLE: 'Not in use' }

export function PeriodClosePanel({ period, monthLabel }: { period: FinancialPeriodRow; monthLabel: string }) {
  const finance = useFinanceAccess()
  const checklist = usePeriodChecklist(period.id)
  const softClose = useSoftClosePeriod()
  const release = useReleaseDeferred()
  const [dialog, setDialog] = useState<'close' | 'reopen' | null>(null)
  const data = checklist.data
  const closed = period.status === 'CLOSED'

  return (
    <section aria-label={`Close ${monthLabel}`} className="border border-base rounded-2xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-heading font-semibold text-base text-brand-navy">{monthLabel}</h3>
        <div className="flex flex-wrap gap-2">
          {period.status !== 'OPEN' && (
            <button type="button" className={btnQuiet} onClick={() => void openFinancePdf(`/finance-ledger/periods/${period.id}/report.pdf`)}>
              Download close report
            </button>
          )}
          {period.status === 'OPEN' && finance.can('period.softClose') && (
            <button type="button" className={btnQuiet} disabled={!data?.canSoftClose || softClose.isPending}
              onClick={() => softClose.mutate({ id: period.id })}>
              {softClose.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              Start closing
            </button>
          )}
          {period.status !== 'CLOSED' && finance.can('period.close') && (
            <button type="button" className={btnPrimary} disabled={!data?.canClose} onClick={() => setDialog('close')}>Close month</button>
          )}
          {period.status !== 'OPEN' && finance.can('period.reopen') && (
            <button type="button" className={btnQuiet} onClick={() => setDialog('reopen')}>Reopen</button>
          )}
        </div>
      </div>
      <ErrorNote error={softClose.error} fallback="Could not start closing this month." />

      {closed && period.closedAt && (
        <p className="text-sm text-body">Closed on {new Date(period.closedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}. Nothing can be posted to it.</p>
      )}
      {period.reopenReason && period.status === 'OPEN' && (
        <p className="text-sm text-muted">Reopened: {period.reopenReason}</p>
      )}
      {period.status === 'SOFT_CLOSED' && (
        <p className="text-sm text-body">This month is being closed. Ordinary postings are refused; only a High Rank person can post to it, with a reason.</p>
      )}

      {checklist.isLoading && <div aria-busy="true" aria-label="Loading the checklist" className="h-24 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />}
      <ErrorNote error={checklist.error} fallback="Could not load the checklist." />
      {data && !closed && (
        <ul className="space-y-2">
          {data.items.map((item) => {
            const open = item.status === 'FAIL' || item.status === 'WARN'
            const screen = open ? SCREENS[item.screen] : null
            return (
            <li key={item.key} className="flex gap-2.5 text-sm">
              <ItemIcon status={item.status} />
              <div className="min-w-0">
                <p className="text-body font-medium">
                  {item.label} <span className="sr-only">: {STATUS_WORD[item.status]}</span>
                </p>
                <p className="text-muted">{item.detail}</p>
                <div className="flex flex-wrap items-center gap-x-4">
                  {screen && (
                    <Link href={screen.href} className="inline-flex items-center min-h-11 font-semibold text-brand-teal underline">Go to {screen.name}</Link>
                  )}
                  {open && item.key === 'DEFERRED_INCOME' && finance.can('revenue.release') && (
                    <button type="button" className={btnQuiet} disabled={release.isPending} onClick={() => release.mutate()}>
                      {release.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                      Recognise due fee income now
                    </button>
                  )}
                </div>
              </div>
            </li>
            )
          })}
        </ul>
      )}
      <ErrorNote error={release.error} fallback="Could not recognise the fee income." />
      {data && !closed && data.blockers.length === 0 && <StatusText tone="success">Ready to close</StatusText>}

      {dialog === 'close' && data && (
        <CloseDialog period={period} monthLabel={monthLabel} checklist={data} onClose={() => setDialog(null)} />
      )}
      {dialog === 'reopen' && <ReopenDialog period={period} monthLabel={monthLabel} onClose={() => setDialog(null)} />}
    </section>
  )
}

function CloseDialog({ period, monthLabel, checklist, onClose }: {
  period: FinancialPeriodRow; monthLabel: string; checklist: NonNullable<ReturnType<typeof usePeriodChecklist>['data']>; onClose: () => void
}) {
  const close = useClosePeriod()
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  const needsReason = checklist.preparedBySelf !== null
  const unpaid = checklist.unpaidPayrollRuns
  const ready = unpaid.every((run) => (notes[run.runId] ?? '').trim().length >= 5) && (!needsReason || reason.trim().length >= 5)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    close.mutate(
      {
        id: period.id,
        ...(unpaid.length ? { acceptUnpaidRuns: unpaid.map((run) => ({ runId: run.runId, note: notes[run.runId]!.trim() })) } : {}),
        ...(needsReason ? { overrideReason: reason.trim() } : {}),
      },
      { onSuccess: onClose },
    )
  }

  return (
    <Modal
      title={`Close ${monthLabel}?`}
      description="The balances of every account are saved and the month is locked. Reopening needs a reason."
      onClose={onClose} size="md" busy={close.isPending} onSubmit={submit} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={close.isPending}>Cancel</button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={close.isPending || !ready}>
            {close.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Closing…</> : 'Close month'}
          </button>
        </>
      }
    >
      {unpaid.map((run) => (
        <div key={run.runId}>
          <label htmlFor={`unpaid-${run.runId}`} className={labelCls}>
            Payroll {run.month}/{run.year} still has {money(run.toPay)} to pay out. Why is it left unpaid?
          </label>
          <textarea id={`unpaid-${run.runId}`} className={inputCls} rows={2} value={notes[run.runId] ?? ''}
            onChange={(e) => setNotes({ ...notes, [run.runId]: e.target.value })} />
        </div>
      ))}
      {needsReason && (
        <div>
          <label htmlFor="close-reason" className={labelCls}>
            You prepared {[checklist.preparedBySelf!.reconciliations > 0 ? `${checklist.preparedBySelf!.reconciliations} reconciliation(s)` : '', checklist.preparedBySelf!.manualJournals > 0 ? `${checklist.preparedBySelf!.manualJournals} manual journal(s)` : ''].filter(Boolean).join(' and ')} in this month. Why are you closing it yourself?
          </label>
          <textarea id="close-reason" className={inputCls} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
      {unpaid.length === 0 && !needsReason && <p className="text-sm text-body">Every item on the checklist has passed.</p>}
      <ErrorNote error={close.error} fallback="Could not close this month." />
    </Modal>
  )
}

function ReopenDialog({ period, monthLabel, onClose }: { period: FinancialPeriodRow; monthLabel: string; onClose: () => void }) {
  const reopen = useReopenPeriod()
  const [reason, setReason] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    reopen.mutate({ id: period.id, reason: reason.trim() }, { onSuccess: onClose })
  }
  return (
    <Modal
      title={`Reopen ${monthLabel}?`}
      description="Postings are allowed again and the saved balances are removed. Closing it again saves new ones. The reason is kept in the audit trail."
      onClose={onClose} size="sm" busy={reopen.isPending} onSubmit={submit} bodyClassName="space-y-3"
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={reopen.isPending}>Cancel</button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={reopen.isPending || reason.trim().length < 5}>
            {reopen.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Reopening…</> : 'Reopen month'}
          </button>
        </>
      }
    >
      <div>
        <label htmlFor="reopen-reason" className={labelCls}>Why is it being reopened?</label>
        <textarea id="reopen-reason" className={inputCls} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <ErrorNote error={reopen.error} fallback="Could not reopen this month." />
    </Modal>
  )
}
