/**
 * [CHANGE TYPE]: NEW FILE
 * [FILE]: packages/shared/constants/approvals.ts
 * [PURPOSE]: The single shared contract for the Approvals Hub (/approvals).
 *
 *   The hub is a read-through aggregator: every module that has an approval
 *   step (leave, loans, expenses, payroll, fine waivers, procurement, …)
 *   keeps its own status on its own table, and one server-side ADAPTER per
 *   module (apps/web/src/server/services/approvals/) normalises those rows
 *   into the `ApprovalItem` shape below. Decisions are delegated back to the
 *   module's own service function, so each module's guards and side effects
 *   (budget spend, journal posting, leave balances, …) stay where they are.
 *
 *   This file is framework-free (no React, no Prisma, no Express) so the
 *   server, the hooks and the UI all read the same source keys, labels and
 *   permission gates.
 *
 * [DEPENDS ON]: ../types/permissions, ../types/roles
 */

import { hasAnyPermission, canPassFinanceGate, type FinanceGate, type Permission } from '../types/permissions'
import type { UserRole } from '../types/roles'

// ─── STATUS ───────────────────────────────────────────────

export const APPROVAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED'] as const
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number]

export type ApprovalStatusTone = 'warning' | 'success' | 'danger' | 'neutral' | 'muted'

export const APPROVAL_STATUS_CONFIG: Record<ApprovalStatus, { label: string; tone: ApprovalStatusTone }> = {
  PENDING:   { label: 'Pending',   tone: 'warning' },
  APPROVED:  { label: 'Approved',  tone: 'success' },
  REJECTED:  { label: 'Rejected',  tone: 'danger' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
  EXPIRED:   { label: 'Expired',   tone: 'muted' },
}

// ─── MODULES ──────────────────────────────────────────────

export const APPROVAL_MODULES = [
  'students',
  'classes',
  'academics',
  'admissions',
  'hr',
  'finance',
  'library',
  'assets',
  'procurement',
  'placements',
  'announcements',
] as const
export type ApprovalModule = (typeof APPROVAL_MODULES)[number]

export const APPROVAL_MODULE_LABELS: Record<ApprovalModule, string> = {
  students:      'Students',
  classes:       'Classes',
  academics:     'Exams & Timetable',
  admissions:    'Admissions',
  hr:            'HR',
  finance:       'Finance',
  library:       'Library',
  assets:        'Assets',
  procurement:   'Procurement',
  placements:    'Placements',
  announcements: 'Announcements',
}

// ─── SOURCES ──────────────────────────────────────────────

export const APPROVAL_SOURCES = [
  'pending_action',
  'leave',
  'loan',
  'expense',
  'payroll',
  'financial_account',
  'opening_balance',
  'fine_waiver',
  'book_recommendation',
  'digital_resource',
  'asset_request',
  'requisition',
  'purchase_order',
  'timetable_slot',
  'exam_results',
  'application',
  'placement_claim',
  'announcement',
  // [P3] Receivables (Finance Hardening Plan, phase P3). New sources are added here, at the end.
  'payment_reversal',
  'invoice_adjustment',
  'refund',
  'scholarship',
  // [P3-F3] Giving a sponsor's advance back.
  'sponsor_refund',
  'payroll_rollback', // [P5-03]
  // [P7] Cash control
  'account_transfer', // [P7-01]
  'reconciliation', // [P7-03]
  'cash_count', // [P7-04]
  'finance_correction', // [P9-07]
  'expense_payment',
  'budget',
  'supplier_invoice',
] as const
export type ApprovalSource = (typeof APPROVAL_SOURCES)[number]

export function isApprovalSource(value: string): value is ApprovalSource {
  return (APPROVAL_SOURCES as readonly string[]).includes(value)
}

/**
 * Who may perform an action. A user passes the gate when their role is in
 * `roles` OR they hold ANY permission in `anyPermission`. The gates below
 * deliberately mirror the guard on each module's own approve/reject route so
 * the hub never grants more (or less) than the module itself does.
 */
export interface ApprovalGate {
  roles?: readonly UserRole[]
  anyPermission?: readonly Permission[]
  /**
   * [P1-10] Finance decisions only: with `finance.v2.permissions` on, this row
   * of FINANCE_GATES decides instead (and the super user is not exempt).
   */
  financeGate?: FinanceGate
}

export interface ApprovalSourceMeta {
  source: ApprovalSource
  module: ApprovalModule
  /** Noun shown on cards: "Leave request", "Purchase order", … */
  typeLabel: string
  approve: ApprovalGate
  /** Omitted → the source has no reject path. */
  reject?: ApprovalGate
  /** Omitted → the source has no "return for changes" path. */
  return?: ApprovalGate
  approveLabel: string
  rejectLabel: string
  returnLabel: string
  /** Reject / return must carry a written reason. */
  reasonRequired: boolean
  /** The requester can withdraw their own pending request. */
  requesterCanCancel: boolean
  /** A reviewer may not decide a request they submitted themselves. */
  blockSelfReview: boolean
  /** Where the record lives in the app — "Open in module". */
  href: string
  /** One-line note shown in the review dialog about what approving does. */
  approveHint: string | null
}

const REVIEWER_ROLES: readonly UserRole[] = ['admin', 'high_rank']

export const APPROVAL_SOURCE_META: Record<ApprovalSource, ApprovalSourceMeta> = {
  pending_action: {
    source: 'pending_action',
    module: 'students',
    typeLabel: 'Record change',
    approve: { roles: REVIEWER_ROLES, anyPermission: ['student.approvePendingAction', 'class.approvePendingAction'] },
    reject:  { roles: REVIEWER_ROLES, anyPermission: ['student.approvePendingAction', 'class.approvePendingAction'] },
    approveLabel: 'Approve & apply',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/students',
    approveHint: 'Approving applies the requested change immediately.',
  },
  leave: {
    source: 'leave',
    module: 'hr',
    typeLabel: 'Leave request',
    approve: { roles: ['admin', 'hr', 'high_rank'] },
    reject:  { roles: ['admin', 'hr', 'high_rank'] },
    approveLabel: 'Approve leave',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/hr',
    approveHint: 'Approving deducts the days from the staff member’s leave balance.',
  },
  loan: {
    source: 'loan',
    module: 'hr',
    typeLabel: 'Staff loan',
    approve: { anyPermission: ['hr.approveLoan'], financeGate: 'loan.decide' },
    reject:  { anyPermission: ['hr.approveLoan'], financeGate: 'loan.decide' },
    approveLabel: 'Approve loan',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/hr',
    approveHint: 'Approved loans still need to be disbursed from HR before deductions start.',
  },
  expense: {
    source: 'expense',
    module: 'finance',
    typeLabel: 'Expense',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'expense.approve' },
    reject:  { anyPermission: ['finance.rejectExpense'], financeGate: 'expense.reject' },
    approveLabel: 'Approve expense',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/finances',
    approveHint: 'Approving posts the expense to the ledger and updates the budget.',
  },
  payroll: {
    source: 'payroll',
    module: 'finance',
    typeLabel: 'Payroll run',
    approve: { anyPermission: ['finance.approvePayroll'], financeGate: 'payroll.approve' },
    return:  { anyPermission: ['finance.approvePayroll'], financeGate: 'payroll.approve' },
    approveLabel: 'Approve payroll',
    rejectLabel: 'Reject',
    returnLabel: 'Return to Finance',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/finances',
    approveHint: 'An approved run can then be locked and paid by Finance.',
  },
  // [P5-03] A request to roll back a locked payroll run. Approving undoes the posting, the loan repayments and the due rows.
  payroll_rollback: {
    source: 'payroll_rollback',
    module: 'finance',
    typeLabel: 'Payroll rollback',
    approve: { anyPermission: ['finance.approveRollback'], financeGate: 'payroll.rollbackDecide' },
    reject:  { anyPermission: ['finance.approveRollback'], financeGate: 'payroll.rollbackDecide' },
    approveLabel: 'Approve rollback',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/finances',
    approveHint: 'Approving reverses the payroll entry, the loan repayments taken from salary and the tax and pension amounts due. It is refused once any salary or tax has been paid.',
  },
  // [P2-04] A submitted payment-account draft, or a change to a live account's bank details waiting for approval.
  financial_account: {
    source: 'financial_account',
    module: 'finance',
    typeLabel: 'Payment account',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'financialAccount.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'financialAccount.approve' },
    approveLabel: 'Approve account',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/settings?section=finance&view=accounts',
    approveHint: 'Check the details against the bank or operator’s own paperwork. Once approved, money can be recorded into or out of this account.',
  },
  // [P2-06] An opening balance waiting to be posted (PR-28). Approving it writes to the ledger.
  opening_balance: {
    source: 'opening_balance',
    module: 'finance',
    typeLabel: 'Opening balance',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'openingBalance.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'openingBalance.approve' },
    approveLabel: 'Approve and post',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/settings?section=finance&view=accounts',
    approveHint: 'First open the account under Payment Accounts and check the statement or cash count. Approving posts the balance to the ledger, and it can only be done once.',
  },
  fine_waiver: {
    source: 'fine_waiver',
    module: 'library',
    typeLabel: 'Fine waiver or cancellation',
    // [P6-03] High Rank only (D-07, X-06): the Library asks, it does not decide.
    approve: { anyPermission: ['finance.approveFineWaiver'], financeGate: 'fineWaiver.decide' },
    reject:  { anyPermission: ['finance.approveFineWaiver'], financeGate: 'fineWaiver.decide' },
    approveLabel: 'Approve',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/library',
    approveHint: 'A waiver clears what the borrower still owes and keeps what was paid. A cancellation removes a fine raised in error. Either can only be decided once.',
  },
  book_recommendation: {
    source: 'book_recommendation',
    module: 'library',
    typeLabel: 'Book recommendation',
    approve: { anyPermission: ['library.approveRecommendation'] },
    reject:  { anyPermission: ['library.approveRecommendation'] },
    approveLabel: 'Approve',
    rejectLabel: 'Decline',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: false,
    href: '/library',
    approveHint: null,
  },
  digital_resource: {
    source: 'digital_resource',
    module: 'library',
    typeLabel: 'Digital resource',
    approve: { anyPermission: ['library.approveDigitalResource'] },
    reject:  { anyPermission: ['library.approveDigitalResource'] },
    approveLabel: 'Approve & publish',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/library',
    approveHint: 'Approving makes the file visible in the digital library.',
  },
  asset_request: {
    source: 'asset_request',
    module: 'assets',
    typeLabel: 'Asset request',
    approve: { anyPermission: ['assets.approveRequest'] },
    reject:  { anyPermission: ['assets.approveRequest'] },
    approveLabel: 'Approve request',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/assets',
    approveHint: null,
  },
  requisition: {
    source: 'requisition',
    module: 'procurement',
    typeLabel: 'Purchase requisition',
    approve: { anyPermission: ['procurement.reviewRequisition'] },
    reject:  { anyPermission: ['procurement.reviewRequisition'] },
    return:  { anyPermission: ['procurement.reviewRequisition'] },
    approveLabel: 'Approve requisition',
    rejectLabel: 'Reject',
    returnLabel: 'Return for changes',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/assets',
    approveHint: 'Approving reserves the requested amount against the budget.',
  },
  purchase_order: {
    source: 'purchase_order',
    module: 'procurement',
    typeLabel: 'Purchase order',
    approve: { anyPermission: ['procurement.managePurchaseOrders'] },
    reject:  { anyPermission: ['procurement.managePurchaseOrders'] },
    approveLabel: 'Approve PO',
    rejectLabel: 'Cancel PO',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/assets',
    approveHint: null,
  },
  timetable_slot: {
    source: 'timetable_slot',
    module: 'academics',
    typeLabel: 'Timetable slot',
    approve: { anyPermission: ['timetable.approve'] },
    reject:  { anyPermission: ['timetable.approve'] },
    approveLabel: 'Approve slot',
    rejectLabel: 'Reject slot',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: false,
    href: '/timetable',
    approveHint: 'Approved slots become visible on the class timetable.',
  },
  exam_results: {
    source: 'exam_results',
    module: 'academics',
    typeLabel: 'Exam results',
    approve: { anyPermission: ['exam.approveResults'] },
    return:  { anyPermission: ['exam.unlockMarks'] },
    approveLabel: 'Approve results',
    rejectLabel: 'Reject',
    returnLabel: 'Send back for correction',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: false,
    href: '/exams',
    approveHint: 'Approved results still need High Rank authorisation before students see them.',
  },
  application: {
    source: 'application',
    module: 'admissions',
    typeLabel: 'Admission application',
    approve: { anyPermission: ['application.approve'] },
    reject:  { anyPermission: ['application.deny'] },
    approveLabel: 'Approve application',
    rejectLabel: 'Deny',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: false,
    href: '/applications',
    approveHint: 'An approved application can then be converted into a student record.',
  },
  placement_claim: {
    source: 'placement_claim',
    module: 'placements',
    typeLabel: 'Placement claim',
    approve: { anyPermission: ['placement.verifyOutcome'] },
    reject:  { anyPermission: ['placement.verifyOutcome'] },
    approveLabel: 'Confirm placement',
    rejectLabel: 'Reject claim',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: false,
    href: '/placements',
    approveHint: 'Confirmed placements count in the school’s placement analytics.',
  },
  announcement: {
    source: 'announcement',
    module: 'announcements',
    typeLabel: 'Announcement',
    approve: { anyPermission: ['announcement.approvePublish'] },
    reject:  { anyPermission: ['announcement.reject'] },
    approveLabel: 'Approve & publish',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/announcements',
    approveHint: 'Approving publishes the announcement to its audience immediately.',
  },
  // [P3-06] A request to reverse a recorded payment. Approving carries it out, once.
  payment_reversal: {
    source: 'payment_reversal',
    module: 'finance',
    typeLabel: 'Payment reversal',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'paymentReversal.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'paymentReversal.approve' },
    approveLabel: 'Approve reversal',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/finances',
    approveHint: 'Approving takes the payment off the invoice and reverses its ledger entry. If the payment made student credit that was used or refunded, the reversal is refused and says what to undo first.',
  },
  // [P3-06] A request to void an invoice or to reduce one fee on it (credit note).
  invoice_adjustment: {
    source: 'invoice_adjustment',
    module: 'finance',
    typeLabel: 'Invoice void / credit note',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'invoiceAdjustment.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'invoiceAdjustment.approve' },
    approveLabel: 'Approve',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/finances',
    approveHint: 'Approving changes the invoice and posts to the ledger. A void is only possible while nothing is paid on the invoice.',
  },
  // [P3-07] A request to give back a student's credit. Approving takes the money out of the credit; a different person pays it.
  refund: {
    source: 'refund',
    module: 'finance',
    typeLabel: 'Refund',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'refund.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'refund.approve' },
    approveLabel: 'Approve refund',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/finances?tab=credits',
    approveHint: 'Approving takes the amount out of the student\'s credit right away, so it cannot be used on an invoice. Finance then pays it out; the person who approves cannot also pay.',
  },
  // [P3-08] A scholarship or bursary awaiting approval. Nothing is taken off an invoice until a different person approves it.
  scholarship: {
    source: 'scholarship',
    module: 'finance',
    typeLabel: 'Scholarship',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'scholarship.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'scholarship.approve' },
    approveLabel: 'Approve award',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/finances?tab=scholarships',
    approveHint: 'Once approved, the discount is applied to the student\'s invoices for the year. Past invoices are not changed.',
  },  // [P3-F3] A request to give a sponsor's advance back. Approving takes it out of the advance held; a different person pays it.
  sponsor_refund: {
    source: 'sponsor_refund',
    module: 'finance',
    typeLabel: 'Sponsor refund',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'sponsorRefund.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'sponsorRefund.approve' },
    approveLabel: 'Approve refund',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/finances?tab=sponsors',
    approveHint: 'Approving takes the amount out of the money the sponsor paid in advance right away, so it cannot be used on a student invoice. Finance then pays it out; the person who approves cannot also pay.',
  },
  // [P7-01] A transfer between two payment accounts waiting for approval. Approving lets Finance send it.
  account_transfer: {
    source: 'account_transfer',
    module: 'finance',
    typeLabel: 'Account transfer',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'transfer.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'transfer.approve' },
    approveLabel: 'Approve transfer',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/finances?tab=transfers',
    approveHint: 'Approving does not move money. Finance then sends the money and records the reference, and the transfer is posted to the ledger at that point.',
  },
  // [P7-03] A bank reconciliation sent by Finance. Approving locks the statement; the person who sent it cannot approve it.
  reconciliation: {
    source: 'reconciliation',
    module: 'finance',
    typeLabel: 'Bank reconciliation',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'reconciliation.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'reconciliation.approve' },
    approveLabel: 'Approve and lock',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/finances?tab=reconciliation',
    approveHint: 'Approving locks the statement. Nothing the reconciliation counts on can be changed or reversed unless High Rank reopens it. A difference that was explained is written off to Reconciliation Differences.',
  },
  // [P7-04] A cash count that did not agree with the books. Approving posts the difference; neither the counter nor the witness decides.
  cash_count: {
    source: 'cash_count',
    module: 'finance',
    typeLabel: 'Cash count',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'cashCount.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'cashCount.approve' },
    approveLabel: 'Approve difference',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/finances?tab=cashbook',
    approveHint: 'Approving posts the difference to Reconciliation Differences, so the books show what was counted in the cash box. The person who counted and the witness cannot approve it.',
  },
  // [P9-07] Reversing an expense or voucher, a manual journal, or reversing one. Approving changes the books at once.
  finance_correction: {
    source: 'finance_correction',
    module: 'finance',
    typeLabel: 'Correction of the books',
    approve: { roles: ['high_rank'], financeGate: 'correction.approve' },
    reject:  { roles: ['high_rank'], financeGate: 'correction.approve' },
    approveLabel: 'Approve and post',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: true,
    blockSelfReview: true,
    href: '/finances?tab=corrections',
    approveHint: 'Approving posts to the ledger at once. The person who asked cannot approve it.',
  },
  expense_payment: {
    source: 'expense_payment',
    module: 'finance',
    typeLabel: 'Payment voucher',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'expensePayment.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'expensePayment.approve' },
    approveLabel: 'Approve and book',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/finances',
    approveHint: 'Check the reference and the evidence. Approving books the money out of the account at once.',
  },
  budget: {
    source: 'budget',
    module: 'finance',
    typeLabel: 'Budget line',
    approve: { roles: ['admin', 'high_rank'], financeGate: 'budget.approve' },
    reject:  { roles: ['admin', 'high_rank'], financeGate: 'budget.approve' },
    approveLabel: 'Approve budget',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/finances',
    approveHint: 'Approving lets spending be charged to the line, or puts the new amount in force.',
  },
  supplier_invoice: {
    source: 'supplier_invoice',
    module: 'finance',
    typeLabel: 'Supplier invoice',
    approve: { anyPermission: ['finance.approveSupplierInvoices'] },
    approveLabel: 'Approve invoice',
    rejectLabel: 'Reject',
    returnLabel: 'Return',
    reasonRequired: true,
    requesterCanCancel: false,
    blockSelfReview: true,
    href: '/finances',
    approveHint: 'Approving records the expense, which is then approved and paid as usual. An invoice that did not match needs your reason in the notes.',
  },
}

// ─── DTOs ─────────────────────────────────────────────────

export interface ApprovalPerson {
  uid: string | null
  name: string
  /** Role snapshot at submission time, when the module records one. */
  role: string | null
}

export interface ApprovalDetail {
  label: string
  value: string
}

export interface ApprovalCapabilities {
  canApprove: boolean
  canReject: boolean
  canReturn: boolean
  canCancel: boolean
  /** Set when a rule (not a missing permission) blocks the viewer, e.g. own request. */
  blockedReason: string | null
}

export interface ApprovalItem {
  /** `${source}:${sourceId}` — stable React key and bulk-action handle. */
  key: string
  source: ApprovalSource
  sourceId: string
  module: ApprovalModule
  typeLabel: string
  title: string
  summary: string | null
  status: ApprovalStatus
  /** The module's own status value ("UNDER_REVIEW", "SUBMITTED", …). */
  sourceStatus: string
  requester: ApprovalPerson
  /** Monetary value in MWK when the request has one. */
  amount: number | null
  details: ApprovalDetail[]
  /** Raw requested change for generic pending actions; otherwise null. */
  payload: Record<string, unknown> | null
  /** Files to look at before deciding. `path` is an API path that answers with `{ url }`. */
  attachments?: Array<{ label: string; path: string }>
  createdAt: string
  decidedAt: string | null
  decidedBy: ApprovalPerson | null
  decisionNotes: string | null
  expiresAt: string | null
  href: string
  isMine: boolean
  capabilities: ApprovalCapabilities
  /** Set on a pending request that would record this student as having left (SIS-4). */
  exitStudentId?: string
}

export type ApprovalScope = 'all' | 'review' | 'mine'
export type ApprovalSort = 'newest' | 'oldest'

export interface ApprovalListParams {
  scope?: ApprovalScope
  status?: ApprovalStatus
  module?: ApprovalModule
  source?: ApprovalSource
  search?: string
  from?: string
  to?: string
  sort?: ApprovalSort
  page?: number
  pageSize?: number
}

export interface ApprovalListResult {
  items: ApprovalItem[]
  page: number
  pageSize: number
  /** More rows exist beyond this page. Exact totals come from ApprovalSummary. */
  hasMore: boolean
  /** Modules that could not be read this time (the rest still loaded). */
  warnings: string[]
}

export interface ApprovalSummary {
  scope: ApprovalScope
  byStatus: Record<ApprovalStatus, number>
  /** Pending count per module within the scope — feeds the module filter. */
  pendingByModule: Partial<Record<ApprovalModule, number>>
  /** Pending items the viewer can act on (excludes their own requests). */
  awaitingMyReview: number
  /** The viewer's own requests still waiting for a decision. */
  myPending: number
  /** True when the viewer can review at least one kind of request. */
  canReview: boolean
  warnings: string[]
}

export type ApprovalAction = 'approve' | 'reject' | 'return' | 'cancel'

export interface ApprovalDecisionResult {
  key: string
  ok: boolean
  error?: string
}

export interface ApprovalBulkResult {
  results: ApprovalDecisionResult[]
  succeeded: number
  failed: number
}

/** Does this role pass the gate (listed role OR any listed permission)? */
export function passesApprovalGate(
  role: UserRole,
  gate: ApprovalGate | undefined,
  superUser = false,
  financePermissionsV2 = false,
): boolean {
  if (!gate) return false
  if (financePermissionsV2 && gate.financeGate) return canPassFinanceGate(gate.financeGate, { role, superUser }, true)
  if (superUser) return true // alpha_admin passes every gate
  if (gate.roles?.includes(role)) return true
  if (gate.anyPermission && gate.anyPermission.length > 0) return hasAnyPermission(role, gate.anyPermission)
  return false
}

/** May this role take ANY decision (approve, reject or return) on this kind of request? */
export function canReviewApprovalSource(
  role: UserRole,
  meta: ApprovalSourceMeta,
  superUser = false,
  financePermissionsV2 = false,
): boolean {
  return [meta.approve, meta.reject, meta.return].some((gate) =>
    passesApprovalGate(role, gate, superUser, financePermissionsV2),
  )
}

export const APPROVAL_BULK_LIMIT = 50
export const APPROVAL_NOTES_MAX = 500
