'use client'

/**
 * apps/web/src/components/finances/StockValueTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-06 (inventory valuation).
 * [PURPOSE]: Accounting, Stock value. What the stores hold, in money, next to what the ledger says; goods received and not yet
 *   invoiced; the costing method; and the opening valuation of stock that has no value yet. Quantities still come from the stock
 *   screens. Nothing on this screen moves stock. Stock is valued only while the new expenses process is switched on.
 * [API]: see hooks/useFinanceStockValue.ts
 */

import { useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { StatusText } from '@/components/shared/StatusText'
import { AssetDecision } from '@/components/finances/AssetDecision'
import {
  useDecideStockPolicy, useGrni, usePostOpeningValuation, useProposeStockPolicy, useStockPolicies, useStockValueReport, useUnvaluedStock,
} from '@/hooks/useFinanceStockValue'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { ErrorNote, btnPrimary, day, inputCls, labelCls, money } from '@/components/settings/finance/PaymentAccountsShared'
import { COSTING_METHODS, COSTING_SCOPES, type CostingMethod, type CostingScope } from '@shared/types/finance-assets'

const METHOD_WORD: Record<string, string> = { WEIGHTED_AVERAGE: 'Weighted average', FIFO: 'First in, first out' }
const SCOPE_WORD: Record<string, string> = { ALL: 'All items', CATEGORIES: 'Chosen categories only' }

function Report() {
  const report = useStockValueReport()
  const r = report.data
  return (
    <section aria-labelledby="sv-report" className="space-y-3">
      <h3 id="sv-report" className="font-heading font-semibold text-base text-brand-navy">What the stores hold</h3>
      <ErrorNote error={report.error} fallback="Could not load the stock value." />
      {report.isLoading && <div aria-busy="true" aria-label="Loading the stock value" className="h-24 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />}
      {r && (
        <>
          <dl className="grid gap-3 sm:grid-cols-3">
            <div className="border border-base rounded-2xl p-4"><dt className="text-xs font-heading font-semibold text-muted">Stock is worth</dt><dd className="text-base font-heading font-semibold text-brand-navy">{money(r.totalValue)}</dd></div>
            <div className="border border-base rounded-2xl p-4"><dt className="text-xs font-heading font-semibold text-muted">The ledger holds</dt><dd className="text-base font-heading font-semibold text-brand-navy">{money(r.ledgerBalance)}</dd></div>
            <div className="border border-base rounded-2xl p-4">
              <dt className="text-xs font-heading font-semibold text-muted">Difference</dt>
              <dd className="text-base font-heading font-semibold text-brand-navy">{money(r.difference)} {Number(r.difference) === 0 ? <StatusText tone="success">Agrees</StatusText> : <StatusText tone="warning">Differs</StatusText>}</dd>
            </div>
          </dl>
          <p className="text-sm text-muted">Costing method: {METHOD_WORD[r.method]}{r.policyRevision === 0 ? ' (no policy approved yet; nothing is valued until one is)' : `, policy revision ${r.policyRevision}`}.</p>
          {r.unvaluedItems > 0 && (
            <p role="note" className="text-sm text-body border border-base rounded-2xl p-3">
              {r.unvaluedItems} item{r.unvaluedItems === 1 ? ' has' : 's have'} stock with no value yet, so the total is understated. High Rank can value it under Opening valuation below.
            </p>
          )}
          {r.rows.length === 0 ? <p className="text-sm text-muted">No stock has been valued yet.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Stock value by item</caption>
                <thead>
                  <tr className="text-left text-xs font-heading font-semibold text-muted">
                    <th scope="col" className="py-2 pr-3">Item</th><th scope="col" className="py-2 pr-3">In stock</th><th scope="col" className="py-2 pr-3">Valued</th>
                    <th scope="col" className="py-2 pr-3">Cost each</th><th scope="col" className="py-2">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {r.rows.map((row) => (
                    <tr key={row.itemId} className="border-t border-base">
                      <th scope="row" className="py-2 pr-3 text-left font-normal">{row.name}<span className="block text-xs text-muted">{row.itemCode}{row.category ? `, ${row.category}` : ''}</span></th>
                      <td className="py-2 pr-3 whitespace-nowrap">{row.quantity} {row.unitOfMeasure}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{row.valuedQuantity} {row.unvalued && <StatusText tone="warning">Part has no value</StatusText>}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{money(row.unitCost)}</td>
                      <td className="py-2 whitespace-nowrap">{money(row.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  )
}

function Grni() {
  const grni = useGrni()
  const g = grni.data
  return (
    <section aria-labelledby="sv-grni" className="space-y-3">
      <h3 id="sv-grni" className="font-heading font-semibold text-base text-brand-navy">Received, not yet invoiced</h3>
      <p className="text-sm text-muted max-w-prose">Stock the school has received but the supplier has not invoiced. It is owed, so it sits in the books until the invoice is approved.</p>
      <ErrorNote error={grni.error} fallback="Could not load the goods not yet invoiced." />
      {g && g.open.length === 0 && <p className="text-sm text-muted">Nothing is waiting for an invoice.</p>}
      {g && g.open.length > 0 && (
        <>
          <p className="text-sm text-body">Total waiting: {money(g.totalOpen)}.</p>
          <ul className="space-y-1 text-sm">
            {g.open.map((o) => <li key={o.goodsReceiptLineId}>{o.itemName}: {money(Number(o.accruedAmount) - Number(o.clearedAmount))} still to be invoiced, received {day(o.createdAt)}</li>)}
          </ul>
        </>
      )}
    </section>
  )
}

function Policy() {
  const finance = useFinanceAccess()
  const policies = useStockPolicies()
  const propose = useProposeStockPolicy()
  const decide = useDecideStockPolicy()
  const list = useMemo(() => policies.data ?? [], [policies.data])
  const active = list.find((p) => p.status === 'ACTIVE')
  const waiting = list.find((p) => p.status === 'PROPOSED')
  const [label, setLabel] = useState('')
  const [method, setMethod] = useState<CostingMethod>('WEIGHTED_AVERAGE')
  const [scope, setScope] = useState<CostingScope>('ALL')
  const [categories, setCategories] = useState('')

  const submit = () => propose.mutate({
    label: label.trim(), method, scope,
    ...(scope === 'CATEGORIES' ? { categories: categories.split(',').map((c) => c.trim()).filter(Boolean) } : {}),
  }, { onSuccess: () => { setLabel(''); setCategories('') } })

  return (
    <section aria-labelledby="sv-policy" className="space-y-3">
      <h3 id="sv-policy" className="font-heading font-semibold text-base text-brand-navy">Costing policy</h3>
      <ErrorNote error={policies.error} fallback="Could not load the policy." />
      {active && (
        <>
          <p className="text-sm text-body">
            In use: revision {active.revision}, {active.label}. {METHOD_WORD[active.method]}. {SCOPE_WORD[active.scope]}{active.categories.length > 0 ? `: ${active.categories.join(', ')}` : ''}.
          </p>
          {/DEFAULT/i.test(active.label) && (
            <p role="note" className="text-sm text-body border border-base rounded-2xl p-3">
              This is a starting choice made by the people who built the system, not one the school has confirmed. Have the accountant check it, then propose a revision.
              A change applies to later stock movements only; what was already valued is not recalculated.
            </p>
          )}
        </>
      )}
      {waiting && (
        <div className="border border-base rounded-2xl p-4 space-y-2">
          <p className="text-sm">Waiting for approval: revision {waiting.revision}, {waiting.label}. {METHOD_WORD[waiting.method]}. {SCOPE_WORD[waiting.scope]}{waiting.categories.length > 0 ? `: ${waiting.categories.join(', ')}` : ''}.</p>
          {finance.can('stockValue.approve') && (
            <AssetDecision what={`costing policy revision ${waiting.revision}`} pending={decide.isPending} error={decide.error}
              onDecide={(decision, note) => decide.mutate({ id: waiting.id, decision, note })} />
          )}
        </div>
      )}
      {finance.can('stockValue.manage') && !waiting && policies.data && (
        <form className="space-y-3 border border-base rounded-2xl p-4" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <h4 className="font-heading font-semibold text-sm text-brand-navy">Propose a new revision</h4>
          <div className="grid gap-3 sm:grid-cols-3">
            <label><span className={labelCls}>Name of this revision</span><input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} required /></label>
            <label><span className={labelCls}>Costing method</span>
              <select className={inputCls} value={method} onChange={(e) => setMethod(e.target.value as CostingMethod)}>{COSTING_METHODS.map((m) => <option key={m} value={m}>{METHOD_WORD[m]}</option>)}</select>
            </label>
            <label><span className={labelCls}>Which items</span>
              <select className={inputCls} value={scope} onChange={(e) => setScope(e.target.value as CostingScope)}>{COSTING_SCOPES.map((s) => <option key={s} value={s}>{SCOPE_WORD[s]}</option>)}</select>
            </label>
          </div>
          {scope === 'CATEGORIES' && <label className="block"><span className={labelCls}>Categories, separated by commas</span><input className={inputCls} value={categories} onChange={(e) => setCategories(e.target.value)} /></label>}
          <ErrorNote error={propose.error} fallback="Could not send the policy." />
          <button type="submit" className={btnPrimary} disabled={propose.isPending || label.trim().length < 2}>Send for approval</button>
        </form>
      )}
    </section>
  )
}

function Opening() {
  const finance = useFinanceAccess()
  const unvalued = useUnvaluedStock()
  const post = usePostOpeningValuation()
  const [costs, setCosts] = useState<Record<string, string>>({})
  if (!finance.can('stockValue.approve')) return null
  const rows = unvalued.data ?? []
  const lines = rows.filter((r) => Number(costs[r.itemId]) > 0).map((r) => ({ itemId: r.itemId, unitCost: costs[r.itemId]!.trim() }))
  return (
    <section aria-labelledby="sv-opening" className="space-y-3">
      <h3 id="sv-opening" className="font-heading font-semibold text-base text-brand-navy">Opening valuation</h3>
      <p className="text-sm text-muted max-w-prose">
        Stock that was on the shelves before valuation began has no value. Give a cost for each item you want to value; the whole unvalued quantity is valued at that cost
        and the amount goes to opening balance equity. Items you leave blank stay unvalued.
      </p>
      <ErrorNote error={unvalued.error} fallback="Could not load the unvalued stock." />
      {unvalued.data && rows.length === 0 && <p className="text-sm text-muted">All stock has a value.</p>}
      {rows.length > 0 && (
        <form onSubmit={(e) => { e.preventDefault(); post.mutate(lines, { onSuccess: () => setCosts({}) }) }} className="space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Stock with no value yet</caption>
              <thead><tr className="text-left text-xs font-heading font-semibold text-muted"><th scope="col" className="py-2 pr-3">Item</th><th scope="col" className="py-2 pr-3">No value yet</th><th scope="col" className="py-2">Cost each (MWK)</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.itemId} className="border-t border-base">
                    <th scope="row" className="py-2 pr-3 text-left font-normal">{r.name}<span className="block text-xs text-muted">{r.itemCode}</span></th>
                    <td className="py-2 pr-3 whitespace-nowrap">{r.unvaluedQuantity} {r.unitOfMeasure}</td>
                    <td className="py-2"><input className={inputCls} inputMode="decimal" aria-label={`Cost each for ${r.name}`} value={costs[r.itemId] ?? ''} onChange={(e) => setCosts((c) => ({ ...c, [r.itemId]: e.target.value }))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ErrorNote error={post.error} fallback="Could not post the opening valuation." />
          <button type="submit" className={btnPrimary} disabled={post.isPending || lines.length === 0}>
            {post.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Post opening valuation ({lines.length} item{lines.length === 1 ? '' : 's'})
          </button>
        </form>
      )}
    </section>
  )
}

export function StockValueTab() {
  return (
    <div className="space-y-8">
      <p className="text-sm text-muted max-w-prose">
        What the stores hold, in money. Quantities come from the stock screens; this screen adds their value and checks it against the ledger. Stock is valued only while
        the new expenses process is switched on.
      </p>
      <Report />
      <Grni />
      <Policy />
      <Opening />
    </div>
  )
}
