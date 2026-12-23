'use client'

/**
 * apps/web/src/components/finances/FixedAssetDepreciation.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-05 (fixed assets: monthly depreciation).
 * [PURPOSE]: Months that have ended, what a run would post (a preview that writes nothing), posting it (Finance), and the posted
 *   runs, with reversal (High Rank, never the person who posted, latest run only).
 */

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { StatusText } from '@/components/shared/StatusText'
import {
  useDepreciationPeriods, useDepreciationPreview, useDepreciationRuns, usePostDepreciation, useReverseDepreciation,
} from '@/hooks/useFinanceAssets'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { ErrorNote, btnPrimary, btnQuiet, day, inputCls, money } from '@/components/settings/finance/PaymentAccountsShared'

function Preview({ periodId, canPost }: { periodId: string; canPost: boolean }) {
  const preview = useDepreciationPreview(periodId)
  const post = usePostDepreciation()
  if (preview.isLoading) return <div aria-busy="true" aria-label="Working out the depreciation" className="h-20 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />
  if (preview.error) return <ErrorNote error={preview.error} fallback="Could not work out the depreciation." />
  const p = preview.data
  if (!p) return null
  return (
    <div className="space-y-3 border border-base rounded-2xl p-4">
      <p className="text-sm text-body">
        This run would depreciate {p.assetCount} asset{p.assetCount === 1 ? '' : 's'} by {money(p.totalAmount)} in total, dated {day(p.periodEnd)}.
        Nothing is posted until you press Post.
      </p>
      {p.lines.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Depreciation this month, by asset</caption>
            <thead>
              <tr className="text-left text-xs font-heading font-semibold text-muted">
                <th scope="col" className="py-2 pr-3">Asset</th><th scope="col" className="py-2 pr-3">This month</th>
                <th scope="col" className="py-2 pr-3">Total depreciation after</th><th scope="col" className="py-2">Worth after</th>
              </tr>
            </thead>
            <tbody>
              {p.lines.map((l) => (
                <tr key={l.recordId} className="border-t border-base">
                  <th scope="row" className="py-2 pr-3 text-left font-normal">{l.assetName}{l.assetTag ? ` (${l.assetTag})` : ''}</th>
                  <td className="py-2 pr-3 whitespace-nowrap">{money(l.amount)}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{money(l.accumulatedAfter)}</td>
                  <td className="py-2 whitespace-nowrap">{money(l.carryingAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canPost && p.assetCount > 0 && (
        <button type="button" className={btnPrimary} disabled={post.isPending} onClick={() => post.mutate({ periodId })}>
          {post.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Post depreciation
        </button>
      )}
      <ErrorNote error={post.error} fallback="Could not post depreciation." />
    </div>
  )
}

function ReverseRun({ id, runNumber }: { id: string; runNumber: number }) {
  const reverse = useReverseDepreciation()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  if (!open) return <button type="button" className={btnQuiet} aria-label={`Reverse run ${runNumber}`} onClick={() => setOpen(true)}>Reverse</button>
  return (
    <div className="space-y-2">
      <label className="block">
        <span className="block text-xs font-heading font-semibold text-muted mb-1.5">Why is run {runNumber} reversed?</span>
        <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
      </label>
      <div className="flex gap-2">
        <button type="button" className={btnPrimary} disabled={reverse.isPending || reason.trim().length < 3} onClick={() => reverse.mutate({ id, reason: reason.trim() }, { onSuccess: () => setOpen(false) })}>
          {reverse.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Reverse run {runNumber}
        </button>
        <button type="button" className={btnQuiet} onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <ErrorNote error={reverse.error} fallback="Could not reverse the run." />
    </div>
  )
}

export function FixedAssetDepreciation() {
  const finance = useFinanceAccess()
  const periods = useDepreciationPeriods()
  const runs = useDepreciationRuns()
  const [picked, setPicked] = useState<string | null>(null)
  const canPost = finance.can('fixedAsset.manage')
  const canReverse = finance.can('fixedAsset.approve')
  const latestPostedId = (runs.data ?? []).find((r) => r.status === 'POSTED')?.id

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted max-w-prose">
        Depreciation is posted one month at a time, after the month has ended and while it is still open. A month cannot be skipped: earlier months with
        something to depreciate come first.
      </p>

      <section aria-labelledby="fd-months" className="space-y-3">
        <h3 id="fd-months" className="font-heading font-semibold text-base text-brand-navy">Months</h3>
        <ErrorNote error={periods.error} fallback="Could not load the months." />
        {periods.data && periods.data.length === 0 && <p className="text-sm text-muted">No month has ended yet.</p>}
        <ul className="space-y-2">
          {(periods.data ?? []).map((p) => (
            <li key={p.periodId} className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="text-sm w-36">{p.label}</span>
              {p.posted ? <StatusText tone="success">Posted</StatusText> : p.status !== 'OPEN' ? <StatusText tone="neutral">Closed</StatusText> : <StatusText tone="warning">Not posted</StatusText>}
              {!p.posted && p.status === 'OPEN' && (
                <button type="button" className={btnQuiet} aria-pressed={picked === p.periodId} aria-label={`Preview ${p.label}`} onClick={() => setPicked(picked === p.periodId ? null : p.periodId)}>
                  {picked === p.periodId ? 'Hide preview' : 'Preview'}
                </button>
              )}
            </li>
          ))}
        </ul>
        {picked && <Preview key={picked} periodId={picked} canPost={canPost} />}
      </section>

      <section aria-labelledby="fd-runs" className="space-y-3">
        <h3 id="fd-runs" className="font-heading font-semibold text-base text-brand-navy">Posted runs</h3>
        <ErrorNote error={runs.error} fallback="Could not load the runs." />
        {runs.data && runs.data.length === 0 && <p className="text-sm text-muted">No depreciation has been posted yet.</p>}
        <ul className="space-y-3">
          {(runs.data ?? []).map((r) => (
            <li key={r.id} className="border border-base rounded-2xl p-4 space-y-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-heading font-semibold text-sm text-brand-navy">Run {r.runNumber}</span>
                <span className="text-sm">{day(r.periodEnd)}</span>
                <span className="text-sm">{r.assetCount} asset{r.assetCount === 1 ? '' : 's'}, {money(r.totalAmount)}</span>
                <StatusText tone={r.status === 'POSTED' ? 'success' : 'neutral'}>{r.status === 'POSTED' ? 'Posted' : 'Reversed'}</StatusText>
              </div>
              {r.status === 'REVERSED' && <p className="text-sm text-muted">Reversed {day(r.reversedAt)}: {r.reversalReason}</p>}
              {r.status === 'POSTED' && r.id === latestPostedId && canReverse && <ReverseRun id={r.id} runNumber={r.runNumber} />}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
