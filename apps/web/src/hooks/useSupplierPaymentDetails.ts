/**
 * apps/web/src/hooks/useSupplierPaymentDetails.ts
 *
 * Where suppliers are paid: Finance adds the details, another person approves them before a payment may use them.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api-client'

export interface SupplierPaymentDetailRow {
  id: string
  supplierId: string
  supplierName: string
  method: string
  providerName: string
  accountName: string
  accountNumberMasked: string
  status: 'PENDING_APPROVAL' | 'ACTIVE' | 'RETIRED'
  createdByUid: string
  createdByName: string | null
}

export interface NewSupplierPaymentDetail {
  supplierId: string
  method: 'BANK_TRANSFER' | 'AIRTEL_MONEY' | 'TNM_MPAMBA'
  providerName: string
  accountName: string
  accountNumber: string
}

const key = ['supplier-payment-details'] as const

export function useSupplierPaymentDetails() {
  return useQuery({ queryKey: key, queryFn: () => apiFetch<SupplierPaymentDetailRow[]>('/procurement/supplier-payment-details') })
}

export function useAddSupplierPaymentDetail() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Payment details added. Another person approves them.', failureTitle: 'Could not add the payment details' },
    mutationFn: ({ supplierId, ...body }: NewSupplierPaymentDetail) =>
      apiFetch(`/procurement/suppliers/${supplierId}/payment-details`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  })
}

export function useDecideSupplierPaymentDetail() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Payment details updated', failureTitle: 'Could not update the payment details' },
    mutationFn: ({ id, step }: { id: string; step: 'approve' | 'retire' }) =>
      apiFetch(`/procurement/supplier-payment-details/${id}/${step}`, { method: 'POST', body: JSON.stringify({}) }),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  })
}
