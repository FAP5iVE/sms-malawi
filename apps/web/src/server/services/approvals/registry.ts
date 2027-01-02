/**
 * [CHANGE TYPE]: NEW FILE
 * [FILE]: apps/web/src/server/services/approvals/registry.ts
 * [PURPOSE]: The one list of approval adapters. To bring a new module into
 *   the Approvals Hub: (1) add its key + metadata to APPROVAL_SOURCE_META in
 *   @shared/constants/approvals, (2) write an adapter that implements
 *   ApprovalAdapter, (3) register it here. The record type makes step 3 a
 *   compile error to forget.
 */

import 'server-only'
import type { ApprovalSource } from '@shared/constants/approvals'
import type { ApprovalAdapter } from './types'
import { pendingActionAdapter } from './pendingActionAdapter'
import { leaveAdapter, loanAdapter } from './hrAdapters'
import { expenseAdapter, payrollAdapter } from './financeAdapters'
import { financialAccountAdapter, openingBalanceAdapter } from './registryAdapters'
import { fineWaiverAdapter, bookRecommendationAdapter, digitalResourceAdapter } from './libraryAdapters'
import { assetRequestAdapter, requisitionAdapter, purchaseOrderAdapter } from './assetProcurementAdapters'
import { timetableSlotAdapter, examResultsAdapter } from './academicAdapters'
import { applicationAdapter, placementClaimAdapter } from './admissionsAdapters'
import { announcementAdapter } from './announcementAdapter'
import { paymentReversalAdapter, invoiceAdjustmentAdapter, refundAdapter, scholarshipAdapter, sponsorRefundAdapter } from './receivablesAdapters'
import { payrollRollbackAdapter } from './payrollRollbackAdapter' // [P5-03]
import { accountTransferAdapter, cashCountAdapter, reconciliationAdapter } from './cashControlAdapters' // [P7-01, P7-03, P7-04]
import { financeCorrectionAdapter } from './correctionAdapter' // [P9-07]
import { budgetAdapter, expensePaymentAdapter, supplierInvoiceAdapter } from './spendingAdapters'

export const ADAPTERS: Readonly<Record<ApprovalSource, ApprovalAdapter>> = {
  pending_action: pendingActionAdapter,
  leave: leaveAdapter,
  loan: loanAdapter,
  expense: expenseAdapter,
  payroll: payrollAdapter,
  financial_account: financialAccountAdapter,
  opening_balance: openingBalanceAdapter,
  fine_waiver: fineWaiverAdapter,
  book_recommendation: bookRecommendationAdapter,
  digital_resource: digitalResourceAdapter,
  asset_request: assetRequestAdapter,
  requisition: requisitionAdapter,
  purchase_order: purchaseOrderAdapter,
  timetable_slot: timetableSlotAdapter,
  exam_results: examResultsAdapter,
  application: applicationAdapter,
  placement_claim: placementClaimAdapter,
  announcement: announcementAdapter,
  // [P3] Receivables
  payment_reversal: paymentReversalAdapter,
  invoice_adjustment: invoiceAdjustmentAdapter,
  refund: refundAdapter,
  scholarship: scholarshipAdapter,
  sponsor_refund: sponsorRefundAdapter, // [P3-F3]
  payroll_rollback: payrollRollbackAdapter, // [P5-03]
  account_transfer: accountTransferAdapter, // [P7-01]
  reconciliation: reconciliationAdapter, // [P7-03]
  cash_count: cashCountAdapter, // [P7-04]
  finance_correction: financeCorrectionAdapter, // [P9-07]
  expense_payment: expensePaymentAdapter,
  budget: budgetAdapter,
  supplier_invoice: supplierInvoiceAdapter,
}
