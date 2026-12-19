'use client'

/**
 * apps/web/src/hooks/useFinanceStatements.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-01 (Part 5 §4.13).
 * [PURPOSE]: React Query hooks for /finances/reports. Amounts stay exact decimal text as the server sends them;
 *   they become numbers only when drawn.
 */
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api-client'
import type {
  AgeingReport, BalanceSheet, CashFlowStatement, ControlAccountReport, IncomeStatement, TrialBalance,
} from '@shared/types/finance-statements'

/** Either a financial period, or two days. */
export type StatementRange = { kind: 'period'; periodId: string } | { kind: 'dates'; from: string; to: string }

export const rangeQuery = (range: StatementRange): string =>
  range.kind === 'period' ? `periodId=${encodeURIComponent(range.periodId)}` : `from=${range.from}&to=${range.to}`

const rangeReady = (range: StatementRange) => (range.kind === 'period' ? range.periodId !== '' : Boolean(range.from && range.to && range.from <= range.to))

export const statementKeys = {
  all: ['finance-reports'] as const,
  trialBalance: (q: string) => ['finance-reports', 'trial-balance', q] as const,
  incomeStatement: (q: string) => ['finance-reports', 'income-statement', q] as const,
  balanceSheet: (q: string) => ['finance-reports', 'balance-sheet', q] as const,
  cashFlow: (q: string) => ['finance-reports', 'cash-flow', q] as const,
  ageing: (kind: string) => ['finance-reports', `${kind}-ageing`] as const,
  controlAccounts: () => ['finance-reports', 'control-accounts'] as const,
}

export const useTrialBalance = (query: string, enabled = true) =>
  useQuery({ queryKey: statementKeys.trialBalance(query), enabled, queryFn: () => apiFetch<TrialBalance>(`/finances/reports/trial-balance?${query}`) })

export const useIncomeStatement = (range: StatementRange) =>
  useQuery({
    queryKey: statementKeys.incomeStatement(rangeQuery(range)), enabled: rangeReady(range),
    queryFn: () => apiFetch<IncomeStatement>(`/finances/reports/income-statement?${rangeQuery(range)}`),
  })

/** `query` is `asAt=YYYY-MM-DD` or `periodId=...`. */
export const useBalanceSheet = (query: string, enabled = true) =>
  useQuery({ queryKey: statementKeys.balanceSheet(query), enabled, queryFn: () => apiFetch<BalanceSheet>(`/finances/reports/balance-sheet?${query}`) })

export const useCashFlow = (range: StatementRange) =>
  useQuery({
    queryKey: statementKeys.cashFlow(rangeQuery(range)), enabled: rangeReady(range),
    queryFn: () => apiFetch<CashFlowStatement>(`/finances/reports/cash-flow?${rangeQuery(range)}`),
  })

export const useAgeing = (kind: 'receivables' | 'payables') =>
  useQuery({ queryKey: statementKeys.ageing(kind), queryFn: () => apiFetch<AgeingReport>(`/finances/reports/${kind}-ageing`) })

export const useControlAccounts = () =>
  useQuery({ queryKey: statementKeys.controlAccounts(), queryFn: () => apiFetch<ControlAccountReport>('/finances/reports/control-accounts') })
