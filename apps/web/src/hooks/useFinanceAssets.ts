'use client'

/**
 * apps/web/src/hooks/useFinanceAssets.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-05 (fixed assets).
 * [PURPOSE]: React Query hooks for the Fixed assets screen: the register, what waits for approval, requests (capitalise, dispose),
 *   decisions, the depreciation policy and depreciation runs. Every change goes through a request that another person approves.
 * [API]: /finance-assets/* (see server/routes/financeAssets.ts)
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api-client'
import type {
  DepreciationPreview, DepreciationRunView, FixedAssetDisposalView, FixedAssetPolicyView, FixedAssetRecordView, FixedAssetRegisterSummary,
} from '@shared/types/finance-assets'

const BASE = '/finance-assets'

export const financeAssetKeys = {
  all: () => ['finance-assets'] as const,
  summary: () => ['finance-assets', 'summary'] as const,
  records: (status: string) => ['finance-assets', 'records', status] as const,
  pending: () => ['finance-assets', 'pending'] as const,
  capitalisable: () => ['finance-assets', 'capitalisable'] as const,
  disposals: () => ['finance-assets', 'disposals'] as const,
  policies: () => ['finance-assets', 'policies'] as const,
  periods: () => ['finance-assets', 'periods'] as const,
  preview: (periodId: string) => ['finance-assets', 'preview', periodId] as const,
  runs: () => ['finance-assets', 'runs'] as const,
}

export interface CapitalisableAsset { id: string; assetTag: string | null; name: string; category: string; acquisitionCost: string | null }
export interface RunnablePeriod { periodId: string; label: string; endDate: string; status: string; posted: boolean }

export const useAssetSummary = () => useQuery({ queryKey: financeAssetKeys.summary(), queryFn: () => apiFetch<FixedAssetRegisterSummary>(`${BASE}/summary`) })

export const useAssetRecords = (status: string) =>
  useQuery({
    queryKey: financeAssetKeys.records(status),
    queryFn: () => apiFetch<FixedAssetRecordView[]>(`${BASE}/records${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  })

export const usePendingCapitalisations = () => useQuery({ queryKey: financeAssetKeys.pending(), queryFn: () => apiFetch<FixedAssetRecordView[]>(`${BASE}/records/pending`) })

export const useCapitalisableAssets = (enabled: boolean) =>
  useQuery({ queryKey: financeAssetKeys.capitalisable(), enabled, queryFn: () => apiFetch<CapitalisableAsset[]>(`${BASE}/records/capitalisable`) })

export const useOpenDisposals = () => useQuery({ queryKey: financeAssetKeys.disposals(), queryFn: () => apiFetch<FixedAssetDisposalView[]>(`${BASE}/disposals/open`) })

export const useAssetPolicies = () => useQuery({ queryKey: financeAssetKeys.policies(), queryFn: () => apiFetch<FixedAssetPolicyView[]>(`${BASE}/policies`) })

export const useDepreciationPeriods = () => useQuery({ queryKey: financeAssetKeys.periods(), queryFn: () => apiFetch<RunnablePeriod[]>(`${BASE}/depreciation/periods`) })

/** A preview writes nothing. It is asked for only when someone picks a month. */
export const useDepreciationPreview = (periodId: string | null) =>
  useQuery({
    queryKey: financeAssetKeys.preview(periodId ?? ''), enabled: periodId !== null, retry: false,
    queryFn: () => apiFetch<DepreciationPreview>(`${BASE}/depreciation/preview?periodId=${encodeURIComponent(periodId!)}`),
  })

export const useDepreciationRuns = () => useQuery({ queryKey: financeAssetKeys.runs(), queryFn: () => apiFetch<DepreciationRunView[]>(`${BASE}/depreciation/runs`) })

function useAssetMutation<TBody, TResult = unknown>(path: (b: TBody) => string, meta: { successMessage: string; failureTitle: string }) {
  const qc = useQueryClient()
  return useMutation({
    meta,
    mutationFn: (body: TBody) => apiFetch<TResult>(`${BASE}${path(body)}`, { method: 'POST', body: JSON.stringify(body) }),
    // Almost everything on the screen moves when one request is decided or one run is posted, so refresh it all.
    onSuccess: () => qc.invalidateQueries({ queryKey: financeAssetKeys.all() }),
  })
}

export interface RequestCapitalisationBody {
  assetId: string; kind: 'OPENING' | 'DONATION'; cost: string; capitalisedAt?: string; openingAccumulated?: string; remainingLifeMonths?: number; note?: string
}
export const useRequestCapitalisation = () =>
  useAssetMutation<RequestCapitalisationBody>(() => '/records', { successMessage: 'Sent for approval', failureTitle: 'Could not send the request' })

export interface RequestDisposalBody {
  recordId: string; kind: 'SALE' | 'WRITE_OFF' | 'LOST'; disposalDate: string; proceeds?: string; financialAccountId?: string; reason: string
}
export const useRequestDisposal = () =>
  useAssetMutation<RequestDisposalBody>(() => '/disposals', { successMessage: 'Sent for approval', failureTitle: 'Could not send the request' })

export interface DecideBody { id: string; decision: 'approve' | 'reject'; note?: string }
const decideBody = (b: DecideBody) => ({ note: b.note })
function useDecide(kind: 'records' | 'disposals' | 'policies') {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Decision recorded', failureTitle: 'Could not record the decision' },
    mutationFn: (b: DecideBody) => apiFetch(`${BASE}/${kind}/${b.id}/${b.decision}`, { method: 'POST', body: JSON.stringify(decideBody(b)) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: financeAssetKeys.all() }),
  })
}
export const useDecideCapitalisation = () => useDecide('records')
export const useDecideDisposal = () => useDecide('disposals')
export const useDecideAssetPolicy = () => useDecide('policies')

export interface ProposeAssetPolicyBody { label: string; capitalisationThreshold: string; rules: Record<string, unknown>; reason?: string }
export const useProposeAssetPolicy = () =>
  useAssetMutation<ProposeAssetPolicyBody>(() => '/policies', { successMessage: 'Sent for approval', failureTitle: 'Could not send the policy' })

export const usePostDepreciation = () =>
  useAssetMutation<{ periodId: string }>(() => '/depreciation/runs', { successMessage: 'Depreciation posted', failureTitle: 'Could not post depreciation' })

export function useReverseDepreciation() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Run reversed', failureTitle: 'Could not reverse the run' },
    mutationFn: (b: { id: string; reason: string }) => apiFetch(`${BASE}/depreciation/runs/${b.id}/reverse`, { method: 'POST', body: JSON.stringify({ reason: b.reason }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: financeAssetKeys.all() }),
  })
}
