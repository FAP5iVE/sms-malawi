'use client'

/**
 * apps/web/src/hooks/useCorrections.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-07: asking for, and deciding, reversals and manual journals.
 * [API]: GET /finance-control/corrections and /corrections/accounts; POST /finance-control/corrections/expenses/:id,
 *   /vouchers/:id, /journals, /journals/:id/reverse, /:id/approve, /:id/reject, /:id/cancel
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch, queryKeys } from '@/lib/api-client'
import type { ManualJournalInput } from '@shared/schemas/finance'
import type { CorrectionView, JournalAccountChoice } from '@shared/types/finance-control'

const KEY = ['finance-control', 'corrections'] as const
const BASE = '/finance-control/corrections'

export function useCorrections() {
  return useQuery({ queryKey: KEY, queryFn: () => apiFetch<CorrectionView[]>(BASE) })
}

export function useJournalAccounts(enabled: boolean) {
  return useQuery({
    queryKey: ['finance-control', 'journal-accounts'],
    queryFn: () => apiFetch<JournalAccountChoice[]>(`${BASE}/accounts`),
    enabled,
  })
}

/** A decision moves money, so every Finance list and the headline numbers are read again. */
function useCorrectionMutation<V>(successMessage: string, failureTitle: string, send: (vars: V) => Promise<unknown>) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage, failureTitle },
    mutationFn: send,
    onSettled: () => Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
      qc.invalidateQueries({ queryKey: ['finance-control'] }),
    ]),
  })
}

const post = (path: string, body: unknown = {}) => apiFetch<unknown>(`${BASE}${path}`, { method: 'POST', body: JSON.stringify(body) })

export type ReversalTarget = 'expenses' | 'vouchers' | 'journals'

export function useRequestReversal() {
  return useCorrectionMutation('Reversal sent for approval', 'Could not ask for the reversal',
    ({ target, id, reason }: { target: ReversalTarget; id: string; reason: string }) =>
      post(`/${target}/${id}${target === 'journals' ? '/reverse' : ''}`, { reason }))
}

export function useRequestManualJournal() {
  return useCorrectionMutation('Journal sent for approval', 'Could not send the journal',
    (journal: ManualJournalInput) => post('/journals', journal))
}

export function useApproveCorrection() {
  return useCorrectionMutation('Approved and posted', 'Could not approve this',
    ({ id, periodOverrideReason }: { id: string; periodOverrideReason?: string }) =>
      post(`/${id}/approve`, periodOverrideReason ? { periodOverrideReason } : {}))
}

export function useRejectCorrection() {
  return useCorrectionMutation('Rejected', 'Could not reject this',
    ({ id, notes }: { id: string; notes: string }) => post(`/${id}/reject`, { notes }))
}

export function useCancelCorrection() {
  return useCorrectionMutation('Request withdrawn', 'Could not withdraw the request', (id: string) => post(`/${id}/cancel`))
}
