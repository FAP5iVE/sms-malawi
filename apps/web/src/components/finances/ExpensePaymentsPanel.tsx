/**
 * apps/web/src/components/finances/ExpensePaymentsPanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-03 (A1-F9, SoD-04). Shown only while finance.v2.expenses is on.
 * [PURPOSE]: The payment vouchers waiting for approval. Someone who may approve sees Approve and Reject; the person who prepared a
 *   voucher is told it needs another approver (the server enforces this whatever the screen shows).
 *   [P9-07] Booked payments are listed too, for whoever may ask for one to be reversed.
 */
'use client'

import { RecordHistoryButton } from '@/components/finances/RecordHistoryButton'
import { Check, X } from 'lucide-react'
import { useApproveExpensePayment, useExpensePaymentList, useRejectExpensePayment } from '@/hooks/useFinances'
import { useAuthStore } from '@/store/authStore'
import { formatMWK } from '@shared/constants/malawi'
import { useReasonDialog } from '@/components/shared/ReasonDialog' // [I-207]
import { useRequestReversal } from '@/hooks/useCorrections'
import { openDocument } from '@/lib/openFinancePdf'

export function ExpensePaymentsPanel({ canApprove, canReverse = false }: { canApprove: boolean; canReverse?: boolean }) {
  const { ask, dialog } = useReasonDialog()
  const { data: waiting = [] } = useExpensePaymentList('PENDING_APPROVAL')
  const approve = useApproveExpensePayment()
  const reject = useRejectExpensePayment()
  const uid = useAuthStore((s) => s.user?.uid)
  const { data: booked = [] } = useExpensePaymentList('RECORDED', canReverse)
  const reversal = useRequestReversal()
  const bookedList = canReverse ? booked : []
  if (waiting.length === 0 && bookedList.length === 0) return null

  return (
    <div className="surface-card p-4 space-y-3" aria-label="Payment vouchers">
      {waiting.length > 0 && (
      <>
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
      </>
      )}
      {bookedList.length > 0 && (
        <details>
          <summary className="min-h-[44px] flex items-center cursor-pointer font-heading font-semibold text-sm">
            Booked payments ({bookedList.length})
          </summary>
          <ul className="divide-y divide-base">
            {bookedList.map((p) => (
              <li key={p.id} className="py-2 flex flex-wrap items-center gap-3 justify-between">
                <div className="text-sm">
                  <span className="font-medium">{p.voucherNumber}</span>, {p.payeeName}, {formatMWK(Number(p.amount))}
                </div>
                <button type="button" onClick={() => void openDocument(`/finances/expense-payments/${p.id}/voucher`, 'the voucher')}
                  className="text-xs text-brand-navy app-action font-medium min-h-[44px] ml-auto" aria-label={`Voucher for payment ${p.voucherNumber}`}>
                  Voucher
                </button>
                <RecordHistoryButton number={p.voucherNumber} />
                <button
                  type="button" disabled={reversal.isPending}
                  onClick={async () => {
                    const reason = await ask('Why should this payment be reversed?')
                    if (reason) reversal.mutate({ target: 'vouchers', id: p.id, reason })
                  }}
                  className="text-xs text-muted hover:text-tone-coral font-medium min-h-[44px]"
                  aria-label={`Ask to reverse payment ${p.voucherNumber}`}
                >
                  Ask to reverse
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {dialog}
    </div>
  )
}
