/**
 * apps/web/src/hooks/useReconciliation.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-02 (Part 5 §4.12).
 * [PURPOSE]: Bank and mobile-money statements: the accounts they are for, reading a file, importing it, its lines, the
 *   recorded movements still to be matched, and every step on a line (match, unmatch, divide, exclude, bring back, book,
 *   undo a booking). Every change sends one Idempotency-Key per submission; nothing on screen changes before the server
 *   has answered.
 *   [P7-03] Sign-off: the sign-off a statement is under, the list of sign-offs, sending one, and the four decisions
 *   (approve and lock, reject, withdraw, reopen).
 */
'use client'

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { apiAction, apiFetch, queryKeys } from '@/lib/api-client'
import type {
  FinancialAccountCategory, ReconciliationAdjustmentKind, ReconciliationStatus, StatementColumnMapping, StatementLineStatus,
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

/** A reconciliation sent for sign-off (the server's ReconciliationView). */
export interface ReconciliationSignOffRow {
  id: string
  reconciliationNumber: string
  statementImportId: string
  financialAccountId: string
  accountName: string
  accountNumberMasked: string | null
  periodStart: string
  periodEnd: string
  fileName: string
  status: ReconciliationStatus
  statementClosingBalance: string
  ledgerBalance: string
  outstandingReceipts: string
  outstandingPayments: string
  adjustedDifference: string
  differenceReason: string | null
  differenceWrittenOff: boolean
  summary: ReconciliationSummaryView
  preparedByUid: string
  preparedByName: string | null
  preparedAt: string
  reviewedByUid: string | null
  reviewedByName: string | null
  reviewedAt: string | null
  reviewNote: string | null
  lockedAt: string | null
  closedByUid: string | null
  closedByName: string | null
  closedAt: string | null
  closedReason: string | null
  version: number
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
  signOff: (importId: string) => ['reconciliation', 'sign-off', importId] as const,
  signOffs: (status: string, page: number) => ['reconciliation', 'sign-offs', status, page] as const,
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

/** The sign-off a statement is under now (waiting for approval or locked), or null. */
export function useStatementSignOff(importId: string | null) {
  return useQuery({
    queryKey: keys.signOff(importId ?? ''), enabled: importId !== null,
    queryFn: async () => (await apiFetch<{ signOff: ReconciliationSignOffRow | null }>(`/finances/reconciliation/imports/${importId}/sign-off`)).signOff,
  })
}

export const SIGN_OFF_PAGE_SIZE = 25

export function useReconciliations(status: string, page: number, enabled = true) {
  return useQuery({
    queryKey: keys.signOffs(status, page), enabled,
    queryFn: () => {
      const query = new URLSearchParams({ page: String(page), pageSize: String(SIGN_OFF_PAGE_SIZE) })
      if (status) query.set('status', status)
      return apiFetch<Paged<ReconciliationSignOffRow>>(`/finances/reconciliations?${query.toString()}`)
    },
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

// ─── SIGN-OFF (P7-03) ────────────────────────────────────────────────────────

export function useSendReconciliation() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Sent for approval', failureTitle: 'Could not send the reconciliation' },
    mutationFn: (vars: { statementImportId: string; differenceReason?: string }) =>
      apiAction<ReconciliationSignOffRow>(
        `signoff-send:${vars.statementImportId}`, '/finances/reconciliations',
        { method: 'POST', body: JSON.stringify(vars.differenceReason ? vars : { statementImportId: vars.statementImportId }) },
      ),
    onSettled: () => refresh(qc),
  })
}

export type SignOffDecision = 'approve' | 'reject' | 'cancel' | 'reopen'

const DECISION_TEXT: Record<SignOffDecision, [success: string, failure: string]> = {
  approve: ['Approved and locked', 'Could not approve the reconciliation'],
  reject: ['Reconciliation rejected', 'Could not reject the reconciliation'],
  cancel: ['Reconciliation withdrawn', 'Could not withdraw the reconciliation'],
  reopen: ['Reconciliation reopened', 'Could not reopen the reconciliation'],
}

/** Approving takes no reason; the other three need one. */
export function useDecideReconciliation(decision: SignOffDecision) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: DECISION_TEXT[decision][0], failureTitle: DECISION_TEXT[decision][1] },
    mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
      apiAction<ReconciliationSignOffRow>(
        `signoff-${decision}:${id}`, `/finances/reconciliations/${id}/${decision}`,
        { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) },
      ),
    onSettled: () => refresh(qc),
  })
}
