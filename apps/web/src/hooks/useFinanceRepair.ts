'use client'

/**
 * apps/web/src/hooks/useFinanceRepair.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.4 the scan and its report), P9-02 (§5.1 batches, §5.3 manual review).
 * [PURPOSE]: React Query hooks for the Repair console: scans and their reports, repair batches from dry run to reversal,
 *   and the manual-review list. A scan reads the books and keeps its own report; only applying an approved batch (and
 *   reversing it) changes records.
 * [API]: GET/POST /finance-repair/scans, GET /finance-repair/scans/:id, GET/POST /finance-repair/batches,
 *   GET /finance-repair/batches/:id, POST /finance-repair/batches/:id/{approve,reject,cancel,apply,reverse},
 *   GET /finance-repair/review-items, GET …/assignees, POST …/sync, POST …/:id/{assign,resolve},
 *   GET/POST /finance-repair/cutover (P9-04)
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api-client'
import type { PrepareCutoverInput, PrepareRepairBatchInput } from '@shared/schemas/finance-repair'
import type {
  CutoverStatus, RepairBatchDetail, RepairBatchList, RepairPrepareResult, RepairReviewAssignee, RepairReviewList, RepairScanDetail, RepairScanList,
} from '@shared/types/finance-repair'

export const financeRepairKeys = {
  all: () => ['finance-repair'] as const,
  list: () => ['finance-repair', 'scans'] as const,
  scan: (id: string) => ['finance-repair', 'scan', id] as const,
  batches: () => ['finance-repair', 'batches'] as const,
  batch: (id: string) => ['finance-repair', 'batch', id] as const,
  review: () => ['finance-repair', 'review'] as const,
  cutover: (date: string) => ['finance-repair', 'cutover', date] as const,
  assignees: () => ['finance-repair', 'assignees'] as const,
}

export function useRepairScans() {
  return useQuery({
    queryKey: financeRepairKeys.list(),
    queryFn: () => apiFetch<RepairScanList>('/finance-repair/scans'),
  })
}

/** A kept report never changes, so it is fetched once per scan. */
export function useRepairScan(id: string | null) {
  return useQuery({
    queryKey: financeRepairKeys.scan(id ?? ''),
    queryFn: () => apiFetch<RepairScanDetail>(`/finance-repair/scans/${id}`),
    enabled: id !== null,
    staleTime: Infinity,
  })
}

export function useRunRepairScan() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Scan finished and kept', failureTitle: 'Could not run the scan' },
    mutationFn: () => apiFetch<RepairScanDetail>('/finance-repair/scans', { method: 'POST' }),
    onSuccess: (scan) => {
      qc.setQueryData(financeRepairKeys.scan(scan.id), scan)
      return qc.invalidateQueries({ queryKey: financeRepairKeys.list() })
    },
  })
}

// ─── Batches ──────────────────────────────────────────────────────────────────────────────────────────────────────

export function useRepairBatches() {
  return useQuery({ queryKey: financeRepairKeys.batches(), queryFn: () => apiFetch<RepairBatchList>('/finance-repair/batches') })
}

export function useRepairBatch(id: string | null) {
  return useQuery({
    queryKey: financeRepairKeys.batch(id ?? ''),
    queryFn: () => apiFetch<RepairBatchDetail>(`/finance-repair/batches/${id}`),
    enabled: id !== null,
  })
}

/**
 * A batch moves money and records, so after any step (done or refused) everything that shows them is read again.
 */
function useRefreshAfterRepair() {
  const qc = useQueryClient()
  return () => {
    void qc.invalidateQueries({ queryKey: financeRepairKeys.batches() })
    void qc.invalidateQueries({ queryKey: ['finance-repair', 'batch'] })
    void qc.invalidateQueries({ queryKey: ['finance-repair', 'cutover'] })
    void qc.invalidateQueries({ queryKey: financeRepairKeys.review() })
    void qc.invalidateQueries({ queryKey: ['finance-ledger'] })
    void qc.invalidateQueries({ queryKey: ['approvals'] })
  }
}

export function usePrepareRepairBatch() {
  const refresh = useRefreshAfterRepair()
  return useMutation({
    meta: { failureTitle: 'Could not prepare the batch' },
    mutationFn: ({ file, ...input }: PrepareRepairBatchInput & { file?: File }) => {
      if (!file) return apiFetch<RepairPrepareResult>('/finance-repair/batches', { method: 'POST', body: JSON.stringify(input) })
      const body = new FormData()
      body.set('scanId', input.scanId)
      body.set('repairClass', input.repairClass)
      body.set('ruleIds', JSON.stringify(input.ruleIds))
      body.set('attestations', JSON.stringify(input.attestations ?? []))
      body.set('file', file)
      return apiFetch<RepairPrepareResult>('/finance-repair/batches', { method: 'POST', body })
    },
    onSettled: refresh,
  })
}

/** [P9-04] Checking the conditions reads the whole of the books, so it runs only when asked. '' is the server's default date. */
export function useCutoverStatus(date: string | null) {
  return useQuery({
    queryKey: financeRepairKeys.cutover(date ?? ''),
    queryFn: () => apiFetch<CutoverStatus>(`/finance-repair/cutover${date ? `?date=${date}` : ''}`),
    enabled: date !== null,
  })
}

export function usePrepareCutover() {
  const refresh = useRefreshAfterRepair()
  return useMutation({
    meta: { failureTitle: 'Could not prepare the cutover' },
    mutationFn: (input: PrepareCutoverInput) =>
      apiFetch<RepairPrepareResult>('/finance-repair/cutover', { method: 'POST', body: JSON.stringify(input) }),
    onSettled: refresh,
  })
}

export type RepairBatchStep =
  | { step: 'approve'; id: string; note?: string }
  | { step: 'cancel'; id: string }
  | { step: 'reject' | 'reverse'; id: string; reason: string }
  | { step: 'apply'; id: string; backupReference: string }

export function useRepairBatchStep() {
  const refresh = useRefreshAfterRepair()
  return useMutation({
    meta: { successMessage: 'Done', failureTitle: 'The batch was not changed' },
    mutationFn: ({ step, id, ...body }: RepairBatchStep) =>
      apiFetch<RepairBatchDetail>(`/finance-repair/batches/${id}/${step}`, { method: 'POST', body: JSON.stringify(body) }),
    onSettled: refresh,
  })
}

// ─── Manual review ────────────────────────────────────────────────────────────────────────────────────────────────

export function useRepairReview() {
  return useQuery({ queryKey: financeRepairKeys.review(), queryFn: () => apiFetch<RepairReviewList>('/finance-repair/review-items') })
}

export function useRepairAssignees(enabled: boolean) {
  return useQuery({
    queryKey: financeRepairKeys.assignees(),
    queryFn: () => apiFetch<RepairReviewAssignee[]>('/finance-repair/review-items/assignees'),
    enabled,
  })
}

export type RepairReviewStep =
  | { step: 'sync'; scanId: string }
  | { step: 'assign'; id: string; assigneeUid: string | null }
  | { step: 'resolve'; id: string; note: string }

export function useRepairReviewStep() {
  const refresh = useRefreshAfterRepair()
  return useMutation({
    meta: { failureTitle: 'The review list was not changed' },
    mutationFn: (v: RepairReviewStep) => {
      if (v.step === 'sync') {
        return apiFetch<{ added: number; found: number }>('/finance-repair/review-items/sync', { method: 'POST', body: JSON.stringify({ scanId: v.scanId }) })
      }
      const { step, id, ...body } = v
      return apiFetch<unknown>(`/finance-repair/review-items/${id}/${step}`, { method: 'POST', body: JSON.stringify(body) })
    },
    onSettled: refresh,
  })
}
