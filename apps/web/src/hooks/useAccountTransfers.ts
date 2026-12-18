/**
 * apps/web/src/hooks/useAccountTransfers.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-01.
 * [PURPOSE]: Transfers between the school's payment accounts: the list, the accounts a transfer may use, and each step
 *   (start, approve, reject, withdraw, record sending, record arrival, reverse). Every change sends one Idempotency-Key
 *   per submission, and nothing on screen is updated before the server has answered.
 */
'use client'

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { apiAction, apiFetch, queryKeys } from '@/lib/api-client'
import type { AccountTransferStatus, FinancialAccountCategory } from '@shared/schemas/finance'

export interface TransferAccountRef {
  id: string
  displayName: string
  category: FinancialAccountCategory
  accountNumberMasked: string | null
}

export interface AccountTransferRow {
  id: string
  transferNumber: string
  status: AccountTransferStatus
  from: TransferAccountRef
  to: TransferAccountRef
  amountSent: string
  expectedFeeAmount: string
  feeAmount: string | null
  amountReceived: string | null
  inTransit: boolean
  sentReference: string | null
  receivedReference: string | null
  sentDate: string | null
  receivedDate: string | null
  note: string | null
  initiatedByUid: string
  initiatedByName: string | null
  initiatedAt: string
  approvedByName: string | null
  closedByName: string | null
  closedReason: string | null
  reversedByName: string | null
  reversalReason: string | null
}

export interface TransferAccountOption extends TransferAccountRef {
  ledgerBalance: string
  settlementAccountId: string | null
  settlementDelayDays: number | null
  expectedFeeRule: { percent?: number; flatAmount?: number } | null
  supportedMethods: string[]
}

export interface TransferPage {
  rows: AccountTransferRow[]
  total: number
  page: number
  pageSize: number
}

const keys = {
  all: ['account-transfers'] as const,
  list: (status: string, accountId: string, page: number) => ['account-transfers', 'list', status, accountId, page] as const,
  options: ['account-transfers', 'options'] as const,
}

export const TRANSFER_PAGE_SIZE = 25

export function useAccountTransfers(filter: { status: string; accountId: string; page: number }) {
  return useQuery({
    queryKey: keys.list(filter.status, filter.accountId, filter.page),
    queryFn: () => {
      const query = new URLSearchParams({ page: String(filter.page), pageSize: String(TRANSFER_PAGE_SIZE) })
      if (filter.status) query.set('status', filter.status)
      if (filter.accountId) query.set('accountId', filter.accountId)
      return apiFetch<TransferPage>(`/finances/transfers?${query.toString()}`)
    },
  })
}

export function useTransferAccounts() {
  return useQuery({ queryKey: keys.options, queryFn: () => apiFetch<TransferAccountOption[]>('/finances/transfers/options') })
}

function refresh(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: keys.all })
  void qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
}

const post = (slot: string, path: string, body: unknown) =>
  apiAction<AccountTransferRow>(slot, path, { method: 'POST', body: JSON.stringify(body) })

/** Amounts are text with two decimals, as the server's schemas require. */
export interface StartTransferVars {
  fromAccountId: string
  toAccountId: string
  amountSent: string
  expectedFeeAmount?: string
  inTransit: boolean
  sentReference?: string
  note?: string
}

export function useStartTransfer() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Transfer started', failureTitle: 'Could not start the transfer' },
    mutationFn: (vars: StartTransferVars) =>
      post(`transfer-create:${vars.fromAccountId}:${vars.toAccountId}`, '/finances/transfers', vars),
    onSettled: () => refresh(qc),
  })
}

export interface SendTransferVars {
  id: string
  sentDate: string
  sentReference?: string
  amountReceived?: string
  receivedReference?: string
}

export function useSendTransfer() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Sending recorded', failureTitle: 'Could not record the sending' },
    mutationFn: ({ id, ...body }: SendTransferVars) => post(`transfer-send:${id}`, `/finances/transfers/${id}/send`, body),
    onSettled: () => refresh(qc),
  })
}

export interface ReceiveTransferVars {
  id: string
  receivedDate: string
  amountReceived: string
  receivedReference?: string
}

export function useReceiveTransfer() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Arrival recorded', failureTitle: 'Could not record the arrival' },
    mutationFn: ({ id, ...body }: ReceiveTransferVars) => post(`transfer-receive:${id}`, `/finances/transfers/${id}/receive`, body),
    onSettled: () => refresh(qc),
  })
}

export type TransferDecision = 'approve' | 'reject' | 'cancel' | 'reverse'

const DECISION_TEXT: Record<TransferDecision, [string, string]> = {
  approve: ['Transfer approved', 'Could not approve the transfer'],
  reject: ['Transfer rejected', 'Could not reject the transfer'],
  cancel: ['Transfer withdrawn', 'Could not withdraw the transfer'],
  reverse: ['Transfer reversed', 'Could not reverse the transfer'],
}

export function useTransferDecision(decision: TransferDecision) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: DECISION_TEXT[decision][0], failureTitle: DECISION_TEXT[decision][1] },
    mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
      post(`transfer-${decision}:${id}`, `/finances/transfers/${id}/${decision}`, reason ? { reason } : {}),
    onSettled: () => refresh(qc),
  })
}
