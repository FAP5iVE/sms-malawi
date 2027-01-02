'use client'

/**
 * apps/web/src/hooks/useFinanceControl.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-04 (Part 5 §4.14 Control Centre; §4.15 audit trail).
 * [PURPOSE]: React Query hooks for the Control Centre: the headline numbers, the list of financial problems with its
 *   Acknowledge / Resolve / Retry actions (all of which already exist under /finances), the chain check and the audit trail.
 * [API]: GET /finance-control/summary, /audit-chain, /audit-trail; GET/POST /finance-control/go-live; GET /finances/exceptions;
 *   POST /finances/exceptions/:id/acknowledge, /resolve; POST /finances/transactions/:id/retry-posting
 */

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiAction, apiFetch, ReplayedActionError } from '@/lib/api-client'
import type { ApiPostingException, ApiPostingExceptionList } from '@shared/types/api'
import type { AuditChainVerdict, AuditTrailOptions, AuditTrailPage, ControlCentreSummary, GoLiveStatus } from '@shared/types/finance-control'

export const financeControlKeys = {
  all: () => ['finance-control'] as const,
  summary: () => ['finance-control', 'summary'] as const,
  chain: () => ['finance-control', 'audit-chain'] as const,
  goLive: () => ['finance-control', 'go-live'] as const,
  trail: (filter: AuditTrailFilter) => ['finance-control', 'audit-trail', filter] as const,
  exceptions: (status: ExceptionView) => ['finances', 'exceptions', 'list', status] as const,
}

export type ExceptionView = 'unresolved' | 'RESOLVED' | 'ACCEPTED'

export function useControlSummary() {
  return useQuery({
    queryKey: financeControlKeys.summary(),
    queryFn: () => apiFetch<ControlCentreSummary>('/finance-control/summary'),
    refetchInterval: 60_000,
  })
}

export function useControlExceptions(view: ExceptionView) {
  return useQuery({
    queryKey: financeControlKeys.exceptions(view),
    queryFn: () => apiFetch<ApiPostingExceptionList>(`/finances/exceptions?limit=100${view === 'unresolved' ? '' : `&status=${view}`}`),
  })
}

/** Anything done to a problem changes the queue, the Finance banner and the headline numbers. */
function useRefreshAfterAction() {
  const qc = useQueryClient()
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: ['finances', 'exceptions'] }),
    qc.invalidateQueries({ queryKey: financeControlKeys.all() }),
  ])
}

export function useAcknowledgeException() {
  const refresh = useRefreshAfterAction()
  return useMutation({
    meta: { successMessage: 'Marked as seen', failureTitle: 'Could not mark this as seen' },
    mutationFn: (id: string) => apiFetch<ApiPostingException>(`/finances/exceptions/${id}/acknowledge`, { method: 'POST' }),
    onSuccess: refresh,
  })
}

export function useResolveException() {
  const refresh = useRefreshAfterAction()
  return useMutation({
    meta: { successMessage: 'Recorded', failureTitle: 'Could not record this' },
    mutationFn: ({ id, note, accept }: { id: string; note: string; accept?: boolean }) =>
      apiFetch<ApiPostingException>(`/finances/exceptions/${id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ note, ...(accept ? { accept: true } : {}) }),
      }),
    onSuccess: refresh,
  })
}

export type RetryPostingResult =
  | { posted: true; transactionId: string; transactionNumber: string; journalEntryId: string }
  | { posted: false; transactionId: string; transactionNumber: string; error: string }

/** "Retry now". A posting that fails again is a normal answer (posted: false), not an error. */
export function useRetryPosting() {
  const refresh = useRefreshAfterAction()
  return useMutation({
    meta: { failureTitle: 'Could not retry the posting' },
    mutationFn: async (transactionId: string): Promise<RetryPostingResult | null> => {
      try {
        return await apiAction<RetryPostingResult>(`retry-posting:${transactionId}`, `/finances/transactions/${transactionId}/retry-posting`, { method: 'POST' })
      } catch (err) {
        if (err instanceof ReplayedActionError) return null
        throw err
      }
    },
    onSettled: refresh,
  })
}

export function useAuditChain(enabled: boolean) {
  return useQuery({
    queryKey: financeControlKeys.chain(),
    queryFn: () => apiFetch<AuditChainVerdict>('/finance-control/audit-chain'),
    enabled,
    staleTime: 5 * 60_000,
  })
}

export interface AuditTrailFilter {
  entityType?: string
  entityId?: string
  actorUid?: string
  action?: string
  documentNumber?: string
  from?: string
  to?: string
}

const trailPage = (filter: AuditTrailFilter, beforeSeq: number | null) => {
  const p = new URLSearchParams()
  for (const [key, value] of Object.entries(filter)) if (value) p.set(key, value)
  if (beforeSeq !== null) p.set('beforeSeq', String(beforeSeq))
  const text = p.toString()
  return apiFetch<AuditTrailPage>(`/finance-control/audit-trail${text ? `?${text}` : ''}`)
}

export function useAuditTrailOptions() {
  return useQuery({
    queryKey: [...financeControlKeys.all(), 'audit-trail-options'] as const,
    queryFn: () => apiFetch<AuditTrailOptions>('/finance-control/audit-trail/options'),
    staleTime: 5 * 60_000,
  })
}

/** Every matching entry, newest first, up to `limit`. For export. */
export async function fetchWholeTrail(filter: AuditTrailFilter, limit = 5000): Promise<{ rows: AuditTrailPage['rows']; more: boolean }> {
  const rows: AuditTrailPage['rows'] = []
  let before: number | null = null
  do {
    const page: AuditTrailPage = await trailPage(filter, before)
    rows.push(...page.rows)
    before = page.nextBeforeSeq
  } while (before !== null && rows.length < limit)
  return { rows, more: before !== null }
}

export function useAuditTrail(filter: AuditTrailFilter, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: financeControlKeys.trail(filter),
    enabled,
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => trailPage(filter, pageParam),
    getNextPageParam: (last) => last.nextBeforeSeq,
  })
}

// ─── Go-live  [P9-06] ────────────────────────────────────────────────────────

/** Runs every integrity check, so it is read when asked for rather than polled. */
export function useGoLive(enabled: boolean) {
  return useQuery({
    queryKey: financeControlKeys.goLive(),
    queryFn: () => apiFetch<GoLiveStatus>('/finance-control/go-live'),
    enabled,
    staleTime: 60_000,
  })
}

export function useSignGoLive() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Signed off', failureTitle: 'Could not sign off' },
    mutationFn: (body: { scripts: string[]; backupReference: string; note?: string }) =>
      apiFetch<GoLiveStatus>('/finance-control/go-live/sign-offs', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (data) => qc.setQueryData(financeControlKeys.goLive(), data),
  })
}

export function useWithdrawGoLive() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Sign-off withdrawn', failureTitle: 'Could not withdraw the sign-off' },
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      apiFetch<GoLiveStatus>(`/finance-control/go-live/sign-offs/${id}/withdraw`, { method: 'POST', body: JSON.stringify({ reason }) }),
    onSuccess: (data) => qc.setQueryData(financeControlKeys.goLive(), data),
  })
}
