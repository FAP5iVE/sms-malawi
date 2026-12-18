/**
 * apps/web/src/hooks/usePaymentVerification.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-05 (A1-EV-D, A2-MC-04).
 * [PURPOSE]: The recorded / verified / disputed report, and marking a payment disputed or clearing the dispute. Every change
 *   sends one Idempotency-Key per submission; nothing on screen changes before the server has answered.
 */
'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiAction, apiFetch, queryKeys } from '@/lib/api-client'

export interface VerificationFigures {
  verified: string
  notVerified: string
  cash: string
  disputed: string
  recorded: string
  verifiedCount: number
  notVerifiedCount: number
  cashCount: number
  disputedCount: number
  recordedCount: number
}

export interface VerificationAccountRow extends VerificationFigures {
  financialAccountId: string | null
  accountName: string
  category: 'BANK' | 'MOBILE_MONEY' | 'CASH' | 'CLEARING' | null
}

export interface DisputedPaymentRow {
  id: string
  paymentNumber: string | null
  amount: string
  paidAt: string
  payerName: string | null
  reference: string | null
  accountName: string | null
  studentName: string | null
  disputeReason: string | null
  disputedAt: string | null
  disputedByName: string | null
}

export interface VerificationReport {
  from: string
  to: string
  totals: VerificationFigures
  accounts: VerificationAccountRow[]
  disputedTotal: number
  disputed: DisputedPaymentRow[]
}

const REPORT_KEY = ['payment-verification'] as const

export function usePaymentVerificationReport(from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: [...REPORT_KEY, from, to], enabled: enabled && from !== '' && to !== '' && from <= to,
    queryFn: () => apiFetch<VerificationReport>(`/finances/payment-verification?${new URLSearchParams({ from, to }).toString()}`),
  })
}

export type DisputeAction = 'dispute' | 'clear-dispute'

const TEXT: Record<DisputeAction, [success: string, failure: string]> = {
  dispute: ['Payment marked as disputed', 'Could not mark the payment as disputed'],
  'clear-dispute': ['Dispute cleared', 'Could not clear the dispute'],
}

export function useChangeDispute(action: DisputeAction) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: TEXT[action][0], failureTitle: TEXT[action][1] },
    mutationFn: ({ paymentId, reason }: { paymentId: string; reason: string }) =>
      apiAction<{ id: string; verificationStatus: string }>(
        `payment-${action}:${paymentId}`, `/finances/payments/${paymentId}/${action}`, { method: 'POST', body: JSON.stringify({ reason }) },
      ),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: REPORT_KEY })
      void qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
    },
  })
}
