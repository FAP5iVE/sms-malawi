'use client'

/**
 * apps/web/src/components/hr/LoanMoneyActions.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-06 and P5-07 (OP-18, EV-C; OQ-09).
 * [PURPOSE]: The buttons on a staff loan once loans keep real money records: Disburse (payment account, method,
 *   reference, evidence), Record repayment (same, plus the amount; the split into principal and interest is shown on the
 *   statement), Write off (reason; High Rank), and Statement. The older one-click Disburse and Record repayment buttons
 *   are shown instead while this is off.
 */
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { ApiStaffLoan } from '@shared/types/api'
import { formatMWK } from '@shared/constants/malawi'
import { usePermissions } from '@/hooks/usePermissions'
import {
  openLoanStatementPdf, useDisburseLoan, useLoanStatement, useRecordLoanRepayment, useWriteOffLoan,
} from '@/hooks/usePayrollPayments'
import { Modal, MODAL_BTN_DANGER, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { MoneyOutForm } from '@/components/finances/payroll/MoneyOutForm'

const BTN = 'text-xs font-semibold border px-3 py-1.5 rounded-lg transition-colors min-h-11 disabled:opacity-60'

function Statement({ loanId, onClose }: { loanId: string; onClose: () => void }) {
  const { data, isLoading } = useLoanStatement(loanId)
  return (
    <Modal title="Loan statement" description="Everything paid out and paid back on this loan." onClose={onClose} size="m">
      {isLoading || !data ? <p className="text-sm text-muted">Loading…</p> : (
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-xs text-muted">Lent</dt><dd className="font-semibold">{formatMWK(Number(data.loan.amount))}</dd></div>
            <div><dt className="text-xs text-muted">Interest agreed</dt><dd className="font-semibold">{formatMWK(Number(data.loan.interestAmount))}</dd></div>
            <div><dt className="text-xs text-muted">Principal still owed</dt><dd className="font-semibold">{formatMWK(Number(data.outstanding.principal))}</dd></div>
            <div><dt className="text-xs text-muted">Interest still owed</dt><dd className="font-semibold">{formatMWK(Number(data.outstanding.interest))}</dd></div>
          </dl>
          <p className="text-xs text-muted">Interest counts as income only when it is collected.</p>
          {data.loan.repayments.length === 0 ? <p className="text-sm text-muted">Nothing has been paid back yet.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted"><th className="py-1">Date</th><th>Source</th><th>Principal</th><th>Interest</th><th>Total</th><th>Balance after</th></tr></thead>
                <tbody>
                  {data.loan.repayments.map((r) => (
                    <tr key={r.id} className={`border-t border-base ${r.reversedAt ? 'line-through text-muted' : ''}`}>
                      <td className="py-1.5">{new Date(r.repaidAt).toISOString().slice(0, 10)}</td>
                      <td>
                        {r.source === 'PAYROLL' ? `Payroll ${r.payrollRun ? `${String(r.payrollRun.month).padStart(2, '0')}/${r.payrollRun.year}` : ''}`
                          : r.source === 'MANUAL' ? `Paid in${r.reference ? ` · ${r.reference}` : ''}`
                          : r.source === 'WRITE_OFF' ? 'Written off' : 'Earlier repayments'}
                        {r.reversedAt ? ' (reversed)' : ''}
                      </td>
                      <td>{formatMWK(Number(r.principalPortion))}</td><td>{formatMWK(Number(r.interestPortion))}</td>
                      <td className="font-semibold">{formatMWK(Number(r.amount))}</td><td>{formatMWK(Number(r.balanceAfter))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <button type="button" onClick={() => { void openLoanStatementPdf(loanId) }} className="text-xs font-semibold border border-base text-body px-3 py-2 rounded-lg min-h-11">Open as PDF</button>
        </div>
      )}
    </Modal>
  )
}

function WriteOffDialog({ onCancel, onConfirm, pending, balance }: { onCancel: () => void; onConfirm: (reason: string) => void; pending: boolean; balance: number }) {
  const [reason, setReason] = useState('')
  return (
    <Modal
      title="Write off this loan"
      description={`${formatMWK(balance)} is still owed. The unpaid principal becomes a bad debt; unpaid interest, which was never booked, is dropped. This cannot be undone.`}
      onClose={onCancel} size="s" busy={pending}
      footer={
        <>
          <button type="button" onClick={onCancel} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="button" disabled={!reason.trim() || pending} onClick={() => onConfirm(reason.trim())} className={MODAL_BTN_DANGER}>
            {pending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />} Write off
          </button>
        </>
      }
    >
      <textarea
        value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Why can this loan not be recovered?"
        className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25 resize-none"
      />
    </Modal>
  )
}

export function LoanMoneyActions({ loan, canDisburse, canRepay }: { loan: ApiStaffLoan; canDisburse: boolean; canRepay: boolean }) {
  const { can } = usePermissions()
  const canWriteOff = can('finance.writeOffLoan')
  const disburse = useDisburseLoan()
  const repay = useRecordLoanRepayment()
  const writeOff = useWriteOffLoan()
  const [dialog, setDialog] = useState<null | 'disburse' | 'repay' | 'writeoff' | 'statement'>(null)
  const [amount, setAmount] = useState('')
  const [error, setError] = useState<string | null>(null)
  const close = () => { setDialog(null); setError(null); setAmount('') }
  const active = loan.status === 'DISBURSED' || loan.status === 'REPAYING'
  const fail = (e: unknown, fallback: string) => setError(e instanceof Error ? e.message : fallback)

  return (
    <>
      {loan.status === 'APPROVED' && canDisburse && (
        <button type="button" onClick={() => setDialog('disburse')} className={`${BTN} border-status-accent/60 text-status-accent hover:bg-status-accent/10`}>Disburse</button>
      )}
      {active && canRepay && (
        <button type="button" onClick={() => setDialog('repay')} className={`${BTN} border-status-success/60 text-status-success hover:bg-status-success/10`}>Record repayment</button>
      )}
      {active && canWriteOff && (
        <button type="button" onClick={() => setDialog('writeoff')} className={`${BTN} border-status-danger/60 text-status-danger hover:bg-status-danger/10`}>Write off</button>
      )}
      {(active || loan.status === 'SETTLED') && (
        <button type="button" onClick={() => setDialog('statement')} className={`${BTN} border-base text-muted hover:bg-page`}>Statement</button>
      )}

      {dialog === 'disburse' && (
        <MoneyOutForm
          title="Pay out this loan" use="DISBURSE_LOANS" submitLabel="Pay out" pending={disburse.isPending} error={error}
          description={`${formatMWK(loan.amount)} leaves the chosen account. Interest is booked when it is collected, not now.`}
          onCancel={close}
          onSubmit={(v) => { setError(null); disburse.mutateAsync({ loanId: loan.id, ...v }).then(close).catch((e: unknown) => fail(e, 'Could not pay out the loan')) }}
        />
      )}
      {dialog === 'repay' && (
        <MoneyOutForm
          title="Record a repayment" use="DISBURSE_LOANS" incoming submitLabel="Record repayment" pending={repay.isPending} error={error}
          description={`${formatMWK(loan.balance)} is still owed. A repayment is shared between principal and interest in proportion.`}
          extraValid={/^\d{1,10}(\.\d{1,2})?$/.test(amount) && Number(amount) > 0 && Number(amount) <= loan.balance + 0.0001}
          onCancel={close}
          onSubmit={(v) => { setError(null); repay.mutateAsync({ loanId: loan.id, amount, ...v }).then(close).catch((e: unknown) => fail(e, 'Could not record the repayment')) }}
        >
          <div>
            <label className="block text-xs font-heading font-semibold text-muted mb-1" htmlFor="loan-repay-amount">Amount received (MWK)</label>
            <input id="loan-repay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.trim())}
              className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25" />
          </div>
        </MoneyOutForm>
      )}
      {dialog === 'writeoff' && (
        <WriteOffDialog
          balance={loan.balance} pending={writeOff.isPending} onCancel={close}
          onConfirm={(reason) => writeOff.mutateAsync({ loanId: loan.id, reason }).then(close).catch((e: unknown) => { fail(e, 'Could not write off the loan'); close() })}
        />
      )}
      {dialog === 'statement' && <Statement loanId={loan.id} onClose={close} />}
    </>
  )
}
