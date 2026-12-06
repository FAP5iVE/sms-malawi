'use client'

/**
 * apps/web/src/hooks/useOpeningBalances.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-06 (Part 5 §4.1: Opening balance).
 * [PURPOSE]: React Query hooks for /finances/opening-balances. Preparing and deciding are money actions, so each is sent
 *   with an idempotency key (apiAction): a double click or a lost answer is not carried out twice.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiAction, apiFetch } from '@/lib/api-client'
import { financialAccountKeys } from '@/hooks/useFinancialAccounts'

export interface OpeningBalance {
  id: string
  financialAccountId: string
  asOfDate: string
  amount: string
  note: string | null
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  preparedByUid: string
  preparedByName: string | null
  preparedAt: string
  decidedByUid: string | null
  decidedByName: string | null
  decidedAt: string | null
  decisionNote: string | null
  journalEntryId: string | null
  entryNumber: string | null
  evidence: Array<{ fileName: string; mimeType: string; sizeBytes: number; url: string }>
}

const BASE = '/finances/opening-balances'

export const openingBalanceKeys = {
  all: () => ['opening-balances'] as const,
  account: (accountId: string) => ['opening-balances', accountId] as const,
}

export function useOpeningBalances(accountId: string) {
  return useQuery({
    queryKey: openingBalanceKeys.account(accountId),
    queryFn: () => apiFetch<OpeningBalance[]>(`${BASE}?accountId=${encodeURIComponent(accountId)}`),
  })
}

function useOpeningMutation<V, R>(run: (v: V) => Promise<R>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: run,
    // Settled, not success: after a refusal the screen is stale too.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: openingBalanceKeys.all() })
      void qc.invalidateQueries({ queryKey: financialAccountKeys.all() })
      void qc.invalidateQueries({ queryKey: ['finance-ledger'] })
      void qc.invalidateQueries({ queryKey: ['approvals'] })
    },
  })
}

export const usePrepareOpeningBalance = () =>
  useOpeningMutation((v: { accountId: string; asOfDate: string; amount: string; note: string; file: File }) => {
    const body = new FormData()
    body.set('financialAccountId', v.accountId)
    body.set('asOfDate', v.asOfDate)
    body.set('amount', v.amount)
    if (v.note) body.set('note', v.note)
    body.set('file', v.file)
    return apiAction<{ id: string }>(`opening-balance-prepare:${v.accountId}`, BASE, { method: 'POST', body })
  })

export const useDecideOpeningBalance = () =>
  useOpeningMutation((v: { id: string; decision: 'approve' | 'reject'; note: string }) =>
    apiAction<{ id: string; status: string }>(`opening-balance-${v.decision}:${v.id}`, `${BASE}/${v.id}/${v.decision}`, {
      method: 'POST',
      body: JSON.stringify(v.note ? { note: v.note } : {}),
    }))
