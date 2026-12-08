'use client'

/**
 * apps/web/src/components/finances/payroll/PayrollRunExtras.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-01 to P5-03 (Part 5 §4.10).
 * [PURPOSE]: Four small pieces of the payroll run screen:
 *   - LockPreviewPanel   the journal lines that locking will post, one per component, before anyone locks;
 *   - FootingCheck       "payslips add up to the run totals" (X-40), with the employer cost and the amounts taken from pay;
 *   - PdfRetryBanner     payslips whose PDF is not made yet, with a retry (X-42);
 *   - RollbackNotice     an open rollback request, and who may decide it.
 */
import { useState } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from 'lucide-react'
import { Modal, MODAL_BTN_DANGER, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import type { ApiPayrollRun } from '@shared/types/api'
import { formatMWK } from '@shared/constants/malawi'
import { useLockPreview, useRetryPayslipPdfs } from '@/hooks/usePayrollPayments'

const num = (v: number | string | null | undefined): number => Number(v ?? 0)
const cents = (n: number): number => Math.round(n * 100)

export function LockPreviewPanel({ runId }: { runId: string }) {
  const { data, isLoading } = useLockPreview(runId)
  if (isLoading || !data) return <p className="text-xs text-muted">Working out what locking will post…</p>
  if (!data.detailed) {
    return <p className="text-xs text-muted">This run was calculated the older way: locking posts gross pay, net pay and the deductions as three lines.</p>
  }
  return (
    <section aria-label="Journal preview" className="border border-base rounded-xl p-4 mb-3">
      <p className="text-sm font-heading font-semibold text-body mb-2">What locking will post</p>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-muted"><th className="py-1">Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead>
        <tbody>
          {data.lines.map((l) => (
            <tr key={`${l.accountCode}-${l.description}`} className="border-t border-base">
              <td className="py-1.5"><span className="text-body">{l.accountName}</span><span className="text-xs text-muted"> · {l.description}</span></td>
              <td className="text-right tabular">{l.debit > 0 ? formatMWK(l.debit) : ''}</td>
              <td className="text-right tabular">{l.credit > 0 ? formatMWK(l.credit) : ''}</td>
            </tr>
          ))}
          <tr className="border-t border-base font-semibold">
            <td className="py-1.5">Total</td>
            <td className="text-right tabular">{formatMWK(data.totalDebit)}</td>
            <td className="text-right tabular">{formatMWK(data.totalCredit)}</td>
          </tr>
        </tbody>
      </table>
      {!data.balanced && (
        <p role="alert" className="text-xs text-tone-coral mt-2 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" aria-hidden /> Debits and credits differ. Do not lock this run.</p>
      )}
      {data.warnings.map((w) => (
        <p key={w} role="alert" className="text-xs text-tone-coral mt-2 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" aria-hidden /> {w}</p>
      ))}
    </section>
  )
}

/** Σ payslips = run totals, and what the employer owes on top of gross pay. */
export function FootingCheck({ run }: { run: ApiPayrollRun }) {
  const slips = run.payslips ?? []
  if (slips.length === 0) return null
  const sum = (pick: (p: (typeof slips)[number]) => number) => slips.reduce((a, p) => a + pick(p), 0)
  const gross = sum((p) => num(p.grossSalary))
  const net = sum((p) => num(p.netSalary))
  const employer = sum((p) => num(p.employerPension))
  const fines = sum((p) => num(p.fineDeduction))
  const ok = cents(gross) === cents(num(run.totalGross)) && cents(net) === cents(num(run.totalNet))
  return (
    <div className={`rounded-xl px-4 py-3 mb-4 text-sm flex flex-wrap items-center gap-x-4 gap-y-1 ${ok ? 'bg-page' : 'bg-brand-coral/8 border border-brand-coral/25'}`}>
      {ok
        ? <span className="inline-flex items-center gap-1.5 text-tone-teal font-semibold"><CheckCircle2 className="w-4 h-4" aria-hidden /> Payslips add up to the run totals</span>
        : <span role="alert" className="inline-flex items-center gap-1.5 text-tone-coral font-semibold"><AlertTriangle className="w-4 h-4" aria-hidden /> Payslips do not add up to the run totals. Void this run and generate it again.</span>}
      {employer > 0 && <span className="text-muted">Employer pension on top of pay: <span className="font-semibold text-body">{formatMWK(employer)}</span></span>}
      {fines > 0 && <span className="text-muted">Fines taken from salary: <span className="font-semibold text-body">{formatMWK(fines)}</span></span>}
    </div>
  )
}

export function PdfRetryBanner({ run, canRetry }: { run: ApiPayrollRun; canRetry: boolean }) {
  const retry = useRetryPayslipPdfs()
  const missing = (run.payslips ?? []).filter((p) => !p.payslipKey).length
  if (missing === 0 || run.status === 'PROCESSING') return null
  return (
    <div className="rounded-xl bg-page px-4 py-3 mb-4 text-sm flex flex-wrap items-center gap-3">
      <span className="text-muted">{missing} payslip PDF{missing === 1 ? ' is' : 's are'} not made yet. They are made when opened, or you can make them now.</span>
      {canRetry && (
        <button type="button" disabled={retry.isPending} onClick={() => retry.mutate(run.id)}
          className="min-h-[36px] px-3 rounded-lg text-xs font-heading font-semibold border border-base text-body inline-flex items-center gap-1.5 disabled:opacity-60">
          {retry.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden />} Make PDFs now
        </button>
      )}
    </div>
  )
}

export function rollbackIsOpen(run: ApiPayrollRun): boolean {
  return run.status === 'LOCKED' && !!run.rollbackRequestedAt && !run.rollbackDecidedAt
}

/** A dialog that asks for a reason before it does something (rollback request, rejecting a request). */
export function ReasonDialog({
  open, title, description, confirmLabel, placeholder, destructive = false, pending, onCancel, onConfirm,
}: {
  open: boolean
  title: string
  description: string
  confirmLabel: string
  placeholder: string
  destructive?: boolean
  pending: boolean
  onCancel: () => void
  onConfirm: (reason: string) => void
}) {
  const [reason, setReason] = useState('')
  if (!open) return null
  return (
    <Modal
      title={title} description={description} onClose={onCancel} size="s" busy={pending}
      footer={
        <>
          <button type="button" onClick={onCancel} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="button" disabled={!reason.trim() || pending} onClick={() => onConfirm(reason.trim())} className={destructive ? MODAL_BTN_DANGER : MODAL_BTN_PRIMARY}>
            {pending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />} {confirmLabel}
          </button>
        </>
      }
    >
      <textarea
        value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder={placeholder}
        className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25 resize-none"
      />
    </Modal>
  )
}
