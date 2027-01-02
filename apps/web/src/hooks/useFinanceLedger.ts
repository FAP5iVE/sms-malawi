'use client'

/**
 * apps/web/src/hooks/useFinanceLedger.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-01 (chart of accounts) and P2-02 (posting map).
 * [PURPOSE]: React Query hooks for /finance-ledger. Reads come back as the server sends them (amounts as text);
 *   every change refreshes the lists it can affect.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api-client'
import type {
  CreateChartAccountInput,
  UpdateChartAccountInput,
} from '@shared/schemas/finance'
import type { LedgerAccountType, StatementSection } from '@shared/constants/chartOfAccounts'
import type { CloseChecklist, ClosePeriodInput, PeriodCloseResult } from '@shared/types/finance-period-close'

export interface ChartAccount {
  id: string
  code: string
  name: string
  type: LedgerAccountType
  category: string | null
  statementSection: StatementSection | null
  isActive: boolean
  isSystem: boolean
  isPostable: boolean
  parentId: string | null
  parentCode: string | null
  balance: string
  deactivatedAt: string | null
  hasPostings: boolean
  mappedKeys: string[]
}

export interface ChartFilter {
  type?: LedgerAccountType
  includeInactive?: boolean
  search?: string
}

export const financeLedgerKeys = {
  chart: (filter: ChartFilter) => ['finance-ledger', 'chart', filter] as const,
  chartAll: () => ['finance-ledger', 'chart'] as const,
  mappings: () => ['finance-ledger', 'mappings'] as const,
}

function query(filter: ChartFilter): string {
  const p = new URLSearchParams()
  if (filter.type) p.set('type', filter.type)
  if (filter.includeInactive) p.set('includeInactive', 'true')
  if (filter.search?.trim()) p.set('search', filter.search.trim())
  const text = p.toString()
  return text ? `?${text}` : ''
}

export function useChartAccounts(filter: ChartFilter) {
  return useQuery({
    queryKey: financeLedgerKeys.chart(filter),
    queryFn: () => apiFetch<{ accounts: ChartAccount[] }>(`/finance-ledger/chart${query(filter)}`),
  })
}

function useChartMutation<V>(run: (v: V) => Promise<unknown>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: financeLedgerKeys.chartAll() })
      void qc.invalidateQueries({ queryKey: financeLedgerKeys.mappings() })
    },
  })
}

export const useCreateChartAccount = () =>
  useChartMutation((v: CreateChartAccountInput) =>
    apiFetch('/finance-ledger/chart', { method: 'POST', body: JSON.stringify(v) }))

export const useUpdateChartAccount = () =>
  useChartMutation((v: { id: string; patch: UpdateChartAccountInput }) =>
    apiFetch(`/finance-ledger/chart/${v.id}`, { method: 'PATCH', body: JSON.stringify(v.patch) }))

export const useSetChartAccountActive = () =>
  useChartMutation((v: { id: string; active: boolean; reason: string }) =>
    apiFetch(`/finance-ledger/chart/${v.id}/${v.active ? 'reactivate' : 'deactivate'}`, {
      method: 'POST',
      body: JSON.stringify({ reason: v.reason }),
    }))

// ── POSTING MAP  [P2-02] ─────────────────────────────────────────────────────────────────────────

export interface MappingAccountRef { mappingId: string; accountId: string; code: string; name: string }

export interface PostingMapRow {
  key: string
  group: string
  label: string
  expectedType: LedgerAccountType
  expectedSections: StatementSection[] | null
  current: (MappingAccountRef & { since: string | null }) | null
  currentProblem: string | null
  pending: (MappingAccountRef & { proposedByUid: string; proposedByName: string | null; proposedAt: string; reason: string | null }) | null
}

export interface MappingHistoryEntry {
  id: string
  status: 'ACTIVE' | 'PENDING' | 'REJECTED' | 'SUPERSEDED'
  code: string
  name: string
  proposedByUid: string
  proposedAt: string
  proposalReason: string | null
  decidedByUid: string | null
  decidedAt: string | null
  decisionNote: string | null
}

export function usePostingMap() {
  return useQuery({
    queryKey: financeLedgerKeys.mappings(),
    queryFn: () => apiFetch<{ mappings: PostingMapRow[] }>('/finance-ledger/mappings'),
  })
}

export function useMappingCandidates(key: string | null) {
  return useQuery({
    queryKey: ['finance-ledger', 'mappings', 'candidates', key],
    enabled: key !== null,
    queryFn: () => apiFetch<{ accounts: Array<{ id: string; code: string; name: string }> }>(`/finance-ledger/mappings/${key}/candidates`),
  })
}

export function useMappingHistory(key: string | null) {
  return useQuery({
    queryKey: ['finance-ledger', 'mappings', 'history', key],
    enabled: key !== null,
    queryFn: () => apiFetch<{ history: MappingHistoryEntry[] }>(`/finance-ledger/mappings/${key}/history`),
  })
}

function useMappingMutation<V>(run: (v: V) => Promise<unknown>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: financeLedgerKeys.mappings() })
      void qc.invalidateQueries({ queryKey: financeLedgerKeys.chartAll() })
    },
  })
}

export const useProposeMapping = () =>
  useMappingMutation((v: { key: string; accountId: string; reason: string }) =>
    apiFetch('/finance-ledger/mappings/proposals', { method: 'POST', body: JSON.stringify(v) }))

export const useDecideMapping = () =>
  useMappingMutation((v: { id: string; decision: 'APPROVE' | 'REJECT'; note?: string }) =>
    apiFetch(`/finance-ledger/mappings/proposals/${v.id}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision: v.decision, ...(v.note ? { note: v.note } : {}) }),
    }))

// ── Financial periods  [P2-05] ────────────────────────────────────────────────

export interface FinancialPeriodRow {
  id: string
  startDate: string
  endDate: string
  fiscalYear: number
  status: 'OPEN' | 'SOFT_CLOSED' | 'CLOSED'
  closedAt: string | null
  reopenReason: string | null
  reopenedAt: string | null
}

export interface PeriodOverview {
  periods: FinancialPeriodRow[]
  fiscalYearStartMonth: number
  startMonthLocked: boolean
  enforced: boolean
  uncoveredMonths: string[]
  generatable: number[]
}

export function useFinancialPeriods() {
  return useQuery({
    queryKey: ['finance-ledger', 'periods'],
    queryFn: () => apiFetch<PeriodOverview>('/finance-ledger/periods'),
  })
}

export function useGeneratePeriods() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { fiscalYear: number; startMonth?: number }) =>
      apiFetch<{ fiscalYear: number; created: number }>('/finance-ledger/periods/generate', { method: 'POST', body: JSON.stringify(v) }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['finance-ledger', 'periods'] }),
  })
}

// ── Period close  [P8-03] ─────────────────────────────────────────────────────

export function usePeriodChecklist(periodId: string | null) {
  return useQuery({
    queryKey: ['finance-ledger', 'periods', periodId, 'checklist'],
    queryFn: () => apiFetch<CloseChecklist>(`/finance-ledger/periods/${periodId}/checklist`),
    enabled: periodId !== null,
  })
}

function usePeriodAction<V>(path: (v: V) => string, body: (v: V) => unknown) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: V) => apiFetch<PeriodCloseResult>(path(v), { method: 'POST', body: JSON.stringify(body(v)) }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['finance-ledger', 'periods'] }),
  })
}

export function useReleaseDeferred() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => apiFetch<{ skipped?: 'off'; invoices: number; lines: number; amount: number }>('/finance-ledger/periods/release-deferred', { method: 'POST' }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['finance-ledger', 'periods'] }),
  })
}

export const useSoftClosePeriod = () =>
  usePeriodAction<{ id: string }>((v) => `/finance-ledger/periods/${v.id}/soft-close`, () => ({}))

export const useClosePeriod = () =>
  usePeriodAction<{ id: string } & ClosePeriodInput>(
    (v) => `/finance-ledger/periods/${v.id}/close`,
    (v) => ({ ...(v.acceptUnpaidRuns?.length ? { acceptUnpaidRuns: v.acceptUnpaidRuns } : {}), ...(v.overrideReason ? { overrideReason: v.overrideReason } : {}) }),
  )

export const useReopenPeriod = () =>
  usePeriodAction<{ id: string; reason: string }>((v) => `/finance-ledger/periods/${v.id}/reopen`, (v) => ({ reason: v.reason }))
