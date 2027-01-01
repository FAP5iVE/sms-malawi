'use client'

/**
 * apps/web/src/components/finances/payroll/MoneyOutForm.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-04 to P5-07.
 * [PURPOSE]: The fields every P5 money screen asks for: which payment account (only those open for this purpose and
 *   method), the method, the bank or mobile-money reference, and the evidence file. Used by the salary batch, the
 *   statutory payment and the loan disbursement and repayment dialogs, so they all behave the same.
 */
import { useMemo, useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { useSelectableAccounts, type SelectableFinancialAccount } from '@/hooks/useFinancialAccounts'
import { PAYMENT_METHOD_LABELS, type PaymentMethodCode } from '@/hooks/usePayrollPayments'

const FIELD = 'w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25'
const LABEL = 'block text-xs font-heading font-semibold text-muted mb-1'

export interface MoneyOutValues {
  financialAccountId: string
  method: PaymentMethodCode
  reference: string
  file: File
}

type Use = 'PAY_PAYROLL' | 'PAY_STATUTORY' | 'DISBURSE_LOANS'

export function MoneyOutForm({
  title, description, use, submitLabel, pending, error, onCancel, onSubmit, children, extraValid = true, incoming = false,
}: {
  title: string
  description?: string
  use: Use
  submitLabel: string
  pending: boolean
  error?: string | null
  onCancel: () => void
  onSubmit: (values: MoneyOutValues) => void
  /** Extra fields of the particular screen, shown above the common ones. */
  children?: ReactNode
  extraValid?: boolean
  /** The money is coming in (a repayment), not going out. */
  incoming?: boolean
}) {
  const accounts = useSelectableAccounts(use, undefined, incoming)
  const [accountId, setAccountId] = useState('')
  const [method, setMethod] = useState<PaymentMethodCode | ''>('')
  const [reference, setReference] = useState('')
  const [file, setFile] = useState<File | null>(null)

  const account: SelectableFinancialAccount | undefined = useMemo(
    () => accounts.data?.find((a) => a.id === accountId), [accounts.data, accountId],
  )
  const methods = (account?.supportedMethods ?? []) as PaymentMethodCode[]
  const valid = !!account && !!method && methods.includes(method) && reference.trim().length > 0 && !!file && extraValid

  return (
    <Modal
      title={title}
      description={description}
      onClose={onCancel}
      size="s"
      busy={pending}
      footer={
        <>
          <button type="button" onClick={onCancel} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button
            type="button"
            disabled={!valid || pending}
            onClick={() => { if (valid && file && method) onSubmit({ financialAccountId: accountId, method, reference: reference.trim(), file }) }}
            className={MODAL_BTN_PRIMARY}
          >
            {pending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}
            {submitLabel}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {children}
        <div>
          <label className={LABEL} htmlFor="p5-account">{incoming ? 'Paid into' : 'Pay from'}</label>
          <select
            id="p5-account" className={FIELD} value={accountId}
            onChange={(e) => { setAccountId(e.target.value); setMethod('') }}
          >
            <option value="">{accounts.isLoading ? 'Loading accounts…' : 'Choose a payment account'}</option>
            {(accounts.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}{a.accountNumberMasked ? ` · ${a.accountNumberMasked}` : ''}
              </option>
            ))}
          </select>
          {accounts.data && accounts.data.length === 0 && (
            <p className="text-xs text-tone-coral mt-1">
              No active payment account is open for this. Ask Finance to open one under Settings → Finance → Payment accounts.
            </p>
          )}
        </div>
        <div>
          <label className={LABEL} htmlFor="p5-method">Method</label>
          <select id="p5-method" className={FIELD} value={method} disabled={!account} onChange={(e) => setMethod(e.target.value as PaymentMethodCode)}>
            <option value="">{account ? 'Choose how it was paid' : 'Choose an account first'}</option>
            {methods.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m] ?? m}</option>)}
          </select>
        </div>
        <div>
          <label className={LABEL} htmlFor="p5-reference">Bank or mobile-money reference</label>
          <input id="p5-reference" className={FIELD} value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} />
        </div>
        <div>
          <label className={LABEL} htmlFor="p5-file">Evidence (bank file, slip or message, up to 4 MB)</label>
          <input id="p5-file" type="file" className={FIELD} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
        {error && <p role="alert" className="text-sm text-tone-coral">{error}</p>}
      </div>
    </Modal>
  )
}
