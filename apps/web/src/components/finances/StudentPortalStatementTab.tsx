'use client'

/**
 * apps/web/src/components/finances/StudentPortalStatementTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PURPOSE]: This is the "Student Portal Statement" screen from the
 *   requested redesign — the exclusively student-facing view of the
 *   Finances tab, replacing the temporary StudentBalanceBridge that
 *   InvoicesTab.tsx used as a placeholder while this was being built (see
 *   that file's header comment). Directly answers what the original
 *   request asked for: "student should also have a tab of all the fees
 *   structure" (Approved Standard Term Fee Schedule, below) and "a tab
 *   where all receipts will be listed... with an option to review the
 *   document or download" (Student Invoices & Receipts, below).
 *
 *   Section structure (verified profile header + current balance,
 *   approved fee schedule table, invoices & receipts list) is adopted
 *   from the reference; visuals are this app's own. Unlike the reference
 *   mockup, there is no student-search dropdown here — this screen is
 *   exclusively the signed-in student's own record (GET /students/me,
 *   GET /finances/balance/:studentId and GET /finances/fee-structures
 *   with role 'student' all resolve from the caller's own Firebase UID
 *   server-side and cannot be pointed at another student — see
 *   useStudentMe()'s and finances.ts's own comments on that pattern).
 * [DEPENDS ON]: useStudents.ts (useStudentMe), useFinances.ts
 *   (useStudentBalance/useFeeStructures/useFetchReceipt)
 */

import { useMemo } from 'react'
import { useAuthStore } from '@/store/authStore'
import { useStudentMe } from '@/hooks/useStudents'
import {
  useStudentBalance,
  useFeeStructures,
  useFetchReceipt,
  useStudentCredits,
  useStudentRefunds,
  useInstallmentPlan,
} from '@/hooks/useFinances'
import { useReceivablesV2 } from '@/hooks/useReceivables' // [P3-10]
import { StatementDownloadButton } from '@/components/finances/StatementDownloadButton' // [P3-F4]
import { PrintLetterhead } from '@/components/shared/PrintLetterhead'
import { formatMWK, FEE_SCHEDULE_LABELS, PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import type { ApiInstallment, ApiInvoice, ApiStudentRefund } from '@shared/types/api'
import {
  Printer,
  GraduationCap,
  Phone,
  CheckCircle2,
  Receipt as ReceiptIcon,
  ExternalLink,
  Loader2,
  FileX,
} from 'lucide-react'

// [P3-10] Plain words for a student; the staff screens use the raw status.
const REFUND_STATUS_LABELS: Record<ApiStudentRefund['status'], string> = {
  REQUESTED: 'Waiting for approval',
  APPROVED: 'Approved, being paid',
  PAID: 'Paid',
  REJECTED: 'Declined',
  CANCELLED: 'Withdrawn',
}

const INSTALMENT_WORD: Record<ApiInstallment['status'], string> = {
  PENDING: 'To come', PAID: 'Paid', OVERDUE: 'Overdue', PARTIAL: 'Part paid',
}

const day = (value: string) => new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })

/** The instalments of one invoice and where each stands. Shows nothing for an invoice without a plan. */
function InvoiceInstalments({ invoice }: { invoice: ApiInvoice }) {
  const { data: plan, isError } = useInstallmentPlan(invoice.id, true)
  if (isError) {
    return <p className="px-4 py-3 text-sm text-status-danger">Could not load the instalments of {invoice.invoiceNumber}.</p>
  }
  if (!plan) return null
  return (
    <div className="overflow-hidden">
      <div className="px-4 py-3 border-b border-base">
        <h3 className="font-heading text-sm font-semibold text-body">
          Instalments for {invoice.invoiceNumber}, term {invoice.term}
        </h3>
      </div>
      <ul className="divide-y divide-base">
        {plan.installments.map((i) => (
          <li key={i.id} className="px-4 py-3 flex items-center justify-between gap-3 flex-wrap text-sm">
            <div>
              <p className="font-medium text-body tabular">{formatMWK(Number(i.amount))}</p>
              <p className="text-xs text-muted">
                Due {day(i.dueDate)}
                {Number(i.paidAmount) > 0 && i.status !== 'PAID' ? `, ${formatMWK(Number(i.paidAmount))} paid so far` : ''}
              </p>
            </div>
            <span className={`text-xs font-heading font-semibold ${i.status === 'OVERDUE' ? 'text-tone-coral' : 'text-muted'}`}>
              {INSTALMENT_WORD[i.status]}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function StudentPortalStatementTab({
  academicYear,
  term,
}: {
  academicYear: string
  term: number
}) {
  const { user } = useAuthStore()
  const { data: me, isLoading: meLoading } = useStudentMe()
  const { data: balanceData, isLoading: balanceLoading } = useStudentBalance(
    user?.uid ?? '',
    academicYear,
    !!user?.uid
  )
  const { data: feeSchedule = [], isLoading: scheduleLoading } = useFeeStructures(
    academicYear,
    undefined,
    term
  )
  const fetchReceipt = useFetchReceipt()

  // [P3-10] Credit and refunds are shown only once the receivables rules are on.
  const receivablesV2 = useReceivablesV2() === true
  const studentId = me?.id ?? ''
  const { data: credits = [] } = useStudentCredits(studentId, receivablesV2)
  const { data: refunds = [] } = useStudentRefunds(studentId, receivablesV2)
  const availableCredit = credits
    .filter((c) => (c.status ?? 'OPEN') === 'OPEN')
    .reduce((sum, c) => sum + Number(c.amount), 0)

  const invoices = useMemo(() => balanceData?.invoices ?? [], [balanceData?.invoices])
  const currentBalance = balanceData?.totalBalance ?? 0

  const payments = useMemo(
    () =>
      invoices
        .flatMap((inv) => (inv.payments ?? []).map((p) => ({ ...p, term: inv.term, invoiceNumber: inv.invoiceNumber })))
        .sort((a, b) => new Date(b.paidAt).getTime() - new Date(a.paidAt).getTime()),
    [invoices]
  )

  const isLoading = meLoading || balanceLoading

  return (
    <div className="space-y-5">
      <PrintLetterhead title="Student financial statement" />
      <div className="flex items-center justify-between gap-3 flex-wrap print:hidden">
        <div>
          <h2 className="font-heading font-semibold text-body">
            Student fee structure and financial statement portal
          </h2>
          <p className="text-xs text-muted mt-0.5">
            Your approved term fee schedule, verified payment receipts, and real-time account
            balance.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {receivablesV2 && me && <StatementDownloadButton studentId={me.id} academicYear={academicYear} term={term} />}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 border border-base rounded-lg px-3.5 py-2 text-sm font-medium text-body hover:bg-page min-h-11"
          >
            <Printer className="w-4 h-4" /> Print statement
          </button>
        </div>
      </div>

      {/* Verified profile + current account state */}
      <div>
        {isLoading ? (
          <div className="h-16 rounded-lg bg-page animate-pulse" />
        ) : !me ? (
          <p className="text-sm text-muted">
            We couldn&rsquo;t verify your student record. Please contact the school office.
          </p>
        ) : (
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <span className="inline-flex items-center text-xs font-semibold text-brand-navy mb-1.5">
                Verified student profile
              </span>
              <h3 className="font-heading font-bold text-lg text-body">
                {me.firstName} {me.lastName}
              </h3>
              <p className="text-xs text-muted mt-0.5 flex items-center gap-3 flex-wrap">
                <span>
                  ID: <span className="font-mono">{me.registrationNo}</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <GraduationCap className="w-3 h-3" /> {me.className ?? 'Unassigned'}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Phone className="w-3 h-3" /> Guardian: {me.guardianName}
                </span>
              </p>
            </div>
            <div className="text-right">
              <p className="text-xs text-muted mb-0.5">Current account state</p>
              <p
                className={`font-heading font-bold text-xl tabular ${currentBalance > 0 ? 'text-tone-coral' : 'text-emerald-600 dark:text-emerald-400'}`}
              >
                {formatMWK(currentBalance)}
              </p>
              {currentBalance <= 0 && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1 justify-end">
                  <CheckCircle2 className="w-3 h-3" /> Fees fully settled
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* [P3-10] Credit on the account and refunds */}
      {receivablesV2 && (availableCredit > 0 || refunds.length > 0) && (
        <div className="overflow-hidden">
          <div className="px-4 py-3 border-b border-base">
            <h3 className="font-heading text-sm font-semibold text-body">Credit and refunds</h3>
          </div>
          {availableCredit > 0 && (
            <p className="px-4 py-3 text-sm text-body">
              Credit on your account:{' '}
              <span className="font-semibold tabular">{formatMWK(availableCredit)}</span>
              <span className="block text-xs text-muted">
                It is used on your next invoice and does not expire. Ask the school office if you
                want it refunded.
              </span>
            </p>
          )}
          {refunds.length > 0 && (
            <ul className="divide-y divide-base">
              {refunds.map((r) => (
                <li key={r.id} className="px-4 py-3 flex items-center justify-between gap-3 flex-wrap text-sm">
                  <div>
                    <p className="font-medium text-body tabular">
                      {formatMWK(r.amount)} <span className="font-normal text-muted">&middot; {r.refundNumber}</span>
                    </p>
                    <p className="text-xs text-muted">
                      Requested{' '}
                      {new Date(r.requestedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                      {r.paidAt &&
                        ` · paid ${new Date(r.paidAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}`}
                    </p>
                  </div>
                  <span className="text-xs font-heading font-semibold text-muted">
                    {REFUND_STATUS_LABELS[r.status]}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Approved Standard Term Fee Schedule */}
      <div className="overflow-hidden">
        <div className="px-4 py-3 border-b border-base flex items-center justify-between">
          <h3 className="font-heading text-sm font-semibold text-body">
            Approved standard term fee schedule
          </h3>
          <span className="text-xs text-muted">Academic year {academicYear}</span>
        </div>
        {scheduleLoading ? (
          <div className="p-4">
            <div className="h-24 rounded-lg bg-page animate-pulse" />
          </div>
        ) : feeSchedule.length === 0 ? (
          <p className="p-8 text-sm text-muted text-center">
            No approved fee schedule found for this term yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-130">
              <thead>
                <tr className="border-b border-base bg-page">
                  <th className="text-left px-4 py-2.5 font-heading text-xs text-muted font-semibold">
                    Fee line particulars
                  </th>
                  <th className="text-left px-4 py-2.5 font-heading text-xs text-muted font-semibold hidden sm:table-cell">
                    Classification
                  </th>
                  <th className="text-left px-4 py-2.5 font-heading text-xs text-muted font-semibold hidden md:table-cell">
                    Billing frequency
                  </th>
                  <th className="text-right px-4 py-2.5 font-heading text-xs text-muted font-semibold">
                    Standard rate
                  </th>
                </tr>
              </thead>
              <tbody>
                {feeSchedule.map((f) => (
                  <tr key={f.id} className="border-b border-base last:border-0">
                    <td className="px-4 py-3">
                      <p className="font-medium text-body">{f.name}</p>
                      {f.description && <p className="text-xs text-muted">{f.description}</p>}
                    </td>
                    <td className="px-4 py-3 hidden sm:table-cell">
                      <span
                        className={`inline-flex items-center text-xs font-heading font-semibold ${
                          f.mandatory
                            ? 'text-status-warning'
                            : 'text-status-info'
                        }`}
                      >
                        {f.mandatory ? 'Mandatory Statutory' : 'Enrolled Add-on'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted hidden md:table-cell">
                      {FEE_SCHEDULE_LABELS[f.schedule as keyof typeof FEE_SCHEDULE_LABELS] ??
                        f.schedule}
                    </td>
                    <td className="px-4 py-3 text-right tabular font-semibold">
                      {formatMWK(f.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {invoices.map((inv) => <InvoiceInstalments key={inv.id} invoice={inv} />)}

      {/* Student Invoices & Receipts */}
      <div className="overflow-hidden">
        <div className="px-4 py-3 border-b border-base">
          <h3 className="font-heading text-sm font-semibold text-body">
            Student invoices and receipts ({payments.length} document
            {payments.length === 1 ? '' : 's'})
          </h3>
        </div>
        {balanceLoading ? (
          <div className="p-4">
            <div className="h-16 rounded-lg bg-page animate-pulse" />
          </div>
        ) : payments.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted flex flex-col items-center gap-2">
            <FileX className="w-6 h-6 text-muted/60" />
            No invoices or payment receipts have been issued yet for this student.
          </div>
        ) : (
          <ul className="divide-y divide-base">
            {payments.map((p) => (
              <li
                key={p.id}
                className="px-4 py-3 flex items-center justify-between gap-3 flex-wrap"
              >
                <div className="text-sm">
                  <p className="font-medium text-body tabular">
                    {formatMWK(p.amount)}{' '}
                    <span className="font-normal text-muted">&middot; Term {p.term}</span>
                    {p.status === 'REVERSED' && (
                      <span className="ml-2 text-xs font-heading font-semibold text-tone-coral">Reversed</span>
                    )}
                  </p>
                  <p className="text-xs text-muted">
                    {day(p.paidAt)} &middot; {PAYMENT_METHOD_LABELS[p.method as keyof typeof PAYMENT_METHOD_LABELS] ?? p.method}
                  </p>
                  <p className="text-xs text-muted">
                    {p.paymentNumber ? `Receipt ${p.paymentNumber} · ` : ''}Invoice {p.invoiceNumber}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={fetchReceipt.isPending}
                  onClick={() => fetchReceipt.mutate(p.id)}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-tone-teal app-action disabled:opacity-50 print:hidden"
                >
                  {fetchReceipt.isPending ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ReceiptIcon className="w-4 h-4" />
                  )}
                  View / download <ExternalLink className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
