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
  const termRange = useViewingTermRange()
  const [from,  setFrom]  = useState(() => termRange?.start ?? `${new Date().getFullYear()}-01-01`)
  const [to,    setTo]    = useState(() => termRange?.end ?? new Date().toISOString().slice(0, 10))
  const [lines, setLines] = useState<LedgerLine[]>([])
  const [loading, setLoading] = useState(false)

  // [BUGFIX — ERR-9, 2026-09-16] Two compounding issues:
  //   1. `code` is a free-text input with no non-empty guard. Clearing it
  //      (select-all + delete, then clicking Load Ledger — exactly what
  //      the Sentry breadcrumbs for this show) produced a request to
  //      `/finances/accounting/ledger/` — no code segment at all — which
  //      doesn't match this app's `/ledger/:code` route and fell through
  //      to the global "Route not found." 404 handler instead of ever
  //      reaching accountingService.ts's real validation.
  //   2. This function had no `.catch()` of its own, and its one caller
  //      (the button below) doesn't await it either — so that 404 (or any
  //      other failure) surfaced only as an unhandled promise rejection,
  //      never shown to the person who clicked the button. Same silent-
  //      failure shape as usePayroll.ts's downloadPayslip() had.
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
          <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Account code</label>
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="1000"
            className="min-h-11 border border-base rounded-xl px-3 text-sm bg-page text-body w-28 focus:outline-none focus:ring-2 focus:ring-brand-teal/25" />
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