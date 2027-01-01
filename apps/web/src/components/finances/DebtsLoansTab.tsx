/**
 * [CHANGE TYPE]: NEW FILE (production fix, 2026-07-27)
 * [FILE]: apps/web/src/components/finances/DebtsLoansTab.tsx
 * [PURPOSE]: Finance's "Debts & Loans" view — two sections:
 *   1. Vendor & Company Debts — approved expenses still owed, sourced from
 *      GET /finances/debts. While finance.v2.expenses is on they are paid with a
 *      payment voucher ("Record payment"); before that, "Mark as paid".
 *   2. Staff Loans — a READ-ONLY summary of disbursed/repaying staff loans.
 *      Full loan management (request/approve/disburse/repay) already lives
 *      on the HR page's Loans tab; this deliberately does not duplicate
 *      that UI, only links to it, per the standing "reuse rather than
 *      rewrite" convention.
 * [DEPENDS ON]: W/hooks/useFinances.ts (useDebts, useMarkExpensePaid),
 *   @shared/types/api (ApiExpense, ApiStaffLoan).
 */
'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useDebts, useMarkExpensePaid } from '@/hooks/useFinances'
import { usePermissions, useFinanceAccess } from '@/hooks/usePermissions'
import { formatMWK } from '@shared/constants/malawi'
import { ExpensePaymentDialog, outstandingOf } from '@/components/finances/ExpensePaymentDialog'
import { format } from 'date-fns'
import { Building2, Users, ArrowUpRight, Check, Loader2, AlertCircle } from 'lucide-react'
import type { ApiExpense, ApiStaffLoan } from '@shared/types/api'
import { statusWord } from '@/lib/hills/statusWord'
import { LoanMoneyActions } from '@/components/hr/LoanMoneyActions' // [P5-06]
import { useLoanMoneyMode } from '@/hooks/usePayrollPayments' // [P5-06]

export function DebtsLoansTab() {
  const { data, isLoading, isError } = useDebts()
  const markPaid = useMarkExpensePaid()
  const { can } = usePermissions()
  // [P1-10] Under finance.v2.permissions paying belongs to Finance, not to the approver.
  const finance = useFinanceAccess()
  // [P4-03] With payment vouchers on, the server refuses "Mark as paid": money leaves only through a voucher.
  const canMarkPaid = !finance.expensesV2 && finance.offers('expense.markPaid', can('finance.approveExpense'))
  const canRecordPayment = finance.expensesV2 && finance.offers('expensePayment.record', can('finance.recordExpensePayment'))
  const [payTarget, setPayTarget] = useState<ApiExpense | null>(null)
  // [P5-06] With loans keeping money records: record repayments, write off, and see the statement here.
  const moneyMode = useLoanMoneyMode().data?.moneyRecords === true
  const canRepayLoan = can('finance.recordLoanRepayment')
  const canDisburseLoan = can('finance.disburseLoan')

  const vendorDebts   = (data?.vendorDebts   ?? []) as ApiExpense[]
  const staffLoans    = (data?.staffLoans    ?? []) as ApiStaffLoan[]
  const totalVendor   = data?.totalVendorDebt       ?? 0
  const totalStaff    = data?.totalStaffLoanBalance ?? 0

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map((i) => <div key={i} className="h-20 rounded-xl bg-surface animate-pulse" />)}
      </div>
    )
  }

  if (isError) {
    return (
      <div className="flex items-center gap-2 text-sm text-tone-coral bg-brand-coral/8 border border-brand-coral/20 rounded-xl px-4 py-3">
        <AlertCircle className="w-4 h-4 shrink-0" aria-hidden />
        Failed to load debts overview. Please refresh.
      </div>
    )
  }

  return (
    <div className="space-y-8">
      {/* Summary strip */}
      <div className="grid grid-cols-2 gap-4">
        <div className="app-tint rounded-xl p-5 min-w-0">
          <p className="text-xs text-muted ">Owed to vendors and companies</p>
          <p className="text-xl sm:text-2xl font-bold text-tone-coral mt-1 break-words">{formatMWK(totalVendor)}</p>
          <p className="text-xs text-muted mt-1">{vendorDebts.length} unpaid expense{vendorDebts.length === 1 ? '' : 's'}</p>
        </div>
        <div className="app-tint rounded-xl p-5 min-w-0">
          <p className="text-xs text-muted ">Outstanding staff loan balance</p>
          <p className="text-xl sm:text-2xl font-bold text-tone-amber mt-1 break-words">{formatMWK(totalStaff)}</p>
          <p className="text-xs text-muted mt-1">{staffLoans.length} active loan{staffLoans.length === 1 ? '' : 's'}</p>
        </div>
      </div>

      {/* Vendor & Company Debts */}
      <div>
        <h2 className="font-heading font-semibold text-body mb-3 flex items-center gap-2">
          <Building2 className="w-4 h-4 text-tone-teal" aria-hidden />
          Vendor and company debts
        </h2>
        {vendorDebts.length === 0 ? (
          <div className="text-center py-10 text-muted text-sm">
            No outstanding vendor debts: every approved expense is fully paid.
          </div>
        ) : (
          <div className="divide-y divide-base">
            {vendorDebts.map((e) => {
              const paid = Number(e.paidTotal ?? 0)
              const held = Number(e.heldTotal ?? 0)
              return (
                <div
                  key={e.id}
                  className="py-3 flex items-center justify-between gap-4 flex-wrap"
                >
                  <div>
                    <p className="font-semibold text-body">{e.description}</p>
                    <p className="text-xs text-muted mt-0.5">
                      {e.category} · Approved {e.incurredAt ? format(new Date(e.incurredAt), 'dd MMM yyyy') : '—'}
                    </p>
                    <p className="text-sm font-semibold text-tone-coral mt-1">
                      {formatMWK(Number(e.amount) - paid)}
                      {paid > 0 && <span className="text-xs text-muted font-normal ml-2">of {formatMWK(Number(e.amount))}, part paid</span>}
                    </p>
                    {held > 0 && (
                      <p className="text-xs text-tone-amber mt-0.5">{formatMWK(held)} is waiting for a payment approval</p>
                    )}
                  </div>
                  {canRecordPayment && outstandingOf(e) > 0 && (
                    <button
                      type="button"
                      onClick={() => setPayTarget(e)}
                      aria-label={`Record payment for ${e.description}`}
                      className="shrink-0 inline-flex items-center gap-2 bg-btn-brand text-btn-brand-fg rounded-lg px-4 py-2 text-xs font-semibold hover:bg-brand-teal-light min-h-11"
                    >
                      Record payment
                    </button>
                  )}
                  {canMarkPaid && (
                    <button
                      type="button"
                      onClick={() => markPaid.mutate(e.id)}
                      disabled={markPaid.isPending}
                      className="shrink-0 inline-flex items-center gap-2 bg-btn-brand text-btn-brand-fg rounded-lg px-4 py-2 text-xs font-semibold hover:bg-brand-teal-light disabled:opacity-60 min-h-11"
                    >
                      {markPaid.isPending
                        ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                        : <Check className="w-3.5 h-3.5" aria-hidden />}
                      Mark as paid
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
        {markPaid.isError && (
          <p role="alert" className="text-xs text-tone-coral mt-2">
            {markPaid.error instanceof Error ? markPaid.error.message : 'Failed to mark expense as paid.'}
          </p>
        )}
      </div>

      {/* Staff Loans — read-only summary; management stays on the HR page */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-heading font-semibold text-body flex items-center gap-2">
            <Users className="w-4 h-4 text-tone-teal" aria-hidden />
            Staff loans
          </h2>
          <Link
            href="/hr?tab=loans"
            className="text-xs font-semibold text-tone-teal app-action inline-flex items-center gap-1"
          >
            Manage in HR <ArrowUpRight className="w-3 h-3" aria-hidden />
          </Link>
        </div>
        {staffLoans.length === 0 ? (
          <div className="text-center py-10 text-muted text-sm">
            No active staff loans.
          </div>
        ) : (
          <div className="divide-y divide-base">
            {staffLoans.map((l) => (
              <div
                key={l.id}
                className="py-3 flex items-center justify-between gap-4 flex-wrap"
              >
                <div>
                  <p className="font-semibold text-body">
                    {l.staff ? `${l.staff.firstName} ${l.staff.lastName}` : l.staffId}
                    {l.staff && <span className="text-xs text-muted ml-2">({l.staff.employeeNo})</span>}
                  </p>
                  <p className="text-xs text-muted mt-0.5">
                    {formatMWK(l.monthlyDeduction)}/mo deduction · {statusWord(l.status)}
                  </p>
                </div>
                <div className="flex items-center gap-3 flex-wrap justify-end">
                  <p className="text-sm font-semibold text-tone-amber shrink-0">
                    {formatMWK(l.balance)} remaining
                  </p>
                  {moneyMode && <LoanMoneyActions loan={l} canDisburse={canDisburseLoan} canRepay={canRepayLoan} />}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {payTarget && <ExpensePaymentDialog expense={payTarget} onClose={() => setPayTarget(null)} />}
    </div>
  )
}