/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: apps/web/src/hooks/useHR.ts
 * [R-PHASE]: R1 — API Client & Query-Key Singleton Consolidation; further
 *   edited in R11 — HR Domain: Loans UI, Leave-Conflict Wiring &
 *   Directory Access Correction
 * [PURPOSE]: HR staff/leave/loans/performance hooks — repointed at the canonical apiFetch/queryKeys singleton. Not named in the roadmap's 13-file list, but matched the identical local-apiFetch/local-keys anti-pattern and was required to satisfy R1's own codebase-wide acceptance criteria.
 *   R11 adds useLoans()/useApproveLoan()/useDisburseLoan()/
 *   useRecordLoanRepayment() — the Loans tab's admin-management view
 *   needs all four; only useRequestLoan() existed despite the roadmap's
 *   claim that its "approve/disburse siblings" were "confirmed
 *   implemented but callerless" (verified directly against this file:
 *   they did not exist at all). The backend routes and service functions
 *   these call were already correct — only the hooks were missing.
 *   [POST-R11 follow-up]: adds useMyLoans() — self-service loan status,
 *   a gap identified after R11 shipped (a staff member who requested a
 *   loan had no way to check on it afterward).
 * [MAINT 2026-09-16 — Class Subject Presets / Teacher Roster]: Added
 *   useTeacherRoster() — GET /hr/teacher-roster's client hook.
 * [DEPENDS ON]: W/lib/api-client.ts
 */
'use client'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { CreateStaffInput, UpdateStaffInput, UpdateOwnDetailsInput, TerminateStaffInput, StaffResponsibilityInput, LeaveRequestInput, ReviewLeaveInput, LoanRequestInput, PerformanceNoteInput, UpdateSalaryInput, CreateAllowanceInput } from '@shared/schemas/hr'
import type { ApiStaffLoan, ApiLeaveRequest, ApiContractAlert, ApiStaffProfile, ApiStaffPickerOption, ApiLeaveOption, ApiOnLeaveNow } from '@shared/types/api'
import type { ConflictCheckResult } from '@/server/services/leaveConflictService'
import { apiAction, apiFetch, queryKeys } from '@/lib/api-client'
import { STALE } from '@/components/providers/QueryProvider'

export function useStaffDirectory(filters: { department?: string; jobTitle?: string; status?: string; search?: string } = {}) {
  const params = new URLSearchParams()
  Object.entries(filters).forEach(([k, v]) => { if (v) params.set(k, v) })
  return useQuery({
    queryKey: queryKeys.hr.staff(filters),
    queryFn: () => apiFetch(`/hr?${params}`),
  })
}

// [NEW 2026-09-16 — Class Subject Presets / Teacher Roster] Searchable
// academic-staff picker — see GET /hr/teacher-roster's own header comment
// (hr.ts) for the full rationale. Kept separate from useStaffDirectory the
// same way useSalaryRoster is (usePayroll.ts) — the callers here
// (class.assignTeacher/class.assignSubject/timetable.edit*) mostly aren't
// in the real staff directory's REVIEWERS role list either.
export function useTeacherRoster() {
  return useQuery({
    queryKey: queryKeys.hr.teacherRoster(),
    queryFn: () => apiFetch<ApiStaffProfile[]>('/hr/teacher-roster'),
  })
}

// [FIX 2026-10] Staff options for "choose a person" controls (asset allocation).
// Backed by GET /hr/staff-picker — usable by roles that are NOT in the real
// staff directory's role list (finance), unlike useStaffDirectory().
export function useStaffPicker() {
  return useQuery({
    queryKey: queryKeys.hr.staffPicker(),
    queryFn: () => apiFetch<ApiStaffPickerOption[]>('/hr/staff-picker'),
    staleTime: STALE.MEDIUM,
  })
}

export function useStaffProfile(id: string) {
  return useQuery({
    queryKey: queryKeys.hr.staffDetail(id),
    queryFn: () => apiFetch(`/hr/${id}`),
    enabled: !!id,
  })
}

export function useCreateStaff() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Staff created', failureTitle: 'Could not create staff' },
    mutationFn: (data: CreateStaffInput) => apiFetch('/hr', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.hr.all() }),
  })
}

export function useUpdateStaff() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Staff updated', failureTitle: 'Could not update staff' },
    mutationFn: ({ id, data }: { id: string; data: UpdateStaffInput }) =>
      apiFetch(`/hr/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    onSuccess: (_result, { id }) => {
      qc.invalidateQueries({ queryKey: queryKeys.hr.all() })
      qc.invalidateQueries({ queryKey: queryKeys.hr.staffDetail(id) })
    },
  })
}

// [PRODUCTION FIX] Salary was never fetchable or settable anywhere in the
// app — no field in the staff form, no route, no service function. See
// hrService.ts's getSalaryStructure/upsertSalaryStructure and this same
// phase's hr.ts route additions.
export interface ApiSalaryStructure {
  id: string
  staffUid: string
  baseSalary: string
  allowances: string
  loanBalance: string
  monthlyLoanDeduction: string
  updatedAt: string
}

export function useSalary(staffId: string) {
  return useQuery({
    queryKey: queryKeys.hr.salary(staffId),
    queryFn: () => apiFetch<ApiSalaryStructure | null>(`/hr/${staffId}/salary`),
    enabled: !!staffId,
  })
}

export function useUpdateSalary() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Salary updated', failureTitle: 'Could not update salary' },
    mutationFn: ({ staffId, data }: { staffId: string; data: UpdateSalaryInput }) =>
      apiFetch(`/hr/${staffId}/salary`, { method: 'PUT', body: JSON.stringify(data) }),
    onSuccess: (_result, { staffId }) => {
      qc.invalidateQueries({ queryKey: queryKeys.hr.salary(staffId) })
    },
  })
}

// [PRODUCTION FIX] Itemized allowances — see StaffAllowance in
// schema.prisma / CreateAllowanceSchema for why a flat number wasn't
// enough. StaffForm.tsx's SalarySection (same phase) is the only caller.
export interface ApiAllowance {
  id: string
  staffUid: string
  type: string
  amount: string
  recurring: boolean
  paidMonth: number | null
  paidYear: number | null
  notes: string | null
  createdAt: string
}

export function useAllowances(staffId: string) {
  return useQuery({
    queryKey: queryKeys.hr.allowances(staffId),
    queryFn: () => apiFetch<ApiAllowance[]>(`/hr/${staffId}/allowances`),
    enabled: !!staffId,
  })
}

export function useAddAllowance() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Allowance added', failureTitle: 'Could not add allowance' },
    mutationFn: ({ staffId, data }: { staffId: string; data: CreateAllowanceInput }) =>
      apiFetch<ApiAllowance>(`/hr/${staffId}/allowances`, { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: (_result, { staffId }) => {
      qc.invalidateQueries({ queryKey: queryKeys.hr.allowances(staffId) })
    },
  })
}

export function useDeleteAllowance() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Allowance deleted', failureTitle: 'Could not delete allowance' },
    mutationFn: ({ allowanceId }: { allowanceId: string; staffId: string }) =>
      apiFetch(`/hr/allowances/${allowanceId}`, { method: 'DELETE' }),
    onSuccess: (_result, { staffId }) => {
      qc.invalidateQueries({ queryKey: queryKeys.hr.allowances(staffId) })
    },
  })
}

export function useLeaveRequests(
  filters: { staffId?: string; status?: string } = {},
  opts: { enabled?: boolean } = {},
) {
  const params = new URLSearchParams()
  Object.entries(filters).forEach(([k, v]) => { if (v) params.set(k, v) })
  return useQuery({
    queryKey: queryKeys.hr.leaveRequests(filters),
    queryFn: () => apiFetch(`/hr/leave/requests?${params}`),
    // The reviewer list is role-gated server-side; non-reviewers must not call it.
    enabled: opts.enabled ?? true,
    // Same fix and same reasoning as useLoans() above — a submission in
    // one session doesn't invalidate another already-open session's cache.
    staleTime: STALE.REALTIME,
    refetchInterval: STALE.REALTIME,
  })
}

/** The signed-in staff member's own leave requests (the "My leave" list). */
export function useMyLeaveRequests() {
  return useQuery({
    queryKey: queryKeys.hr.myLeave(),
    queryFn: () => apiFetch<ApiLeaveRequest[]>('/hr/leave/mine'),
    staleTime: STALE.REALTIME,
    refetchInterval: STALE.REALTIME,
  })
}

/** Leave types this person can request, with days left and how each is paid. */
export function useMyLeaveOptions() {
  return useQuery({
    queryKey: queryKeys.hr.leaveOptions(),
    queryFn: () => apiFetch<ApiLeaveOption[]>('/hr/leave/options'),
    staleTime: STALE.REALTIME,
  })
}

/** Everyone whose approved leave covers today. HR, admin and high_rank only. */
export function useOnLeaveNow(enabled = true) {
  return useQuery({
    queryKey: queryKeys.hr.onLeaveNow(),
    queryFn: () => apiFetch<ApiOnLeaveNow[]>('/hr/leave/on-leave'),
    enabled,
    staleTime: STALE.REALTIME,
    refetchInterval: STALE.REALTIME,
  })
}

export function useApplyForLeave() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Leave request submitted', failureTitle: 'Could not submit the leave request' },
    mutationFn: (data: LeaveRequestInput) => apiFetch('/hr/leave/apply', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.hr.all() }),
  })
}

export function useReviewLeave() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Leave request reviewed', failureTitle: 'Could not review the leave request' },
    mutationFn: ({ id, data }: { id: string; data: ReviewLeaveInput }) =>
      apiFetch<ApiLeaveRequest & { conflictResult: ConflictCheckResult }>(
        `/hr/leave/requests/${id}/review`,
        { method: 'PATCH', body: JSON.stringify(data) }
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.hr.all() }),
  })
}

export function useRequestLoan() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Loan requested', failureTitle: 'Could not request loan' },
    mutationFn: (data: LoanRequestInput) => apiFetch('/hr/loans/request', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.hr.all() }),
  })
}

/**
 * [R-PHASE]: R11 — HR Domain: Loans UI, Leave-Conflict Wiring & Directory
 *   Access Correction
 * Admin-management loan hooks — the Loans tab's request/approve/disburse
 * form (previously a "coming in Phase 6" placeholder).
 */
export function useLoans(status?: ApiStaffLoan['status']) {
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  return useQuery({
    queryKey: queryKeys.hr.loans({ status }),
    queryFn: () => apiFetch<ApiStaffLoan[]>(`/hr/loans?${params}`),
    // [PRODUCTION FIX 2026-07-28] A loan submitted by one user in their own
    // session doesn't invalidate another (HR's) already-open session's
    // cache — invalidateQueries only affects the submitter's own client.
    // Traced creation, the staff relation, and invalidation and all were
    // structurally correct; this closes the actual gap — HR's queue was
    // relying entirely on a fresh page load/remount to ever refetch.
    // Short staleTime + background polling keeps it current without one.
    staleTime: STALE.REALTIME,
    refetchInterval: STALE.REALTIME,
  })
}

/**
 * [POST-R11 follow-up]: self-service loan status — a staff member who
 * submits a request via useRequestLoan() previously had no way to check
 * on it afterward.
 */
export function useMyLoans() {
  return useQuery({
    queryKey: queryKeys.hr.loans({ mine: true }),
    queryFn: () => apiFetch<ApiStaffLoan[]>('/hr/loans/mine'),
  })
}

export function useApproveLoan() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Loan approved', failureTitle: 'Could not approve loan' },
    mutationFn: (loanId: string) =>
      apiAction<ApiStaffLoan>(`loan-approve:${loanId}`, `/hr/loans/${loanId}/approve`, { method: 'PATCH' }),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.hr.all() }),
  })
}

export function useDisburseLoan() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Loan disbursed', failureTitle: 'Could not disburse the loan' },
    mutationFn: (loanId: string) =>
      apiAction<ApiStaffLoan>(`loan-disburse:${loanId}`, `/hr/loans/${loanId}/disburse`, { method: 'PATCH' }),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.hr.all() }),
  })
}

export function useRecordLoanRepayment() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Loan repayment recorded', failureTitle: 'Could not record loan repayment' },
    mutationFn: ({ loanId, amount }: { loanId: string; amount: number }) =>
      apiAction<ApiStaffLoan>(`loan-repay:${loanId}`, `/hr/loans/${loanId}/repay`, {
        method: 'PATCH',
        body: JSON.stringify({ amount }),
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.hr.all() }),
  })
}

export function useContractAlerts(days = 60) {
  return useQuery({
    queryKey: queryKeys.hr.contractAlerts(days),
    queryFn: () => apiFetch(`/hr/alerts/contracts?days=${days}`),
  })
}

/**
 * [PRODUCTION FIX] Range version of useContractAlerts() — contracts
 * expiring any time in the next `days` days, not just on that exact day.
 * See hrService.getUpcomingContractExpiries()'s header comment. This is
 * what HRDashboard.tsx's stat card and widget actually want; the exact-day
 * useContractAlerts() above stays as-is for contractExpiryJob.ts's use case.
 */
export function useUpcomingContractExpiries(days = 60) {
  return useQuery({
    queryKey: queryKeys.hr.contractAlertsUpcoming(days),
    queryFn: () => apiFetch<ApiContractAlert[]>(`/hr/alerts/contracts-upcoming?days=${days}`),
  })
}

export function useAddPerformanceNote() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Performance note added', failureTitle: 'Could not add performance note' },
    mutationFn: (data: PerformanceNoteInput) => apiFetch('/hr/performance', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.hr.all() }),
  })
}

// ─── TERMINATION + RESPONSIBILITIES ──────────────────────────────────────────

export function useTerminateStaff(id: string) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Staff member terminated', failureTitle: 'Could not terminate staff member' },
    mutationFn: (data: TerminateStaffInput) =>
      apiFetch(`/hr/${id}/terminate`, { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.hr.all() })
      qc.invalidateQueries({ queryKey: queryKeys.hr.staffDetail(id) })
    },
  })
}

function useResponsibilityInvalidation(id: string) {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: queryKeys.hr.staffDetail(id) })
  }
}

export function useAddResponsibility(id: string) {
  const invalidate = useResponsibilityInvalidation(id)
  return useMutation({
    meta: { successMessage: 'Responsibility added', failureTitle: 'Could not add responsibility' },
    mutationFn: (data: StaffResponsibilityInput) =>
      apiFetch(`/hr/${id}/responsibilities`, { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: invalidate,
  })
}

export function useUpdateResponsibility(id: string) {
  const invalidate = useResponsibilityInvalidation(id)
  return useMutation({
    meta: { successMessage: 'Responsibility updated', failureTitle: 'Could not update responsibility' },
    mutationFn: ({ responsibilityId, ...data }: { responsibilityId: string } & StaffResponsibilityInput) =>
      apiFetch(`/hr/${id}/responsibilities/${responsibilityId}`, { method: 'PATCH', body: JSON.stringify(data) }),
    onSuccess: invalidate,
  })
}

export function useDeleteResponsibility(id: string) {
  const invalidate = useResponsibilityInvalidation(id)
  return useMutation({
    meta: { successMessage: 'Responsibility removed', failureTitle: 'Could not remove responsibility' },
    mutationFn: (responsibilityId: string) =>
      apiFetch(`/hr/${id}/responsibilities/${responsibilityId}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  })
}

// ─── OWN DETAILS (self-service: phone + next of kin) ─────────────────────────

export interface OwnStaffDetails {
  phone: string | null
  nextOfKinName: string | null
  nextOfKinPhone: string | null
  nextOfKinRelation: string | null
}

export function useOwnStaffDetails(enabled: boolean) {
  return useQuery({
    queryKey: ['hr-own-details'] as const,
    queryFn: () => apiFetch<OwnStaffDetails>('/hr/me/details'),
    enabled,
    retry: false, // 404 = this account has no staff profile; show nothing, don't retry
  })
}

export function useUpdateOwnStaffDetails() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Your details were saved', failureTitle: 'Could not save your details' },
    mutationFn: (data: UpdateOwnDetailsInput) =>
      apiFetch<OwnStaffDetails>('/hr/me/details', { method: 'PATCH', body: JSON.stringify(data) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['hr-own-details'] }),
  })
}
