/**
 * [CHANGE TYPE]: MAJOR REWRITE
 * [FILE]: apps/web/src/components/finances/ExpensesTab.tsx
 * [R-PHASE]: R9 — Finance I: Invoicing, Fees & the Accounting Ledger
 *   Reconnection
 * [PURPOSE]: Was a read-only list. Now a full three-state workflow view:
 *   - Create: a form (category, description, amount, date, optional
 *     receipt file) posts to POST /finances/expenses, then — if a receipt
 *     file was attached — uploads it via POST /finances/expenses/:id/receipt
 *     (Expense.receiptKey previously had no upload/view UI anywhere despite
 *     the field existing since this feature's inception).
 *   - Approve/Reject: PENDING expenses gate these actions on
 *     usePermissions().can('finance.approveExpense'/'finance.rejectExpense')
 *     — the latter newly a real, role-assigned permission this phase
 *     (S/types/permissions.ts). Approving now also posts to the double-entry
 *     accounting ledger server-side (finances.ts's PATCH .../approve).
 *   - Receipt: a row with a receiptKey shows a "View" action
 *     (GET /finances/expenses/:id/receipt, an authenticated signed-proxy
 *     URL); a row without one and still PENDING shows an upload control.
 * [DEPENDS ON]: W/hooks/useFinances.ts (useCreateExpense,
 *   useUploadExpenseReceipt, useViewExpenseReceipt, useApproveExpense,
 *   useRejectExpense), W/hooks/usePermissions.ts
 */
'use client'

import { useRef, useState } from 'react'
import {
  useExpenses,
  useCreateExpense,
  useUploadExpenseReceipt,
  useViewExpenseReceipt,
  useApproveExpense,
  useRejectExpense,
  useBudgetVsActual,
} from '@/hooks/useFinances'
import { usePermissions, useFinanceAccess } from '@/hooks/usePermissions'
import { useAuthStore } from '@/store/authStore'
import { ApiError } from '@/lib/api-client'
import { formatMWK } from '@shared/constants/malawi'
import { format } from 'date-fns'
import { ExpenseCategorySchema, type CreateExpenseV2Input } from '@shared/schemas/finance'
import { z } from 'zod'
import { Plus, Check, X, Paperclip, FileText, Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText } from '@/components/shared/StatusText'
import { ExpensePaymentDialog, outstandingOf } from '@/components/finances/ExpensePaymentDialog'
import { ExpensePaymentsPanel } from '@/components/finances/ExpensePaymentsPanel'
import { BudgetLineChoiceDialog, type BudgetLineChoice, type BudgetShare } from '@/components/finances/BudgetLineChoiceDialog'
import { EvidenceDialog } from '@/components/finances/EvidenceDialog'
import { ExpenseSourceFields, NO_SOURCE, sourceComplete, sourceFields, type ExpenseSource } from '@/components/finances/ExpenseSourceFields'
import { useRequestReversal } from '@/hooks/useCorrections' // [P9-07]
import { useReasonDialog } from '@/components/shared/ReasonDialog'
import type { ApiExpense } from '@shared/types/api'
import { statusTone, statusWord } from '@/lib/hills/statusWord'

type ExpenseCategoryType = z.infer<typeof ExpenseCategorySchema>

const CATEGORY_OPTIONS: ExpenseCategoryType[] = [
  'SALARIES',
  'UTILITIES',
  'MAINTENANCE',
  'PROCUREMENT',
  'LIBRARY',
  'TRANSPORT',
  'MISCELLANEOUS',
]

/** An approval on its way: what is sent again once the approver has answered a question about it. */
interface Approval {
  expense: ApiExpense
  paidImmediately: boolean
  /** "Approve and pay": open the payment form as soon as the approval goes through. */
  thenPay: boolean
  allocations?: BudgetShare[]
}

/** The budget lines the server could not choose between. */
const ambiguousLines = (error: unknown): BudgetLineChoice[] => {
  if (!(error instanceof ApiError)) return []
  const body = error.details as { code?: unknown; details?: { budgets?: BudgetLineChoice[] } } | undefined
  return body?.code === 'AMBIGUOUS_BUDGET' ? body.details?.budgets ?? [] : []
}

/** The refusals High Rank may override with a reason: no budget covers the expense, or the budget line is too low [P4-01]. */
const budgetRefusal = (error: unknown): 'NO_BUDGET' | 'INSUFFICIENT_BUDGET' | null => {
  if (!(error instanceof ApiError)) return null
  const code = (error.details as { code?: unknown } | undefined)?.code
  return code === 'NO_BUDGET' || code === 'INSUFFICIENT_BUDGET' ? code : null
}

export function ExpensesTab({ academicYear, term }: { academicYear: string; term: number }) {
  const { can } = usePermissions()
  const finance = useFinanceAccess()
  // [P1-10] With finance.v2.permissions off these are the checks used before.
  const canCreate = finance.offers('expense.create', can('finance.createExpense'))
  const canApprove = finance.offers('expense.approve', can('finance.approveExpense'))
  const canReject = finance.offers('expense.reject', can('finance.rejectExpense'))
  // [P4-03] While finance.v2.expenses is on, an approved expense is paid with a payment voucher that another person approves.
  const canRecordPayment = finance.offers('expensePayment.record', can('finance.recordExpensePayment'))
  const canApprovePayment = finance.offers('expensePayment.approve', can('finance.approveExpensePayment'))
  const canReverse = finance.offers('correction.reverse', can('finance.reversePayment'))
  const canViewFiles = finance.offers('expenseReceipt.view', can('finance.viewExpenses'))
  const [filesFor, setFilesFor] = useState<ApiExpense | null>(null)
  const [payTarget, setPayTarget] = useState<ApiExpense | null>(null)
  // [P9-07] An approved expense or a booked payment is undone by a reversal that another person approves.
  const reversal = useRequestReversal()
  const { ask, dialog } = useReasonDialog()

  const { data: expenses = [], isLoading } = useExpenses({ academicYear, term })
  const { mutate: createExpense, isPending: isCreating } = useCreateExpense()
  const { mutate: uploadReceipt, isPending: isUploading } = useUploadExpenseReceipt()
  const { mutate: viewReceipt, isPending: isFetchingUrl } = useViewExpenseReceipt()
  const { mutate: approveExpense, isPending: isApproving } = useApproveExpense()
  const { mutate: rejectExpense, isPending: isRejecting } = useRejectExpense()

  // [P1-08] An expense no budget covers is refused. High Rank may approve it anyway, saying why.
  const { role, superUser } = useAuthStore()
  // Under finance.v2.permissions the super user counts as its own role (plan V-13).
  const mayOverrideBudget = role === 'high_rank' || (!finance.permissionsV2 && superUser)
  const [override, setOverride] = useState<(Approval & { refusal: string; code: 'NO_BUDGET' | 'INSUFFICIENT_BUDGET' }) | null>(null)
  const [overrideReason, setOverrideReason] = useState('')
  const [lineChoice, setLineChoice] = useState<{ approval: Approval; lines: BudgetLineChoice[] } | null>(null)

  function approve(approval: Approval, budgetOverrideReason?: string) {
    const { expense, paidImmediately, thenPay, allocations } = approval
    approveExpense(
      {
        expenseId: expense.id, paidImmediately,
        ...(budgetOverrideReason ? { budgetOverrideReason } : {}),
        ...(allocations ? { allocations } : {}),
      },
      {
        onSuccess: (updated) => {
          setOverride(null)
          setLineChoice(null)
          if (thenPay) setPayTarget({ ...expense, ...updated, status: 'APPROVED' })
        },
        onError: (err) => {
          // Several budget lines cover it: the approver says which one pays.
          const lines = ambiguousLines(err)
          if (lines.length > 0) {
            setLineChoice({ approval, lines })
            return
          }
          const code = budgetRefusal(err)
          if (!mayOverrideBudget || !code) return
          setLineChoice(null)
          setOverrideReason('')
          setOverride({ ...approval, refusal: err.message, code })
        },
      },
    )
  }

  function submitOverride() {
    const reason = overrideReason.trim()
    if (!override || !reason) return
    approve(override, reason)
  }

  const [showCreate, setShowCreate] = useState(false)
  const [category, setCategory] = useState<ExpenseCategoryType>('MISCELLANEOUS')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [incurredAt, setIncurredAt] = useState(() => new Date().toISOString().slice(0, 10))
  const [receiptFile, setReceiptFile] = useState<File | null>(null)
  const [source, setSource] = useState<ExpenseSource>(NO_SOURCE)
  // [P4-02] Which budget line pays for it. While finance.v2.expenses is on, approval books the expense as owed (payment is a
  // separate step) and Salaries are paid through payroll, not recorded as expenses.
  const [budgetId, setBudgetId] = useState('')
  const { data: budgetLines = [] } = useBudgetVsActual(academicYear, term)
  const lineChoices = budgetLines.filter(
    (b) => b.category === category && b.approvalStatus === 'APPROVED',
  )
  const categoryOptions = finance.expensesV2 ? CATEGORY_OPTIONS.filter((c) => c !== 'SALARIES') : CATEGORY_OPTIONS

  const uploadInputRef = useRef<HTMLInputElement | null>(null)
  const [uploadTargetId, setUploadTargetId] = useState<string | null>(null)

  function resetCreateForm() {
    setCategory('MISCELLANEOUS')
    setDescription('')
    setAmount('')
    setIncurredAt(new Date().toISOString().slice(0, 10))
    setReceiptFile(null)
    setSource(NO_SOURCE)
    setBudgetId('')
  }

  function submitCreate() {
    if (!description.trim() || !amount) return
    const data: CreateExpenseV2Input = {
      category,
      description: description.trim(),
      amount: Number(amount),
      academicYear,
      term,
      incurredAt,
      ...(budgetId ? { budgetId } : {}),
      ...sourceFields(source),
    }
    createExpense(data, {
      onSuccess: (created) => {
        if (receiptFile) {
          uploadReceipt({ expenseId: created.id, file: receiptFile })
        }
        setShowCreate(false)
        resetCreateForm()
      },
    })
  }

  function handleUploadPick(expenseId: string) {
    setUploadTargetId(expenseId)
    uploadInputRef.current?.click()
  }

  function handleUploadChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file && uploadTargetId) {
      uploadReceipt({ expenseId: uploadTargetId, file })
    }
    e.target.value = ''
    setUploadTargetId(null)
  }

  return (
    <div className="space-y-4">
      {finance.expensesV2 && (canRecordPayment || canApprovePayment) && (
        <ExpensePaymentsPanel canApprove={canApprovePayment} canReverse={canReverse} />
      )}
      {/* Hidden file input shared by every row's "Attach" action */}
      <input
        ref={uploadInputRef}
        type="file"
        accept="application/pdf,image/*"
        className="hidden"
        onChange={handleUploadChange}
        aria-label="Upload expense receipt"
      />

      {canCreate && (
        <div className="flex justify-end">
          <button
            onClick={() => setShowCreate(true)}
            className="flex items-center gap-1.5 bg-btn-brand text-btn-brand-fg px-4 py-2 rounded-lg text-sm font-semibold min-h-[44px]"
            type="button"
          >
            <Plus className="w-4 h-4" /> Log expense
          </button>
        </div>
      )}

      <div className="overflow-hidden">
        <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[640px]">
          <thead>
            <tr className="border-b border-base bg-page">
              <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">
                Category
              </th>
              <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">
                Description
              </th>
              <th className="text-right px-4 py-3 font-heading text-xs text-muted font-semibold">
                Amount
              </th>
              <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">
                Date
              </th>
              <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">
                Status
              </th>
              <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">
                Receipt
              </th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              Array.from({ length: 4 }).map((_, i) => (
                <tr key={i} className="border-b border-base">
                  {Array.from({ length: 7 }).map((__, j) => (
                    <td key={j} className="px-4 py-3">
                      <div className="skeleton h-4 rounded w-3/4" />
                    </td>
                  ))}
                </tr>
              ))
            ) : expenses.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted">
                  No expenses recorded
                </td>
              </tr>
            ) : (
              expenses.map((e) => (
                <tr key={e.id} className="border-b border-base hover:bg-page">
                  <td className="px-4 py-3">
                    <span className="text-xs text-brand-navy font-medium">
                      {e.category}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-muted">{e.description}</td>
                  <td className="px-4 py-3 text-right tabular font-semibold">
                    {formatMWK(e.amount)}
                  </td>
                  <td className="px-4 py-3 text-muted text-xs">
                    {format(new Date(e.incurredAt), 'dd MMM yyyy')}
                  </td>
                  <td className="px-4 py-3">
                    <StatusText tone={statusTone(e.status)}>{statusWord(e.status)}</StatusText>
                  </td>
                  <td className="px-4 py-3">
                    {e.receiptKey ? (
                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => viewReceipt(e.id)}
                          disabled={isFetchingUrl}
                          className="flex items-center gap-1 text-xs text-tone-teal app-action font-medium min-h-[44px]"
                          type="button"
                          aria-label={`View receipt for ${e.description}`}
                        >
                          <FileText className="w-3.5 h-3.5" /> View
                        </button>
                        {canViewFiles && (
                          <button
                            type="button"
                            onClick={() => setFilesFor(e)}
                            className="text-xs text-muted hover:text-tone-teal font-medium min-h-[44px]"
                            aria-label={`All files for ${e.description}`}
                          >
                            History
                          </button>
                        )}
                      </div>
                    ) : canCreate ? (
                      <button
                        onClick={() => handleUploadPick(e.id)}
                        disabled={isUploading}
                        className="flex items-center gap-1 text-xs text-muted hover:text-tone-teal font-medium min-h-[44px]"
                        type="button"
                        aria-label={`Attach receipt for ${e.description}`}
                      >
                        <Paperclip className="w-3.5 h-3.5" /> Attach
                      </button>
                    ) : (
                      <span className="text-xs text-muted">-</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {finance.expensesV2 && e.status === 'APPROVED' && (
                      <div className="flex items-center gap-2 justify-end">
                        <span className="text-xs text-muted">
                          {e.paymentStatus === 'PAID' ? 'Paid' : e.paymentStatus === 'PARTIALLY_PAID' ? 'Part paid' : 'Unpaid'}
                          {Number(e.heldTotal ?? 0) > 0 ? ', payment waiting' : ''}
                        </span>
                        {canRecordPayment && outstandingOf(e) > 0 && (
                          <button
                            type="button"
                            onClick={() => setPayTarget(e)}
                            className="flex items-center gap-1 text-xs text-tone-amber app-action font-medium min-h-[44px]"
                            aria-label={`Record payment for ${e.description}`}
                          >
                            Record payment
                          </button>
                        )}
                      </div>
                    )}
                    {canReverse && e.status === 'APPROVED' && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={reversal.isPending}
                          onClick={async () => {
                            const reason = await ask('Why should this expense be reversed?')
                            if (reason) reversal.mutate({ target: 'expenses', id: e.id, reason })
                          }}
                          className="text-xs text-muted hover:text-tone-coral font-medium min-h-[44px]"
                          aria-label={`Ask to reverse expense ${e.description}`}
                        >
                          Ask to reverse
                        </button>
                      </div>
                    )}
                    {e.status === 'PENDING' && (
                      <div className="flex items-center gap-2 justify-end">
                        {canApprove && finance.expensesV2 && (
                          <button
                            onClick={() => approve({ expense: e, paidImmediately: false, thenPay: false })}
                            disabled={isApproving}
                            className="flex items-center gap-1 text-xs text-emerald-700 app-action font-medium min-h-[44px]"
                            type="button"
                            aria-label={`Approve expense ${e.description}`}
                            title="Approve: the expense is booked as owed; pay it from the Payments step"
                          >
                            <Check className="w-3.5 h-3.5" /> Approve
                          </button>
                        )}
                        {canApprove && finance.expensesV2 && canRecordPayment && (
                          <button
                            onClick={() => approve({ expense: e, paidImmediately: false, thenPay: true })}
                            disabled={isApproving}
                            className="flex items-center gap-1 text-xs text-tone-amber app-action font-medium min-h-[44px]"
                            type="button"
                            aria-label={`Approve and pay expense ${e.description}`}
                            title="Approve, then record the payment. Another person approves the payment."
                          >
                            Approve and pay
                          </button>
                        )}
                        {canApprove && !finance.expensesV2 && (
                          <>
                            <button
                              onClick={() => approve({ expense: e, paidImmediately: true, thenPay: false })}
                              disabled={isApproving}
                              className="flex items-center gap-1 text-xs text-emerald-700 app-action font-medium min-h-[44px]"
                              type="button"
                              aria-label={`Approve expense ${e.description} as paid`}
                              title="Approve: already paid in cash"
                            >
                              <Check className="w-3.5 h-3.5" /> Approve (paid)
                            </button>
                            <button
                              onClick={() => approve({ expense: e, paidImmediately: false, thenPay: false })}
                              disabled={isApproving}
                              className="flex items-center gap-1 text-xs text-tone-amber app-action font-medium min-h-[44px]"
                              type="button"
                              aria-label={`Approve expense ${e.description} as owed`}
                              title="Approve: owed to vendor, not yet paid (tracked as a debt)"
                            >
                              <Check className="w-3.5 h-3.5" /> Approve (owed)
                            </button>
                          </>
                        )}
                        {canReject && (
                          <button
                            onClick={() => rejectExpense(e.id)}
                            disabled={isRejecting}
                            className="flex items-center gap-1 text-xs text-tone-coral app-action font-medium min-h-[44px]"
                            type="button"
                            aria-label={`Reject expense ${e.description}`}
                          >
                            <X className="w-3.5 h-3.5" /> Reject
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        </div>
      </div>

      {payTarget && <ExpensePaymentDialog expense={payTarget} onClose={() => setPayTarget(null)} />}
      {dialog}

      {filesFor && (
        <EvidenceDialog
          title={`Files: ${filesFor.description}`}
          listPath={`/finances/expenses/${filesFor.id}/evidence`}
          filePath={(id) => `/finances/expenses/${filesFor.id}/receipt?evidenceId=${id}`}
          onAdd={canCreate ? () => handleUploadPick(filesFor.id) : undefined}
          onClose={() => setFilesFor(null)}
        />
      )}

      {lineChoice && (
        <BudgetLineChoiceDialog
          amount={Number(lineChoice.approval.expense.amount)}
          lines={lineChoice.lines.map((line) => ({ ...line, available: budgetLines.find((b) => b.id === line.id)?.available }))}
          busy={isApproving}
          onClose={() => setLineChoice(null)}
          onChoose={(allocations) => approve({ ...lineChoice.approval, allocations })}
        />
      )}

      {override && (
        <Modal
          title={override.code === 'INSUFFICIENT_BUDGET' ? 'Approve over budget?' : 'Approve without a budget?'}
          size="s"
          onClose={() => setOverride(null)}
          busy={isApproving}
          onSubmit={(event) => { event.preventDefault(); submitOverride() }}
          bodyClassName="space-y-3"
          footer={
            <>
              <button type="button" onClick={() => setOverride(null)} disabled={isApproving} className={MODAL_BTN_SECONDARY}>
                Cancel
              </button>
              <button type="submit" disabled={isApproving || !overrideReason.trim()} className={MODAL_BTN_PRIMARY}>
                {isApproving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                {override.code === 'INSUFFICIENT_BUDGET' ? 'Approve over budget' : 'Approve without budget'}
              </button>
            </>
          }
        >
          <p className="text-sm text-muted">{override.refusal}</p>
          <p className="text-sm text-muted">
            {override.code === 'INSUFFICIENT_BUDGET'
              ? 'The budget line will go over what was set aside for it. Your reason is recorded in the audit log.'
              : 'No budget line will change. Your reason is recorded in the audit log.'}
          </p>
          <div>
            <label htmlFor="budget-override-reason" className="block text-sm font-medium mb-1.5">Reason</label>
            <textarea
              id="budget-override-reason"
              value={overrideReason}
              onChange={(event) => setOverrideReason(event.target.value)}
              maxLength={500}
              rows={3}
              className="input w-full"
              aria-required
            />
          </div>
        </Modal>
      )}

      {/* Log Expense Modal */}
      {showCreate && (
        <Modal
          title="Log expense"
          onClose={() => {
            setShowCreate(false)
            resetCreateForm()
          }}
          size="s"
          busy={isCreating}
          bodyClassName="space-y-3"
          footer={
            <>
              <button
                onClick={() => {
                  setShowCreate(false)
                  resetCreateForm()
                }}
                className={MODAL_BTN_SECONDARY}
                type="button"
              >
                Cancel
              </button>
              <button
                onClick={submitCreate}
                disabled={isCreating || !description.trim() || !amount || !sourceComplete(source, finance.expensesV2)}
                className={MODAL_BTN_PRIMARY}
                type="button"
              >
                {isCreating ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Log expense
              </button>
            </>
          }
        >
          <div>
            <label className="block text-sm font-medium mb-1.5">Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as ExpenseCategoryType)}
              className="input w-full"
              aria-label="Expense category"
            >
              {categoryOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="expense-budget-line" className="block text-sm font-medium mb-1.5">Budget line</label>
            <select
              id="expense-budget-line"
              value={budgetId}
              onChange={(e) => setBudgetId(e.target.value)}
              className="input w-full"
            >
              <option value="">Let the approver choose</option>
              {lineChoices.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.department} ({b.term ? `Term ${b.term}` : 'Full year'}), {formatMWK(b.available)} available
                </option>
              ))}
            </select>
            {!budgetId && lineChoices.length > 1 && (
              <p className="text-xs text-muted mt-1">The approver picks the line, and can split the amount between them.</p>
            )}
          </div>
          <ExpenseSourceFields
            value={source}
            onChange={setSource}
            canPickSupplier={can('procurement.manageSuppliers')}
            canPickOrder={can('procurement.managePurchaseOrders')}
            canPickReceipt={can('procurement.receiveGoods')}
          />
          <div>
            <label className="block text-sm font-medium mb-1.5">Description</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="input w-full"
              placeholder="What was this expense for?"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1.5">Amount (MWK)</label>
            <input
              type="number"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="input w-full"
              placeholder="Enter amount"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1.5">Date incurred</label>
            <input
              type="date"
              value={incurredAt}
              onChange={(e) => setIncurredAt(e.target.value)}
              className="input w-full"
              aria-label="Date incurred"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1.5">Receipt (optional)</label>
            <input
              type="file"
              accept="application/pdf,image/*"
              onChange={(e) => setReceiptFile(e.target.files?.[0] ?? null)}
              className="input w-full"
              aria-label="Receipt file"
            />
          </div>
        </Modal>
      )}
    </div>
  )
}