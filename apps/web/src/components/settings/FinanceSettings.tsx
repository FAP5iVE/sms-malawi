'use client'

/**
 * apps/web/src/components/settings/FinanceSettings.tsx — Phase D15
 * Finance staff / Admin: fee reminders, late payment penalties, payroll cycle.
 */

import { useState, useEffect } from 'react'
import { useSearchParams } from 'next/navigation'
import { StatusText } from '@/components/shared/StatusText'
import { Loader2, Save, Plus, X } from 'lucide-react'
import { apiFetch }            from '@/lib/api-client'
import { useAuthStore }        from '@/store/authStore'
import { useFinanceAccess }    from '@/hooks/usePermissions'
import { FeatureRollout }      from '@/components/settings/finance/FeatureRollout'
import { EmployerCosts } from '@/components/settings/finance/EmployerCosts' // [P5-01]
import { ChartOfAccounts }     from '@/components/settings/finance/ChartOfAccounts'
import { PostingMap }          from '@/components/settings/finance/PostingMap'
import { PaymentAccounts }     from '@/components/settings/finance/PaymentAccounts'
import { FinancialPeriods }    from '@/components/settings/finance/FinancialPeriods'
import type { PayeBracket }    from '@shared/types/settings'

const inputCls = 'w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25'

interface FinanceConfig {
  fee_reminder_days_before:   string
  late_payment_penalty_pct:   string
  late_payment_grace_days:    string
  invoice_due_days:           string
  payroll_day_of_month:       string
  payroll_run_window_days:    string
  enable_usd_display:         string
  receipt_prefix:             string
}

function FinanceGeneralSettings() {
  // [P1-10] Under finance.v2.permissions only Finance changes these; Admin reads them.
  const canEdit = useFinanceAccess().offers('financeConfig.manage', true)
  const [config,  setConfig]  = useState<FinanceConfig>({
    fee_reminder_days_before:  '3',
    late_payment_penalty_pct:  '5',
    late_payment_grace_days:   '7',
    invoice_due_days:          '30',
    payroll_day_of_month:      '25',
    // [PRODUCTION FIX] Was never read by payrollService.ts — Run Payroll
    // could be clicked on any date. Now a genuinely enforced window: N days
    // starting on Payroll Processing Day, rolling into next month if it
    // overruns month-end.
    payroll_run_window_days:   '5',
    enable_usd_display:        'false',
    receipt_prefix:            'RCP',
  })
  // [PRODUCTION FIX 2026-07-28] PAYE brackets and pension % were already
  // correctly READ by payroll calculation but never exposed here (the
  // route's key whitelist never included either) — confirmed no way to
  // ever change them from their seeded defaults existed. Loan interest
  // rate is a genuinely new setting; nothing like it existed before at
  // all. All three are real JSON/number values, not plain strings, so they
  // get their own state rather than living in the FinanceConfig string map.
  const [payeBrackets, setPayeBrackets] = useState<PayeBracket[]>([])
  const [pensionPercent, setPensionPercent] = useState(5)
  const [loanInterestRate, setLoanInterestRate] = useState(0)
  // [P4-02] An expense above this amount needs its receipt before approval.
  const [expenseEvidenceThreshold, setExpenseEvidenceThreshold] = useState(50000)
  const [loading, setLoading] = useState(true)
  const [saving,  setSaving]  = useState(false)
  const [saved,   setSaved]   = useState(false)
  const [error,   setError]   = useState<string | null>(null)

  useEffect(() => {
    apiFetch<Partial<FinanceConfig> & { payeBrackets?: PayeBracket[]; pensionPercent?: number; loanInterestRate?: number; expenseEvidenceThreshold?: number }>('/settings/finance')
      .then((d) => {
        setConfig((p) => ({ ...p, ...d }))
        if (d.payeBrackets) setPayeBrackets(d.payeBrackets)
        if (d.pensionPercent !== undefined) setPensionPercent(d.pensionPercent)
        if (d.loanInterestRate !== undefined) setLoanInterestRate(d.loanInterestRate)
        if (d.expenseEvidenceThreshold !== undefined) setExpenseEvidenceThreshold(d.expenseEvidenceThreshold)
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load'))
      .finally(() => setLoading(false))
  }, [])

  function addBracket() {
    setPayeBrackets((prev) => [
      ...prev,
      { minAnnualMwk: 0, maxAnnualMwk: null, ratePercent: 0, label: '' },
    ])
  }
  function updateBracket(i: number, patch: Partial<PayeBracket>) {
    setPayeBrackets((prev) => prev.map((b, idx) => (idx === i ? { ...b, ...patch } : b)))
  }
  function removeBracket(i: number) {
    setPayeBrackets((prev) => prev.filter((_, idx) => idx !== i))
  }

  function set(k: keyof FinanceConfig, v: string) {
    setConfig((p) => ({ ...p, [k]: v }))
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true); setError(null); setSaved(false)
    try {
      await apiFetch('/settings/finance', {
        method: 'PATCH',
        body: JSON.stringify({ ...config, payeBrackets, pensionPercent, loanInterestRate, expenseEvidenceThreshold }),
      })
      setSaved(true); setTimeout(() => setSaved(false), 3000)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed')
    } finally { setSaving(false) }
  }

  if (loading) return <div className="flex items-center gap-2 text-muted text-sm"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-heading font-bold text-lg text-brand-navy">Finance preferences</h2>
        <p className="text-sm text-muted mt-0.5">Fee reminders, penalties, payroll and receipt settings.</p>
      </div>
      {!canEdit && <p className="text-sm text-muted">Only Finance can change these settings.</p>}
      <form onSubmit={handleSave} className="space-y-6">
        <fieldset disabled={!canEdit} className="space-y-6 min-w-0">
        {/* Fee Management */}
        <div className="pb-5 border-b border-base">
          <h3 className="font-heading font-semibold text-sm text-body mb-4">Fee management</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 max-w-lg">
            <div>
              <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Reminder days before due</label>
              <input type="number" min={1} value={config.fee_reminder_days_before} onChange={(e) => set('fee_reminder_days_before', e.target.value)} className={inputCls} />
              <p className="text-xs text-muted mt-1">Send automated reminder this many days before the due date.</p>
            </div>
            <div>
              <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Invoice Due Period (days)</label>
              <input type="number" min={1} value={config.invoice_due_days} onChange={(e) => set('invoice_due_days', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Late Payment Grace Period (days)</label>
              <input type="number" min={0} value={config.late_payment_grace_days} onChange={(e) => set('late_payment_grace_days', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Late payment penalty (%)</label>
              <input type="number" min={0} max={100} value={config.late_payment_penalty_pct} onChange={(e) => set('late_payment_penalty_pct', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Receipt number prefix</label>
              <input value={config.receipt_prefix} onChange={(e) => set('receipt_prefix', e.target.value)} className={inputCls} placeholder="RCP" />
            </div>
          </div>
        </div>
        {/* Payroll */}
        <div className="pb-5 border-b border-base">
          <h3 className="font-heading font-semibold text-sm text-body mb-4">Payroll</h3>
          <p className="text-xs text-muted -mt-2 mb-4 max-w-2xl">
            Payroll for a month can only be run inside its processing window. 
            The window opens on the day of the month below and stays open for the number of days specified.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-5 max-w-3xl">
            <div>
              <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Window Opens On (day 1–28)</label>
              <input type="number" min={1} max={28} value={config.payroll_day_of_month} onChange={(e) => set('payroll_day_of_month', e.target.value)} className={inputCls} />
              <p className="text-xs text-muted mt-1">First day of the month the Run Payroll button becomes active.</p>
            </div>
            <div>
              <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Window Length (days)</label>
              <input type="number" min={1} max={31} value={config.payroll_run_window_days} onChange={(e) => set('payroll_run_window_days', e.target.value)} className={inputCls} />
              <p className="text-xs text-muted mt-1">
                Stays open this many days. For example 25 + 5 = open through the 29th (or into next month if it overruns month-end).
              </p>
            </div>
            <div>
              <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Pension contribution (%)</label>
              <input type="number" min={0} max={100} value={pensionPercent} onChange={(e) => setPensionPercent(Number(e.target.value))} className={inputCls} />
              <p className="text-xs text-muted mt-1">Employee pension as % of gross salary.</p>
            </div>
            <div>
              <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Staff loan interest rate (%)</label>
              <input type="number" min={0} max={100} value={loanInterestRate} onChange={(e) => setLoanInterestRate(Number(e.target.value))} className={inputCls} />
              <p className="text-xs text-muted mt-1">Annual rate applied to new loans. 0 = interest-free.</p>
            </div>
            {/* [P4-02] Expenses: evidence rule */}
            <div>
              <label className="block text-xs font-heading font-semibold text-muted mb-1.5">Expense evidence required above (MWK)</label>
              <input type="number" min={0} value={expenseEvidenceThreshold} onChange={(e) => setExpenseEvidenceThreshold(Number(e.target.value))} className={inputCls} />
              <p className="text-xs text-muted mt-1">An expense above this amount needs its receipt or supplier invoice attached before it can be approved.</p>
            </div>
          </div>
        </div>

        {/* [PRODUCTION FIX 2026-07-28] PAYE brackets — already correctly
            read by payroll calculation, never editable anywhere before. */}
        <div className="pb-5 border-b border-base">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-heading font-semibold text-sm text-body">PAYE Income Tax Brackets</h3>
            <button
              type="button"
              onClick={addBracket}
              className="inline-flex items-center gap-1.5 border border-base rounded-lg px-3 py-1.5 text-xs font-semibold hover:bg-page"
            >
              <Plus className="w-3.5 h-3.5" /> Add bracket
            </button>
          </div>
          <p className="text-xs text-muted mb-3">Annual income ranges (MWK) and their tax rate. Verify with MRA annually.</p>
          {payeBrackets.length === 0 ? (
            <p className="text-sm text-muted">No brackets defined.</p>
          ) : (
            <div className="space-y-2">
              {payeBrackets.map((b, i) => (
                <div key={i} className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end border border-base rounded-lg p-3">
                  <div>
                    <label className="text-xs text-muted mb-1 block">Label</label>
                    <input value={b.label} onChange={(e) => updateBracket(i, { label: e.target.value })} className={`${inputCls} min-h-[36px] text-xs`} />
                  </div>
                  <div>
                    <label className="text-xs text-muted mb-1 block">Min (MWK/yr)</label>
                    <input type="number" min={0} value={b.minAnnualMwk} onChange={(e) => updateBracket(i, { minAnnualMwk: Number(e.target.value) })} className={`${inputCls} min-h-[36px] text-xs`} />
                  </div>
                  <div>
                    <label className="text-xs text-muted mb-1 block">Max (MWK/yr, blank = no ceiling)</label>
                    <input
                      type="number"
                      min={0}
                      value={b.maxAnnualMwk ?? ''}
                      onChange={(e) => updateBracket(i, { maxAnnualMwk: e.target.value ? Number(e.target.value) : null })}
                      className={`${inputCls} min-h-[36px] text-xs`}
                    />
                  </div>
                  <div>
                    <label className="text-xs text-muted mb-1 block">Rate (%)</label>
                    <input type="number" min={0} max={100} value={b.ratePercent} onChange={(e) => updateBracket(i, { ratePercent: Number(e.target.value) })} className={`${inputCls} min-h-[36px] text-xs`} />
                  </div>
                  <button type="button" onClick={() => removeBracket(i)} className="text-tone-coral app-action text-xs font-medium flex items-center gap-1 justify-center min-h-[36px]">
                    <X className="w-3.5 h-3.5" /> Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
        {/* Currency */}
        <div>
          <h3 className="font-heading font-semibold text-sm text-body mb-4">Currency display</h3>
          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" checked={config.enable_usd_display === 'true'} onChange={(e) => set('enable_usd_display', e.target.checked ? 'true' : 'false')} className="mt-0.5 w-4 h-4 accent-brand-teal" />
            <div>
              <span className="text-sm font-medium text-body">Show USD equivalent in financial reports</span>
              <p className="text-xs text-muted mt-0.5">Uses a configurable exchange rate for display only. All records stored in MWK.</p>
            </div>
          </label>
        </div>
        {error && <p className="text-sm text-tone-coral">{error}</p>}
        <div className="flex items-center gap-3">
          <button type="submit" disabled={saving}
            className="min-h-[44px] px-5 rounded-xl text-sm font-heading font-semibold bg-brand-deep text-white hover:brightness-110 transition-colors disabled:opacity-60 flex items-center gap-2">
            {saving ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : <><Save className="w-4 h-4" /> Save Settings</>}
          </button>
          {saved && <StatusText tone="success" size="md">Saved</StatusText>}
        </div>
        </fieldset>
      </form>
    </div>
  )
}

type FinanceSection = 'general' | 'accounts' | 'chart' | 'postingMap' | 'periods' | 'rollout' | 'employerCosts' // [P5-01]

/**
 * Settings → Finance. Gains an internal sub-navigation (Finance Hardening
 * Plan, Part 5 §4.1); only sections that exist are listed — each later phase
 * adds its own entry when its screen ships.
 *   General          — admin, finance (its API is admin/finance only). [P1-10] Under
 *                      finance.v2.permissions Admin reads it and only Finance saves.
 *   Payment Accounts  — [P2-04] admin, high_rank and finance read; Finance changes, High Rank approves.
 *   Chart of Accounts — [P2-01] admin, high_rank and finance read; Finance changes it.
 *   Posting Map      — [P2-02] same readers; Finance proposes, High Rank approves (never the proposer).
 *   Periods           — [P2-05] monthly financial periods by fiscal year.
 *   Feature rollout  — admin (read-only), finance (proposes), high_rank (approves)
 * `?view=<section>` opens that section first (the Approvals inbox links here).
 */
export function FinanceSettings() {
  const role = useAuthStore((s) => s.role)
  const superUser = useAuthStore((s) => s.superUser)

  const showGeneral = superUser || role === 'admin' || role === 'finance'
  // [P2-01] Whoever may read the ledger sees the chart. The server refuses anyone else.
  const finance = useFinanceAccess()
  const showChart = finance.can('chart.view')
  const showMap = finance.can('mapping.view') // [P2-02]
  const showAccounts = finance.can('financialAccount.view') // [P2-04]
  const showPeriods = finance.can('period.view') // [P2-05]
  const view = useSearchParams()?.get('view')
  const sections: { id: FinanceSection; label: string }[] = [
    ...(showGeneral ? [{ id: 'general' as const, label: 'General' }] : []),
    ...(showAccounts ? [{ id: 'accounts' as const, label: 'Payment Accounts' }] : []),
    ...(showChart ? [{ id: 'chart' as const, label: 'Chart of Accounts' }] : []),
    ...(showMap ? [{ id: 'postingMap' as const, label: 'Posting Map' }] : []),
    ...(showPeriods ? [{ id: 'periods' as const, label: 'Periods' }] : []),
    ...(finance.can('payroll.view') ? [{ id: 'employerCosts' as const, label: 'Employer costs' }] : []), // [P5-01]
    { id: 'rollout' as const, label: 'Feature rollout' },
  ]
  const [picked, setPicked] = useState<FinanceSection | null>(null)
  const wanted = picked ?? view
  const active: FinanceSection = sections.find((s) => s.id === wanted)?.id ?? sections[0]?.id ?? 'rollout'

  return (
    <div className="space-y-6">
      {sections.length > 1 && (
        <div role="tablist" aria-label="Finance settings" className="flex gap-2 border-b border-base overflow-x-auto">
          {sections.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={active === s.id}
              onClick={() => setPicked(s.id)}
              className={`min-h-[44px] whitespace-nowrap px-4 text-sm font-heading font-semibold border-b-2 -mb-px transition-colors ${
                active === s.id ? 'border-brand-teal text-brand-navy' : 'border-transparent text-muted hover:text-body'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
      {active === 'general' && <FinanceGeneralSettings />}
      {active === 'accounts' && <PaymentAccounts />}
      {active === 'chart' && <ChartOfAccounts />}
      {active === 'postingMap' && <PostingMap />}
      {active === 'periods' && <FinancialPeriods />}
      {active === 'employerCosts' && <EmployerCosts />}
      {active === 'rollout' && <FeatureRollout />}
    </div>
  )
}
