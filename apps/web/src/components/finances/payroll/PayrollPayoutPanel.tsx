'use client'

/**
 * apps/web/src/components/finances/payroll/PayrollPayoutPanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-04 (A1-F12; X-39; INV-20).
 * [PURPOSE]: For a LOCKED payroll run: how much net pay is paid, waiting and still to pay; each batch sent to the bank
 *   or mobile-money provider; and the confirmation of what was actually paid. Salaries are paid per batch and per
 *   paying account (OQ-17), never from fields on the staff record.
 */
import { useState } from 'react'
import { Banknote, Check, Loader2, Undo2, X } from 'lucide-react'
import { formatMWK } from '@shared/constants/malawi'
import { usePermissions } from '@/hooks/usePermissions'
import {
  useConfirmDisbursement, useCreateDisbursement, useReturnPayment, useRunPayout, type DisbursementRow,
} from '@/hooks/usePayrollPayments'
import { Modal, MODAL_BTN_DANGER, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { MoneyOutForm } from './MoneyOutForm'

const STATUS_TONE: Record<string, string> = {
  PENDING: 'text-tone-amber', PARTIAL: 'text-tone-amber', DISBURSED: 'text-tone-teal', FAILED: 'text-tone-coral',
  PAID: 'text-tone-teal', RETURNED: 'text-tone-coral',
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="bg-page rounded-xl p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className={`text-base font-heading font-semibold ${tone ?? 'text-body'}`}>{formatMWK(Number(value))}</p>
    </div>
  )
}

function ReturnDialog({ onCancel, onConfirm, pending }: { onCancel: () => void; onConfirm: (reason: string) => void; pending: boolean }) {
  const [reason, setReason] = useState('')
  return (
    <Modal
      title="Mark this salary as returned"
      description="The bank or provider sent the money back. The salary becomes payable again and can go in another batch."
      onClose={onCancel} size="s" busy={pending}
      footer={
        <>
          <button type="button" onClick={onCancel} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="button" disabled={!reason.trim() || pending} onClick={() => onConfirm(reason.trim())} className={MODAL_BTN_DANGER}>
            {pending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />} Mark returned
          </button>
        </>
      }
    >
      <textarea
        value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Why did it come back?"
        className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25 resize-none"
      />
    </Modal>
  )
}

function Batch({ batch, canConfirm }: { batch: DisbursementRow; canConfirm: boolean }) {
  const confirm = useConfirmDisbursement()
  const giveBack = useReturnPayment()
  const [choice, setChoice] = useState<Record<string, 'PAID' | 'FAILED'>>({})
  const [returning, setReturning] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pending = batch.payments.filter((p) => p.status === 'PENDING')
  const chosen = pending.filter((p) => choice[p.id])

  return (
    <div className="border border-base rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-heading font-semibold text-body">
          {batch.disbursementNumber} · {formatMWK(Number(batch.totalAmount))}
        </p>
        <span className={`text-xs font-heading font-semibold ${STATUS_TONE[batch.status] ?? 'text-muted'}`}>{batch.status}</span>
      </div>
      <p className="text-xs text-muted">Reference {batch.reference}</p>
      <ul className="divide-y divide-[var(--color-border,#e5e7eb)]">
        {batch.payments.map((p) => (
          <li key={p.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="text-body">{p.payslip.staffName}</span>
            <span className="flex items-center gap-3">
              <span className="font-semibold">{formatMWK(Number(p.amount))}</span>
              {p.status === 'PENDING' && canConfirm ? (
                <span className="flex gap-1" role="group" aria-label={`Result for ${p.payslip.staffName}`}>
                  <button type="button" aria-pressed={choice[p.id] === 'PAID'} onClick={() => setChoice({ ...choice, [p.id]: 'PAID' })}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold border ${choice[p.id] === 'PAID' ? 'bg-tone-teal/10 border-tone-teal text-tone-teal' : 'border-base text-muted'}`}>
                    <Check className="w-3.5 h-3.5 inline" aria-hidden /> Paid
                  </button>
                  <button type="button" aria-pressed={choice[p.id] === 'FAILED'} onClick={() => setChoice({ ...choice, [p.id]: 'FAILED' })}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold border ${choice[p.id] === 'FAILED' ? 'bg-brand-coral/10 border-brand-coral text-tone-coral' : 'border-base text-muted'}`}>
                    <X className="w-3.5 h-3.5 inline" aria-hidden /> Failed
                  </button>
                </span>
              ) : (
                <span className={`text-xs font-semibold ${STATUS_TONE[p.status] ?? 'text-muted'}`}>{p.status}</span>
              )}
              {p.status === 'PAID' && canConfirm && (
                <button type="button" onClick={() => setReturning(p.id)} className="text-xs font-semibold text-tone-coral inline-flex items-center gap-1">
                  <Undo2 className="w-3.5 h-3.5" aria-hidden /> Returned
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {pending.length > 0 && canConfirm && (
        <div className="flex items-center gap-3">
          <button
            type="button" disabled={chosen.length === 0 || confirm.isPending} className="min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold bg-btn-brand text-btn-brand-fg disabled:opacity-50"
            onClick={() => {
              setError(null)
              confirm.mutateAsync({ disbursementId: batch.id, items: chosen.map((p) => ({ paymentId: p.id, status: choice[p.id]! })) })
                .then(() => setChoice({}))
                .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not confirm the payments'))
            }}
          >
            {confirm.isPending ? 'Confirming…' : `Confirm ${chosen.length} payment${chosen.length === 1 ? '' : 's'}`}
          </button>
          <p className="text-xs text-muted">Only salaries marked Paid are posted to the books.</p>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-tone-coral">{error}</p>}
      {returning && (
        <ReturnDialog
          pending={giveBack.isPending} onCancel={() => setReturning(null)}
          onConfirm={(reason) => giveBack.mutateAsync({ paymentId: returning, reason }).catch(() => undefined).finally(() => setReturning(null))}
        />
      )}
    </div>
  )
}

export function PayrollPayoutPanel({ runId }: { runId: string }) {
  const { can } = usePermissions()
  const canPay = can('finance.disbursePayroll')
  const canConfirm = can('finance.confirmDisbursement')
  const { data, isLoading } = useRunPayout(runId)
  const create = useCreateDisbursement()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (isLoading || !data) return <p className="text-sm text-muted">Loading salary payments…</p>
  const unpaid = data.payslips.filter((p) => Number(p.outstanding) > 0)

  return (
    <section className="space-y-4" aria-label="Salary payments">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-heading font-semibold text-body flex items-center gap-2"><Banknote className="w-4 h-4" aria-hidden /> Salary payments</h3>
        {canPay && unpaid.length > 0 && (
          <button type="button" onClick={() => setOpen(true)} className="min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold bg-btn-brand text-btn-brand-fg">
            Pay {unpaid.length} unpaid salar{unpaid.length === 1 ? 'y' : 'ies'}
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Figure label="Net pay of this run" value={data.summary.netPay} />
        <Figure label="Paid" value={data.summary.paid} tone="text-tone-teal" />
        <Figure label="Sent, waiting for confirmation" value={data.summary.waiting} tone="text-tone-amber" />
        <Figure label="Still to pay" value={data.summary.toPay} tone={Number(data.summary.toPay) > 0 ? 'text-tone-coral' : undefined} />
      </div>
      {data.disbursements.length === 0 ? (
        <p className="text-sm text-muted">No salary has been sent yet.</p>
      ) : (
        <div className="space-y-3">{data.disbursements.map((b) => <Batch key={b.id} batch={b} canConfirm={canConfirm} />)}</div>
      )}
      {open && (
        <MoneyOutForm
          title="Pay salaries" use="PAY_PAYROLL" submitLabel="Create batch" pending={create.isPending} error={error}
          description={`${unpaid.length} salar${unpaid.length === 1 ? 'y' : 'ies'} still to pay: ${formatMWK(Number(data.summary.toPay))}. Posting happens when you confirm what was paid.`}
          onCancel={() => { setOpen(false); setError(null) }}
          onSubmit={(v) => {
            setError(null)
            create.mutateAsync({ runId, ...v }).then(() => setOpen(false)).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not create the batch'))
          }}
        />
      )}
    </section>
  )
}
