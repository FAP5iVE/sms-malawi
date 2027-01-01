'use client'

/**
 * apps/web/src/components/finances/AccountingLedgerTab.tsx — Phase D6
 *
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R9 — Finance I: Invoicing, Fees & the Accounting Ledger
 *   Reconnection
 * [PURPOSE]: Fixed a build-breaking import — `apiClient` has never existed
 *   as an export of `@/lib/api-client`; the real, canonical singleton is
 *   `apiFetch` (sms-erp-backend Rule 2). Discovered while implementing
 *   this phase's own headline acceptance criterion (a recorded payment
 *   must produce a posting visible here, in the same request cycle) —
 *   this component could not compile, let alone display anything, before
 *   this fix. The three routes it calls (`/finances/accounting/
 *   income-statement`, `/trial-balance`, `/ledger/:code`) are added to
 *   finances.ts in this same phase; the ledger-computation logic itself
 *   (accountingService.ts) was already correct and is unchanged.
 * [DEPENDS ON]: W/lib/api-client.ts (apiFetch), finances.ts's new
 *   /accounting/* routes
 *
 * Double-entry accounting UI rendered inside the Finances page.
 *
 * Sub-tabs:
 *   Income Statement  — revenue vs expenses for a selected period
 *   Trial Balance     — all accounts with debit/credit totals
 *   Account Ledger    — drill-down into a single account's transactions
 */

import { useState }                    from 'react'
import { useViewingTermRange }          from '@/hooks/useViewingPeriod'
import { useChartAccounts }             from '@/hooks/useFinanceLedger'
import { toast }                       from 'sonner'
import { TrendingUp, Scale, BookOpen, Landmark, Banknote, Hourglass } from 'lucide-react'
import { ModuleTabs }                  from '@/components/shared/ModuleTabs'
import { apiFetch, ApiError }          from '@/lib/api-client'
import { formatMWK }                   from '@shared/constants/malawi'
import type { LedgerLine }          from '@/server/services/accountingService'
import {
  AgeingPanel, BalanceSheetPanel, CashFlowPanel, IncomeStatementPanel, TrialBalancePanel,
}                                      from '@/components/finances/LedgerStatements'

type SubTab = 'trial' | 'income' | 'balance' | 'cash' | 'ageing' | 'ledger'

// [P8-01] The statements are read from the ledger (ledgerStatementService); the account ledger drill-down is unchanged.
const TABS = [
  { id: 'trial'   as SubTab, label: 'Trial balance',    icon: Scale        },
  { id: 'income'  as SubTab, label: 'Income statement', icon: TrendingUp   },
  { id: 'balance' as SubTab, label: 'Balance sheet',    icon: Landmark     },
  { id: 'cash'    as SubTab, label: 'Cash flow',        icon: Banknote     },
  { id: 'ageing'  as SubTab, label: 'Ageing',           icon: Hourglass    },
  { id: 'ledger'  as SubTab, label: 'Account ledger',   icon: BookOpen     },
]

// ─────────────────────────────────────────────────────────────────────────────
// ACCOUNT LEDGER PANEL
// ─────────────────────────────────────────────────────────────────────────────

function AccountLedgerPanel() {
  const [code,  setCode]  = useState('1000')
  // Closed accounts stay in the list: their history is still read here.
  const chart = useChartAccounts({ includeInactive: true })
  const accounts = chart.data?.accounts ?? []
  const termRange = useViewingTermRange()
  const [from,  setFrom]  = useState(() => termRange?.start ?? `${new Date().getFullYear()}-01-01`)
  const [to,    setTo]    = useState(() => termRange?.end ?? new Date().toISOString().slice(0, 10))
  const [lines, setLines] = useState<LedgerLine[]>([])
  const [loading, setLoading] = useState(false)

  // [ERR-9] An empty code would ask for a route that does not exist, and the button does not await this: say what went wrong.
  async function load() {
    const trimmedCode = code.trim()
    if (!trimmedCode) {
      toast.error('Enter an account code before loading the ledger.')
      return
    }
    setLoading(true)
    try {
      const data = await apiFetch<LedgerLine[]>(
        `/finances/accounting/ledger/${encodeURIComponent(trimmedCode)}?from=${from}&to=${to}`,
      )
      setLines(data)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not load the account ledger.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-end gap-4 flex-wrap">
        <div>
          <label htmlFor="ledger-account" className="block text-xs font-heading font-semibold text-muted mb-1.5">Account</label>
          <select id="ledger-account" value={code} onChange={(e) => { setCode(e.target.value); setLines([]) }}
            className="min-h-11 border border-base rounded-xl px-3 text-sm bg-page text-body w-72 max-w-full focus:outline-none focus:ring-2 focus:ring-brand-teal/25">
            {!accounts.some((a) => a.code === code) && <option value={code}>{chart.isLoading ? 'Loading accounts…' : code}</option>}
            {accounts.map((a) => (
              <option key={a.code} value={a.code}>{a.code} {a.name}{a.isActive ? '' : ' (closed)'}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-heading font-semibold text-muted mb-1.5">From</label>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)}
            className="min-h-11 border border-base rounded-xl px-3 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25" />
        </div>
        <div>
          <label className="block text-xs font-heading font-semibold text-muted mb-1.5">To</label>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)}
            className="min-h-11 border border-base rounded-xl px-3 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25" />
        </div>
        <button type="button" onClick={load} disabled={loading || !code.trim()}
          className="min-h-11 px-5 rounded-xl text-sm font-heading font-semibold bg-brand-deep text-white hover:brightness-110 transition-colors disabled:opacity-60">
          {loading ? 'Loading…' : 'Load Ledger'}
        </button>
      </div>

      {lines.length > 0 && (
        <div className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-page border-b border-base">
                  {['Date', 'Reference', 'Description', 'Debit', 'Credit', 'Balance'].map((h) => (
                    <th key={h} className="px-4 py-3 text-left text-xs font-heading font-semibold text-muted ">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-base">
                {lines.map((l, i) => (
                  <tr key={i} className="hover:bg-page transition-colors">
                    <td className="px-4 py-3 text-xs text-muted whitespace-nowrap">
                      {new Date(l.date).toLocaleDateString('en-GB')}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{l.reference}</td>
                    <td className="px-4 py-3 text-muted max-w-50 truncate">{l.description}</td>
                    <td className="px-4 py-3 text-right tabular text-emerald-700">
                      {l.debit > 0 ? formatMWK(l.debit) : '—'}
                    </td>
                    <td className="px-4 py-3 text-right tabular text-tone-coral">
                      {l.credit > 0 ? formatMWK(l.credit) : '—'}
                    </td>
                    <td className={`px-4 py-3 text-right tabular font-semibold ${l.balance >= 0 ? 'text-body' : 'text-tone-coral'}`}>
                      {formatMWK(Math.abs(l.balance))}{l.balance < 0 ? ' (Cr)' : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {lines.length === 0 && !loading && (
        <div className="text-center py-12 text-muted text-sm border border-dashed border-base rounded-xl">
          Enter an account code and date range, then click Load Ledger.
        </div>
      )}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// ACCOUNTING LEDGER TAB (root export)
// ─────────────────────────────────────────────────────────────────────────────

export function AccountingLedgerTab() {
  const [subTab, setSubTab] = useState<SubTab>('trial')

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-heading font-bold text-xl text-brand-navy flex items-center gap-2">
          <Scale className="w-5 h-5" aria-hidden />
          Accounting ledger
        </h2>
        <p className="text-sm text-muted mt-0.5">
          Statements read from the ledger: trial balance, income statement, balance sheet, cash flow and ageing, with the account ledger to look behind them.
        </p>
      </div>

      <ModuleTabs<SubTab>
        tabs={TABS}
        active={subTab}
        onChange={setSubTab}
        variant="underline"
        id="accounting-tabs"
      />

      {subTab === 'trial'   && <TrialBalancePanel />}
      {subTab === 'income'  && <IncomeStatementPanel />}
      {subTab === 'balance' && <BalanceSheetPanel />}
      {subTab === 'cash'    && <CashFlowPanel />}
      {subTab === 'ageing'  && <AgeingPanel />}
      {subTab === 'ledger'  && <AccountLedgerPanel />}
    </div>
  )
}