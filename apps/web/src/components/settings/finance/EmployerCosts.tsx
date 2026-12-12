'use client'

/**
 * apps/web/src/components/settings/finance/EmployerCosts.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-01 (OQ-06).
 * [PURPOSE]: Settings → Finance → Employer costs. The employer's pension contribution, as a percentage of each staff
 *   member's gross pay: the only employer cost the system books (OQ-06). It is added to the payroll cost and owed to the
 *   pension body. 0 books nothing.
 */
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { useEmployerCosts, useUpdateEmployerCosts } from '@/hooks/usePayrollPayments'

export function EmployerCosts() {
  const finance = useFinanceAccess()
  const canEdit = finance.can('financeConfig.manage')
  const { data, isLoading } = useEmployerCosts()
  const save = useUpdateEmployerCosts()
  // What the person typed; until they type, the saved value is shown.
  const [typed, setTyped] = useState<string | null>(null)
  const text = typed ?? (data ? String(data.employerPensionPercent) : '')
  const setText = (value: string) => setTyped(value)

  const value = Number(text)
  const valid = text.trim() !== '' && Number.isFinite(value) && value >= 0 && value <= 100 && /^\d{1,3}(\.\d{1,2})?$/.test(text.trim())
  const changed = data !== undefined && valid && value !== data.employerPensionPercent

  if (isLoading) return <p className="text-sm text-muted">Loading…</p>
  return (
    <section className="max-w-xl space-y-4" aria-label="Employer costs">
      <div>
        <h3 className="text-base font-heading font-semibold text-body">Employer pension</h3>
        <p className="text-sm text-muted mt-1">
          The school&apos;s own pension contribution, as a percentage of each person&apos;s gross pay. It is booked as a payroll
          cost and set aside as owed to the pension body when a payroll run is locked. Leave it at 0 if the school pays none.
        </p>
      </div>
      <div>
        <label htmlFor="employer-pension" className="block text-xs font-heading font-semibold text-muted mb-1">Employer pension (% of gross pay)</label>
        <input
          id="employer-pension" inputMode="decimal" value={text} disabled={!canEdit} onChange={(e) => setText(e.target.value)}
          className="w-40 border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25 disabled:opacity-60"
        />
        {!valid && text.trim() !== '' && <p role="alert" className="text-xs text-tone-coral mt-1">Enter a number from 0 to 100 with at most 2 decimals.</p>}
      </div>
      <p className="text-xs text-muted">It applies to payroll runs generated after you save. A run that already exists keeps the figures it was calculated with.</p>
      {canEdit && (
        <button
          type="button" disabled={!changed || save.isPending} onClick={() => save.mutate(value)}
          className="min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold bg-btn-brand text-btn-brand-fg disabled:opacity-50 inline-flex items-center gap-2"
        >
          {save.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />} Save
        </button>
      )}
    </section>
  )
}
