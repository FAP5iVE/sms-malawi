'use client'

/**
 * apps/web/src/components/finances/FixedAssetPolicyPanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-05 (fixed assets: the depreciation policy).
 * [PURPOSE]: The capitalisation threshold and each category's depreciation rule. The policy the school starts with is a default
 *   the owner has not yet confirmed, and the screen says so. Finance proposes a revision; High Rank approves it (never the
 *   proposer). A revision applies to assets capitalised afterwards: assets already on the register keep the terms they were given.
 */

import { useMemo, useState } from 'react'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import { AssetDecision } from '@/components/finances/AssetDecision'
import { useAssetPolicies, useDecideAssetPolicy, useProposeAssetPolicy } from '@/hooks/useFinanceAssets'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { ErrorNote, btnPrimary, day, inputCls, labelCls, money } from '@/components/settings/finance/PaymentAccountsShared'
import { DEPRECIATION_METHODS, FIXED_ASSET_CATEGORIES, type DepreciationRule, type FixedAssetPolicyView } from '@shared/types/finance-assets'

const CATEGORY_LABEL: Record<string, string> = {
  FURNITURE: 'Furniture', IT_EQUIPMENT: 'IT equipment', LAB_EQUIPMENT: 'Lab equipment', SPORTS_EQUIPMENT: 'Sports equipment',
  KITCHEN_EQUIPMENT: 'Kitchen equipment', VEHICLE: 'Vehicles', MAINTENANCE_TOOL: 'Maintenance tools', OTHER: 'Other',
}
const METHOD_LABEL: Record<string, string> = { STRAIGHT_LINE: 'Straight line', REDUCING_BALANCE: 'Reducing balance' }
const STATUS_TONE: Record<string, { word: string; tone: StatusTone }> = {
  ACTIVE: { word: 'In use', tone: 'success' }, PROPOSED: { word: 'Waiting for approval', tone: 'warning' },
  SUPERSEDED: { word: 'Replaced', tone: 'neutral' }, REJECTED: { word: 'Rejected', tone: 'neutral' },
}

type RuleDraft = { method: string; usefulLifeMonths: string; annualRatePercent: string; residualPercent: string }

const draftOf = (rule: DepreciationRule | undefined): RuleDraft => ({
  method: rule?.method ?? 'STRAIGHT_LINE', usefulLifeMonths: String(rule?.usefulLifeMonths ?? 60),
  annualRatePercent: rule?.annualRatePercent === undefined ? '' : String(rule.annualRatePercent), residualPercent: String(rule?.residualPercent ?? 0),
})

function RulesTable({ rules }: { rules: FixedAssetPolicyView['rules'] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Depreciation rule for each category</caption>
        <thead>
          <tr className="text-left text-xs font-heading font-semibold text-muted">
            <th scope="col" className="py-2 pr-3">Category</th><th scope="col" className="py-2 pr-3">Method</th>
            <th scope="col" className="py-2 pr-3">Life</th><th scope="col" className="py-2">Kept at the end</th>
          </tr>
        </thead>
        <tbody>
          {FIXED_ASSET_CATEGORIES.map((c) => {
            const r = rules[c]
            return (
              <tr key={c} className="border-t border-base">
                <th scope="row" className="py-2 pr-3 text-left font-normal">{CATEGORY_LABEL[c]}</th>
                <td className="py-2 pr-3">{r ? METHOD_LABEL[r.method] : ''}{r?.method === 'REDUCING_BALANCE' && ` (${r.annualRatePercent}% a year)`}</td>
                <td className="py-2 pr-3">{r ? `${r.usefulLifeMonths} months` : ''}</td>
                <td className="py-2">{r ? `${r.residualPercent}% of cost` : ''}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function ProposeForm({ active }: { active: FixedAssetPolicyView | undefined }) {
  const propose = useProposeAssetPolicy()
  const [label, setLabel] = useState('')
  const [threshold, setThreshold] = useState(active?.capitalisationThreshold ?? '100000.00')
  const [reason, setReason] = useState('')
  const [rules, setRules] = useState<Record<string, RuleDraft>>(() => Object.fromEntries(FIXED_ASSET_CATEGORIES.map((c) => [c, draftOf(active?.rules[c])])))
  const set = (c: string, patch: Partial<RuleDraft>) => setRules((prev) => ({ ...prev, [c]: { ...prev[c]!, ...patch } }))

  const submit = () => {
    const body = Object.fromEntries(FIXED_ASSET_CATEGORIES.map((c) => {
      const r = rules[c]!
      return [c, {
        method: r.method, usefulLifeMonths: Number(r.usefulLifeMonths), residualPercent: Number(r.residualPercent),
        ...(r.method === 'REDUCING_BALANCE' ? { annualRatePercent: Number(r.annualRatePercent) } : {}),
      }]
    }))
    propose.mutate({ label: label.trim(), capitalisationThreshold: threshold.trim(), rules: body, reason: reason.trim() || undefined }, { onSuccess: () => { setLabel(''); setReason('') } })
  }

  return (
    <form className="space-y-4 border border-base rounded-2xl p-4" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <h4 className="font-heading font-semibold text-sm text-brand-navy">Propose a new revision</h4>
      <div className="grid gap-3 sm:grid-cols-2">
        <label><span className={labelCls}>Name of this revision</span><input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} required /></label>
        <label><span className={labelCls}>Capitalise items costing at least (MWK)</span><input className={inputCls} inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} required /></label>
      </div>
      <div className="space-y-3">
        {FIXED_ASSET_CATEGORIES.map((c) => {
          const r = rules[c]!
          return (
            <fieldset key={c} className="grid gap-3 sm:grid-cols-4 items-end">
              <legend className="sr-only">{CATEGORY_LABEL[c]}</legend>
              <p className="text-sm font-heading font-semibold text-brand-navy sm:self-center">{CATEGORY_LABEL[c]}</p>
              <label><span className={labelCls}>Method</span>
                <select className={inputCls} value={r.method} onChange={(e) => set(c, { method: e.target.value })} aria-label={`${CATEGORY_LABEL[c]} method`}>
                  {DEPRECIATION_METHODS.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
                </select>
              </label>
              <label><span className={labelCls}>Life (months)</span>
                <input className={inputCls} inputMode="numeric" value={r.usefulLifeMonths} onChange={(e) => set(c, { usefulLifeMonths: e.target.value })} aria-label={`${CATEGORY_LABEL[c]} life in months`} />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label><span className={labelCls}>Kept (%)</span>
                  <input className={inputCls} inputMode="decimal" value={r.residualPercent} onChange={(e) => set(c, { residualPercent: e.target.value })} aria-label={`${CATEGORY_LABEL[c]} percent kept at the end`} />
                </label>
                {r.method === 'REDUCING_BALANCE' && (
                  <label><span className={labelCls}>Rate (%/yr)</span>
                    <input className={inputCls} inputMode="decimal" value={r.annualRatePercent} onChange={(e) => set(c, { annualRatePercent: e.target.value })} aria-label={`${CATEGORY_LABEL[c]} yearly rate`} />
                  </label>
                )}
              </div>
            </fieldset>
          )
        })}
      </div>
      <label className="block"><span className={labelCls}>Why this change (optional)</span><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></label>
      <ErrorNote error={propose.error} fallback="Could not send the policy." />
      <button type="submit" className={btnPrimary} disabled={propose.isPending || label.trim().length < 2}>Send for approval</button>
    </form>
  )
}

export function FixedAssetPolicyPanel() {
  const finance = useFinanceAccess()
  const policies = useAssetPolicies()
  const decide = useDecideAssetPolicy()
  const list = useMemo(() => policies.data ?? [], [policies.data])
  const active = list.find((p) => p.status === 'ACTIVE')
  const waiting = list.find((p) => p.status === 'PROPOSED')

  return (
    <div className="space-y-6">
      <ErrorNote error={policies.error} fallback="Could not load the policy." />
      {policies.isLoading && <div aria-busy="true" aria-label="Loading the policy" className="h-24 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />}

      {active && (
        <section aria-labelledby="fp-active" className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 id="fp-active" className="font-heading font-semibold text-base text-brand-navy">In use: revision {active.revision}, {active.label}</h3>
            <StatusText tone="success">In use</StatusText>
          </div>
          {/DEFAULT/i.test(active.label) && (
            <p role="note" className="text-sm text-body border border-base rounded-2xl p-3">
              These are starting figures chosen by the people who built the system, not figures the school has confirmed. Have the accountant check them,
              then propose a revision below.
            </p>
          )}
          <p className="text-sm text-body">Items costing {money(active.capitalisationThreshold)} or more are capitalised and depreciated. Cheaper items stay in expenses.</p>
          <RulesTable rules={active.rules} />
        </section>
      )}

      {waiting && (
        <section aria-labelledby="fp-waiting" className="space-y-3 border border-base rounded-2xl p-4">
          <h3 id="fp-waiting" className="font-heading font-semibold text-base text-brand-navy">Waiting for approval: revision {waiting.revision}, {waiting.label}</h3>
          <p className="text-sm text-body">Threshold {money(waiting.capitalisationThreshold)}. Proposed {day(waiting.proposedAt)}.{waiting.reason ? ` Reason: ${waiting.reason}` : ''}</p>
          <RulesTable rules={waiting.rules} />
          {finance.can('fixedAsset.approve') && (
            <AssetDecision what={`policy revision ${waiting.revision}`} pending={decide.isPending} error={decide.error}
              onDecide={(decision, note) => decide.mutate({ id: waiting.id, decision, note })} />
          )}
        </section>
      )}

      {finance.can('fixedAsset.manage') && !waiting && policies.data && <ProposeForm key={active?.id ?? 'none'} active={active} />}
      {finance.can('fixedAsset.manage') && waiting && <p className="text-sm text-muted">A revision is already waiting for approval. Decide it before proposing another.</p>}

      {list.some((p) => p.status === 'SUPERSEDED' || p.status === 'REJECTED') && (
        <section aria-labelledby="fp-history" className="space-y-2">
          <h3 id="fp-history" className="font-heading font-semibold text-base text-brand-navy">Earlier revisions</h3>
          <ul className="text-sm space-y-1">
            {list.filter((p) => p.status === 'SUPERSEDED' || p.status === 'REJECTED').map((p) => (
              <li key={p.id} className="flex flex-wrap gap-x-3">
                <span>Revision {p.revision}, {p.label}</span>
                <StatusText tone={STATUS_TONE[p.status]!.tone}>{STATUS_TONE[p.status]!.word}</StatusText>
                {p.decisionNote && <span className="text-muted">{p.decisionNote}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
