/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: apps/web/src/hooks/useFinances.ts
 * [R-PHASE]: R1 — API Client & Query-Key Singleton Consolidation; R9 —
 *   Finance I adds useStudentBalance() below; R15 — UI/UX Polish gates
 *   useFinanceSummary() on both arguments resolving, since callers now
 *   source year/term from useCurrentAcademicPeriod() (SETTING_KEYS)
 *   instead of hardcoding them; 2026-09-05 — Invoice Entry & Allocation /
 *   Bulk Invoice Generator / Finance Fee Structure / Settings & Fee
 *   Catalog / Student Portal Statement redesign adds useUpdateFeeStructure,
 *   useFeeCommitments/useUpsertFeeCommitment/useUpdateFeeCommitmentStatus,
 *   useAddInvoiceLineItem, and useBulkGenerateInvoices below.
 * [PURPOSE]: Finance summary/invoices/expenses/budget/scholarship hooks — repointed at the canonical apiFetch/queryKeys singleton.
 * [DEPENDS ON]: W/lib/api-client.ts
 */
'use client'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type {
  ApiFinanceSummary, ApiInvoice, ApiExpense, ApiExpensePayment, ApiScholarship, ApiDebtsSummary,
  ApiStudentCredit, ApiRefund, ApiStudentRefund, ApiSponsor, ApiSponsorRefund, ApiSponsorStatement, ApiInstallmentPlan, ApiFeeStructure, ApiStudentFeeCommitment, ApiBulkInvoiceResult,
  ApiStudentBillingStandingResponse, ApiPostingExceptionList, ApiLibraryFine, ApiStaffFineClearance, ApiFineReports,
} from '@shared/types/api'
import type {
  RecordPaymentInput, RecordPaymentV2Input, CreateExpenseV2Input, CreateBudgetInput,
  CreateFeeStructureInput, UpdateFeeStructureInput, GenerateInvoiceInput,
  AddInvoiceLineItemInput, CreateStudentFeeCommitmentInput,
  UpdateStudentFeeCommitmentInput, BulkGenerateInvoicesInput,
} from '@shared/schemas/finance'
import { toast } from 'sonner'
import { apiAction, apiFetch, ApiError, ReplayedActionError, actionKeyFor, isKeyReuseError, isReplayResponse, queryKeys, releaseActionKey } from '@/lib/api-client'
import { openPdfPreview, PdfPreviewError } from '@/lib/pdfPreview'

export function useFinanceSummary(academicYear: string, term: number) {
  return useQuery({
    queryKey: queryKeys.finances.summary(academicYear, term),
    queryFn: () =>
      apiFetch<ApiFinanceSummary>(`/finances/summary?academicYear=${academicYear}&term=${term}`),
    refetchInterval: 30_000,
    // R15 — callers now source year/term from useCurrentAcademicPeriod()
    // (SETTING_KEYS) instead of hardcoding them; don't fire until both
    // settings have resolved.
    enabled: !!academicYear && !!term,
  })
}

// [ALGOLIA ROLLOUT — Tier 2 item 7, stopgap] GET /finances/invoices used to
// return an unbounded-by-consumer-expectation raw array capped at a
// hardcoded `take: 100` server-side — the same silent-truncation bug class
// as the original User Management item. The route now paginates properly
// (real total/page/pages), so this hook loops every page and concatenates,
// preserving its existing `ApiInvoice[]` contract for both callers
// (StudentFeeStructure.tsx, InvoicesTab.tsx) rather than pushing a
// pagination-envelope shape change out to them. Same stopgap-not-endgame
// note as useUsers() in useAdmin.ts: once InvoicesTab's search/filter/sort
// move to querying the `invoices` Algolia index directly, this should go
// back to fetching one page at a time and let Algolia own pagination.
interface ApiInvoicePage { invoices: ApiInvoice[]; total: number; page: number; pages: number }
export function useInvoices(
  filters: { academicYear?: string; term?: number; status?: string; studentId?: string } = {},
  enabled = true
) {
  const params = new URLSearchParams()
  Object.entries(filters).forEach(([k, v]) => {
    if (v !== undefined) params.set(k, String(v))
  })
  return useQuery({
    queryKey: queryKeys.finances.invoices(filters),
    queryFn: async () => {
      const allInvoices: ApiInvoice[] = []
      let page = 1
      for (;;) {
        const query = new URLSearchParams(params)
        query.set('page', String(page))
        query.set('pageSize', '200')
        const result = await apiFetch<ApiInvoicePage>(`/finances/invoices?${query}`)
        allInvoices.push(...result.invoices)
        if (page >= result.pages) break
        page++
      }
      return allInvoices
    },
    enabled,
  })
}

// [2026-11-24] The "who to bill" list under the student search bar on Invoice
// Entry & Allocation: every ACTIVE student with what they owe across all terms
// and years, and how long the oldest unpaid invoice has been overdue. Lives
// under the ['finances'] key prefix, so recording a payment or generating an
// invoice (both invalidate queryKeys.finances.all()) refreshes it with no extra
// wiring. Ordering, filtering and paging are done on the client (see
// InvoicesTab.tsx) because the whole list is one small payload.
export function useStudentBillingStanding(academicYear: string, term: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.finances.billingStanding(academicYear, term),
    queryFn: () =>
      apiFetch<ApiStudentBillingStandingResponse>(
        `/finances/billing-standing?academicYear=${encodeURIComponent(academicYear)}&term=${term}`
      ),
    enabled: enabled && !!academicYear && !!term,
  })
}

/**
 * [R-PHASE]: R9 — Finance I: Invoicing, Fees & the Accounting Ledger
 *   Reconnection
 * Student self-service balance view — GET /finances/balance/:studentId is
 * ownership-checked server-side and reachable by the `student` role,
 * unlike GET /finances/invoices whose role list excludes `student`
 * entirely. `studentId` is only meaningful for staff callers viewing a
 * specific student; a student-role caller's own Firebase UID is resolved
 * to their real Prisma Student.id server-side regardless of what is
 * passed here (see finances.ts's GET /balance/:studentId).
 */
// [ADDRESSED 2026-09-05] GET /finances/invoices/:id has existed and
// worked since before this session -- confirmed secured (FINANCE_ROLES +
// student, own-record only) -- but had no matching hook, unlike every
// other single-resource GET in this app (useStudent(id) alongside
// useStudents(), useClass(id) alongside useClasses()). Adding this closes
// that one gap so the route is actually reachable from the client. None
// of the five redesigned finance screens need it themselves -- each
// looks an invoice up by (studentId, academicYear, term) via
// useInvoices(), not by a already-known id -- so this has no forced
// call site yet. It's the same kind of standing, reusable
// infrastructure useStudent()/useClass() already are.
export function useInvoiceDetail(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.finances.invoice(id),
    queryFn: () => apiFetch<ApiInvoice>(`/finances/invoices/${id}`),
    enabled: enabled && !!id,
  })
}

export function useStudentBalance(studentId: string, academicYear: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.finances.balance(studentId, academicYear),
    queryFn: () =>
      apiFetch<{ invoices: ApiInvoice[]; totalBalance: number }>(
        `/finances/balance/${studentId}?academicYear=${academicYear}`
      ),
    enabled: enabled && !!studentId,
  })
}

export function useRecordPayment() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Payment recorded', failureTitle: 'Could not record payment', affectsRisk: true },   // refreshes student risk badges (see QueryProvider)
    // [P1-06] One idempotency key per payment attempt, kept until the server confirms it: sending the same payment
    // again (lost connection, double click, reload) returns the first result instead of recording a second one.
    mutationFn: async (data: RecordPaymentInput | RecordPaymentV2Input) => {
      const slot = `payment:${data.invoiceId}`
      try {
        let replayed = false
        const result = await apiFetch<{ payment: unknown; invoice: ApiInvoice }>('/finances/payments', {
          method: 'POST',
          headers: { 'Idempotency-Key': actionKeyFor(slot) },
          body: JSON.stringify(data),
        }, undefined, (res) => { replayed = isReplayResponse(res) })
        releaseActionKey(slot)
        // The server answered from an earlier payment under this key: say so, never "Payment recorded".
        if (replayed) throw new ReplayedActionError()
        return result
      } catch (err) {
        if (err instanceof ReplayedActionError) throw err
        if (!isKeyReuseError(err)) throw err
        // An earlier attempt with different details DID go through. Show it before anything else is recorded.
        releaseActionKey(slot)
        await qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
        throw new ApiError(
          'An earlier attempt on this invoice was already recorded with different details. Check its payments before recording another.',
          422,
        )
      }
    },
    // [FIXED 2026-10-22] These invalidations used to be fire-and-forget, so
    // mutateAsync() resolved while the invoice refetch was still in flight and
    // Invoice Entry & Allocation rebuilt its ledger from the PRE-payment
    // invoice (red balance until a manual refresh -> invitation to record the
    // same payment twice). Returning the promise keeps the mutation pending --
    // and the form locked -- until the fresh balances have actually landed.
    onSuccess: async (_result, variables) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
        qc.invalidateQueries({ queryKey: queryKeys.finances.invoice(variables.invoiceId) }),
      ])
    },
  })
}

// [PRODUCTION FIX] The backend endpoint (POST /finances/invoices/generate)
// already existed and works — nothing in the UI ever called it.
// InvoicesTab.tsx (same phase) is this hook's only caller.
export function useGenerateInvoice() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Invoice generated', failureTitle: 'Could not generate invoice', affectsRisk: true },   // refreshes student risk badges (see QueryProvider)
    mutationFn: (data: GenerateInvoiceInput) =>
      apiFetch<ApiInvoice>('/finances/invoices/generate', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    // Awaited -- see useRecordPayment: the caller continues straight on to
    // record a payment against this invoice and must see it in the cache.
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
    },
  })
}

export function useExpenses(filters: { academicYear?: string; term?: number } = {}) {
  const params = new URLSearchParams()
  Object.entries(filters).forEach(([k, v]) => {
    if (v !== undefined) params.set(k, String(v))
  })
  return useQuery({
    queryKey: queryKeys.finances.expenses(filters),
    queryFn: () => apiFetch<ApiExpense[]>(`/finances/expenses?${params}`),
  })
}

/**
 * [R-PHASE]: R9 — Finance I: Invoicing, Fees & the Accounting Ledger
 *   Reconnection
 * Expense workflow hooks — Create, Approve, Reject, and receipt
 * upload/view. ExpensesTab.tsx was previously a read-only list; these
 * back the new three-state workflow view.
 */
export function useCreateExpense() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Expense created', failureTitle: 'Could not create expense' },
    mutationFn: (data: CreateExpenseV2Input) =>
      apiFetch<ApiExpense>('/finances/expenses', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
  })
}

export function useUploadExpenseReceipt() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Expense receipt uploaded', failureTitle: 'Could not upload expense receipt' },
    mutationFn: ({ expenseId, file }: { expenseId: string; file: File }) => {
      const formData = new FormData()
      formData.append('file', file)
      return apiFetch<{ receiptKey: string }>(`/finances/expenses/${expenseId}/receipt`, {
        method: 'POST',
        body: formData,
      })
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
  })
}

// [PDF PREVIEW] Receipt openers. The API returns the file's /api/files/<id>
// proxy URL; openPdfPreview() opens it in the browser's own PDF viewer (new
// tab) with the caller's ID token attached — a bare window.open(url) could not
// authenticate, so the proxy answered 401. The tab has to be opened inside the
// click, so the opening lives in the mutationFn (not onSuccess, which runs
// after the round-trip). Failures are toasted: before, they were silent.
function openReceiptPreview(path: string): Promise<void> {
  return openPdfPreview(async () => (await apiFetch<{ url: string }>(path)).url)
}

function receiptErrorMessage(err: unknown): string {
  return err instanceof ApiError || err instanceof PdfPreviewError
    ? err.message
    : 'Could not open this receipt.'
}

export function useViewExpenseReceipt() {
  return useMutation({
    meta: { feedback: 'manual' },
    mutationFn: (expenseId: string) => openReceiptPreview(`/finances/expenses/${expenseId}/receipt`),
    onError: (err) => toast.error(receiptErrorMessage(err)),
  })
}

// [PRODUCTION FIX 2026-07-27] paidImmediately decides which ledger account
// the approval posts against — see finances.ts's approve route. Defaults to
// true (existing behaviour: approval = paid) when omitted.
export function useApproveExpense() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Expense approved', failureTitle: 'Could not approve expense' },
    mutationFn: ({ expenseId, paidImmediately = true, budgetOverrideReason, allocations }: {
      expenseId: string; paidImmediately?: boolean; budgetOverrideReason?: string
      /** [P4-01] The budget line(s) charged, adding up to the expense. */
      allocations?: Array<{ budgetId: string; amount: number }>
    }) =>
      apiAction<ApiExpense>(`expense-approve:${expenseId}`, `/finances/expenses/${expenseId}/approve`, {
        method: 'PATCH',
        body:   JSON.stringify({ paidImmediately, budgetOverrideReason, ...(allocations ? { allocations } : {}) }),
      }),
    // [P1-08] Also after a refusal: "already approved" means this list is out of date.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
      qc.invalidateQueries({ queryKey: queryKeys.finances.debts() })
    },
  })
}

// Clears a vendor/company debt previously approved with paidImmediately=false.
export function useMarkExpensePaid() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Expense marked as paid', failureTitle: 'Could not mark the expense as paid' },
    mutationFn: (expenseId: string) =>
      apiAction<ApiExpense>(`expense-paid:${expenseId}`, `/finances/expenses/${expenseId}/mark-paid`, { method: 'PATCH' }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
      qc.invalidateQueries({ queryKey: queryKeys.finances.debts() })
    },
  })
}

/**
 * [P1-07] Financial problems that need a person. The Finance page shows how many there are; the Control Centre
 * (plan P8-04) will list them and act on them.
 */
export function usePostingExceptions() {
  return useQuery({
    queryKey: queryKeys.finances.postingExceptions(),
    queryFn:  () => apiFetch<ApiPostingExceptionList>('/finances/exceptions?limit=1'),
    refetchInterval: 60_000,
  })
}

export function useDebts() {
  return useQuery({
    queryKey: queryKeys.finances.debts(),
    queryFn:  () => apiFetch<ApiDebtsSummary>('/finances/debts'),
  })
}

export function useRejectExpense() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Expense rejected', failureTitle: 'Could not reject expense' },
    mutationFn: (expenseId: string) =>
      apiFetch<ApiExpense>(`/finances/expenses/${expenseId}/reject`, { method: 'PATCH' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
  })
}

export interface BudgetLine {
  /** A new amount waiting for approval, and why. */
  pendingAllocated?: number | null
  pendingReason?: string | null
  id: string
  department: string
  category: string
  /** null = a full-year budget, which applies to every term. */
  term: number | null
  budgetWindowId: string | null
  description: string | null
  allocated: number
  spent: number
  /** Promised to open requisitions/POs but not yet spent. */
  committed: number
  remaining: number
  /** allocated − committed − spent: what a new requisition can still draw on. */
  available: number
  /** [P4-01] SM-22. Only an APPROVED line takes spending. */
  approvalStatus: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED'
  decisionReason: string | null
  /** Σ expense allocations on the line; equals `spent` once history is repaired. */
  allocationsTotal: number
}

// Budget vs Actual for the viewing year/term. A term includes the full-year budgets too.
export function useBudgetVsActual(academicYear: string, term?: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.finances.budget(academicYear, term),
    queryFn: () =>
      apiFetch<BudgetLine[]>(
        `/finances/budget?academicYear=${encodeURIComponent(academicYear)}${term ? `&term=${term}` : ''}`,
      ),
    enabled: enabled && !!academicYear,
  })
}

/** POST /finances/budget — the service function already existed and
 *  worked (budgetService.createBudget); there was no route calling it and
 *  no hook, so the Budget tab had no way to create a budget at all. */
export function useCreateBudget() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Budget created', failureTitle: 'Could not create budget' },
    mutationFn: (data: CreateBudgetInput) =>
      apiFetch('/finances/budget', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
  })
}

// [P4-03] Payment vouchers. A voucher is prepared (with its proof), then approved by someone else, then it is booked.
export function useExpensePaymentList(status: ApiExpensePayment['status'], enabled = true) {
  return useQuery({
    queryKey: [...queryKeys.finances.all(), 'expense-payments', status],
    enabled,
    queryFn: () => apiFetch<ApiExpensePayment[]>(`/finances/expense-payments?status=${status}`),
  })
}

export interface RecordExpensePaymentVars {
  expenseId: string
  amount: number
  method: string
  financialAccountId: string
  reference?: string
  paidAt: string
  payeeName?: string
  evidenceKind: string
  evidence: File
}

export function useRecordExpensePayment() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Payment prepared', failureTitle: 'Could not record the payment' },
    mutationFn: (vars: RecordExpensePaymentVars) => {
      const form = new FormData()
      form.append('amount', String(vars.amount))
      form.append('method', vars.method)
      form.append('financialAccountId', vars.financialAccountId)
      if (vars.reference) form.append('reference', vars.reference)
      form.append('paidAt', vars.paidAt)
      if (vars.payeeName) form.append('payeeName', vars.payeeName)
      form.append('evidenceKind', vars.evidenceKind)
      form.append('evidence', vars.evidence)
      return apiAction<ApiExpensePayment>(`expense-payment:${vars.expenseId}`, `/finances/expenses/${vars.expenseId}/payments`, {
        method: 'POST', body: form,
      })
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
      qc.invalidateQueries({ queryKey: queryKeys.finances.debts() })
    },
  })
}

function usePaymentDecision(step: 'approve' | 'reject', success: string, failure: string) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: success, failureTitle: failure },
    mutationFn: (vars: { paymentId: string; reason?: string }) =>
      apiAction(`expense-payment-${step}:${vars.paymentId}`, `/finances/expense-payments/${vars.paymentId}/${step}`, {
        method: 'POST', body: JSON.stringify(step === 'reject' ? { reason: vars.reason ?? '' } : {}),
      }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
      qc.invalidateQueries({ queryKey: queryKeys.finances.debts() })
    },
  })
}
export const useApproveExpensePayment = () => usePaymentDecision('approve', 'Payment approved and booked', 'Could not approve the payment')
export const useRejectExpensePayment = () => usePaymentDecision('reject', 'Payment rejected', 'Could not reject the payment')

export interface BudgetLineDetail {
  budget: { allocated: number; committed: number; spent: number; available: number } | null
  allocations: Array<{ id: string; amount: number; expense: { description: string; incurredAt: string } }>
  /** `amount` is what was promised at first; `what` names the order, requisition or expense. */
  commitments: Array<{ id: string; status: string; amount: number; what: string | null; createdAt: string }>
}

export function useBudgetDetail(budgetId: string) {
  return useQuery({
    queryKey: [...queryKeys.finances.all(), 'budget-detail', budgetId],
    queryFn: () => apiFetch<BudgetLineDetail>(`/finances/budget/${budgetId}/detail`),
  })
}

/** [P4-01] Budget approval (SM-22). Finance submits a draft line; High Rank, not its creator, approves or rejects it. */
function useBudgetStep(step: 'submit' | 'approve' | 'reject', success: string, failure: string) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: success, failureTitle: failure },
    mutationFn: (vars: { budgetId: string; reason?: string }) =>
      apiAction(`budget-${step}:${vars.budgetId}`, `/finances/budget/${vars.budgetId}/${step}`, {
        method: 'POST',
        ...(step === 'reject' ? { body: JSON.stringify({ reason: vars.reason ?? '' }) } : {}),
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
  })
}
/** Change a budget line's amount or note. A new amount for an approved line waits for another person. */
export function useChangeBudget() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Budget change saved', failureTitle: 'Could not change the budget' },
    mutationFn: ({ budgetId, ...body }: { budgetId: string; allocated?: number; description?: string; reason?: string }) =>
      apiAction(`budget-change:${budgetId}`, `/finances/budget/${budgetId}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
  })
}
export function useDecideBudgetChange() {
  const qc = useQueryClient()
  return useMutation({
    meta: { failureTitle: 'Could not decide the budget change' },
    mutationFn: ({ budgetId, decision, reason }: { budgetId: string; decision: 'approve' | 'reject'; reason?: string }) =>
      apiAction(`budget-change-${decision}:${budgetId}`, `/finances/budget/${budgetId}/change/${decision}`, {
        method: 'POST',
        ...(decision === 'reject' ? { body: JSON.stringify({ reason: reason ?? '' }) } : {}),
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
  })
}
export const useSubmitBudget = () => useBudgetStep('submit', 'Budget sent for approval', 'Could not send the budget for approval')
export const useApproveBudget = () => useBudgetStep('approve', 'Budget approved', 'Could not approve the budget')
export const useRejectBudget = () => useBudgetStep('reject', 'Budget rejected', 'Could not reject the budget')

/** GET /finances/fee-structures — [PRODUCTION FIX 2026-07-28] Both routes
 *  already existed and worked; there was no frontend hook or UI consuming
 *  either at all — confirmed zero callers anywhere. ApiFeeStructure itself
 *  [PRODUCTION FIX 2026-09-05] moved to @shared/types/api.ts, alongside
 *  every other finance Api* type, and extended with the fee-catalog fields
 *  (code/category/mandatory/schedule/description) — imported above instead
 *  of being declared here a second time. */
// [PRODUCTION FIX] Added studentId/term — the New Invoice fee-type picker
// needs the fee structures that actually apply to THIS student (their
// class) and THIS term, not every active fee structure in the school.
// [2026-09-05] Added includeArchived as a 4th, purely-additive parameter
// (every existing positional call site is unaffected) — the Settings &
// Fee Catalog screen fetches the full set (active + archived) once and
// filters/counts the Active/Archived/All tabs client-side, rather than a
// network round trip per tab switch.
export function useFeeStructures(
  academicYear: string,
  studentId?: string,
  term?: number,
  includeArchived?: boolean
) {
  const params = new URLSearchParams({ academicYear })
  if (studentId) params.set('studentId', studentId)
  if (term) params.set('term', String(term))
  if (includeArchived) params.set('includeArchived', 'true')
  return useQuery({
    queryKey: [...queryKeys.finances.feeStructures(academicYear, studentId, term), includeArchived ?? false] as const,
    queryFn: () => apiFetch<ApiFeeStructure[]>(`/finances/fee-structures?${params}`),
    enabled: !!academicYear,
  })
}

// [PRODUCTION FIX] A student's unapplied overpayment credit — see
// StudentCredit in schema.prisma. Read-only display; application happens
// automatically server-side at next invoice generation.
export function useStudentCredits(studentId: string, enabled = true) {
  return useQuery({
    queryKey: ['finances', 'credits', studentId] as const,
    queryFn: () => apiFetch<ApiStudentCredit[]>(`/finances/credits/${studentId}`),
    enabled: enabled && !!studentId,
  })
}
// [P3-10] The student's own refunds (newest 20), shown on the statement.
export function useStudentRefunds(studentId: string, enabled = true) {
  return useQuery({
    queryKey: ['finances', 'credits', studentId, 'refunds'] as const,
    queryFn: () => apiFetch<ApiStudentRefund[]>(`/finances/credits/${studentId}/refunds`),
    enabled: enabled && !!studentId,
  })
}
export function useCreateFeeStructure() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Fee structure created', failureTitle: 'Could not create fee structure' },
    mutationFn: (data: CreateFeeStructureInput) =>
      apiFetch('/finances/fee-structures', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['finances', 'fee-structures'] }),
  })
}

export function useScholarships() {
  return useQuery({
    queryKey: queryKeys.finances.scholarships(),
    queryFn: () => apiFetch<ApiScholarship[]>('/finances/scholarships'),
  })
}
// [NEW] "Generate Receipt" / "View Receipt" — FinanceDashboard's own
// quick action linked here already but nothing in this tab ever called
// GET /finances/payments/:id/receipt; this closes that gap. Returns a
// view URL for the receipt generated at payment time (see
// receiptService.generateReceipt()). [PDF PREVIEW] The hook now also opens it:
// the receipt PDF opens in the browser's own viewer (new tab) so the user can
// review it, then download or print from there. Callers just call
// .mutate(paymentId) from a click; nothing is cached, so no URL goes stale.
export function useFetchReceipt() {
  return useMutation({
    meta: { feedback: 'manual' },
    mutationFn: (paymentId: string) => openReceiptPreview(`/finances/payments/${paymentId}/receipt`),
    onError: (err) => toast.error(receiptErrorMessage(err)),
  })
}

// [NEW] Settings & Fee Catalog's edit / archive / restore action — see
// UpdateFeeStructureSchema in @shared/schemas/finance.
export function useUpdateFeeStructure() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Fee structure updated', failureTitle: 'Could not update fee structure' },
    mutationFn: ({ id, data }: { id: string; data: UpdateFeeStructureInput }) =>
      apiFetch<ApiFeeStructure>(`/finances/fee-structures/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
  })
}

// [NEW] Finance Fee Structure workstation's "Enrolled Add-ons" list — see
// StudentFeeCommitment in schema.prisma.
export function useFeeCommitments(studentId: string, academicYear: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.finances.feeCommitments(studentId, academicYear),
    queryFn: () =>
      apiFetch<ApiStudentFeeCommitment[]>(
        `/finances/fee-commitments?studentId=${studentId}&academicYear=${academicYear}`
      ),
    enabled: enabled && !!studentId && !!academicYear,
  })
}

// [NEW] "Edit Add-on Commitments" — enroll a student in an optional fee
// type (or reactivate a previously-waived one). See
// feeService.upsertStudentFeeCommitment().
export function useUpsertFeeCommitment() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Fee commitment saved', failureTitle: 'Could not save the fee commitment' },
    mutationFn: (data: CreateStudentFeeCommitmentInput) =>
      apiFetch<ApiStudentFeeCommitment>('/finances/fee-commitments', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    onSuccess: (_result, variables) => {
      qc.invalidateQueries({
        queryKey: queryKeys.finances.feeCommitments(variables.studentId, variables.academicYear),
      })
      qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
    },
  })
}

// [NEW] Waive (or restore) a single add-on commitment without deleting its
// row — see FeeCommitmentStatus in schema.prisma.
export function useUpdateFeeCommitmentStatus() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Fee commitment status updated', failureTitle: 'Could not update fee commitment status' },
    mutationFn: ({ id, data }: { id: string; data: UpdateStudentFeeCommitmentInput }) =>
      apiFetch<ApiStudentFeeCommitment>(`/finances/fee-commitments/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
  })
}

// [NEW] Invoice Entry & Allocation screen's "+ Add a line" affordance — see
// feeService.addInvoiceLineItem().
export function useAddInvoiceLineItem() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Invoice line item added', failureTitle: 'Could not add invoice line item', affectsRisk: true },   // refreshes student risk badges (see QueryProvider)
    mutationFn: ({ invoiceId, feeStructureId }: AddInvoiceLineItemInput) =>
      apiFetch<ApiInvoice>(`/finances/invoices/${invoiceId}/line-items`, {
        method: 'POST',
        body: JSON.stringify({ feeStructureId }),
      }),
    // Awaited -- see useRecordPayment.
    onSuccess: async (_result, variables) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.finances.invoice(variables.invoiceId) }),
        qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
      ])
    },
  })
}

// [P3-04] Pay an open invoice from the student's credit by hand (finance.applyCredit; PR-04).
export function useApplyCredit() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Credit applied', failureTitle: 'Could not apply credit', affectsRisk: true },
    mutationFn: ({ invoiceId, amount }: { invoiceId: string; amount?: number }) =>
      apiAction<{ applied: number; balance: number; invoice: ApiInvoice }>(
        `apply-credit:${invoiceId}`,
        `/finances/invoices/${invoiceId}/apply-credit`,
        { method: 'POST', body: JSON.stringify(amount === undefined ? {} : { amount }) },
      ),
    onSuccess: async (_result, variables) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.finances.invoice(variables.invoiceId) }),
        qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
      ])
    },
  })
}

// [P3-06] Ask to reverse a payment, void an invoice or reduce one fee. The decision is made in the Approvals hub.
function useAdjustmentRequest<V>(opts: {
  key: (v: V) => string
  path: (v: V) => string
  body: (v: V) => unknown
  success: string
  failure: string
}) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: opts.success, failureTitle: opts.failure },
    mutationFn: (v: V) =>
      apiAction<{ id: string }>(opts.key(v), opts.path(v), { method: 'POST', body: JSON.stringify(opts.body(v)) }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
        qc.invalidateQueries({ queryKey: queryKeys.approvals.all }),
      ])
    },
  })
}

export const useRequestPaymentReversal = () =>
  useAdjustmentRequest<{
    paymentId: string; reason: string; refund?: { method: string; financialAccountId: string } | null
    /** Files already uploaded with useUploadPaymentEvidence. */
    evidence?: Array<{ fileId: string; kind: string }>
  }>({
    key: (v) => `payment-reversal:${v.paymentId}`,
    path: (v) => `/finances/payments/${v.paymentId}/reversal-requests`,
    body: (v) => ({ reason: v.reason, ...(v.refund ? { refund: v.refund } : {}), ...(v.evidence ? { evidence: v.evidence } : {}) }),
    success: 'Reversal sent for approval',
    failure: 'Could not request the reversal',
  })

export const useRequestInvoiceVoid = () =>
  useAdjustmentRequest<{ invoiceId: string; reason: string }>({
    key: (v) => `invoice-void:${v.invoiceId}`,
    path: (v) => `/finances/invoices/${v.invoiceId}/void-requests`,
    body: (v) => ({ reason: v.reason }),
    success: 'Void sent for approval',
    failure: 'Could not request the void',
  })

export const useRequestCreditNote = () =>
  useAdjustmentRequest<{ invoiceId: string; lineItemId: string; amount: number; reason: string }>({
    key: (v) => `credit-note:${v.invoiceId}:${v.lineItemId}`,
    path: (v) => `/finances/invoices/${v.invoiceId}/credit-notes`,
    body: (v) => ({ lineItemId: v.lineItemId, amount: v.amount, reason: v.reason }),
    success: 'Credit note sent for approval',
    failure: 'Could not request the credit note',
  })

// [NEW] Bulk Invoice Generator's batch run — see
// bulkInvoiceService.bulkGenerateInvoices(). Call with `dryRun: true` for
// the "PRE-EXECUTION DRY RUN ROSTER" preview (nothing is created; the
// response is the same shape either way, so the roster table renders
// identically for a preview or a completed run), and `dryRun: false` to
// actually commit. Only invalidates finance queries on a real commit --
// a dry run reads current state but changes nothing, so there is nothing
// to invalidate.
export function useBulkGenerateInvoices() {
  const qc = useQueryClient()
  return useMutation({
    meta: { feedback: 'manual', affectsRisk: true },   // refreshes student risk badges (see QueryProvider)
    mutationFn: (data: BulkGenerateInvoicesInput) => {
      const init = { method: 'POST', body: JSON.stringify(data) }
      const path = '/finances/invoices/bulk-generate'
      // A preview changes nothing and needs no key.
      if (data.dryRun) return apiFetch<ApiBulkInvoiceResult>(path, init)
      // [P1-12] One key per run of this year, term and class, kept until the server confirms it: starting it again
      // after a lost answer returns the first result. (It used to be a new key on every click.)
      return apiAction<ApiBulkInvoiceResult>(`invoice-bulk:${data.academicYear}:${data.term}:${data.classId}`, path, init)
    },
    onSuccess: (_result, variables) => {
      if (!variables.dryRun) {
        qc.invalidateQueries({ queryKey: queryKeys.finances.all() })
      }
    },
  })
}

// ─── [P3-07] Refunds of student credit ───────────────────────────────────────

const refundKeys = { all: ['finances', 'refunds'] as const, student: (id: string) => ['finances', 'refunds', id] as const }

export function useRefunds(studentId?: string, enabled = true) {
  return useQuery({
    queryKey: studentId ? refundKeys.student(studentId) : refundKeys.all,
    queryFn: () => apiFetch<ApiRefund[]>(`/finances/refunds${studentId ? `?studentId=${encodeURIComponent(studentId)}` : ''}`),
    enabled,
  })
}

function useRefundMutation<V>(opts: {
  key: (v: V) => string
  path: (v: V) => string
  body: (v: V) => unknown
  success: string
  failure: string
}) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: opts.success, failureTitle: opts.failure, affectsRisk: true },
    mutationFn: (v: V) => apiAction<ApiRefund>(opts.key(v), opts.path(v), { method: 'POST', body: JSON.stringify(opts.body(v)) }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: refundKeys.all }),
        qc.invalidateQueries({ queryKey: ['finances', 'credits'] }),
        qc.invalidateQueries({ queryKey: queryKeys.approvals.all }),
        qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
      ])
    },
  })
}

export const useRequestRefund = () =>
  useRefundMutation<{ studentCreditId: string; amount: number; method: string; financialAccountId: string; reason: string }>({
    key: (v) => `refund-request:${v.studentCreditId}`,
    path: () => '/finances/refunds',
    body: (v) => v,
    success: 'Refund sent for approval',
    failure: 'Could not request the refund',
  })

export const useApproveRefund = () =>
  useRefundMutation<{ id: string; notes?: string }>({
    key: (v) => `refund-approve:${v.id}`,
    path: (v) => `/finances/refunds/${v.id}/approve`,
    body: (v) => (v.notes ? { notes: v.notes } : {}),
    success: 'Refund approved',
    failure: 'Could not approve the refund',
  })

export const useRejectRefund = () =>
  useRefundMutation<{ id: string; notes: string }>({
    key: (v) => `refund-reject:${v.id}`,
    path: (v) => `/finances/refunds/${v.id}/reject`,
    body: (v) => ({ notes: v.notes }),
    success: 'Refund rejected',
    failure: 'Could not reject the refund',
  })

export const useCancelRefund = () =>
  useRefundMutation<{ id: string }>({
    key: (v) => `refund-cancel:${v.id}`,
    path: (v) => `/finances/refunds/${v.id}/cancel`,
    body: () => ({}),
    success: 'Refund request withdrawn',
    failure: 'Could not withdraw the refund request',
  })

export const usePayRefund = () =>
  useRefundMutation<{ id: string; reference?: string; paidAt?: string; financialAccountId?: string; method?: string }>({
    key: (v) => `refund-pay:${v.id}`,
    path: (v) => `/finances/refunds/${v.id}/pay`,
    body: ({ id: _id, ...rest }) => rest,
    success: 'Refund paid',
    failure: 'Could not record the refund payment',
  })

// ─── [P3-08] Scholarship approval and sponsors ───────────────────────────────

const sponsorKeys = { all: ['finances', 'sponsors'] as const, one: (id: string) => ['finances', 'sponsors', id] as const }

/** One award step: submit, approve, reject, withdraw or end. A reason travels as `notes` (reject) or `reason` (end). */
export function useScholarshipAction() {
  const qc = useQueryClient()
  return useMutation({
    meta: { failureTitle: 'Could not update the award', affectsRisk: true },
    mutationFn: (v: { id: string; action: 'submit' | 'approve' | 'reject' | 'withdraw' | 'end'; notes?: string; reason?: string }) =>
      apiFetch<ApiScholarship>(`/finances/scholarships/${v.id}/${v.action}`, {
        method: 'POST',
        body: JSON.stringify(v.reason ? { reason: v.reason } : v.notes ? { notes: v.notes } : {}),
      }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.finances.scholarships() }),
        qc.invalidateQueries({ queryKey: queryKeys.approvals.all }),
      ])
    },
  })
}

export function useUploadScholarshipAgreement() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Agreement saved', failureTitle: 'Could not save the agreement' },
    mutationFn: (v: { id: string; file: File }) => {
      const body = new FormData()
      body.append('file', v.file)
      return apiFetch<{ id: string; fileName: string }>(`/finances/scholarships/${v.id}/agreement`, { method: 'POST', body })
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.finances.scholarships() }),
  })
}

export function useSponsors(enabled = true) {
  return useQuery({ queryKey: sponsorKeys.all, enabled, queryFn: () => apiFetch<ApiSponsor[]>('/finances/sponsors') })
}

export function useSponsorStatement(id: string | null) {
  return useQuery({
    queryKey: id ? sponsorKeys.one(id) : sponsorKeys.all,
    enabled: !!id,
    queryFn: () => apiFetch<ApiSponsorStatement>(`/finances/sponsors/${id}`),
  })
}

export function useSaveSponsor() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Sponsor saved', failureTitle: 'Could not save the sponsor' },
    mutationFn: (v: { id?: string; data: Record<string, unknown> }) =>
      apiFetch<ApiSponsor>(v.id ? `/finances/sponsors/${v.id}` : '/finances/sponsors', {
        method: v.id ? 'PATCH' : 'POST', body: JSON.stringify(v.data),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: sponsorKeys.all }),
  })
}

function useSponsorMoney<V>(opts: { key: (v: V) => string; path: (v: V) => string; body: (v: V) => unknown; success: string; failure: string }) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: opts.success, failureTitle: opts.failure, affectsRisk: true },
    mutationFn: (v: V) => apiAction<unknown>(opts.key(v), opts.path(v), { method: 'POST', body: JSON.stringify(opts.body(v)) }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: sponsorKeys.all }),
        qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
      ])
    },
  })
}

export const useRecordSponsorPayment = () =>
  useSponsorMoney<{ sponsorId: string; amount: number; method: string; financialAccountId: string; reference?: string; paidAt?: string; notes?: string }>({
    key: (v) => `sponsor-payment:${v.sponsorId}`,
    path: (v) => `/finances/sponsors/${v.sponsorId}/payments`,
    body: ({ sponsorId: _id, ...rest }) => rest,
    success: 'Sponsor payment recorded',
    failure: 'Could not record the sponsor payment',
  })

export const useAllocateSponsorPayment = () =>
  useSponsorMoney<{ paymentId: string; allocations: Array<{ chargeId: string; amount: number }> }>({
    key: (v) => `sponsor-allocate:${v.paymentId}`,
    path: (v) => `/finances/sponsor-payments/${v.paymentId}/allocate`,
    body: (v) => ({ allocations: v.allocations }),
    success: 'Sponsor money allocated',
    failure: 'Could not allocate the sponsor money',
  })

// ─── [P3-F3] Giving a sponsor's advance back ─────────────────────────────────

export function useSponsorRefunds(sponsorId: string | null) {
  return useQuery({
    queryKey: ['finances', 'sponsors', 'refunds', sponsorId ?? 'none'] as const,
    enabled: !!sponsorId,
    queryFn: () => apiFetch<ApiSponsorRefund[]>(`/finances/sponsor-refunds?sponsorId=${encodeURIComponent(sponsorId ?? '')}`),
  })
}

function useSponsorRefundMutation<V>(opts: { key: (v: V) => string; path: (v: V) => string; body: (v: V) => unknown; success: string; failure: string }) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: opts.success, failureTitle: opts.failure, affectsRisk: true },
    mutationFn: (v: V) => apiAction<ApiSponsorRefund>(opts.key(v), opts.path(v), { method: 'POST', body: JSON.stringify(opts.body(v)) }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: sponsorKeys.all }),
        qc.invalidateQueries({ queryKey: queryKeys.approvals.all }),
        qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
      ])
    },
  })
}

export const useRequestSponsorRefund = () =>
  useSponsorRefundMutation<{ sponsorPaymentId: string; amount: number; method: string; financialAccountId: string; reason: string }>({
    key: (v) => `sponsor-refund-request:${v.sponsorPaymentId}`,
    path: () => '/finances/sponsor-refunds',
    body: (v) => v,
    success: 'Refund sent for approval',
    failure: 'Could not request the refund',
  })

export const useApproveSponsorRefund = () =>
  useSponsorRefundMutation<{ id: string; notes?: string }>({
    key: (v) => `sponsor-refund-approve:${v.id}`,
    path: (v) => `/finances/sponsor-refunds/${v.id}/approve`,
    body: (v) => (v.notes ? { notes: v.notes } : {}),
    success: 'Refund approved',
    failure: 'Could not approve the refund',
  })

export const useRejectSponsorRefund = () =>
  useSponsorRefundMutation<{ id: string; notes: string }>({
    key: (v) => `sponsor-refund-reject:${v.id}`,
    path: (v) => `/finances/sponsor-refunds/${v.id}/reject`,
    body: (v) => ({ notes: v.notes }),
    success: 'Refund rejected',
    failure: 'Could not reject the refund',
  })

export const useCancelSponsorRefund = () =>
  useSponsorRefundMutation<{ id: string }>({
    key: (v) => `sponsor-refund-cancel:${v.id}`,
    path: (v) => `/finances/sponsor-refunds/${v.id}/cancel`,
    body: () => ({}),
    success: 'Refund request withdrawn',
    failure: 'Could not withdraw the refund request',
  })

export const usePaySponsorRefund = () =>
  useSponsorRefundMutation<{ id: string; reference?: string; paidAt?: string; financialAccountId?: string; method?: string }>({
    key: (v) => `sponsor-refund-pay:${v.id}`,
    path: (v) => `/finances/sponsor-refunds/${v.id}/pay`,
    body: ({ id: _id, ...rest }) => rest,
    success: 'Refund paid',
    failure: 'Could not record the refund payment',
  })

// ─── [P3-09] Instalment plans ────────────────────────────────────────────────

const installmentKey = (invoiceId: string) => ['finances', 'installments', invoiceId] as const

/** The plan on one invoice, or null when it has none. Loads only when asked to (`enabled`). */
export function useInstallmentPlan(invoiceId: string, enabled: boolean) {
  return useQuery({
    queryKey: installmentKey(invoiceId),
    enabled,
    queryFn: async () => {
      try {
        return await apiFetch<ApiInstallmentPlan>(`/finances/invoices/${invoiceId}/installments`)
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null
        throw err
      }
    },
  })
}

export function useCreateInstallmentPlan(invoiceId: string) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Instalment plan created', failureTitle: 'Could not create the plan' },
    mutationFn: (v: { frequency: 'MONTHLY' | 'TERM_WISE'; count: number; startDate: string }) =>
      apiFetch<{ planId: string }>(`/finances/invoices/${invoiceId}/installments`, { method: 'POST', body: JSON.stringify(v) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: installmentKey(invoiceId) }),
  })
}

// ─── [P6-02] LIBRARY FINE PAYMENTS AT THE FINANCE COUNTER ───────────────────────────────────────────
// One idempotency key per submission: the slot names the fine and the exact details, so the same form sent twice
// returns the first result, and a corrected form is a new submission.

export interface FineListFilters { status?: string; payerType?: string; kind?: string; accountId?: string; from?: string; to?: string }

export function useFinanceLibraryFines(filters: FineListFilters) {
  return useQuery({
    queryKey: queryKeys.finances.libraryFines({ ...filters }),
    queryFn: () => {
      const params = new URLSearchParams()
      for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value)
      return apiFetch<ApiLibraryFine[]>(`/finances/library-fines?${params}`)
    },
  })
}

// [P6-04] HR's clearance view of one staff member, and the Finance fine reports. Both only read.
export function useStaffFineClearance(staffId: string | undefined, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: [...queryKeys.finances.libraryFines(), 'staff-clearance', staffId ?? ''] as const,
    queryFn: () => apiFetch<ApiStaffFineClearance>(`/finances/library-fines/staff-clearance/${staffId}`),
    enabled: (options.enabled ?? true) && !!staffId,
  })
}

export function useFineReports(range: { from?: string; to?: string }, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: [...queryKeys.finances.libraryFines(), 'reports', range.from ?? '', range.to ?? ''] as const,
    queryFn: () => {
      const params = new URLSearchParams()
      if (range.from && range.to) { params.set('from', range.from); params.set('to', range.to) }
      return apiFetch<ApiFineReports>(`/finances/library-fines/reports?${params}`)
    },
    enabled: options.enabled ?? true,
  })
}

export interface FinePaymentOptions { finesV2: boolean; allowPartial: boolean; payInstructions: string }
export function useFinePaymentOptions(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: [...queryKeys.finances.libraryFines(), 'payment-options'] as const,
    queryFn: () => apiFetch<FinePaymentOptions>('/finances/library-fines/payment-options'),
    enabled: options.enabled ?? true,
  })
}

export interface ApiFinePayment {
  id: string; paymentNumber: string; fineId: string; amount: number; method: string; financialAccountId: string
  accountName: string; reference: string | null; paidAt: string; receivedByUid: string; status: 'RECORDED' | 'REVERSED'
  reversalRequestedByUid: string | null; reversalRequestedAt: string | null; reversalReason: string | null; reversedAt: string | null
}
export function useFinePayments(fineId: string | null) {
  return useQuery({
    queryKey: [...queryKeys.finances.libraryFines(), 'payments', fineId] as const,
    enabled: fineId !== null,
    queryFn: () => apiFetch<ApiFinePayment[]>(`/finances/library-fines/${fineId}/payments`),
  })
}

export interface ApiFinePaymentReceipt {
  paymentNumber: string; status: 'RECORDED' | 'REVERSED'; paidAt: string; amount: number; method: string; reference: string | null
  account: { name: string; provider: string | null; last4: string | null }
  receivedBy: string | null
  borrower: { type: 'STUDENT' | 'STAFF'; name: string; number: string | null }
  fine: { fineNumber: string | null; bookTitle: string; reason: string; kind: string; amount: number; amountPaid: number; balance: number; status: string }
}
export function useFinePaymentReceipt(paymentId: string | null) {
  return useQuery({
    queryKey: [...queryKeys.finances.libraryFines(), 'receipt', paymentId] as const,
    enabled: paymentId !== null,
    queryFn: () => apiFetch<ApiFinePaymentReceipt>(`/finances/library-fines/payments/${paymentId}/receipt`),
  })
}

function refreshFines(qc: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: queryKeys.finances.all() }),
    qc.invalidateQueries({ queryKey: ['library', 'fines'] }),
  ])
}

export interface ReceiveFinePaymentBody {
  amount?: number; method: string; financialAccountId: string; reference?: string | null; paidAt?: string
}
export function useReceiveFinePayment() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Payment recorded', failureTitle: 'Could not record the payment' },
    mutationFn: ({ fineId, body }: { fineId: string; body: ReceiveFinePaymentBody }) =>
      apiAction<{ payment: ApiFinePayment; fine: ApiLibraryFine }>(
        `fine-receive:${fineId}:${JSON.stringify(body)}`,
        `/finances/library-fines/${fineId}/payments`,
        { method: 'POST', body: JSON.stringify(body) },
      ),
    // Also after a refusal: "already paid" means the list on screen is out of date.
    onSettled: () => refreshFines(qc),
  })
}

export function useRequestFinePaymentReversal() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Reversal requested. A High Rank approver will decide.', failureTitle: 'Could not request the reversal' },
    mutationFn: ({ paymentId, reason }: { paymentId: string; reason: string }) =>
      apiAction(`fine-reversal-request:${paymentId}:${reason}`, `/finances/library-fines/payments/${paymentId}/reversal-requests`, {
        method: 'POST', body: JSON.stringify({ reason }),
      }),
    onSettled: () => refreshFines(qc),
  })
}

export function useDecideFinePaymentReversal() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Decision recorded', failureTitle: 'Could not record the decision' },
    mutationFn: ({ paymentId, approve, reason }: { paymentId: string; approve: boolean; reason?: string }) =>
      apiAction(
        `fine-reversal-decide:${paymentId}:${approve}:${reason ?? ''}`,
        `/finances/library-fines/payments/${paymentId}/reversal-requests/${approve ? 'approve' : 'reject'}`,
        { method: 'POST', body: approve ? undefined : JSON.stringify({ reason }) },
      ),
    onSettled: () => refreshFines(qc),
  })
}
