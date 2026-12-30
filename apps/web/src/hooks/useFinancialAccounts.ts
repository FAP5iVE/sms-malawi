'use client'

/**
 * apps/web/src/hooks/useFinancialAccounts.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-04 (Part 5 §4.1: Payment Accounts).
 * [PURPOSE]: React Query hooks for /finances/financial-accounts. Reads come back as the server sends them (amounts as
 *   text, account numbers masked). Nothing is updated optimistically: every change refetches. The full account number
 *   is fetched on demand and is deliberately kept out of the query cache.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api-client'
import type {
  CreateFinancialAccountInput,
  FinancialAccountCategory,
  FinancialAccountStatus,
  FinancialAccountUse,
  UpdateFinancialAccountInput,
} from '@shared/schemas/finance'

export interface FinancialAccount {
  id: string
  accountCode: string
  category: FinancialAccountCategory
  displayName: string
  providerName: string | null
  providerId: string | null
  registeredName: string | null
  accountNumberMasked: string | null
  branch: string | null
  custodianStaffId: string | null
  location: string | null
  currency: string
  purpose: string | null
  description: string | null
  supportedMethods: string[]
  allowedUses: FinancialAccountUse[]
  ledgerAccountId: string
  ledgerAccountCode: string
  ledgerAccountName: string
  ledgerBalance: string
  settlementAccountId: string | null
  settlementDelayDays: number | null
  expectedFeeRule: { percent?: number; flatAmount?: number; note?: string } | null
  requiresReconciliation: boolean
  status: FinancialAccountStatus
  openingBalanceDate: string | null
  openingEntryId: string | null
  createdByUid: string
  submittedByUid: string | null
  submittedAt: string | null
  approvedByUid: string | null
  approvedAt: string | null
  deactivatedAt: string | null
  deactivationReason: string | null
  archivedAt: string | null
  pendingChange: { proposedByUid: string; proposedAt: string; reason: string | null; changes: Record<string, unknown> } | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface SelectableFinancialAccount {
  id: string
  accountCode: string
  displayName: string
  category: FinancialAccountCategory
  providerName: string | null
  accountNumberMasked: string | null
  currency: string
  supportedMethods: string[]
  ledgerAccountId: string
}

export interface FinancialAccountRevision {
  id: string
  version: number
  action: string
  changedFields: unknown
  changedByUid: string
  changedByName: string | null
  reason: string | null
  createdAt: string
}

export interface FinancialAccountTransaction {
  journalEntryId: string
  entryNumber: string
  entryDate: string
  reference: string
  description: string
  moneyIn: string
  moneyOut: string
}

export interface FinancialProviderOption { id: string; name: string; category: FinancialAccountCategory }

export type DuplicateCheck =
  | { duplicate: false }
  | { duplicate: true; account: { id: string; accountCode: string; displayName: string; status: FinancialAccountStatus; accountNumberMasked: string | null } }

const BASE = '/finances/financial-accounts'

export const financialAccountKeys = {
  all: () => ['financial-accounts'] as const,
  list: () => ['financial-accounts', 'list'] as const,
  providers: () => ['financial-accounts', 'providers'] as const,
  selectable: (use: FinancialAccountUse, method?: string) => ['financial-accounts', 'selectable', use, method ?? ''] as const,
  revisions: (id: string) => ['financial-accounts', 'revisions', id] as const,
  transactions: (id: string) => ['financial-accounts', 'transactions', id] as const,
}

/** Every account. The registry is a handful of rows, so the screen filters them itself. */
export function useFinancialAccounts(enabled = true) {
  return useQuery({
    queryKey: financialAccountKeys.list(),
    enabled,
    queryFn: () => apiFetch<FinancialAccount[]>(BASE),
  })
}

/** The pick-list a payment screen reads: active accounts open for this workflow and method. */
export function useSelectableAccounts(use: FinancialAccountUse | null, method?: string, incoming = false) {
  return useQuery({
    queryKey: [...financialAccountKeys.selectable(use ?? 'RECEIVE_STUDENT_PAYMENTS', method), ...(incoming ? ['incoming'] : [])],
    enabled: use !== null,
    queryFn: () => {
      const params = new URLSearchParams({ use: use! })
      if (method) params.set('method', method)
      if (incoming) params.set('incoming', '1')
      return apiFetch<SelectableFinancialAccount[]>(`${BASE}/selectable?${params}`)
    },
  })
}

export function useFinancialProviders(enabled = true) {
  return useQuery({
    queryKey: financialAccountKeys.providers(),
    enabled,
    queryFn: () => apiFetch<FinancialProviderOption[]>(`${BASE}/providers`),
  })
}

export function useAccountRevisions(id: string | null) {
  return useQuery({
    queryKey: financialAccountKeys.revisions(id ?? ''),
    enabled: id !== null,
    queryFn: () => apiFetch<FinancialAccountRevision[]>(`${BASE}/${id}/revisions`),
  })
}

export function useAccountTransactions(id: string | null) {
  return useQuery({
    queryKey: financialAccountKeys.transactions(id ?? ''),
    enabled: id !== null,
    queryFn: () => apiFetch<FinancialAccountTransaction[]>(`${BASE}/${id}/transactions`),
  })
}

/** The full number. The server writes an audit row every time. Not cached: it lives only in the caller's state. */
export function useRevealAccountNumber() {
  return useMutation({
    gcTime: 0,
    mutationFn: (id: string) => apiFetch<{ id: string; accountCode: string; accountNumber: string | null }>(`${BASE}/${id}/details`),
  })
}

export function useCheckDuplicateAccount() {
  return useMutation({
    gcTime: 0,
    mutationFn: (v: { category: 'BANK' | 'MOBILE_MONEY'; providerName: string | null; accountNumber: string; excludeId?: string }) =>
      apiFetch<DuplicateCheck>(`${BASE}/check-duplicate`, { method: 'POST', body: JSON.stringify(v) }),
  })
}

function useAccountMutation<V, R = FinancialAccount>(run: (v: V) => Promise<R>) {
  const qc = useQueryClient()
  return useMutation({
    // The request body can hold an account number: do not keep it in the mutation cache.
    gcTime: 0,
    mutationFn: run,
    // Settled, not success: a refusal ("someone else changed it") means the list on screen is stale too.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: financialAccountKeys.all() })
      void qc.invalidateQueries({ queryKey: ['finance-ledger'] })
      void qc.invalidateQueries({ queryKey: ['approvals'] })
    },
  })
}

const post = <R = FinancialAccount>(path: string, body?: unknown) =>
  apiFetch<R>(`${BASE}${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) })

export const useCreateFinancialAccount = () =>
  useAccountMutation((v: CreateFinancialAccountInput) => post('', v))

export const useUpdateFinancialAccount = () =>
  useAccountMutation((v: { id: string; patch: UpdateFinancialAccountInput }) =>
    apiFetch<FinancialAccount>(`${BASE}/${v.id}`, { method: 'PATCH', body: JSON.stringify(v.patch) }))

export const useSubmitFinancialAccount = () =>
  useAccountMutation((id: string) => post(`/${id}/submit`))

export const useDecideFinancialAccount = () =>
  useAccountMutation((v: { id: string; target: 'draft' | 'change'; decision: 'APPROVE' | 'REJECT'; note?: string }) =>
    post(`/${v.id}/${v.target === 'change' ? 'pending-change/decision' : 'decision'}`, {
      decision: v.decision,
      ...(v.note ? { note: v.note } : {}),
    }))

export type AccountLifecycleAction = 'deactivate' | 'activate' | 'archive'

export const useAccountLifecycle = () =>
  useAccountMutation((v: { id: string; action: AccountLifecycleAction; reason: string }) =>
    post(`/${v.id}/${v.action}`, v.reason ? { reason: v.reason } : {}))
