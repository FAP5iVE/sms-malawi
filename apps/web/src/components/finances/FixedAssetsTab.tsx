'use client'

/**
 * apps/web/src/components/finances/FixedAssetsTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-05 (fixed assets).
 * [PURPOSE]: Accounting, Fixed assets. The register of what the school owns and what it is worth, what waits for approval, putting an
 *   existing asset on the register (opening balance or donation), disposing of one, monthly depreciation and the depreciation policy.
 *   Assets the school buys are put on the register automatically when their supplier invoice is approved. Finance asks; High Rank
 *   approves; the server refuses the same person doing both.
 * [API]: see hooks/useFinanceAssets.ts
 */

import { useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import { AssetDecision } from '@/components/finances/AssetDecision'
import { FixedAssetDepreciation } from '@/components/finances/FixedAssetDepreciation'
import { FixedAssetPolicyPanel } from '@/components/finances/FixedAssetPolicyPanel'
import {
  useAssetRecords, useAssetSummary, useCapitalisableAssets, useDecideCapitalisation, useDecideDisposal, useOpenDisposals,
  usePendingCapitalisations, useRequestCapitalisation, useRequestDisposal,
} from '@/hooks/useFinanceAssets'
import { useFinancialAccounts } from '@/hooks/useFinancialAccounts'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { ErrorNote, btnPrimary, btnQuiet, day, inputCls, labelCls, money } from '@/components/settings/finance/PaymentAccountsShared'
import type { FixedAssetRecordView } from '@shared/types/finance-assets'

type Section = 'register' | 'depreciation' | 'policy'
const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'register', label: 'Register' }, { id: 'depreciation', label: 'Depreciation' }, { id: 'policy', label: 'Policy' },
]

const STATUS: Record<string, { word: string; tone: StatusTone }> = {
  PENDING: { word: 'Waiting for approval', tone: 'warning' }, ACTIVE: { word: 'In use', tone: 'success' },
  FULLY_DEPRECIATED: { word: 'Fully depreciated', tone: 'info' }, DISPOSED: { word: 'Disposed of', tone: 'neutral' }, REJECTED: { word: 'Rejected', tone: 'neutral' },
}
const KIND_WORD: Record<string, string> = { PROCUREMENT: 'Bought', OPENING: 'Opening balance', DONATION: 'Donated' }
const DISPOSAL_WORD: Record<string, string> = { SALE: 'Sale', WRITE_OFF: 'Write-off', LOST: 'Lost or stolen' }
const FILTERS = [{ id: '', label: 'All' }, { id: 'ACTIVE', label: 'In use' }, { id: 'FULLY_DEPRECIATED', label: 'Fully depreciated' }, { id: 'DISPOSED', label: 'Disposed of' }]

function Summary() {
  const summary = useAssetSummary()
  const s = summary.data
  if (summary.error) return <ErrorNote error={summary.error} fallback="Could not load the totals." />
  const cells: Array<[string, string]> = s
    ? [['Assets held', s.count.toLocaleString('en-GB')], ['Cost', money(s.cost)], ['Depreciation so far', money(s.accumulatedDepreciation)], ['Worth now', money(s.carryingAmount)]]
    : []
  return (
    <dl className="grid gap-3 sm:grid-cols-4" aria-busy={summary.isLoading}>
      {cells.map(([label, value]) => (
        <div key={label} className="border border-base rounded-2xl p-4">
          <dt className="text-xs font-heading font-semibold text-muted">{label}</dt>
          <dd className="text-base font-heading font-semibold text-brand-navy">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Waiting() {
  const finance = useFinanceAccess()
  const pending = usePendingCapitalisations()
  const disposals = useOpenDisposals()
  const decideCap = useDecideCapitalisation()
  const decideDis = useDecideDisposal()
  const records = pending.data ?? []
  const open = disposals.data ?? []
  if (records.length === 0 && open.length === 0) return null
  const canDecide = finance.can('fixedAsset.approve')
  return (
    <section aria-labelledby="fa-waiting" className="space-y-3">
      <h3 id="fa-waiting" className="font-heading font-semibold text-base text-brand-navy">Waiting for approval</h3>
      <ul className="space-y-3">
        {records.map((r) => (
          <li key={r.id} className="border border-base rounded-2xl p-4 space-y-2">
            <p className="text-sm">
              <span className="font-heading font-semibold">{r.assetName}{r.assetTag ? ` (${r.assetTag})` : ''}</span>: {KIND_WORD[r.kind]}, cost {money(r.cost)}
              {Number(r.accumulatedDepreciation) > 0 && `, already depreciated ${money(r.accumulatedDepreciation)}`}. Asked {day(r.capitalisedAt)}.
            </p>
            {canDecide && <AssetDecision what={`${KIND_WORD[r.kind]} for ${r.assetName}`} pending={decideCap.isPending} error={decideCap.error} onDecide={(decision, note) => decideCap.mutate({ id: r.id, decision, note })} />}
          </li>
        ))}
        {open.map((d) => (
          <li key={d.id} className="border border-base rounded-2xl p-4 space-y-2">
            <p className="text-sm">
              <span className="font-heading font-semibold">{DISPOSAL_WORD[d.kind]}</span> on {day(d.disposalDate)}
              {d.kind === 'SALE' && `, proceeds ${money(d.proceeds)}`}. Reason: {d.reason}
            </p>
            {canDecide && <AssetDecision what={`${(DISPOSAL_WORD[d.kind] ?? 'disposal').toLowerCase()} of an asset`} pending={decideDis.isPending} error={decideDis.error} onDecide={(decision, note) => decideDis.mutate({ id: d.id, decision, note })} />}
          </li>
        ))}
      </ul>
    </section>
  )
}

function CapitaliseForm() {
  const candidates = useCapitalisableAssets(true)
  const request = useRequestCapitalisation()
  const [assetId, setAssetId] = useState('')
  const [kind, setKind] = useState<'OPENING' | 'DONATION'>('OPENING')
  const [cost, setCost] = useState('')
  const [date, setDate] = useState('')
  const [accumulated, setAccumulated] = useState('')
  const [life, setLife] = useState('')

  const submit = () => request.mutate({
    assetId, kind, cost: cost.trim(), ...(date ? { capitalisedAt: date } : {}),
    ...(kind === 'OPENING' && accumulated.trim() ? { openingAccumulated: accumulated.trim() } : {}),
    ...(kind === 'OPENING' && life.trim() ? { remainingLifeMonths: Number(life) } : {}),
  }, { onSuccess: () => { setAssetId(''); setCost(''); setDate(''); setAccumulated(''); setLife('') } })

  return (
    <form className="space-y-3 border border-base rounded-2xl p-4" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <h3 className="font-heading font-semibold text-base text-brand-navy">Put an asset the school already has on the register</h3>
      <p className="text-sm text-muted">For assets owned before this system, or given to the school. Assets the school buys join the register when their supplier invoice is approved.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label><span className={labelCls}>Asset</span>
          <select className={inputCls} value={assetId} onChange={(e) => { setAssetId(e.target.value); const a = candidates.data?.find((x) => x.id === e.target.value); if (a?.acquisitionCost && !cost) setCost(a.acquisitionCost) }} required>
            <option value="">Choose an asset</option>
            {(candidates.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}{a.assetTag ? ` (${a.assetTag})` : ''}</option>)}
          </select>
        </label>
        <label><span className={labelCls}>How it came to the school</span>
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as 'OPENING' | 'DONATION')}>
            <option value="OPENING">Owned before this system (opening balance)</option>
            <option value="DONATION">Given to the school (donation)</option>
          </select>
        </label>
        <label><span className={labelCls}>Cost (MWK)</span><input className={inputCls} inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} required /></label>
        <label><span className={labelCls}>Date it joins the books (optional)</span><input className={inputCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        {kind === 'OPENING' && (
          <>
            <label><span className={labelCls}>Depreciation already taken (MWK, optional)</span><input className={inputCls} inputMode="decimal" value={accumulated} onChange={(e) => setAccumulated(e.target.value)} /></label>
            <label><span className={labelCls}>Months of life left (optional)</span><input className={inputCls} inputMode="numeric" value={life} onChange={(e) => setLife(e.target.value)} /></label>
          </>
        )}
      </div>
      <ErrorNote error={request.error} fallback="Could not send the request." />
      <button type="submit" className={btnPrimary} disabled={request.isPending || !assetId || !cost.trim()}>
        {request.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Send for approval
      </button>
    </form>
  )
}

function DisposeForm({ record, onDone }: { record: FixedAssetRecordView; onDone: () => void }) {
  const request = useRequestDisposal()
  const accounts = useFinancialAccounts()
  const [kind, setKind] = useState<'SALE' | 'WRITE_OFF' | 'LOST'>('SALE')
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [proceeds, setProceeds] = useState('')
  const [accountId, setAccountId] = useState('')
  const [reason, setReason] = useState('')
  const active = (accounts.data ?? []).filter((a) => a.status === 'ACTIVE')
  const sale = kind === 'SALE'
  const submit = () => request.mutate({
    recordId: record.id, kind, disposalDate: date, reason: reason.trim(),
    ...(sale && proceeds.trim() ? { proceeds: proceeds.trim() } : {}), ...(sale && Number(proceeds) > 0 && accountId ? { financialAccountId: accountId } : {}),
  }, { onSuccess: onDone })
  return (
    <form className="space-y-3 border border-base rounded-2xl p-4" onSubmit={(e) => { e.preventDefault(); submit() }} aria-label={`Dispose of ${record.assetName}`}>
      <p className="text-sm font-heading font-semibold text-brand-navy">Dispose of {record.assetName}. It is worth {money(record.carryingAmount)} now.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label><span className={labelCls}>What happened</span>
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="SALE">Sold</option><option value="WRITE_OFF">Written off (broken, scrapped)</option><option value="LOST">Lost or stolen</option>
          </select>
        </label>
        <label><span className={labelCls}>Date</span><input className={inputCls} type="date" value={date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} required /></label>
        {sale && (
          <>
            <label><span className={labelCls}>Money received (MWK)</span><input className={inputCls} inputMode="decimal" value={proceeds} onChange={(e) => setProceeds(e.target.value)} /></label>
            <label><span className={labelCls}>Paid into</span>
              <select className={inputCls} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">Choose an account</option>
                {active.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
              </select>
            </label>
          </>
        )}
      </div>
      <label className="block"><span className={labelCls}>Reason</span><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required /></label>
      <ErrorNote error={request.error} fallback="Could not send the request." />
      <div className="flex gap-2">
        <button type="submit" className={btnPrimary} disabled={request.isPending || reason.trim().length < 3}>
          {request.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Send for approval
        </button>
        <button type="button" className={btnQuiet} onClick={onDone}>Cancel</button>
      </div>
    </form>
  )
}

function Register() {
  const finance = useFinanceAccess()
  const [filter, setFilter] = useState('')
  const records = useAssetRecords(filter)
  const [disposing, setDisposing] = useState<string | null>(null)
  const rows = useMemo(() => records.data ?? [], [records.data])
  const canManage = finance.can('fixedAsset.manage')

  return (
    <div className="space-y-6">
      <Summary />
      <Waiting />
      <section aria-labelledby="fa-register" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="fa-register" className="font-heading font-semibold text-base text-brand-navy">Register</h3>
          <div role="group" aria-label="Show" className="flex gap-2">
            {FILTERS.map((f) => <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} className={`${btnQuiet} ${filter === f.id ? 'bg-page' : ''}`}>{f.label}</button>)}
          </div>
        </div>
        <ErrorNote error={records.error} fallback="Could not load the register." />
        {records.isLoading && <div aria-busy="true" aria-label="Loading the register" className="h-24 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />}
        {records.data && rows.length === 0 && <p className="text-sm text-muted">Nothing on the register yet.</p>}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Fixed asset register</caption>
              <thead>
                <tr className="text-left text-xs font-heading font-semibold text-muted">
                  <th scope="col" className="py-2 pr-3">Asset</th><th scope="col" className="py-2 pr-3">How it came</th><th scope="col" className="py-2 pr-3">Cost</th>
                  <th scope="col" className="py-2 pr-3">Depreciation</th><th scope="col" className="py-2 pr-3">Worth now</th><th scope="col" className="py-2 pr-3">Status</th>
                  <th scope="col" className="py-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const s = STATUS[r.status] ?? { word: r.status, tone: 'neutral' as StatusTone }
                  return (
                    <tr key={r.id} className="border-t border-base align-top">
                      <th scope="row" className="py-2 pr-3 text-left font-normal">{r.assetName}{r.assetTag && <span className="block text-xs text-muted">{r.assetTag}</span>}</th>
                      <td className="py-2 pr-3">{KIND_WORD[r.kind]}<span className="block text-xs text-muted">{day(r.capitalisedAt)}</span></td>
                      <td className="py-2 pr-3 whitespace-nowrap">{money(r.cost)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{money(r.accumulatedDepreciation)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{money(r.carryingAmount)}</td>
                      <td className="py-2 pr-3"><StatusText tone={s.tone}>{s.word}</StatusText></td>
                      <td className="py-2">
                        {canManage && (r.status === 'ACTIVE' || r.status === 'FULLY_DEPRECIATED') && !r.disposal && (
                          <button type="button" className={btnQuiet} aria-label={`Dispose of ${r.assetName}`} onClick={() => setDisposing(r.id)}>Dispose</button>
                        )}
                        {r.disposal && r.disposal.status === 'REQUESTED' && <span className="text-xs text-muted">Disposal waiting</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {disposing && rows.find((r) => r.id === disposing) && <DisposeForm record={rows.find((r) => r.id === disposing)!} onDone={() => setDisposing(null)} />}
      </section>
      {canManage && <CapitaliseForm />}
    </div>
  )
}

export function FixedAssetsTab() {
  const [section, setSection] = useState<Section>('register')
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted max-w-prose">
        What the school owns and what it is worth. Assets the school buys join the register when their supplier invoice is approved. Finance asks and High Rank approves;
        the same person cannot do both.
      </p>
      <div role="group" aria-label="Fixed assets section" className="flex flex-wrap gap-2">
        {SECTIONS.map((s) => <button key={s.id} type="button" aria-pressed={section === s.id} onClick={() => setSection(s.id)} className={`${btnQuiet} ${section === s.id ? 'bg-page' : ''}`}>{s.label}</button>)}
      </div>
      {section === 'register' && <Register />}
      {section === 'depreciation' && <FixedAssetDepreciation />}
      {section === 'policy' && <FixedAssetPolicyPanel />}
    </div>
  )
}
