'use client'

/**
 * apps/web/src/hooks/useFinanceStockValue.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-06 (inventory valuation).
 * [PURPOSE]: React Query hooks for the Stock value screen: the value of stock per item against the ledger, goods received not yet
 *   invoiced, the costing policy, and the opening valuation of stock that has no value yet. Nothing here moves stock.
 * [API]: /finance-stock-value/* (see server/routes/financeInventoryValue.ts)
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api-client'
import type { CostingMethod, CostingScope, GrniSummary, InventoryPolicyView, StockValueReport } from '@shared/types/finance-assets'

const BASE = '/finance-stock-value'

export const stockValueKeys = {
  all: () => ['finance-stock-value'] as const,
  report: () => ['finance-stock-value', 'report'] as const,
  grni: () => ['finance-stock-value', 'grni'] as const,
  unvalued: () => ['finance-stock-value', 'unvalued'] as const,
  policies: () => ['finance-stock-value', 'policies'] as const,
}

export interface UnvaluedItem { itemId: string; itemCode: string; name: string; category: string | null; unitOfMeasure: string; quantity: string; valuedQuantity: string; unvaluedQuantity: string }

export const useStockValueReport = () => useQuery({ queryKey: stockValueKeys.report(), queryFn: () => apiFetch<StockValueReport>(`${BASE}/report`) })
export const useGrni = () => useQuery({ queryKey: stockValueKeys.grni(), queryFn: () => apiFetch<GrniSummary>(`${BASE}/grni`) })
export const useUnvaluedStock = () => useQuery({ queryKey: stockValueKeys.unvalued(), queryFn: () => apiFetch<UnvaluedItem[]>(`${BASE}/unvalued`) })
export const useStockPolicies = () => useQuery({ queryKey: stockValueKeys.policies(), queryFn: () => apiFetch<InventoryPolicyView[]>(`${BASE}/policies`) })

export interface ProposeStockPolicyBody { label: string; method: CostingMethod; scope: CostingScope; categories?: string[]; reason?: string }

export function useProposeStockPolicy() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Sent for approval', failureTitle: 'Could not send the policy' },
    mutationFn: (body: ProposeStockPolicyBody) => apiFetch(`${BASE}/policies`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: stockValueKeys.all() }),
  })
}

export function useDecideStockPolicy() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Decision recorded', failureTitle: 'Could not record the decision' },
    mutationFn: (b: { id: string; decision: 'approve' | 'reject'; note?: string }) =>
      apiFetch(`${BASE}/policies/${b.id}/${b.decision}`, { method: 'POST', body: JSON.stringify({ note: b.note }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: stockValueKeys.all() }),
  })
}

export function usePostOpeningValuation() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Opening valuation posted', failureTitle: 'Could not post the opening valuation' },
    mutationFn: (lines: Array<{ itemId: string; unitCost: string }>) =>
      apiFetch<{ transactionId: string; items: number; total: string }>(`${BASE}/opening`, { method: 'POST', body: JSON.stringify({ lines }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: stockValueKeys.all() }),
  })
}
