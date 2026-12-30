/**
 * apps/web/src/components/finances/ExpensePaymentsPanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-03 (A1-F9, SoD-04). Shown only while finance.v2.expenses is on.
 * [PURPOSE]: The payment vouchers waiting for approval. Someone who may approve sees Approve and Reject; the person who prepared a
 *   voucher is told it needs another approver (the server enforces this whatever the screen shows).
 */
'use client'

import { Check, X } from 'lucide-react'
import { useApproveExpensePayment, useExpensePaymentList, useRejectExpensePayment } from '@/hooks/useFinances'
import { useAuthStore } from '@/store/authStore'
import { formatMWK } from '@shared/constants/malawi'
import { useReasonDialog } from '@/components/shared/ReasonDialog' // [I-207]

export function ExpensePaymentsPanel({ canApprove }: { canApprove: boolean }) {
  const { ask, dialog } = useReasonDialog()
  const { data: waiting = [] } = useExpensePaymentList('PENDING_APPROVAL')
  const approve = useApproveExpensePayment()
  const reject = useRejectExpensePayment()
  const uid = useAuthStore((s) => s.user?.uid)
  if (waiting.length === 0) return null

  return (
    <div className="surface-card p-4 space-y-3" aria-label="Payments waiting for approval">
      <h3 className="font-heading font-semibold text-sm">Payments waiting for approval</h3>
      <ul className="divide-y divide-base">
        {waiting.map((p) => {
          const mine = uid !== undefined && p.preparedByUid === uid
          return (
            <li key={p.id} className="py-2 flex flex-wrap items-center gap-3 justify-between">
              <div className="text-sm">
                <span className="font-medium">{p.voucherNumber}</span>, {p.payeeName}, {formatMWK(Number(p.amount))}
                <span className="text-muted"> ({p.method.replace(/_/g, ' ').toLowerCase()}{p.reference ? `, ${p.reference}` : ''})</span>
              </div>
              {canApprove && (
                mine ? (
                  <span className="text-xs text-muted">You prepared this payment, so another approver must approve it.</span>
                ) : (
                  <div className="flex gap-2">
                    <button
                      type="button" disabled={approve.isPending}
                      onClick={() => approve.mutate({ paymentId: p.id })}
                      className="flex items-center gap-1 text-xs text-emerald-700 app-action font-medium min-h-[44px]"
                      aria-label={`Approve payment ${p.voucherNumber}`}
                    >
                      <Check className="w-3.5 h-3.5" /> Approve and book
                    </button>
                    <button
                      type="button" disabled={reject.isPending}
                      onClick={async () => {
                        const reason = await ask('Why is this payment rejected?')
                        if (reason) reject.mutate({ paymentId: p.id, reason })
                      }}
                      className="flex items-center gap-1 text-xs text-tone-coral app-action font-medium min-h-[44px]"
                      aria-label={`Reject payment ${p.voucherNumber}`}
                    >
                      <X className="w-3.5 h-3.5" /> Reject
                    </button>
                  </div>
                )
              )}
            </li>
          )
        })}
      </ul>
      {dialog}
    </div>
  )
}
