'use client'

/**
 * apps/web/src/components/finances/payroll/RemittancesTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-05 (A1-F13; X-41; INV-26).
 * [PURPOSE]: What the school owes the tax and pension bodies, month by month, and a way to record each payment with the
 *   account it left from, the reference and the receipt. Rows appear when a payroll run is locked and are cancelled if
 *   that run is rolled back.
 */
import { useState } from 'react'
import { formatMWK } from '@shared/constants/malawi'
import { usePermissions } from '@/hooks/usePermissions'
import { usePayRemittance, useRemittances, type RemittanceRow, type RemittanceStatus } from '@/hooks/usePayrollPayments'
import { DataTable, type DataColumn } from '@/components/shared/DataTable'
import { MoneyOutForm } from './MoneyOutForm'
import { openDocument } from '@/lib/openFinancePdf'

const KIND_LABEL: Record<string, string> = {
  PAYE: 'PAYE tax', PENSION_EMPLOYEE: 'Pension (employee)', PENSION_EMPLOYER: 'Pension (employer)', OTHER: 'Other statutory',
}
const STATUS_TONE: Record<RemittanceStatus, string> = {
  DUE: 'text-tone-amber', PARTIAL: 'text-tone-amber', PAID: 'text-tone-teal', OVERDUE: 'text-tone-coral', CANCELLED: 'text-muted',
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const STATUS_FILTERS: Array<'all' | RemittanceStatus> = ['all', 'DUE', 'PARTIAL', 'OVERDUE', 'PAID']

export function RemittancesTab() {
  const { can } = usePermissions()
  const canPay = can('finance.manageStatutory')
  const [status, setStatus] = useState<'all' | RemittanceStatus>('all')
  const { data, isLoading } = useRemittances(status === 'all' ? {} : { status })
  const pay = usePayRemittance()
  const [paying, setPaying] = useState<RemittanceRow | null>(null)
  const [amount, setAmount] = useState('')
  const [error, setError] = useState<string | null>(null)

  const left = (r: RemittanceRow) => Number(r.amountDue) - Number(r.amountPaid)
  const columns: DataColumn<RemittanceRow>[] = [
    { key: 'periodMonth', label: 'Month', priority: 'critical', render: (r) => `${MONTHS[r.periodMonth - 1] ?? r.periodMonth} ${r.periodYear}` },
    { key: 'kind', label: 'What', priority: 'critical', render: (r) => KIND_LABEL[r.kind] ?? r.kind },
    { key: 'payeeName', label: 'Pay to', priority: 'optional' },
    { key: 'amountDue', label: 'Due', priority: 'important', render: (r) => formatMWK(Number(r.amountDue)) },
    { key: 'amountPaid', label: 'Paid', priority: 'important', render: (r) => formatMWK(Number(r.amountPaid)) },
    { key: 'dueDate', label: 'Due date', priority: 'important', render: (r) => new Date(r.dueDate).toISOString().slice(0, 10) },
    { key: 'status', label: 'Status', priority: 'critical', render: (r) => <span className={`font-semibold ${STATUS_TONE[r.status]}`}>{r.status}</span> },
    {
      key: 'id', label: '', priority: 'important',
      render: (r) => (
        <span className="inline-flex flex-wrap items-center gap-3">
          {canPay && (r.status === 'DUE' || r.status === 'PARTIAL' || r.status === 'OVERDUE') && (
            <button type="button" onClick={() => { setPaying(r); setAmount(left(r).toFixed(2)); setError(null) }}
              className="text-xs font-heading font-semibold text-brand-navy app-action min-h-11">Record payment</button>
          )}
          {Number(r.amountPaid) > 0 && (
            <button type="button" onClick={() => void openDocument(`/payroll/remittances/${r.id}/advice`, 'the advice')}
              className="text-xs font-heading font-semibold text-brand-navy app-action min-h-11" aria-label={`Remittance advice ${r.remittanceNumber}`}>Advice (PDF)</button>
          )}
        </span>
      ),
    },
  ]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
        {STATUS_FILTERS.map((s) => (
          <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}
            className={`min-h-[36px] px-3 rounded-lg text-xs font-heading font-semibold border ${status === s ? 'bg-btn-brand text-btn-brand-fg border-transparent' : 'border-base text-muted'}`}>
            {s === 'all' ? 'All' : s.charAt(0) + s.slice(1).toLowerCase()}
          </button>
        ))}
      </div>
      <DataTable data={data ?? []} isLoading={isLoading} columns={columns} rowKey="id" emptyMessage="Nothing is due to a tax or pension body." bordered={false} />
      {paying && (
        <MoneyOutForm
          title={`Pay ${KIND_LABEL[paying.kind] ?? paying.kind}`} use="PAY_STATUTORY" submitLabel="Record payment" pending={pay.isPending} error={error}
          description={`${paying.payeeName} · ${paying.remittanceNumber} · ${formatMWK(left(paying))} still due`}
          extraValid={/^\d{1,10}(\.\d{1,2})?$/.test(amount) && Number(amount) > 0 && Number(amount) <= left(paying) + 0.0001}
          onCancel={() => { setPaying(null); setError(null) }}
          onSubmit={(v) => {
            setError(null)
            pay.mutateAsync({ id: paying.id, amount, ...v }).then(() => setPaying(null)).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not record the payment'))
          }}
        >
          <div>
            <label className="block text-xs font-heading font-semibold text-muted mb-1" htmlFor="p5-amount">Amount paid (MWK)</label>
            <input id="p5-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.trim())}
              className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25" />
          </div>
        </MoneyOutForm>
      )}
    </div>
  )
}
