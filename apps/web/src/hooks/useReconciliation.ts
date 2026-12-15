/**
 * apps/web/src/hooks/useReconciliation.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-02 (Part 5 §4.12).
 * [PURPOSE]: Bank and mobile-money statements: the accounts they are for, reading a file, importing it, its lines, the
 *   recorded movements still to be matched, and every step on a line (match, unmatch, divide, exclude, bring back, book,
 *   undo a booking). Every change sends one Idempotency-Key per submission; nothing on screen changes before the server
 *   has answered.
 */
'use client'

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { apiAction, apiFetch, queryKeys } from '@/lib/api-client'
import type {
  FinancialAccountCategory, ReconciliationAdjustmentKind, StatementColumnMapping, StatementLineStatus,
} from '@shared/schemas/finance'

export interface StatementAccountOption {
  id: string
  displayName: string
  category: FinancialAccountCategory
  accountNumberMasked: string | null
}

export interface StatementPreview {
  headers: string[]
  sampleRows: string[][]
  format: 'CSV' | 'XLSX'
  savedMapping: StatementColumnMapping | null
}

export interface LineCounts {
  UNMATCHED: number
  SUGGESTED: number
  MATCHED: number
  EXCLUDED: number
  ADJUSTED: number
}

export interface StatementImportRow {
  id: string
  financialAccountId: string
  accountName: string
  periodStart: string
  periodEnd: string
  openingBalance: string
  closingBalance: string
  fileName: string
  lineCount: number
  status: 'IMPORTED' | 'REMOVED'
  importedByName: string | null
  importedAt: string
  removedReason: string | null
  counts: LineCounts
}

export interface StatementImportResult extends StatementImportRow {
  skippedRows: number
  autoMatched: number
  warnings: string[]
}

export interface MovementRow {
  transactionId: string
  transactionNumber: string
  date: string
  label: string
  who: string | null
  references: string[]
  direction: 'IN' | 'OUT'
  amount: string
  remaining: string
}

export interface SuggestionRow extends MovementRow {
  reason: 'REFERENCE' | 'REFERENCE_IN_DESCRIPTION' | 'AMOUNT_AND_DATE' | 'AMOUNT'
}

export interface StatementLineRow {
  id: string
  lineNumber: number
  lineDate: string
  description: string
  reference: string | null
  debit: string
  credit: string
  runningBalance: string | null
  matchStatus: StatementLineStatus
  isPart: boolean
  excludeReason: string | null
  matches: Array<{ transactionId: string; amount: string; method: 'AUTO' | 'MANUAL'; movement: MovementRow | null }>
  booked: { kind: 'BANK_CHARGE' | 'UNIDENTIFIED_RECEIPT' | 'DIFFERENCE'; reason: string } | null
}

export interface Paged<T> {
  rows: T[]
  total: number
  page: number
  pageSize: number
}

export interface ReconciliationSummaryView {
  asAt: string
  statementBalance: string
  depositsNotOnStatement: string
  paymentsNotOnStatement: string
  bookBalance: string
  unrecordedIn: string
  unrecordedOut: string
  excludedNet: string
  recordedLaterNet: string
  difference: string
}

export const STATEMENT_PAGE_SIZE = 50
export const MOVEMENT_PAGE_SIZE = 25
export const IMPORT_PAGE_SIZE = 25

const keys = {
  all: ['reconciliation'] as const,
  accounts: ['reconciliation', 'accounts'] as const,
  imports: (accountId: string, page: number) => ['reconciliation', 'imports', accountId, page] as const,
  one: (id: string) => ['reconciliation', 'import', id] as const,
  lines: (id: string, status: string, page: number) => ['reconciliation', 'lines', id, status, page] as const,
  summary: (id: string) => ['reconciliation', 'summary', id] as const,
  movements: (accountId: string, search: string, direction: string, page: number) =>
    ['reconciliation', 'movements', accountId, search, direction, page] as const,
  suggestions: (lineId: string) => ['reconciliation', 'suggestions', lineId] as const,
}

export function useStatementAccounts() {
  return useQuery({ queryKey: keys.accounts, queryFn: () => apiFetch<StatementAccountOption[]>('/finances/reconciliation/accounts') })
}

export function useStatementImports(accountId: string, page: number) {
  return useQuery({
    queryKey: keys.imports(accountId, page),
    queryFn: () => {
      const query = new URLSearchParams({ page: String(page), pageSize: String(IMPORT_PAGE_SIZE) })
      if (accountId) query.set('accountId', accountId)
      return apiFetch<Paged<StatementImportRow>>(`/finances/reconciliation/imports?${query.toString()}`)
    },
  })
}

export function useStatementImport(id: string | null) {
  return useQuery({
    queryKey: keys.one(id ?? ''), enabled: id !== null,
    queryFn: () => apiFetch<StatementImportRow>(`/finances/reconciliation/imports/${id}`),
  })
}

export function useStatementLines(id: string | null, status: string, page: number) {
  return useQuery({
    queryKey: keys.lines(id ?? '', status, page), enabled: id !== null,
    queryFn: () => {
      const query = new URLSearchParams({ page: String(page), pageSize: String(STATEMENT_PAGE_SIZE) })
      if (status) query.set('status', status)
      return apiFetch<Paged<StatementLineRow>>(`/finances/reconciliation/imports/${id}/lines?${query.toString()}`)
    },
  })
}

export function useReconciliationSummary(id: string | null) {
  return useQuery({
    queryKey: keys.summary(id ?? ''), enabled: id !== null,
    queryFn: () => apiFetch<ReconciliationSummaryView>(`/finances/reconciliation/imports/${id}/summary`),
  })
}

export function useUnmatchedMovements(accountId: string | null, search: string, direction: '' | 'IN' | 'OUT', page: number) {
  return useQuery({
    queryKey: keys.movements(accountId ?? '', search, direction, page), enabled: accountId !== null,
    queryFn: () => {
      const query = new URLSearchParams({ page: String(page), pageSize: String(MOVEMENT_PAGE_SIZE) })
      if (search) query.set('search', search)
      if (direction) query.set('direction', direction)
      return apiFetch<Paged<MovementRow>>(`/finances/reconciliation/accounts/${accountId}/movements?${query.toString()}`)
    },
  })
}

export function useLineSuggestions(lineId: string | null) {
  return useQuery({
    queryKey: keys.suggestions(lineId ?? ''), enabled: lineId !== null,
    queryFn: () => apiFetch<SuggestionRow[]>(`/finances/reconciliation/lines/${lineId}/suggestions`),
  })
}

function refresh(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: keys.all })
  void qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
}

/** What the server reads from the form: the file, and the other fields as text (the column choice as JSON). */
export function statementForm(file: File, fields: Record<string, string>): FormData {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  form.append('file', file)
  return form
}

export function usePreviewStatement() {
  return useMutation({
    meta: { failureTitle: 'Could not read the file' },
    mutationFn: (vars: { file: File; financialAccountId: string }) =>
      apiFetch<StatementPreview>('/finances/reconciliation/imports/preview', {
        method: 'POST', body: statementForm(vars.file, { financialAccountId: vars.financialAccountId }),
      }),
  })
}

export interface ImportStatementVars {
  file: File
  financialAccountId: string
  periodStart: string
  periodEnd: string
  openingBalance: string
  closingBalance: string
  mapping: StatementColumnMapping
}

export function useImportStatement() {
  const qc = useQueryClient()
  return useMutation({
    meta: { failureTitle: 'Could not import the statement' },
    mutationFn: ({ file, mapping, ...fields }: ImportStatementVars) =>
      apiAction<StatementImportResult>(
        `statement-import:${fields.financialAccountId}:${fields.periodStart}:${fields.periodEnd}`,
        '/finances/reconciliation/imports',
        { method: 'POST', body: statementForm(file, { ...fields, mapping: JSON.stringify(mapping) }) },
      ),
    onSettled: () => refresh(qc),
  })
}

const post = <T>(slot: string, path: string, body: unknown = {}) =>
  apiAction<T>(slot, `/finances/reconciliation${path}`, { method: 'POST', body: JSON.stringify(body) })

export function useRematchStatement() {
  const qc = useQueryClient()
  return useMutation({
    meta: { failureTitle: 'Could not match the statement' },
    mutationFn: (id: string) => post<{ matched: number; suggested: number }>(`statement-rematch:${id}`, `/imports/${id}/rematch`),
    onSettled: () => refresh(qc),
  })
}

export function useRemoveStatement() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Statement removed', failureTitle: 'Could not remove the statement' },
    mutationFn: (vars: { id: string; reason: string }) =>
      post<StatementImportRow>(`statement-remove:${vars.id}`, `/imports/${vars.id}/remove`, { reason: vars.reason }),
    onSettled: () => refresh(qc),
  })
}

export function useMatchLine() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Line matched', failureTitle: 'Could not match the line' },
    mutationFn: (vars: { lineId: string; items: Array<{ transactionId: string; amount: string }> }) =>
      post<StatementLineRow>(`statement-match:${vars.lineId}`, `/lines/${vars.lineId}/match`, { items: vars.items }),
    onSettled: () => refresh(qc),
  })
}

export function useUnmatchLine() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Line unmatched', failureTitle: 'Could not unmatch the line' },
    mutationFn: (lineId: string) => post<StatementLineRow>(`statement-unmatch:${lineId}`, `/lines/${lineId}/unmatch`),
    onSettled: () => refresh(qc),
  })
}

export function useRestoreLine() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Line brought back', failureTitle: 'Could not bring the line back' },
    mutationFn: (lineId: string) => post<StatementLineRow>(`statement-restore:${lineId}`, `/lines/${lineId}/restore`),
    onSettled: () => refresh(qc),
  })
}

export function useSplitLine() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Line divided', failureTitle: 'Could not divide the line' },
    mutationFn: (vars: { lineId: string; parts: Array<{ amount: string; note?: string }> }) =>
      post<StatementLineRow[]>(`statement-split:${vars.lineId}`, `/lines/${vars.lineId}/split`, { parts: vars.parts }),
    onSettled: () => refresh(qc),
  })
}

export function useExcludeLine() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Line excluded', failureTitle: 'Could not exclude the line' },
    mutationFn: (vars: { lineId: string; reason: string }) =>
      post<StatementLineRow>(`statement-exclude:${vars.lineId}`, `/lines/${vars.lineId}/exclude`, { reason: vars.reason }),
    onSettled: () => refresh(qc),
  })
}

export function useAdjustLine() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Entry booked', failureTitle: 'Could not book the entry' },
    mutationFn: (vars: { lineId: string; kind: ReconciliationAdjustmentKind; reason: string }) =>
      post<StatementLineRow>(`statement-adjust:${vars.lineId}`, `/lines/${vars.lineId}/adjust`, { kind: vars.kind, reason: vars.reason }),
    onSettled: () => refresh(qc),
  })
}

export function useUndoAdjustment() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Booking undone', failureTitle: 'Could not undo the booking' },
    mutationFn: (vars: { lineId: string; reason: string }) =>
      post<StatementLineRow>(`statement-undo:${vars.lineId}`, `/lines/${vars.lineId}/undo-adjustment`, { reason: vars.reason }),
    onSettled: () => refresh(qc),
  })
}
