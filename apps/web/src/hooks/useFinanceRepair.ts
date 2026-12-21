'use client'

/**
 * apps/web/src/hooks/useFinanceRepair.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.4 the scan and its report).
 * [PURPOSE]: React Query hooks for the Repair console: the scans so far, one scan with its report, and running a new scan.
 *   A scan reads the books and keeps its own report; nothing here changes money.
 * [API]: GET /finance-repair/scans, GET /finance-repair/scans/:id, POST /finance-repair/scans
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api-client'
import type { RepairScanDetail, RepairScanList } from '@shared/types/finance-repair'

export const financeRepairKeys = {
  all: () => ['finance-repair'] as const,
  list: () => ['finance-repair', 'scans'] as const,
  scan: (id: string) => ['finance-repair', 'scan', id] as const,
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
