'use client'

import { useState } from 'react'
import {
  useApproveBudget, useBudgetVsActual, useChangeBudget, useCreateBudget, useDecideBudgetChange, useRejectBudget,
  useSubmitBudget, type BudgetLine,
} from '@/hooks/useFinances'
import { BudgetLineDetailDialog } from '@/components/finances/BudgetLineDetail'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { useBudgetWindows } from '@/hooks/useProcurement'
import { useFinanceAccess, usePermissions } from '@/hooks/usePermissions'
import { useDepartmentTitles } from '@/hooks/useSettings'
import { formatMWK } from '@shared/constants/malawi'
import { MOBILE_BREAKPOINT } from '@shared/constants/breakpoints'
import { formatChartValue } from '@/components/shared/chart/chartLabels'
import { Plus, Loader2 } from 'lucide-react'
import dynamic from 'next/dynamic'
import { useTheme } from '@/components/providers/ThemeProvider'
import { useReasonDialog } from '@/components/shared/ReasonDialog' // [I-207]

// ApexCharts must be dynamically imported — it's not SSR-compatible
const Chart = dynamic(() => import('react-apexcharts'), { ssr: false })

const EXPENSE_CATEGORIES = ['SALARIES', 'UTILITIES', 'MAINTENANCE', 'PROCUREMENT', 'LIBRARY', 'TRANSPORT', 'MISCELLANEOUS']

export function BudgetTab({ academicYear, term: viewingTerm }: { academicYear: string; term: number }) {
  const { ask, dialog } = useReasonDialog()
  // [UNIVERSAL PERIOD FILTER] Scoped to the viewing year AND term. A term view
  // includes the full-year (term = null) budgets, which apply to every term.
  const { data: budget = [], isLoading } = useBudgetVsActual(academicYear, viewingTerm)
  // Windows for this year, so a new allocation can be filed under one.
  const { data: windows = [] } = useBudgetWindows(academicYear)
  const createBudget = useCreateBudget()
  // [P1-10] Under finance.v2.permissions Finance creates budgets; High Rank approves them.
  const finance = useFinanceAccess()
  const canManageBudget = finance.offers('budget.manage', true)
  // [P4-01] SM-22: Finance sends a draft line for approval; High Rank (not its creator) approves or rejects it.
  const { can } = usePermissions()
  const canSubmitBudget = finance.offers('budget.submit', can('finance.manageBudget'))
  const canApproveBudget = finance.offers('budget.approve', can('finance.approveBudget'))
  const submitStep = useSubmitBudget()
  const approveStep = useApproveBudget()
  const rejectStep = useRejectBudget()
  const decideChange = useDecideBudgetChange()
  const [editing, setEditing] = useState<BudgetLine | null>(null)
  const [detailOf, setDetailOf] = useState<BudgetLine | null>(null)
  const showActions = canManageBudget || canSubmitBudget || canApproveBudget
  // [PRODUCTION FIX 2026-07-28] Budget.department was free-text with no
  // create UI at all (confirmed: CreateBudgetSchema/createBudget had zero
  // callers). Now that a create form exists, department is a real select
  // sourced from the same admin-editable taxonomy HR staff creation uses
  // (useDepartmentTitles) — not another free-text field that could drift
  // from what departments actually exist.
  const { data: departmentTitles = {} } = useDepartmentTitles()
  const departments = Object.keys(departmentTitles).sort()
  // [PRODUCTION FIX] chartOptions below previously set no `theme.mode` and
  // no explicit label/legend/tooltip colours, so ApexCharts fell back to
  // its own fixed defaults (a dark grey, ~#373d3f) for every axis label,
  // legend entry, and tooltip — readable on a light page, but nearly
  // invisible against this app's near-black dark-mode background. Same
  // fix ApexChartRenderer.tsx (the shared chart module) already applies:
  // resolve the active theme and pass it through so ApexCharts renders
  // its own light/dark-correct text and grid colours.
  const { resolvedTheme } = useTheme()
  const chartMode: 'light' | 'dark' = resolvedTheme === 'dark' ? 'dark' : 'light'

  const [showForm, setShowForm] = useState(false)
  const [term, setTerm] = useState('')
  const [department, setDepartment] = useState('')
  const [category, setCategory] = useState('')
  const [allocatedAmount, setAllocatedAmount] = useState('')
  const [description, setDescription] = useState('')
  const [budgetWindowId, setBudgetWindowId] = useState('')

  function submitBudget() {
    if (!department || !category || !allocatedAmount || Number(allocatedAmount) <= 0) return
    createBudget.mutate(
      {
        academicYear,
        term: term ? Number(term) : undefined,
        department,
        category: category as never,
        allocated: Number(allocatedAmount),
        description: description.trim() || undefined,
        budgetWindowId: budgetWindowId || undefined,
      },
      {
        onSuccess: () => {
          setShowForm(false)
          setTerm(''); setDepartment(''); setCategory(''); setAllocatedAmount(''); setDescription(''); setBudgetWindowId('')
        },
      },
    )
  }

  // One bar pair per budget LINE (department × category). The old code used
  // the bare category, so two departments with the same category were
  // indistinguishable.
  const categories = budget.map((b) => `${b.department} · ${b.category}`)
  const allocated = budget.map((b) => b.allocated)
  const spent = budget.map((b) => b.spent)

  const chartOptions = {
    chart: { type: 'bar' as const, toolbar: { show: false }, height: 300, background: 'transparent' },
    theme: { mode: chartMode },
    grid: { borderColor: chartMode === 'dark' ? '#2a2f3a' : '#e5e7eb' },
    plotOptions: { bar: { horizontal: false, columnWidth: '55%', dataLabels: { position: 'top' as const } } },
    xaxis: {
      categories,
      labels: {
        rotate: -45,
        trim: true,
        // Never drop a budget line's name: rotate it instead.
        hideOverlappingLabels: false,
        style: { fontSize: '11px' },
      },
    },
    yaxis: {
      labels: {
        formatter: (v: number) => `MWK ${(v / 1_000_000).toFixed(1)}M`,
      },
    },
    // Allocated (neutral navy) vs Spent (neutral teal) — deliberately NOT
    // good/bad coloured: spending itself isn't "bad", only overspending
    // is, and that distinction isn't in this bar pair.
    colors: ['#0F2744', '#0E8A6A'],
    legend: { position: 'top' as const, labels: { colors: chartMode === 'dark' ? '#e4eaf3' : '#0f172a' } },
    // Every bar carries its own value. The labels sit ABOVE the bar in the
    // theme's text colour (not inside it), which is what avoids the earlier
    // white-on-white problem: a short bar never has to contain its label.
    dataLabels: {
      enabled: true,
      offsetY: -18,
      // Compact but precise: 250 000 → "MWK 250K", not a rounded "MWK 0.3M".
      formatter: (v: number) => formatChartValue(v, 'mwk'),
      style: { fontSize: '10px', colors: [chartMode === 'dark' ? '#e4eaf3' : '#0f172a'] },
      background: { enabled: false },
      dropShadow: { enabled: false },
    },
    tooltip: {
      y: { formatter: (v: number) => formatMWK(v) },
    },
    responsive: [
      {
        breakpoint: MOBILE_BREAKPOINT,
        options: {
          chart: { height: 260 },
          xaxis: { labels: { style: { fontSize: '9px' }, rotate: -60 } },
          legend: { position: 'bottom' as const, fontSize: '11px' },
        },
      },
    ],
  }

  const series = [
    { name: 'Allocated', data: allocated },
    { name: 'Spent', data: spent },
  ]

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-heading font-semibold text-body">Budget vs actual: {academicYear} · Term {viewingTerm}</h2>
          <p className="text-xs text-muted mt-0.5">Includes full-year budgets, which apply to every term.</p>
        </div>
        {canManageBudget && (
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-1.5 bg-btn-brand text-btn-brand-fg rounded-lg px-3.5 py-2 text-sm font-semibold hover:bg-brand-teal-light min-h-11"
          >
            <Plus className="w-4 h-4" /> {showForm ? 'Cancel' : 'Create Budget'}
          </button>
        )}
      </div>

      {showForm && canManageBudget && (
        <div className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="budget-department" className="text-xs text-muted mb-1 block">Department</label>
              <select
                id="budget-department"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11"
              >
                <option value="" disabled>Select department…</option>
                {departments.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
              {departments.length === 0 && (
                <p className="text-xs text-muted mt-1">
                  No departments defined yet: set them up under Settings → Departments and Titles.
                </p>
              )}
            </div>
            <div>
              <label htmlFor="budget-category" className="text-xs text-muted mb-1 block">Expense category</label>
              <select
                id="budget-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11"
              >
                <option value="" disabled>Select category…</option>
                {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c.charAt(0) + c.slice(1).toLowerCase()}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="budget-allocated" className="text-xs text-muted mb-1 block">Allocated amount (MWK)</label>
              <input
                id="budget-allocated"
                type="number"
                min="1"
                value={allocatedAmount}
                onChange={(e) => setAllocatedAmount(e.target.value)}
                className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11"
              />
            </div>
            <div>
              <label htmlFor="budget-term" className="text-xs text-muted mb-1 block">Term <span className="text-muted">(optional: leave blank for the full year)</span></label>
              <select
                id="budget-term"
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11"
              >
                <option value="">Full year</option>
                <option value="1">Term 1</option>
                <option value="2">Term 2</option>
                <option value="3">Term 3</option>
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="budget-window" className="text-xs text-muted mb-1 block">Budget window <span className="text-muted">(optional)</span></label>
            <select
              id="budget-window"
              value={budgetWindowId}
              onChange={(e) => setBudgetWindowId(e.target.value)}
              className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page min-h-11"
            >
              <option value="">Not linked to a window</option>
              {windows.map((w) => (
                <option key={w.id} value={w.id}>{w.name} ({w.status.toLowerCase()})</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="budget-description" className="text-xs text-muted mb-1 block">Description <span className="text-muted">(optional)</span></label>
            <textarea
              id="budget-description"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full border border-base rounded-lg px-3 py-2 text-sm bg-page"
            />
          </div>
          <button
            type="button"
            onClick={submitBudget}
            disabled={createBudget.isPending || !department || !category || !allocatedAmount}
            className="inline-flex items-center gap-2 bg-brand-deep text-white rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-60 min-h-11"
          >
            {createBudget.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            {createBudget.isPending ? 'Creating…' : 'Save Budget'}
          </button>
          {createBudget.isError && (
            <p className="text-sm text-tone-coral">
              {createBudget.error instanceof Error ? createBudget.error.message : 'Failed to create budget.'}
            </p>
          )}
        </div>
      )}

      {isLoading ? (
        <div className="skeleton h-64 rounded-xl" />
      ) : budget.length === 0 ? (
        <div className="py-12 text-center text-muted text-sm">
          No budget data for {academicYear} · Term {viewingTerm}
        </div>
      ) : (
        <>
          {/* Chart */}
          <div>
            <p className="font-heading font-semibold text-sm text-brand-navy mb-4">
              Budget vs actual spending
            </p>
            <Chart type="bar" options={chartOptions} series={series} />
          </div>

          {/* Table — one row per budget line (department × category) */}
          <div className="table-scroll">
            <table className="w-full text-sm min-w-[720px]">
              <thead>
                <tr className="border-b border-base bg-page">
                  {[
                    ['Department', 'left'], ['Category', 'left'], ['Applies to', 'left'],
                    ['Status', 'left'],
                    ['Allocated', 'right'], ['Committed', 'right'], ['Spent', 'right'], ['Available', 'right'], ['Used', 'left'],
                    ...(showActions ? [['Action', 'left']] : []),
                  ].map(([h, align]) => (
                    <th key={h} className={`${align === 'right' ? 'text-right' : 'text-left'} px-4 py-3 font-heading text-xs text-muted font-semibold`}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {budget.map((b) => {
                  const pct = b.allocated > 0 ? Math.round(((b.spent + b.committed) / b.allocated) * 100) : 0
                  return (
                    <tr key={b.id} className="border-b border-base hover:bg-page">
                      <td className="px-4 py-3 font-medium">
                        <button type="button" onClick={() => setDetailOf(b)} className="min-h-11 text-left font-medium text-tone-teal app-action"
                          aria-label={`What is charged to ${b.department} ${b.category.toLowerCase()}`}>
                          {b.department}
                        </button>
                      </td>
                      <td className="px-4 py-3">{b.category.charAt(0) + b.category.slice(1).toLowerCase()}</td>
                      <td className="px-4 py-3 text-muted">{b.term ? `Term ${b.term}` : 'Full year'}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                            b.approvalStatus === 'APPROVED' ? 'bg-emerald-100 text-emerald-700'
                              : b.approvalStatus === 'REJECTED' ? 'bg-red-100 text-red-700'
                                : 'bg-amber-100 text-amber-700'
                          }`}
                        >
                          {b.approvalStatus === 'DRAFT' ? 'Draft' : b.approvalStatus === 'SUBMITTED' ? 'Awaiting approval'
                            : b.approvalStatus === 'APPROVED' ? 'Approved' : 'Rejected'}
                        </span>
                        {b.approvalStatus === 'REJECTED' && b.decisionReason && (
                          <p className="text-xs text-muted mt-1 max-w-48">{b.decisionReason}</p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular">
                        {formatMWK(b.allocated)}
                        {b.pendingAllocated != null && (
                          <p className="text-xs text-muted mt-1 max-w-48 ml-auto">
                            Change to {formatMWK(b.pendingAllocated)} awaiting approval{b.pendingReason ? `: ${b.pendingReason}` : ''}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular text-muted">{formatMWK(b.committed)}</td>
                      <td className="px-4 py-3 text-right tabular">{formatMWK(b.spent)}</td>
                      <td
                        className={`px-4 py-3 text-right tabular font-semibold ${b.available < 0 ? 'text-tone-coral' : 'text-emerald-600'}`}
                      >
                        {formatMWK(b.available)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <div className="w-16 h-1.5 bg-gray-200 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${pct > 100 ? 'bg-brand-coral' : 'bg-brand-teal'}`}
                              style={{ width: `${Math.min(pct, 100)}%` }}
                            />
                          </div>
                          <span className="text-xs text-muted tabular">{pct}%</span>
                        </div>
                      </td>
                      {showActions && (
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-2">
                            {canManageBudget && (b.approvalStatus === 'DRAFT' || b.approvalStatus === 'APPROVED') && b.pendingAllocated == null && (
                              <button
                                type="button"
                                onClick={() => setEditing(b)}
                                className="rounded-lg border border-base px-3 py-1.5 text-xs font-semibold min-h-11"
                              >
                                Edit
                              </button>
                            )}
                            {b.pendingAllocated != null && canApproveBudget && (
                              <>
                                <button
                                  type="button"
                                  disabled={decideChange.isPending}
                                  onClick={() => decideChange.mutate({ budgetId: b.id, decision: 'approve' })}
                                  className="rounded-lg bg-brand-deep text-white px-3 py-1.5 text-xs font-semibold min-h-11 disabled:opacity-60"
                                >
                                  Approve change
                                </button>
                                <button
                                  type="button"
                                  disabled={decideChange.isPending}
                                  onClick={async () => {
                                    const reason = await ask('Why is this change rejected?')
                                    if (reason) decideChange.mutate({ budgetId: b.id, decision: 'reject', reason })
                                  }}
                                  className="rounded-lg border border-base px-3 py-1.5 text-xs font-semibold min-h-11 disabled:opacity-60"
                                >
                                  Reject change
                                </button>
                              </>
                            )}
                            {b.approvalStatus === 'DRAFT' && canSubmitBudget && (
                              <button
                                type="button"
                                disabled={submitStep.isPending}
                                onClick={() => submitStep.mutate({ budgetId: b.id })}
                                className="rounded-lg border border-base px-3 py-1.5 text-xs font-semibold min-h-11 disabled:opacity-60"
                              >
                                Send for approval
                              </button>
                            )}
                            {b.approvalStatus === 'SUBMITTED' && canApproveBudget && (
                              <>
                                <button
                                  type="button"
                                  disabled={approveStep.isPending}
                                  onClick={() => approveStep.mutate({ budgetId: b.id })}
                                  className="rounded-lg bg-brand-deep text-white px-3 py-1.5 text-xs font-semibold min-h-11 disabled:opacity-60"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={rejectStep.isPending}
                                  onClick={async () => {
                                    const reason = await ask('Why is this budget line rejected?')
                                    if (reason) rejectStep.mutate({ budgetId: b.id, reason })
                                  }}
                                  className="rounded-lg border border-base px-3 py-1.5 text-xs font-semibold min-h-11 disabled:opacity-60"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {editing && <EditBudgetDialog line={editing} onClose={() => setEditing(null)} />}
      {detailOf && <BudgetLineDetailDialog budgetId={detailOf.id} title={detailOf.department} onClose={() => setDetailOf(null)} />}
      {dialog}
    </div>
  )
}

/** Change a line's amount or note. A new amount for an approved line is sent for approval (when approval is on). */
function EditBudgetDialog({ line, onClose }: { line: BudgetLine; onClose: () => void }) {
  const change = useChangeBudget()
  const [amount, setAmount] = useState(String(line.allocated))
  const [note, setNote] = useState(line.description ?? '')
  const [reason, setReason] = useState('')
  const amountChanged = Number(amount) !== line.allocated
  const needsReason = amountChanged && line.approvalStatus === 'APPROVED'
  const nothing = !amountChanged && note.trim() === (line.description ?? '')
  const blocked = nothing || !(Number(amount) > 0) || (needsReason && !reason.trim()) || change.isPending
  const input = 'w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body min-h-11'

  return (
    <Modal
      title={`Edit ${line.department} · ${line.category.charAt(0) + line.category.slice(1).toLowerCase()}`}
      description={`Spent ${formatMWK(line.spent)}, committed ${formatMWK(line.committed)}. The amount cannot go below the two together.`}
      onClose={onClose}
      size="md"
      onSubmit={(e) => {
        e.preventDefault()
        if (blocked) return
        change.mutate(
          {
            budgetId: line.id,
            ...(amountChanged ? { allocated: Number(amount) } : {}),
            description: note,
            ...(needsReason ? { reason: reason.trim() } : {}),
          },
          { onSuccess: onClose },
        )
      }}
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose}>Cancel</button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={blocked}>Save change</button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="block text-sm">
          <span className="block mb-1 text-muted">Allocated (MWK)</span>
          <input type="number" min="0" step="0.01" className={input} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="block text-sm">
          <span className="block mb-1 text-muted">Note</span>
          <input className={input} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {needsReason && (
          <label className="block text-sm">
            <span className="block mb-1 text-muted">Reason for the new amount</span>
            <textarea className={input} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
        )}
      </div>
    </Modal>
  )
}
