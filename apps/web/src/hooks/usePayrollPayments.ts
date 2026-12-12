/**
 * apps/web/src/hooks/usePayrollPayments.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-02, P5-04, P5-05, P5-06 (screens for the P5 routes).
 * [PURPOSE]: Queries and mutations for voiding a payroll run, paying and confirming salaries, paying statutory
 *   remittances, the employer pension setting, and the money side of staff loans (disburse, repay, write off).
 *   Every money action travels under its own idempotency key (apiAction); the evidence file goes as multipart.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiAction, apiFetch, queryKeys } from '@/lib/api-client'

export type PaymentMethodCode = 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CHEQUE' | 'AIRTEL_MONEY' | 'TNM_MPAMBA' | 'POS_CARD'

export const PAYMENT_METHOD_LABELS: Record<PaymentMethodCode, string> = {
  CASH: 'Cash', BANK_TRANSFER: 'Bank transfer', MOBILE_MONEY: 'Mobile money', CHEQUE: 'Cheque',
  AIRTEL_MONEY: 'Airtel Money', TNM_MPAMBA: 'TNM Mpamba', POS_CARD: 'POS card',
}

export interface PayoutPayslip { id: string; staffUid: string; staffName: string; netSalary: string; outstanding: string }
export interface PayslipPaymentRow {
  id: string; amount: string; status: 'PENDING' | 'PAID' | 'FAILED' | 'RETURNED'; reference: string | null
  payslip: { staffName: string; staffUid: string; netSalary: string }
}
export interface DisbursementRow {
  id: string; disbursementNumber: string; method: PaymentMethodCode; reference: string; totalAmount: string
  status: 'PENDING' | 'PARTIAL' | 'DISBURSED' | 'FAILED'; createdAt: string; payments: PayslipPaymentRow[]
}
export interface RunPayout {
  summary: { netPay: string; paid: string; waiting: string; toPay: string }
  payslips: PayoutPayslip[]
  disbursements: DisbursementRow[]
}

export type RemittanceKind = 'PAYE' | 'PENSION_EMPLOYEE' | 'PENSION_EMPLOYER' | 'OTHER'
export type RemittanceStatus = 'DUE' | 'PARTIAL' | 'PAID' | 'OVERDUE' | 'CANCELLED'
export interface RemittanceRow {
  id: string; remittanceNumber: string; payrollRunId: string; kind: RemittanceKind; periodMonth: number; periodYear: number
  payeeName: string; amountDue: string; amountPaid: string; dueDate: string; status: RemittanceStatus
}

export const payrollPaymentKeys = {
  payout: (runId: string) => ['finances', 'payroll', 'payout', runId] as const,
  remittances: (filters: Record<string, unknown>) => ['finances', 'payroll', 'remittances', filters] as const,
  employerCosts: () => ['finances', 'payroll', 'employer-costs'] as const,
  loanStatement: (loanId: string) => ['hr', 'loans', loanId, 'statement'] as const,
}

function useAfterMoney() {
  const qc = useQueryClient()
  return () => {
    void qc.invalidateQueries({ queryKey: queryKeys.finances.payroll.all() })
    void qc.invalidateQueries({ queryKey: ['hr', 'loans'] })
    void qc.invalidateQueries({ queryKey: ['financial-accounts'] })
    void qc.invalidateQueries({ queryKey: ['finance-ledger'] })
  }
}

// ── Void a run ──────────────────────────────────────────────────────────────────────────────────
export function useVoidPayrollRun() {
  const done = useAfterMoney()
  return useMutation({
    meta: { successMessage: 'Payroll run voided', failureTitle: 'Could not void the payroll run' },
    mutationFn: ({ runId, reason }: { runId: string; reason: string }) =>
      apiAction<{ id: string }>(`payroll-void:${runId}`, `/payroll/runs/${runId}/void`, { method: 'POST', body: JSON.stringify({ reason }) }),
    onSettled: done,
  })
}

// ── Salary payments ─────────────────────────────────────────────────────────────────────────────
export function useRunPayout(runId: string | null) {
  return useQuery({
    queryKey: payrollPaymentKeys.payout(runId ?? ''),
    enabled: !!runId,
    queryFn: () => apiFetch<RunPayout>(`/payroll/runs/${runId}/payout`),
  })
}

export function useCreateDisbursement() {
  const done = useAfterMoney()
  return useMutation({
    meta: { successMessage: 'Salary payment batch created', failureTitle: 'Could not create the salary payment batch' },
    mutationFn: (v: { runId: string; financialAccountId: string; method: PaymentMethodCode; reference: string; note?: string; payslipIds?: string[]; file: File }) => {
      const body = new FormData()
      body.set('financialAccountId', v.financialAccountId)
      body.set('method', v.method)
      body.set('reference', v.reference)
      if (v.note) body.set('note', v.note)
      if (v.payslipIds) body.set('payslipIds', JSON.stringify(v.payslipIds))
      body.set('file', v.file)
      return apiAction<{ id: string }>(`payroll-disburse:${v.runId}`, `/payroll/runs/${v.runId}/disbursements`, { method: 'POST', body })
    },
    onSettled: done,
  })
}

export function useConfirmDisbursement() {
  const done = useAfterMoney()
  return useMutation({
    meta: { successMessage: 'Payments confirmed', failureTitle: 'Could not confirm the payments' },
    mutationFn: (v: { disbursementId: string; items: Array<{ paymentId: string; status: 'PAID' | 'FAILED'; reference?: string }> }) =>
      apiAction<{ id: string }>(`payroll-confirm:${v.disbursementId}`, `/payroll/disbursements/${v.disbursementId}/confirm`, {
        method: 'POST', body: JSON.stringify({ items: v.items }),
      }),
    onSettled: done,
  })
}

export function useReturnPayment() {
  const done = useAfterMoney()
  return useMutation({
    meta: { successMessage: 'Payment marked as returned', failureTitle: 'Could not mark the payment as returned' },
    mutationFn: (v: { paymentId: string; reason: string }) =>
      apiAction<{ id: string }>(`payroll-return:${v.paymentId}`, `/payroll/payments/${v.paymentId}/return`, {
        method: 'POST', body: JSON.stringify({ reason: v.reason }),
      }),
    onSettled: done,
  })
}

// ── Statutory remittances ───────────────────────────────────────────────────────────────────────
export function useRemittances(filters: { status?: RemittanceStatus; kind?: RemittanceKind; year?: number } = {}) {
  return useQuery({
    queryKey: payrollPaymentKeys.remittances(filters),
    queryFn: () => {
      const params = new URLSearchParams()
      if (filters.status) params.set('status', filters.status)
      if (filters.kind) params.set('kind', filters.kind)
      if (filters.year) params.set('year', String(filters.year))
      const q = params.toString()
      return apiFetch<RemittanceRow[]>(`/payroll/remittances${q ? `?${q}` : ''}`)
    },
  })
}

export function usePayRemittance() {
  const done = useAfterMoney()
  return useMutation({
    meta: { successMessage: 'Payment recorded', failureTitle: 'Could not record the payment' },
    mutationFn: (v: { id: string; amount: string; financialAccountId: string; method: PaymentMethodCode; reference: string; paidAt?: string; file: File }) => {
      const body = new FormData()
      body.set('amount', v.amount)
      body.set('financialAccountId', v.financialAccountId)
      body.set('method', v.method)
      body.set('reference', v.reference)
      if (v.paidAt) body.set('paidAt', v.paidAt)
      body.set('file', v.file)
      return apiAction<RemittanceRow>(`payroll-remittance:${v.id}`, `/payroll/remittances/${v.id}/pay`, { method: 'POST', body })
    },
    onSettled: done,
  })
}

// ── Employer pension setting ────────────────────────────────────────────────────────────────────
export function useEmployerCosts() {
  return useQuery({
    queryKey: payrollPaymentKeys.employerCosts(),
    queryFn: () => apiFetch<{ employerPensionPercent: number }>('/payroll/employer-costs'),
  })
}

export function useUpdateEmployerCosts() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Employer pension saved', failureTitle: 'Could not save the employer pension' },
    mutationFn: (employerPensionPercent: number) =>
      apiFetch<{ employerPensionPercent: number }>('/payroll/employer-costs', { method: 'PATCH', body: JSON.stringify({ employerPensionPercent }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: payrollPaymentKeys.employerCosts() }),
  })
}

// ── Staff loans: money side ─────────────────────────────────────────────────────────────────────
export interface LoanStatement {
  loan: { id: string; amount: string; interestAmount: string; balance: string; status: string }
  outstanding: { principal: string; interest: string; total: string }
}

export interface LoanRepaymentRow {
  id: string; amount: string; principalPortion: string; interestPortion: string; balanceAfter: string
  source: 'PAYROLL' | 'MANUAL' | 'SETTLEMENT' | 'WRITE_OFF'; reference: string | null; repaidAt: string; reversedAt: string | null
  payrollRun: { month: number; year: number } | null
}

/** Opens the loan statement as a PDF in a preview tab (the same way a payslip opens). */
export async function openLoanStatementPdf(loanId: string): Promise<void> {
  const { openPdfPreview } = await import('@/lib/pdfPreview')
  await openPdfPreview(async () => {
    const { base64 } = await apiFetch<{ filename: string; base64: string }>(`/hr/loans/${loanId}/statement-pdf`)
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  })
}

export function useLoanStatement(loanId: string | null) {
  return useQuery({
    queryKey: payrollPaymentKeys.loanStatement(loanId ?? ''),
    enabled: !!loanId,
    queryFn: () => apiFetch<LoanStatement & { loan: { repayments: LoanRepaymentRow[] } }>(`/hr/loans/${loanId}/statement`),
  })
}

export function useDisburseLoan() {
  const done = useAfterMoney()
  return useMutation({
    meta: { successMessage: 'Loan paid out', failureTitle: 'Could not pay out the loan' },
    mutationFn: (v: { loanId: string; financialAccountId: string; method: PaymentMethodCode; reference: string; file: File }) => {
      const body = new FormData()
      body.set('financialAccountId', v.financialAccountId)
      body.set('method', v.method)
      body.set('reference', v.reference)
      body.set('file', v.file)
      return apiAction<{ id: string }>(`loan-disburse:${v.loanId}`, `/hr/loans/${v.loanId}/disbursement`, { method: 'POST', body })
    },
    onSettled: done,
  })
}

export function useRecordLoanRepayment() {
  const done = useAfterMoney()
  return useMutation({
    meta: { successMessage: 'Repayment recorded', failureTitle: 'Could not record the repayment' },
    mutationFn: (v: { loanId: string; amount: string; financialAccountId: string; method: PaymentMethodCode; reference: string; file: File }) => {
      const body = new FormData()
      body.set('amount', v.amount)
      body.set('financialAccountId', v.financialAccountId)
      body.set('method', v.method)
      body.set('reference', v.reference)
      body.set('file', v.file)
      return apiAction<{ id: string }>(`loan-repay:${v.loanId}`, `/hr/loans/${v.loanId}/repayments`, { method: 'POST', body })
    },
    onSettled: done,
  })
}

export function useWriteOffLoan() {
  const done = useAfterMoney()
  return useMutation({
    meta: { successMessage: 'Loan written off', failureTitle: 'Could not write off the loan' },
    mutationFn: (v: { loanId: string; reason: string }) =>
      apiAction<{ id: string }>(`loan-writeoff:${v.loanId}`, `/hr/loans/${v.loanId}/write-off`, { method: 'POST', body: JSON.stringify({ reason: v.reason }) }),
    onSettled: done,
  })
}

/** True when loans are paid out and repaid through the P5 forms (payment account, reference, evidence). */
export function useLoanMoneyMode() {
  return useQuery({
    queryKey: ['hr', 'loans', 'money-mode'] as const,
    queryFn: () => apiFetch<{ moneyRecords: boolean }>('/hr/loans/money-mode'),
    staleTime: 60_000,
  })
}

// ── Lock preview, payslip PDFs, rollback request ─────────────────────────────────────────────────
export interface LockPreview {
  detailed: boolean
  lines: Array<{ accountCode: string; accountName: string; debit: number; credit: number; description: string }>
  totalDebit: number
  totalCredit: number
  balanced: boolean
  warnings: string[]
}

export function useLockPreview(runId: string | null) {
  return useQuery({
    queryKey: ['finances', 'payroll', 'lock-preview', runId ?? ''] as const,
    enabled: !!runId,
    queryFn: () => apiFetch<LockPreview>(`/payroll/runs/${runId}/lock-preview`),
  })
}

export function useRetryPayslipPdfs() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Payslips checked', failureTitle: 'Could not make the payslip PDFs' },
    mutationFn: (runId: string) => apiFetch<{ made: number; failed: number }>(`/payroll/runs/${runId}/payslip-pdfs`, { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.finances.payroll.all() }),
  })
}

export function useRequestRollback() {
  const done = useAfterMoney()
  return useMutation({
    meta: { successMessage: 'Rollback requested. It now waits for approval.', failureTitle: 'Could not request the rollback' },
    mutationFn: (v: { runId: string; reason: string }) =>
      apiAction<{ id: string }>(`payroll-rollback-request:${v.runId}`, `/payroll/runs/${v.runId}/rollback-request`, {
        method: 'POST', body: JSON.stringify({ reason: v.reason }),
      }),
    onSettled: done,
  })
}

export function useRejectRollback() {
  const done = useAfterMoney()
  return useMutation({
    meta: { successMessage: 'Rollback request rejected', failureTitle: 'Could not reject the request' },
    mutationFn: (v: { runId: string; reason: string }) =>
      apiAction<{ id: string }>(`payroll-rollback-reject:${v.runId}`, `/payroll/runs/${v.runId}/rollback-reject`, {
        method: 'POST', body: JSON.stringify({ reason: v.reason }),
      }),
    onSettled: done,
  })
}

// ── Fines taken from salary (P5-08, off) ──────────────────────────────────────────────────────────
export interface FineConsentRow {
  id: string; fineId: string; staffId: string; staffName: string; maxAmount: string; consentedAt: string
  status: 'REQUESTED' | 'APPROVED' | 'REVOKED' | 'USED'; recordedByUid: string; approvedByHrUid: string | null
  fine: { id: string; amount: string; bookTitle: string; status: string } | null
}

export function useFineDeductions() {
  return useQuery({
    queryKey: ['finances', 'payroll', 'fine-deductions'] as const,
    queryFn: () => apiFetch<{ active: boolean; consents: FineConsentRow[] }>('/payroll/fine-deductions'),
  })
}

export function useRecordFineConsent() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Consent recorded. It now waits for HR.', failureTitle: 'Could not record the consent' },
    mutationFn: (v: { fineId: string; maxAmount: string; consentedAt: string; file: File }) => {
      const body = new FormData()
      body.set('fineId', v.fineId); body.set('maxAmount', v.maxAmount); body.set('consentedAt', v.consentedAt); body.set('file', v.file)
      return apiAction<{ id: string }>(`fine-consent:${v.fineId}`, '/payroll/fine-deductions', { method: 'POST', body })
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['finances', 'payroll', 'fine-deductions'] }),
  })
}

export function useDecideFineConsent() {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Done', failureTitle: 'Could not update the consent' },
    mutationFn: (v: { id: string; action: 'approve' | 'revoke' }) =>
      apiFetch<{ id?: string }>(`/payroll/fine-deductions/${v.id}/${v.action}`, { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['finances', 'payroll', 'fine-deductions'] }),
  })
}
