/**
 * apps/web/src/hooks/useSupplierInvoices.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-06 / P4-07 (A1-F7, A2-MC-08).
 * [PURPOSE]: Supplier invoices and the three-way match: the list, the orders still waiting for an invoice, recording an invoice
 *   (with its file), matching, disputing, voiding and approving it.
 */
'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiAction, apiFetch } from '@/lib/api-client'

export type SupplierInvoiceStatus = 'RECEIVED' | 'MATCHED' | 'DISPUTED' | 'APPROVED' | 'PAID' | 'VOID'

export interface SupplierInvoiceRow {
  id: string
  invoiceNumber: string
  invoiceDate: string
  status: SupplierInvoiceStatus
  total: number | string
  tax: number | string
  disputeReason: string | null
  acceptedVarianceReason: string | null
  recordedByUid: string
  matchResult?: { matched: boolean; lines: Array<{ description: string; status: string; quantityVariancePercent: number; priceVariancePercent: number }> } | null
  supplier?: { name: string } | null
  purchaseOrder?: { poNumber: string } | null
  expense?: { id: string; status: string; paymentStatus: string } | null
}

export interface AwaitingOrder {
  id: string
  poNumber: string
  status: string
  total: number | string
  supplier?: { name: string } | null
}

const keys = {
  all: ['supplier-invoices'] as const,
  list: (status?: string) => ['supplier-invoices', 'list', status ?? 'all'] as const,
  awaiting: ['supplier-invoices', 'awaiting'] as const,
}

export function useSupplierInvoices(status?: SupplierInvoiceStatus) {
  return useQuery({
    queryKey: keys.list(status),
    queryFn: () => apiFetch<SupplierInvoiceRow[]>(`/procurement/supplier-invoices${status ? `?status=${status}` : ''}`),
  })
}

export function useOrdersAwaitingInvoice() {
  return useQuery({ queryKey: keys.awaiting, queryFn: () => apiFetch<AwaitingOrder[]>('/procurement/supplier-invoices/awaiting') })
}

export interface RecordInvoiceVars {
  supplierId: string
  invoiceNumber: string
  invoiceDate: string
  dueDate?: string
  purchaseOrderId: string
  tax?: number
  lines: Array<{ purchaseOrderLineId?: string; description: string; quantity: number; unitPrice: number }>
  evidence?: File | null
}

export function useRecordSupplierInvoice() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Invoice recorded', failureTitle: 'Could not record the invoice' },
    mutationFn: (vars: RecordInvoiceVars) => {
      const form = new FormData()
      form.append('supplierId', vars.supplierId)
      form.append('invoiceNumber', vars.invoiceNumber)
      form.append('invoiceDate', vars.invoiceDate)
      if (vars.dueDate) form.append('dueDate', vars.dueDate)
      form.append('purchaseOrderId', vars.purchaseOrderId)
      if (vars.tax !== undefined) form.append('tax', String(vars.tax))
      form.append('lines', JSON.stringify(vars.lines))
      if (vars.evidence) form.append('evidence', vars.evidence)
      return apiAction(`supplier-invoice-record:${vars.purchaseOrderId}`, '/procurement/supplier-invoices', { method: 'POST', body: form })
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.all }),
  })
}

type Step = 'match' | 'dispute' | 'void' | 'approve'
const STEP_TEXT: Record<Step, [string, string]> = {
  match: ['Invoice checked against the order and goods received', 'Could not check the invoice'],
  dispute: ['Invoice disputed', 'Could not dispute the invoice'],
  void: ['Invoice voided', 'Could not void the invoice'],
  approve: ['Invoice approved: an expense was created for it', 'Could not approve the invoice'],
}

export function useInvoiceStep(step: Step) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: STEP_TEXT[step][0], failureTitle: STEP_TEXT[step][1] },
    mutationFn: (vars: { id: string; reason?: string }) =>
      apiFetch(`/procurement/supplier-invoices/${vars.id}/${step}`, {
        method: 'POST',
        body: JSON.stringify(step === 'approve' ? { acceptVarianceReason: vars.reason } : step === 'match' ? {} : { reason: vars.reason ?? '' }),
      }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: keys.all })
      qc.invalidateQueries({ queryKey: ['finances'] })
    },
  })
}
