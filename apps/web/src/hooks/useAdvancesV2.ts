/**
 * apps/web/src/hooks/useAdvancesV2.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-08 (A1-EV-B). Used while finance.v2.expenses is on.
 * [PURPOSE]: Paying an advance from a payment account with proof of payment, and the itemised closing steps (spent, returned, written off).
 */
'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiAction, apiFetch } from '@/lib/api-client'
import { queryKeys } from '@/lib/queryKeys'

export interface AdvanceReconciliationRow {
  id: string
  actualExpenditure: number | string
  returnedAmount: number | string
  writtenOffAmount: number | string
  writeOffReason: string | null
  notes: string | null
  createdAt: string
}

export interface RecordAdvanceV2Vars {
  requestId: string
  supplierId: string
  amount: number
  financialAccountId: string
  method: string
  paymentReference?: string
  purchaseOrderId?: string
  evidenceKind: string
  notes?: string
  evidence: File
}

export function useRecordAdvanceV2() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Advance paid and booked', failureTitle: 'Could not record the advance' },
    mutationFn: (v: RecordAdvanceV2Vars) => {
      const form = new FormData()
      form.append('supplierId', v.supplierId)
      form.append('amount', String(v.amount))
      form.append('financialAccountId', v.financialAccountId)
      form.append('method', v.method)
      if (v.paymentReference) form.append('paymentReference', v.paymentReference)
      if (v.purchaseOrderId) form.append('purchaseOrderId', v.purchaseOrderId)
      form.append('evidenceKind', v.evidenceKind)
      if (v.notes) form.append('notes', v.notes)
      form.append('evidence', v.evidence)
      return apiAction(`advance-record:${v.requestId}`, `/assets/requests/${v.requestId}/advances`, { method: 'POST', body: form })
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.assets.all() }),
  })
}

export interface ReconcileItemsVars {
  advanceId: string
  actualExpenditure?: number
  expenseId?: string
  returnedAmount?: number
  returnAccountId?: string
  returnReference?: string
  writtenOffAmount?: number
  writeOffReason?: string
  notes?: string
}

export function useReconcileAdvanceItems() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Advance accounted for', failureTitle: 'Could not account for the advance' },
    mutationFn: ({ advanceId, ...body }: ReconcileItemsVars) =>
      apiAction(`advance-items:${advanceId}`, `/assets/advances/${advanceId}/reconciliations`, { method: 'POST', body: JSON.stringify(body) }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: queryKeys.assets.all() })
      qc.invalidateQueries({ queryKey: ['finances'] })
    },
  })
}

export function useAdvanceReconciliations(advanceId: string | null) {
  return useQuery({
    queryKey: [...queryKeys.assets.all(), 'advance-reconciliations', advanceId],
    enabled: advanceId !== null,
    queryFn: () => apiFetch<AdvanceReconciliationRow[]>(`/assets/advances/${advanceId}/reconciliations`),
  })
}
