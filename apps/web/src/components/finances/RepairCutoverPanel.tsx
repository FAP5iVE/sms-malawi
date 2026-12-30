'use client'

/**
 * apps/web/src/components/finances/RepairCutoverPanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-04 (D-01a; Part 5 §4.16 cutover step).
 * [PURPOSE]: The move to accrual, in the Repair console: check what still stands in the way, prepare the opening entries
 *   as a batch, and show the approver what they do to each account. Approving, applying and reversing are the batch's own
 *   buttons (RepairBatchesPanel).
 * [API]: GET/POST /finance-repair/cutover
 */

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { StatusText } from '@/components/shared/StatusText'
import { useCutoverStatus, usePrepareCutover } from '@/hooks/useFinanceRepair'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { ErrorNote, btnPrimary, btnQuiet, inputCls, labelCls, money } from '@/components/settings/finance/PaymentAccountsShared'
import type { CutoverEffect, RepairScanDetail } from '@shared/types/finance-repair'

const th = 'py-2 pr-3 text-left text-xs font-heading font-semibold text-muted'
const amount = 'py-2 pr-3 text-right whitespace-nowrap'

export function CutoverEffectSummary({ effect }: { effect: CutoverEffect }) {
  const differing = effect.controlAccounts.filter((c) => Number(c.differenceAfter) !== 0)
  return (
    <div className="border border-base rounded-xl p-3 space-y-3 text-sm">
      <p className="font-heading font-semibold text-brand-navy">What this cutover does to the books</p>
      {effect.accounts.length === 0 ? <p className="text-muted">Nothing is posted: no opening balance is owed.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <caption className="sr-only">Opening entries by account</caption>
            <thead>
              <tr>
                <th scope="col" className={th}>Account</th>
                <th scope="col" className={`${th} text-right`}>Debit</th>
                <th scope="col" className={`${th} text-right`}>Credit</th>
              </tr>
            </thead>
            <tbody>
              {effect.accounts.map((a) => (
                <tr key={a.code} className="border-t border-base">
                  <td className="py-2 pr-3">{a.code} {a.name}</td>
                  <td className={amount}>{Number(a.debit) === 0 ? '' : money(a.debit)}</td>
                  <td className={amount}>{Number(a.credit) === 0 ? '' : money(a.credit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {effect.controlAccounts.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full">
            <caption className="text-left text-xs text-muted pb-1">Each control account against its records</caption>
            <thead>
              <tr>
                <th scope="col" className={th}>Account</th>
                <th scope="col" className={`${th} text-right`}>Ledger now</th>
                <th scope="col" className={`${th} text-right`}>Ledger after</th>
                <th scope="col" className={`${th} text-right`}>Records after</th>
                <th scope="col" className={`${th} text-right`}>Difference after</th>
              </tr>
            </thead>
            <tbody>
              {effect.controlAccounts.map((c) => (
                <tr key={c.code} className="border-t border-base">
                  <td className="py-2 pr-3">{c.code} {c.name}</td>
                  <td className={amount}>{money(c.ledgerNow)}</td>
                  <td className={amount}>{money(c.ledgerAfter)}</td>
                  <td className={amount}>{money(c.subLedgerAfter)}</td>
                  <td className={amount}>{money(c.differenceAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {differing.length > 0 && (
        <p><StatusText tone="warning">
          {differing.map((c) => c.code).join(', ')} will still differ. The cutover does not bring across asset advances or
          unpaid expenses from before.
        </StatusText></p>
      )}
    </div>
  )
}

export function RepairCutoverPanel({ scan }: { scan: RepairScanDetail | undefined }) {
  const finance = useFinanceAccess()
  // null: not asked yet. '': asked for the server's default date.
  const [asked, setAsked] = useState<string | null>(null)
  const [date, setDate] = useState('')
  const status = useCutoverStatus(asked)
  const prepare = usePrepareCutover()
  const data = status.data
  const day = date || data?.date || ''
  const ready = !!data && data.date === day && data.blockerCount === 0 && data.checks.every((c) => c.passed) && !data.openBatch

  return (
    <div className="border border-base rounded-2xl p-4 space-y-3">
      <div>
        <p className="text-sm font-heading font-semibold text-brand-navy">Accrual cutover</p>
        <p className="text-sm text-muted">
          Brings unpaid fees, student credits, unpaid fines and staff loans into the ledger at one date. Fees already paid for
          a term that has not started become deferred income until it starts. It is applied once, after the class A and
          class B repairs.
        </p>
      </div>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (asked === day) void status.refetch(); else setAsked(day) }}>
        <label className="min-w-48">
          <span className={labelCls}>Cutover date</span>
          <input type="date" className={inputCls} value={day} onChange={(e) => setDate(e.target.value)} />
        </label>
        <button type="submit" className={btnQuiet} disabled={status.isFetching}>
          {status.isFetching && <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
          Check readiness
        </button>
      </form>
      <ErrorNote error={status.error} fallback="Could not check the cutover." />

      {data?.applied && (
        <p className="text-sm"><StatusText tone="success">
          Applied by batch {data.applied.batchNumber} as at {data.applied.cutoverDate}.
        </StatusText></p>
      )}
      {data && !data.applied && (
        <>
          <ul className="space-y-2 text-sm" aria-label={`Conditions as at ${data.date}`}>
            {data.checks.map((c) => (
              <li key={c.id}>
                <StatusText tone={c.passed ? 'success' : 'warning'}>{c.passed ? 'Met' : 'Not met'}: {c.label}</StatusText>
                {!c.passed && <span className="block text-muted">{c.detail}</span>}
              </li>
            ))}
          </ul>
          {data.blockerCount > 0 && (
            <div className="text-sm">
              <p><StatusText tone="danger">
                {data.blockerCount.toLocaleString('en-GB')} invoice(s) have figures that do not add up and must be put right first.
              </StatusText></p>
              <ul className="text-muted">{data.blockers.map((b) => <li key={b.sourceId}>{b.evidence}</li>)}</ul>
            </div>
          )}
          {data.openBatch && <p className="text-sm text-body">Batch {data.openBatch.batchNumber} holds the cutover. Open it below.</p>}
          {finance.can('repair.prepare') && !data.openBatch && (
            scan ? (
              <button type="button" className={btnPrimary} disabled={!ready || prepare.isPending}
                onClick={() => prepare.mutate({ scanId: scan.id, cutoverDate: day })}>
                {prepare.isPending && <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                Prepare cutover
              </button>
            ) : <p className="text-sm text-muted">Run a scan first; the cutover is prepared from it.</p>
          )}
        </>
      )}
      <ErrorNote error={prepare.error} fallback="Could not prepare the cutover." />
      {prepare.data?.batchId && <p role="status" className="text-sm text-body">Cutover prepared. It is listed below for High Rank to approve.</p>}
    </div>
  )
}
