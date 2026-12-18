/**
 * apps/web/src/hooks/useCashbook.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-04 (Part 4 §11.5; Part 5 §4.12).
 * [PURPOSE]: The cashbook of a payment account (accounts, one page of lines, the lines for a download) and cash counts
 *   (list, what the form needs, recording, and the three decisions). Every change sends one Idempotency-Key per
 *   submission; nothing on screen changes before the server has answered.
 */
'use client'

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { apiAction, apiFetch, queryKeys } from '@/lib/api-client'
import type { CashCountStatus, FinancialAccountCategory, RecordCashCountInput } from '@shared/schemas/finance'

export interface CashbookAccountOption {
  id: string
  displayName: string
  category: FinancialAccountCategory
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED' | 'DRAFT'
  accountNumberMasked: string | null
}

export interface CashbookLine {
  id: string
  date: string
  entryNumber: string
  transactionNumber: string | null
  reference: string
  description: string
  moneyIn: string
  moneyOut: string
  balance: string
  reversed: boolean
  reversal: boolean
}

export interface CashbookPeriod {
  account: CashbookAccountOption
  from: string
  to: string
  openingBalance: string
  moneyIn: string
  moneyOut: string
  closingBalance: string
  rows: CashbookLine[]
  total: number
}

export interface CashbookPage extends CashbookPeriod {
  page: number
  pageSize: number
}

export interface CashCountRow {
  id: string
  countNumber: string
  financialAccountId: string
  accountName: string
  countDate: string
  countedAt: string
  countedAmount: string
  ledgerBalance: string
  variance: string
  varianceReason: string | null
  status: CashCountStatus
  countedByUid: string
  countedByName: string | null
  witnessUid: string
  witnessName: string | null
  approvedByUid: string | null
  approvedByName: string | null
  approvedAt: string | null
  approvalNote: string | null
  closedByUid: string | null
  closedByName: string | null
  closedAt: string | null
  closedReason: string | null
  version: number
}

export interface CashCountFormOptions {
  accounts: Array<{ id: string; displayName: string; accountNumberMasked: string | null; bookBalance: string }>
  witnesses: Array<{ uid: string; name: string }>
}

export const CASHBOOK_PAGE_SIZE = 50
export const CASH_COUNT_PAGE_SIZE = 25

const keys = {
  all: ['cashbook'] as const,
  accounts: ['cashbook', 'accounts'] as const,
  lines: (accountId: string, from: string, to: string, page: number) => ['cashbook', 'lines', accountId, from, to, page] as const,
  counts: (page: number) => ['cashbook', 'counts', page] as const,
  options: ['cashbook', 'count-options'] as const,
}

export function useCashbookAccounts(enabled = true) {
  return useQuery({
    queryKey: keys.accounts, enabled,
    queryFn: () => apiFetch<CashbookAccountOption[]>('/finances/cashbook/accounts'),
  })
}

export function useCashbook(accountId: string, from: string, to: string, page: number) {
  return useQuery({
    queryKey: keys.lines(accountId, from, to, page), enabled: accountId !== '' && from !== '' && to !== '' && from <= to,
    queryFn: () => {
      const query = new URLSearchParams({ from, to, page: String(page), pageSize: String(CASHBOOK_PAGE_SIZE) })
      return apiFetch<CashbookPage>(`/finances/cashbook/${accountId}?${query.toString()}`)
    },
  })
}

/** Reads every line of the period, when the person asks for the file. */
export function useCashbookExport() {
  return useMutation({
    meta: { failureTitle: 'Could not download the cashbook' },
    mutationFn: (vars: { accountId: string; from: string; to: string }) =>
      apiFetch<CashbookPeriod>(`/finances/cashbook/${vars.accountId}/export?${new URLSearchParams({ from: vars.from, to: vars.to }).toString()}`),
  })
}

export function useCashCounts(page: number, enabled = true) {
  return useQuery({
    queryKey: keys.counts(page), enabled,
    queryFn: () => {
      const query = new URLSearchParams({ page: String(page), pageSize: String(CASH_COUNT_PAGE_SIZE) })
      return apiFetch<{ rows: CashCountRow[]; total: number; page: number; pageSize: number }>(`/finances/cash-counts?${query.toString()}`)
    },
  })
}

export function useCashCountOptions() {
  return useQuery({
    queryKey: keys.options,
    queryFn: () => apiFetch<CashCountFormOptions>('/finances/cash-counts/options'),
    staleTime: 0,
  })
}

function refresh(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: keys.all })
  void qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
}

export function useRecordCashCount() {
  const qc = useQueryClient()
  return useMutation({
    meta: { failureTitle: 'Could not record the count' },
    mutationFn: (body: RecordCashCountInput) =>
      apiAction<CashCountRow>(`cash-count-record:${body.financialAccountId}`, '/finances/cash-counts', { method: 'POST', body: JSON.stringify(body) }),
    onSettled: () => refresh(qc),
  })
}

export type CashCountDecision = 'approve' | 'reject' | 'cancel'

const DECISION_TEXT: Record<CashCountDecision, [success: string, failure: string]> = {
  approve: ['Difference approved and posted', 'Could not approve the difference'],
  reject: ['Cash count rejected', 'Could not reject the count'],
  cancel: ['Cash count withdrawn', 'Could not withdraw the count'],
}

/** Approving takes an optional note; rejecting and withdrawing need a reason. */
export function useDecideCashCount(decision: CashCountDecision) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: DECISION_TEXT[decision][0], failureTitle: DECISION_TEXT[decision][1] },
    mutationFn: ({ id, body }: { id: string; body: { notes?: string } | { reason: string } }) =>
      apiAction<CashCountRow>(`cash-count-${decision}:${id}`, `/finances/cash-counts/${id}/${decision}`, { method: 'POST', body: JSON.stringify(body) }),
    onSettled: () => refresh(qc),
  })
}
