/**
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-09 (A1-§10C, INV-23).
 * [PURPOSE]: An invoice's instalment plan: what each instalment is, how much is paid, and whether it is paid, part paid,
 *   overdue or still to come. Staff with the right can set up a plan on an unpaid invoice. Shown on the student's
 *   payment history when finance.v2.receivables is on. Loads only when opened.
 */
'use client'

import { useState } from 'react'
import { formatMWK } from '@shared/constants/malawi'
import type { ApiInstallment } from '@shared/types/api'
import { useCreateInstallmentPlan, useInstallmentPlan } from '@/hooks/useFinances'
import { StatusText } from '@/components/shared/StatusText'

const WORD: Record<ApiInstallment['status'], string> = { PENDING: 'To come', PAID: 'Paid', OVERDUE: 'Overdue', PARTIAL: 'Part paid' }
const TONE: Record<ApiInstallment['status'], 'success' | 'warning' | 'danger' | 'neutral'> = {
  PENDING: 'neutral', PAID: 'success', OVERDUE: 'danger', PARTIAL: 'warning',
}
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const field = 'mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body'

function NewPlan({ invoiceId, balance }: { invoiceId: string; balance: number }) {
  const create = useCreateInstallmentPlan(invoiceId)
  const [frequency, setFrequency] = useState<'MONTHLY' | 'TERM_WISE'>('MONTHLY')
  const [count, setCount] = useState('3')
  const [startDate, setStartDate] = useState('')
  const n = Number(count)
  const valid = Number.isInteger(n) && n >= 1 && n <= 24 && /^\d{4}-\d{2}-\d{2}$/.test(startDate) && balance > 0
  return (
    <div className="rounded-lg border border-base app-tint p-3 space-y-2 text-xs" data-testid="installment-form">
      <p className="text-muted">The {formatMWK(balance)} still owed is split into equal instalments. Later payments pay the earliest instalment first.</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="block"><span className="text-muted">How often</span>
          <select value={frequency} onChange={(e) => setFrequency(e.target.value === 'TERM_WISE' ? 'TERM_WISE' : 'MONTHLY')} className={field}>
            <option value="MONTHLY">Every month</option><option value="TERM_WISE">Every term</option>
          </select></label>
        <label className="block"><span className="text-muted">Number of instalments</span>
          <input value={count} onChange={(e) => setCount(e.target.value)} inputMode="numeric" className={field} /></label>
        <label className="block"><span className="text-muted">First one due</span>
          <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={field} /></label>
      </div>
      <button type="button" className="app-action" disabled={!valid || create.isPending}
        onClick={() => create.mutate({ frequency, count: n, startDate })}>Create plan</button>
    </div>
  )
}

export function InstallmentPanel({ invoiceId, invoiceNumber, balance, voided, canManage }: {
  invoiceId: string; invoiceNumber: string; balance: number; voided: boolean; canManage: boolean
}) {
  const [open, setOpen] = useState(false)
  const { data: plan, isLoading, isError } = useInstallmentPlan(invoiceId, open)
  return (
    <div className="px-4">
      <button type="button" className="app-action text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Show'} instalments for {invoiceNumber}
      </button>
      {open && (
        <div className="mt-2 space-y-2" data-testid="installment-panel">
          {isLoading ? <p className="text-xs text-muted">Loading…</p>
            : isError ? <p className="text-xs text-status-danger">Could not load the instalments.</p>
            : !plan ? (
              voided ? <p className="text-xs text-muted">This invoice is void.</p>
                : balance <= 0 ? <p className="text-xs text-muted">Nothing is owed on this invoice, so it needs no plan.</p>
                : canManage ? <NewPlan invoiceId={invoiceId} balance={balance} />
                : <p className="text-xs text-muted">This invoice has no instalment plan.</p>
            ) : (
              <div className="table-scroll">
                <table className="w-full text-xs min-w-120">
                  <thead><tr className="border-b border-base text-muted">
                    <th className="text-left py-1.5 pr-2">Due</th><th className="text-right py-1.5 pr-2">Instalment</th>
                    <th className="text-right py-1.5 pr-2">Paid</th><th className="text-right py-1.5 pr-2">Still owed</th><th className="text-left py-1.5">Status</th>
                  </tr></thead>
                  <tbody>
                    {plan.installments.map((i) => {
                      const left = Number(i.amount) - Number(i.paidAmount)
                      return (
                        <tr key={i.id} className="border-b border-base">
                          <td className="py-1.5 pr-2">{day(i.dueDate)}</td>
                          <td className="py-1.5 pr-2 text-right tabular">{formatMWK(Number(i.amount))}</td>
                          <td className="py-1.5 pr-2 text-right tabular">{formatMWK(Number(i.paidAmount))}</td>
                          <td className="py-1.5 pr-2 text-right tabular">{formatMWK(left)}</td>
                          <td className="py-1.5">
                            {/* [P3-F2] An amount of 0 means a credit note or void cleared it. */}
                            <StatusText tone={TONE[i.status]}>{voided ? 'Invoice void' : Number(i.amount) === 0 ? 'Not needed any more' : WORD[i.status]}</StatusText>
                            {i.paidAt && i.status === 'PAID' && <span className="block text-muted">{day(i.paidAt)}</span>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      )}
    </div>
  )
}
