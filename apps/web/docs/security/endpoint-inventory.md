<!-- GENERATED FILE — do not edit by hand. Run `pnpm --filter web docs:security` to regenerate. -->

# Server endpoint inventory

Every server entry point, extracted from source by `test/security/endpointInventory.ts` (the same extractor `routeContract.test.ts` uses to fail CI on an unprotected endpoint). **Auth** is enforced by `verifyAuth` (Firebase ID token, revocation checked). **Gate** is the role/permission middleware that runs *before* the handler. **Declared policy** is the explicit decision recorded in `test/security/accessPolicy.ts` for endpoints whose protection is not simply "auth + gate".

## Summary

| Measure | Count |
|---|---:|
| Express endpoints (mounted under `/api`) | 922 |
| — mutations (non-GET) | 452 |
| — with a role/permission gate | 832 (421 mutations) |
| — signed-in only, with a declared policy | 65 |
| — public (no identity) | 25 |
| — declared `cron-or-admin` | 1 |
| — declared `object-checked` | 32 |
| — declared `own-data` | 26 |
| — declared `public-site` | 23 |
| — declared `public-telemetry` | 1 |
| — declared `reference-data` | 7 |
| Next.js route handlers | 15 |
| Server Actions | 7 |
| Routers declared but never mounted | 0 |

## Next.js route handlers

| Path | Methods | Declared policy | Source |
|---|---|---|---|
| `/api/[[...slug]]` | GET, POST, PUT, PATCH, DELETE, OPTIONS | express-gateway | `src/app/api/[[...slug]]/route.ts` |
| `/api/cron/contract-alerts` | GET | cron | `src/app/api/cron/contract-alerts/route.ts` |
| `/api/cron/daily-tasks` | GET | cron | `src/app/api/cron/daily-tasks/route.ts` |
| `/api/cron/fee-reminders` | GET | cron | `src/app/api/cron/fee-reminders/route.ts` |
| `/api/cron/installment-check` | GET | cron | `src/app/api/cron/installment-check/route.ts` |
| `/api/cron/late-penalties` | GET | cron | `src/app/api/cron/late-penalties/route.ts` |
| `/api/cron/overdue-library` | GET | cron | `src/app/api/cron/overdue-library/route.ts` |
| `/api/cron/revenue-recognition` | GET | cron | `src/app/api/cron/revenue-recognition/route.ts` |
| `/api/cron/risk-detection` | GET | cron | `src/app/api/cron/risk-detection/route.ts` |
| `/api/cron/scheduled-announcements` | GET | cron | `src/app/api/cron/scheduled-announcements/route.ts` |
| `/api/cron/vercel-sync` | GET | cron | `src/app/api/cron/vercel-sync/route.ts` |
| `/api/files/[fileId]` | GET | bearer-file-proxy | `src/app/api/files/[fileId]/route.ts` |
| `/api/webhooks/resend` | POST | webhook-signature | `src/app/api/webhooks/resend/route.ts` |
| `/api/webhooks/sentry` | POST | webhook-signature | `src/app/api/webhooks/sentry/route.ts` |
| `/llms.txt` | GET | public-static | `src/app/llms.txt/route.ts` |

## Server Actions

Every exported action must authenticate (`requireCurrentUser`) before any side effect — enforced by `routeContract.test.ts`.

| Action | Source |
|---|---|
| `setMaintenanceMode` | `src/actions/settings.actions.ts` |
| `updateAcademicSettings` | `src/actions/settings.actions.ts` |
| `updateExamSettings` | `src/actions/settings.actions.ts` |
| `updateFinanceSettings` | `src/actions/settings.actions.ts` |
| `updateHRSettings` | `src/actions/settings.actions.ts` |
| `updateLibrarySettings` | `src/actions/settings.actions.ts` |
| `updateSchoolIdentity` | `src/actions/settings.actions.ts` |

Server Action files in scope: `src/actions/settings.actions.ts`.

## Self-service mutations reachable by students

A student token passes `verifyAuth`; any mutation that is reachable without a gate must be listed here with the reason it is safe (own data only). The contract test fails for any other.

| Endpoint | Why a student may call it |
|---|---|
| `DELETE /api/announcements/:id` | announcement.deleteOwn — handler returns 403 unless the caller authored it. |
| `PATCH /api/announcements/:id` | announcement.editOwn — handler returns 403 unless the caller authored it. |
| `PATCH /api/announcements/:id/draft` | Own drafts only (announcementService: "You can only edit your own drafts"). |
| `PATCH /api/announcements/:id/publish` | Submits own draft for approval; never publishes directly. |
| `POST /api/announcements` | Creates a PENDING_APPROVAL announcement (directPublish is false without announcement.publishDirect). |
| `POST /api/announcements/draft` | Matrix grants student announcement.createWithApproval (pending approval); never publishes directly. |
| `POST /api/announcements/image/upload-ticket` | Upload ticket for the announcement image prefix; no read access is granted. |
| `POST /api/assignments/:id/view` | Same handler mounted at the short path. |
| `POST /api/classes/:classId/assignments/:id/view` | Records the student's own first view; assignmentService checks enrolment in the class. |
| `POST /api/monitoring/feedback` | Report-a-problem form (monitoring.submitFeedback), open to every role by design. |
| `POST /api/placements/advisory` | Stateless advisory calculator (placement.view). |
| `POST /api/placements/advisory/explain` | Stateless AI explanation of the advisory result; rate-limited (ai-explain). |
| `POST /api/placements/me/claim` | placement.recordOwnChoice — writes only the caller's own claim. |

## Finance access rules

`requireFinancePermission(name)` applies one row of `FINANCE_GATES` (`packages/shared/types/permissions.ts`). With `finance.v2.permissions` **off** the route keeps its earlier check and the super user passes. With it **on** the permission list decides and the super user counts as its own role. `(own)` = that role, for its own record only.

| Rule | Roles with the flag off | Roles with the flag on | Permission (flag on) |
|---|---|---|---|
| `advance.reconcile` | finance | finance | `assets.manageAdvances` |
| `advance.reconcileItems` | finance | high_rank, finance | `assets.manageAdvances`, `finance.approveAdvanceWriteOff` |
| `advance.record` | finance | finance | `assets.manageAdvances` |
| `advance.writeOff` | finance | high_rank | `finance.approveAdvanceWriteOff` |
| `auditTrail.view` | admin, high_rank | admin, high_rank, finance | `finance.viewAuditTrail` |
| `balance.view` | admin, high_rank, finance, student | high_rank, finance, student (own) | `finance.viewInvoices` |
| `budget.approve` | admin, high_rank | high_rank | `finance.approveBudget` |
| `budget.manage` | admin, high_rank, finance | finance | `finance.manageBudget` |
| `budget.submit` | admin, high_rank, finance | finance | `finance.manageBudget` |
| `budget.view` | admin, high_rank, finance | high_rank, finance | `finance.viewBudget` |
| `budgetWindow.manage` | high_rank, finance | high_rank, finance | `finance.manageBudgetWindows` |
| `budgetWindow.view` | high_rank, finance, academic, hr | high_rank, finance, academic, hr | `finance.viewBudget`, `procurement.createRequisition` |
| `cashCount.approve` | admin, high_rank | high_rank | `finance.approveReconciliation` |
| `cashCount.record` | admin, finance | finance | `finance.reconcile` |
| `cashCount.view` | admin, high_rank, finance | high_rank, finance | `finance.reconcile`, `finance.approveReconciliation` |
| `cashbook.view` | admin, high_rank, finance | high_rank, finance | `finance.viewLedger` |
| `chart.manage` | admin, finance | finance | `finance.manageChartOfAccounts` |
| `chart.view` | admin, high_rank, finance | high_rank, finance | `finance.viewLedger` |
| `controlCentre.view` | admin, high_rank, finance | admin, high_rank, finance | `finance.viewControlCentre` |
| `correction.approve` | high_rank | high_rank | `finance.approveManualJournal` |
| `correction.reverse` | high_rank, finance | high_rank, finance | `finance.reversePayment` |
| `correction.view` | admin, high_rank, finance | admin, high_rank, finance | `finance.viewControlCentre` |
| `credit.apply` | admin, finance | finance | `finance.applyCredit` |
| `credit.view` | admin, high_rank, finance, student | high_rank, finance, student (own) | `finance.viewPayments` |
| `exception.resolve` | high_rank, finance | high_rank, finance | `finance.resolveExceptions` |
| `expense.approve` | admin, high_rank | high_rank | `finance.approveExpense` |
| `expense.create` | admin, finance | finance | `finance.createExpense` |
| `expense.markPaid` | admin, finance | finance | `finance.recordExpensePayment` |
| `expense.reject` | high_rank | high_rank | `finance.rejectExpense` |
| `expense.view` | admin, high_rank, finance | high_rank, finance | `finance.viewExpenses` |
| `expensePayment.approve` | admin, high_rank | high_rank | `finance.approveExpensePayment` |
| `expensePayment.record` | admin, finance | finance | `finance.recordExpensePayment` |
| `expensePayment.view` | admin, high_rank, finance | high_rank, finance | `finance.viewExpenses` |
| `expenseReceipt.view` | admin, finance | high_rank, finance | `finance.viewExpenses` |
| `feeCommitment.manage` | admin, finance | finance | `finance.manageFeeStructures` |
| `feeCommitment.view` | admin, high_rank, finance | high_rank, finance | `finance.viewFeeStructures` |
| `feeStructure.manage` | admin, finance | finance | `finance.manageFeeStructures` |
| `feeStructure.view` | admin, high_rank, finance, student | high_rank, finance, student (own) | `finance.viewFeeStructures` |
| `financeConfig.manage` | admin, finance | finance | `settings.manageFinanceConfig` |
| `financeReport.view` | admin, high_rank, finance | high_rank, finance | `finance.viewReports` |
| `financialAccount.approve` | admin, high_rank | high_rank | `finance.approveFinancialAccounts` |
| `financialAccount.manage` | admin, finance | finance | `finance.manageFinancialAccounts` |
| `financialAccount.select` | admin, high_rank, finance | high_rank, finance | `finance.recordPayment`, `finance.recordExpensePayment`, `finance.viewFinancialAccounts` |
| `financialAccount.view` | admin, high_rank, finance | high_rank, finance | `finance.viewFinancialAccounts` |
| `financialAccount.viewDetails` | admin, high_rank, finance | high_rank, finance | `finance.viewFinancialAccountDetails` |
| `fineDeduction.approve` | high_rank, hr | high_rank, hr | `hr.approveLoan` |
| `fineDeduction.record` | finance | finance | `finance.receiveLibraryFine` |
| `fineDeduction.revoke` | high_rank, finance, hr | high_rank, finance, hr | `finance.receiveLibraryFine`, `hr.approveLoan` |
| `fineDeduction.view` | high_rank, finance, hr | high_rank, finance, hr | `finance.receiveLibraryFine`, `hr.approveLoan` |
| `fineWaiver.decide` | high_rank | high_rank | `finance.approveFineWaiver` |
| `fineWaiver.list` | high_rank, library | high_rank, finance, library | `finance.viewLibraryFines` |
| `fineWaiver.requestForOthers` | library | library | `library.requestFineWaiver` |
| `fixedAsset.approve` | high_rank | high_rank | `finance.approveFixedAssets` |
| `fixedAsset.manage` | finance | finance | `finance.manageFixedAssets` |
| `fixedAsset.view` | admin, high_rank, finance | admin, high_rank, finance | `finance.viewFixedAssets` |
| `forecast.view` | admin, high_rank, finance | high_rank, finance | `finance.viewForecast` |
| `goLive.sign` | high_rank, finance | admin, high_rank, finance | `finance.viewControlCentre` |
| `goLive.view` | admin, high_rank, finance | admin, high_rank, finance | `finance.viewControlCentre` |
| `installment.manage` | admin, finance | finance | `finance.manageInstallmentPlans` |
| `installment.view` | admin, finance, student | high_rank, finance, student (own) | `finance.viewInstallmentPlans` |
| `invoice.bulkGenerate` | admin, finance | finance | `finance.bulkGenerateInvoices` |
| `invoice.edit` | admin, finance | finance | `finance.editInvoice` |
| `invoice.generate` | admin, finance | finance | `finance.generateInvoice` |
| `invoice.list` | admin, high_rank, finance | high_rank, finance | `finance.viewInvoices` |
| `invoice.view` | admin, high_rank, finance, student | high_rank, finance, student (own) | `finance.viewInvoices` |
| `invoiceAdjustment.approve` | admin, high_rank | high_rank | `finance.approveReversal` |
| `invoiceAdjustment.request` | admin, high_rank, finance | high_rank, finance | `finance.voidInvoice` |
| `invoiceNote.add` | admin, finance | finance | `finance.addInvoiceNote` |
| `invoiceNote.view` | admin, high_rank, finance | high_rank, finance | `finance.viewInvoices` |
| `journal.request` | finance | finance | `finance.postManualJournal` |
| `ledger.view` | admin, high_rank, finance | high_rank, finance | `finance.viewLedger` |
| `libraryFine.assess` | admin, library | library | `library.applyFine` |
| `libraryFine.clearClosed` | library | library | `library.applyFine` |
| `libraryFine.decideReversal` | high_rank | high_rank | `finance.approveReversal` |
| `libraryFine.fineReports` | admin, high_rank, finance | high_rank, finance | `finance.viewReports` |
| `libraryFine.list` | high_rank, finance, library | high_rank, finance, library | `finance.viewLibraryFines` |
| `libraryFine.receive` | finance | finance | `finance.receiveLibraryFine` |
| `libraryFine.receivePayment` | finance | finance | `finance.receiveLibraryFine` |
| `libraryFine.report` | admin, high_rank, library | high_rank, finance, library | `finance.viewLibraryFines` |
| `libraryFine.requestCancel` | library | library | `library.applyFine` |
| `libraryFine.reversePayment` | finance | high_rank, finance | `finance.reversePayment` |
| `libraryFine.staffClearance` | admin, high_rank, finance, library, hr | admin, high_rank, finance, library, hr | `finance.viewLibraryFines`, `hr.viewAnyProfile` |
| `libraryFine.waiveClosed` | library | library | `library.requestFineWaiver` |
| `loan.decide` | high_rank, hr | high_rank, hr | `hr.approveLoan` |
| `loan.disburse` | admin, finance | finance | `finance.disburseLoan` |
| `loan.list` | admin, high_rank, finance, hr | high_rank, finance, hr | `hr.approveLoan`, `finance.disburseLoan`, `finance.recordLoanRepayment` |
| `loan.recordRepayment` | admin, finance, hr | finance | `finance.recordLoanRepayment` |
| `loan.writeOff` | high_rank | high_rank | `finance.writeOffLoan` |
| `mapping.decide` | admin, high_rank | high_rank | `finance.approveAccountMappings` |
| `mapping.propose` | admin, finance | finance | `finance.manageAccountMappings` |
| `mapping.view` | admin, high_rank, finance | high_rank, finance | `finance.viewLedger` |
| `openingBalance.approve` | admin, high_rank | high_rank | `finance.approveOpeningBalance` |
| `openingBalance.prepare` | admin, finance | finance | `finance.prepareOpeningBalance` |
| `openingBalance.view` | admin, high_rank, finance | high_rank, finance | `finance.viewFinancialAccounts` |
| `payment.record` | admin, finance | finance | `finance.recordPayment` |
| `paymentReversal.approve` | admin, high_rank | high_rank | `finance.approveReversal` |
| `paymentReversal.request` | admin, high_rank, finance | high_rank, finance | `finance.reversePayment` |
| `paymentVerification.dispute` | admin, finance | finance | `finance.reconcile` |
| `paymentVerification.view` | admin, high_rank, finance | high_rank, finance | `finance.reconcile`, `finance.approveReconciliation` |
| `payroll.approve` | high_rank | high_rank | `finance.approvePayroll` |
| `payroll.confirmDisbursement` | high_rank, finance | high_rank, finance | `finance.confirmDisbursement` |
| `payroll.disburse` | finance | finance | `finance.disbursePayroll` |
| `payroll.lock` | finance | finance | `finance.lockPayroll` |
| `payroll.rollback` | finance | finance | `finance.rollbackPayroll` |
| `payroll.rollbackDecide` | finance | high_rank, finance | `finance.rollbackPayroll`, `finance.approveRollback` |
| `payroll.run` | finance | finance | `finance.runPayroll` |
| `payroll.view` | high_rank, finance, hr | high_rank, finance, hr | `finance.viewPayrollRuns` |
| `payroll.void` | finance | finance | `finance.runPayroll` |
| `period.close` | high_rank | high_rank | `finance.closePeriod` |
| `period.generate` | admin, high_rank, finance | high_rank, finance | `finance.manageChartOfAccounts`, `finance.closePeriod` |
| `period.reopen` | high_rank | high_rank | `finance.reopenPeriod` |
| `period.softClose` | high_rank | high_rank | `finance.closePeriod` |
| `period.view` | admin, high_rank, finance | high_rank, finance | `finance.viewLedger` |
| `receipt.view` | admin, high_rank, finance, student | high_rank, finance, student (own) | `finance.viewPayments` |
| `reconciliation.approve` | admin, high_rank | high_rank | `finance.approveReconciliation` |
| `reconciliation.prepare` | admin, finance | finance | `finance.reconcile` |
| `reconciliation.view` | admin, high_rank, finance | high_rank, finance | `finance.reconcile`, `finance.approveReconciliation` |
| `refund.approve` | admin, high_rank | high_rank | `finance.approveRefund` |
| `refund.pay` | admin, finance | finance | `finance.payRefund` |
| `refund.request` | admin, finance | finance | `finance.manageRefunds` |
| `refund.view` | admin, high_rank, finance | high_rank, finance | `finance.manageRefunds`, `finance.approveRefund`, `finance.payRefund` |
| `repair.apply` | finance | finance | `finance.runHistoricalRepair` |
| `repair.approve` | high_rank | high_rank | `finance.approveHistoricalRepair` |
| `repair.prepare` | finance | finance | `finance.runHistoricalRepair` |
| `repair.reverse` | high_rank | high_rank | `finance.approveHistoricalRepair` |
| `repair.review` | finance | finance | `finance.runHistoricalRepair` |
| `repair.scan` | finance | finance | `finance.runHistoricalRepair` |
| `repair.view` | high_rank, finance | high_rank, finance | `finance.runHistoricalRepair`, `finance.approveHistoricalRepair` |
| `salaryStructure.manage` | high_rank, finance, hr | high_rank, finance, hr | `hr.manageSalaryStructure`, `finance.manageSalaryStructure` |
| `scholarship.approve` | admin, high_rank | high_rank | `finance.approveScholarship` |
| `scholarship.manage` | admin, finance | finance | `finance.manageScholarships` |
| `scholarship.submit` | admin, finance | finance | `finance.manageScholarships` |
| `scholarship.view` | admin, high_rank, finance | high_rank, finance | `finance.viewScholarships` |
| `sponsor.manage` | admin, finance | finance | `finance.manageSponsors` |
| `sponsor.payment` | admin, finance | finance | `finance.recordPayment`, `finance.manageSponsors` |
| `sponsor.view` | admin, high_rank, finance | high_rank, finance | `finance.viewScholarships`, `finance.manageSponsors` |
| `sponsorRefund.approve` | admin, high_rank | high_rank | `finance.approveRefund` |
| `sponsorRefund.pay` | admin, finance | finance | `finance.payRefund` |
| `sponsorRefund.request` | admin, finance | finance | `finance.manageRefunds` |
| `sponsorRefund.view` | admin, high_rank, finance | high_rank, finance | `finance.manageRefunds`, `finance.approveRefund`, `finance.payRefund` |
| `statement.import` | admin, finance | finance | `finance.importStatements` |
| `statement.match` | admin, finance | finance | `finance.reconcile` |
| `statement.view` | admin, high_rank, finance | high_rank, finance | `finance.importStatements`, `finance.reconcile`, `finance.approveReconciliation` |
| `statutory.pay` | finance | finance | `finance.manageStatutory` |
| `statutory.view` | high_rank, finance, hr | high_rank, finance, hr | `finance.viewPayrollRuns` |
| `stockValue.approve` | high_rank | high_rank | `finance.approveInventoryValuation` |
| `stockValue.manage` | finance | finance | `finance.manageInventoryValuation` |
| `stockValue.view` | admin, high_rank, finance | admin, high_rank, finance | `finance.viewInventoryValuation` |
| `summary.view` | admin, high_rank, finance | admin, high_rank, finance | `finance.viewSummary` |
| `supplierInvoice.view` | admin, high_rank, finance | finance | `finance.manageSupplierInvoices` |
| `transfer.approve` | admin, high_rank | high_rank | `finance.approveTransfers` |
| `transfer.manage` | admin, finance | finance | `finance.manageTransfers` |
| `transfer.view` | admin, high_rank, finance | high_rank, finance | `finance.manageTransfers`, `finance.approveTransfers` |

## Express endpoints

Columns: **Client IDs** = path params plus `body` / `query` when the handler reads them (each is untrusted input); **M** = mutation.


### algoliaAdmin

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
| ● | POST | `/api/algolia-admin/configure-indices` | `requireRole([admin])` |  | — |
| ● | POST | `/api/algolia-admin/seed-announcements` | `requireRole([admin])` |  | — |
| ● | POST | `/api/algolia-admin/seed-applications` | `requireRole([admin])` |  | — |
| ● | POST | `/api/algolia-admin/seed-assets` | `requireRole([admin])` |  | — |
| ● | POST | `/api/algolia-admin/seed-books` | `requireRole([admin])` |  | — |
| ● | POST | `/api/algolia-admin/seed-invoices` | `requireRole([admin])` |  | — |
| ● | POST | `/api/algolia-admin/seed-placements` | `requireRole([admin])` |  | — |
| ● | POST | `/api/algolia-admin/seed-staff` | `requireRole([admin])` |  | — |
| ● | POST | `/api/algolia-admin/seed-students` | `requireRole([admin])` |  | — |
| ● | POST | `/api/algolia-admin/seed-user-accounts` | `requireRole([admin])` |  | — |
|  | GET | `/api/algolia-admin/status` | `requireRole([admin])` |  | — |

### analytics

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/analytics/academic/assignment-completion` | `requirePermission(report.viewAssignmentCompletion)` |  | — |
|  | GET | `/api/analytics/academic/marks-distribution` | `requirePermission(report.viewClassPerformance)` |  | query |
|  | GET | `/api/analytics/academic/subject-performance` | `requirePermission(report.viewClassPerformance)` |  | — |
|  | GET | `/api/analytics/admin/action-breakdown` | `requirePermission(report.viewAuditLogs)` |  | query |
|  | GET | `/api/analytics/admin/activity-heatmap` | `requirePermission(report.viewAuditLogs)` |  | — |
|  | GET | `/api/analytics/admin/audit-volume` | `requirePermission(report.viewAuditLogs)` |  | query |
|  | GET | `/api/analytics/admin/entity-activity` | `requirePermission(report.viewAuditLogs)` |  | query |
|  | GET | `/api/analytics/admin/login-trend` | `requirePermission(report.viewLoginAttempts)` |  | query |
|  | GET | `/api/analytics/capabilities` | signed-in user | reference-data | — |
|  | GET | `/api/analytics/finance/budget-vs-actual` | `requirePermission(report.viewExpenseBreakdown)` |  | — |
|  | GET | `/api/analytics/finance/cash-flow` | `requirePermission(report.viewFinanceSummary)` |  | — |
|  | GET | `/api/analytics/finance/collection-by-day` | `requirePermission(report.viewFeeCollection)` |  | query |
|  | GET | `/api/analytics/finance/collection-by-month` | `requirePermission(report.viewFeeCollection)` |  | query |
|  | GET | `/api/analytics/finance/expense-breakdown` | `requirePermission(report.viewExpenseBreakdown)` |  | — |
|  | GET | `/api/analytics/finance/outstanding-by-class` | `requirePermission(report.viewOutstandingBalances)` |  | — |
|  | GET | `/api/analytics/finance/payroll-breakdown` | `requirePermission(report.viewPayrollSummary)` |  | query |
|  | GET | `/api/analytics/finance/payroll-trend` | `requirePermission(report.viewPayrollSummary)` |  | query |
|  | GET | `/api/analytics/finance/scholarship-summary` | `requirePermission(report.viewScholarshipSummary)` |  | — |
|  | GET | `/api/analytics/hr/leave-by-type` | `requirePermission(report.viewHRReports)` |  | query |
|  | GET | `/api/analytics/hr/leave-trend` | `requirePermission(report.viewHRReports)` |  | query |
|  | GET | `/api/analytics/hr/staff-by-department` | `requirePermission(report.viewHRReports)` |  | — |
|  | GET | `/api/analytics/library/borrowing-trend` | `requirePermission(report.viewLibraryUsage)` |  | query |
|  | GET | `/api/analytics/library/digital-stats` | `requirePermission(report.viewLibraryUsage)` |  | — |
|  | GET | `/api/analytics/library/inventory-health` | `requirePermission(report.viewInventoryStatus)` |  | — |
|  | GET | `/api/analytics/library/top-borrowed` | `requirePermission(report.viewLibraryUsage)` |  | query |
|  | GET | `/api/analytics/lower-rank/application-trend` | `requirePermission(report.viewAdmissionTrends)` |  | query |
|  | GET | `/api/analytics/lower-rank/applications-funnel` | `requirePermission(report.viewAdmissionTrends)` |  | — |
|  | GET | `/api/analytics/lower-rank/enrollment-by-form` | `requirePermission(report.viewStudentRegistration)` |  | — |
|  | GET | `/api/analytics/maneb/candidates` | `requirePermission(report.viewSchoolPerformance)` |  | query |
|  | GET | `/api/analytics/maneb/school-stats` | `requirePermission(report.viewSchoolPerformance)` |  | — |
|  | GET | `/api/analytics/placements` | `requirePermission(placement.viewAnalytics)` |  | — |
|  | GET | `/api/analytics/school/attendance-summary` | `requirePermission(report.viewAttendanceSummary)` |  | — |
|  | GET | `/api/analytics/school/class-comparison` | `requirePermission(report.viewClassPerformance)` |  | — |
|  | GET | `/api/analytics/school/enrollment-trend` | `requirePermission(report.viewStudentRegistration)` |  | query |
|  | GET | `/api/analytics/school/financial-summary` | `requirePermission(report.viewFinanceSummary)` |  | — |
|  | GET | `/api/analytics/school/performance-trend` | `requirePermission(report.viewSchoolPerformance)` |  | query |
|  | GET | `/api/analytics/school/subject-comparison` | `requirePermission(report.viewClassPerformance)` |  | — |
|  | GET | `/api/analytics/school/teacher-effectiveness` | `requirePermission(report.viewTeacherEffectiveness)` |  | — |
|  | GET | `/api/analytics/student/attendance` | `requireAnyPermission(OWN_ATTENDANCE)` |  | — |
|  | GET | `/api/analytics/student/fee-statement` | `requireAnyPermission(OWN_FEE_STATEMENT)` |  | — |
|  | GET | `/api/analytics/student/performance-trend` | `requireAnyPermission(OWN_PERFORMANCE)` |  | — |
|  | GET | `/api/analytics/student/subject-breakdown` | `requireAnyPermission(OWN_PERFORMANCE)` |  | — |

### announcements

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/announcements` | `requirePermission(announcement.view)` |  | query |
| ● | POST | `/api/announcements` | `requireAnyPermission([announcement.create, announcement.createWithApproval])` |  | body |
| ● | DELETE | `/api/announcements/:id` | `requireAnyPermission([announcement.deleteAny, announcement.deleteOwn])` |  | :id |
| ● | PATCH | `/api/announcements/:id` | `requirePermission(announcement.editOwn)` |  | :id, body |
| ● | PATCH | `/api/announcements/:id/approve` | `requirePermission(announcement.approvePublish)` |  | :id |
| ● | PATCH | `/api/announcements/:id/draft` | `requireAnyPermission([announcement.create, announcement.createWithApproval])` |  | :id, body |
| ● | PATCH | `/api/announcements/:id/publish` | `requireAnyPermission([announcement.create, announcement.createWithApproval])` |  | :id, body |
| ● | PATCH | `/api/announcements/:id/reject` | `requirePermission(announcement.reject)` |  | :id, body |
| ● | POST | `/api/announcements/draft` | `requireAnyPermission([announcement.create, announcement.createWithApproval])` |  | body |
|  | GET | `/api/announcements/drafts` | `requireAnyPermission([announcement.create, announcement.createWithApproval])` |  | — |
| ● | POST | `/api/announcements/image/upload-ticket` | `requireAnyPermission([announcement.create, announcement.createWithApproval])` |  | body |
|  | GET | `/api/announcements/pending` | `requirePermission(announcement.approvePublish)` |  | — |

### applications

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/applications` | `requirePermission(application.view)` |  | query |
| ● | POST | `/api/applications` | `requireRole([admin, high_rank, lower_rank])` |  | body |
|  | GET | `/api/applications/:id` | `requirePermission(application.view)` |  | :id |
| ● | POST | `/api/applications/:id/convert` | `requirePermission(application.convertToStudent)` |  | :id, body |
|  | GET | `/api/applications/:id/duplicate-check` | `requirePermission(application.convertToStudent)` |  | :id |
| ● | PATCH | `/api/applications/:id/status` | `requireAnyPermission([application.approve, application.deny])` |  | :id, body |
| ● | POST | `/api/applications/public` | **none (public)** | public-site | body |

### approvals

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/approvals` | signed-in user | object-checked | query |
|  | GET | `/api/approvals/:source/:id` | signed-in user | object-checked | :source, :id |
| ● | POST | `/api/approvals/:source/:id/decision` | signed-in user | object-checked | :source, :id, body |
|  | GET | `/api/approvals/badge` | signed-in user | object-checked | — |
| ● | POST | `/api/approvals/bulk` | signed-in user | object-checked | body |
|  | GET | `/api/approvals/summary` | signed-in user | object-checked | query |

### assets

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/assets` | `requirePermission(assets.viewRegister)` |  | query |
| ● | POST | `/api/assets` | `requirePermission(assets.manageRegister)` |  | body |
|  | GET | `/api/assets/:id` | `requirePermission(assets.viewRegister)` |  | :id |
| ● | PATCH | `/api/assets/:id` | `requirePermission(assets.manageRegister)` |  | :id, body |
| ● | POST | `/api/assets/:id/allocate` | `requirePermission(assets.allocateItem)` |  | :id, body |
|  | GET | `/api/assets/:id/assignments` | `requirePermission(assets.viewRegister)` |  | :id |
| ● | PATCH | `/api/assets/:id/condition` | `requirePermission(assets.markCondition)` |  | :id, body |
| ● | POST | `/api/assets/:id/dispose` | `requirePermission(assets.dispose)` |  | :id, body |
|  | GET | `/api/assets/advances` | `requirePermission(assets.viewAdvances)` |  | query |
| ● | PATCH | `/api/assets/advances/:id/reconcile` | `requireFinancePermission(advance.reconcile)` |  | :id, body |
|  | GET | `/api/assets/advances/:id/reconciliations` | `requirePermission(assets.viewAdvances)` |  | :id |
| ● | POST | `/api/assets/advances/:id/reconciliations` | `requireFinancePermission(advance.reconcileItems)` |  | :id, body |
| ● | PATCH | `/api/assets/advances/:id/write-off` | `requireFinancePermission(advance.writeOff)` |  | :id, body |
| ● | POST | `/api/assets/assignments/:assignmentId/return` | `requirePermission(assets.allocateItem)` |  | :assignmentId, body |
|  | GET | `/api/assets/my-assigned` | `requirePermission(assets.viewOwnAssigned)` |  | — |
|  | GET | `/api/assets/requests` | `requirePermission(assets.approveRequest)` |  | query |
| ● | POST | `/api/assets/requests` | `requirePermission(assets.requestItem)` |  | body |
|  | GET | `/api/assets/requests/:id/advances` | `requirePermission(assets.viewAdvances)` |  | :id |
| ● | POST | `/api/assets/requests/:id/advances` | `requireFinancePermission(advance.record)` |  | :id, body |
| ● | PATCH | `/api/assets/requests/:id/approve` | `requirePermission(assets.approveRequest)` |  | :id, body |
| ● | PATCH | `/api/assets/requests/:id/reject` | `requirePermission(assets.approveRequest)` |  | :id, body |
|  | GET | `/api/assets/requests/by-department` | `requirePermission(assets.approveRequest)` |  | — |
|  | GET | `/api/assets/requests/mine` | `requirePermission(assets.requestItem)` |  | — |
|  | GET | `/api/assets/rooms` | `requirePermission(assets.viewRegister)` |  | — |
|  | GET | `/api/assets/stats` | `requirePermission(assets.viewInventoryReports)` |  | — |

### assignments

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/assignments` | signed-in user | object-checked | — |
| ● | POST | `/api/assignments` | `requireRole([academic])` |  | body |
| ● | DELETE | `/api/assignments/:id` | `requireRole([academic])` |  | :id |
|  | GET | `/api/assignments/:id` | signed-in user | object-checked | :id |
| ● | PATCH | `/api/assignments/:id` | `requireRole([academic])` |  | :id, body |
|  | GET | `/api/assignments/:id/roster` | signed-in user | object-checked | :id |
| ● | PUT | `/api/assignments/:id/submissions/:studentId` | `requireRole([academic])` |  | :id, :studentId, body |
|  | GET | `/api/assignments/:id/submissions/:studentId/file` | signed-in user | object-checked | :id, :studentId |
| ● | POST | `/api/assignments/:id/submit` | signed-in user | object-checked | :id, body |
| ● | POST | `/api/assignments/:id/submit/upload-ticket` | signed-in user | object-checked | :id, body |
| ● | POST | `/api/assignments/:id/view` | `requireRole([student])` |  | :id |
| ● | POST | `/api/assignments/attachments/${kind}/upload-ticket` | `requireRole([academic])` |  | body |
|  | GET | `/api/classes/:classId/assignments` | signed-in user | object-checked | :classId |
| ● | POST | `/api/classes/:classId/assignments` | `requireRole([academic])` |  | :classId, body |
| ● | DELETE | `/api/classes/:classId/assignments/:id` | `requireRole([academic])` |  | :classId, :id |
|  | GET | `/api/classes/:classId/assignments/:id` | signed-in user | object-checked | :classId, :id |
| ● | PATCH | `/api/classes/:classId/assignments/:id` | `requireRole([academic])` |  | :classId, :id, body |
|  | GET | `/api/classes/:classId/assignments/:id/roster` | signed-in user | object-checked | :classId, :id |
| ● | PUT | `/api/classes/:classId/assignments/:id/submissions/:studentId` | `requireRole([academic])` |  | :classId, :id, :studentId, body |
|  | GET | `/api/classes/:classId/assignments/:id/submissions/:studentId/file` | signed-in user | object-checked | :classId, :id, :studentId |
| ● | POST | `/api/classes/:classId/assignments/:id/submit` | signed-in user | object-checked | :classId, :id, body |
| ● | POST | `/api/classes/:classId/assignments/:id/submit/upload-ticket` | signed-in user | object-checked | :classId, :id, body |
| ● | POST | `/api/classes/:classId/assignments/:id/view` | `requireRole([student])` |  | :classId, :id |
| ● | POST | `/api/classes/:classId/assignments/attachments/${kind}/upload-ticket` | `requireRole([academic])` |  | :classId, body |

### attendance

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/attendance/class/:classId` | `requirePermission(class.viewAttendance)` |  | :classId, query |
| ● | POST | `/api/attendance/class/:classId` | `requirePermission(class.markAttendance)` |  | :classId, body |
|  | GET | `/api/attendance/student/:studentId` | signed-in user | object-checked | :studentId |

### audit

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/audit` | `requirePermission(userMgmt.viewAuditLogs)` |  | query |
|  | GET | `/api/audit/:id` | `requirePermission(userMgmt.viewAuditLogs)` |  | :id |
|  | GET | `/api/audit/actor/:uid` | `requirePermission(userMgmt.viewAuditLogs)` |  | :uid, query |
|  | GET | `/api/audit/entity/:type/:id` | `requireAnyPermission([userMgmt.viewAuditLogs, report.viewAuditLogs, exam.viewExamAuditLog])` |  | :type, :id, query |
|  | GET | `/api/audit/login-attempts` | `requirePermission(userMgmt.viewLoginAttempts)` |  | query |
|  | GET | `/api/audit/security-events` | `requireAnyPermission([userMgmt.viewAuditLogs, report.viewAuditLogs])` |  | query |
|  | GET | `/api/audit/stats` | `requireAnyPermission([userMgmt.viewAuditLogs, report.viewAuditLogs])` |  | query |

### auth

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
| ● | POST | `/api/auth/heartbeat` | signed-in user | own-data | — |
| ● | POST | `/api/auth/log-login-failed` | **none (public)** | public-telemetry | body |
| ● | POST | `/api/auth/log-login-success` | signed-in user | own-data | — |
| ● | POST | `/api/auth/log-logout` | signed-in user | own-data | — |

### calendar

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/calendar/events` | signed-in user | reference-data | query |
| ● | POST | `/api/calendar/events` | `requirePermission(calendar.createEvent)` |  | body |
| ● | DELETE | `/api/calendar/events/:id` | `requirePermission(calendar.deleteEvent)` |  | :id |
| ● | PATCH | `/api/calendar/events/:id` | `requirePermission(calendar.editEvent)` |  | :id, body |

### cases

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/cases` | `requireRole([...STAFF_ROLES])` |  | query |
|  | GET | `/api/cases/:id` | `requireRole([...STAFF_ROLES])` |  | :id |
| ● | PATCH | `/api/cases/:id` | `requireRole([...STAFF_ROLES])` + `requirePermission(student.manageCases)` |  | :id, body |
| ● | POST | `/api/cases/:id/notes` | `requireRole([...STAFF_ROLES])` + `requirePermission(student.manageCases)` |  | :id, body |
|  | GET | `/api/cases/owners` | `requireRole([...STAFF_ROLES])` + `requirePermission(student.manageCases)` |  | — |

### classes

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/classes` | `requirePermission(class.view)` |  | query |
| ● | POST | `/api/classes` | `requirePermission(class.create)` |  | body |
| ● | DELETE | `/api/classes/:id` | `requirePermission(class.softDelete)` |  | :id |
|  | GET | `/api/classes/:id` | `requirePermission(class.view)` |  | :id, query |
| ● | PATCH | `/api/classes/:id` | `requirePermission(class.edit)` |  | :id, body |
|  | GET | `/api/classes/:id/subject-assignments` | `requirePermission(class.view)` |  | :id, query |
|  | GET | `/api/classes/:id/subjects` | `requirePermission(class.view)` |  | :id |
| ● | PUT | `/api/classes/:id/subjects` | `requirePermission(class.manageSubjectPresets)` |  | :id, body |
|  | GET | `/api/classes/:id/timetable` | `requirePermission(timetable.view)` |  | :id, query |
| ● | POST | `/api/classes/:id/timetable` | `requireRole([admin, high_rank, exam_officer])` |  | :id, body |
| ● | PATCH | `/api/classes/:id/timetable/:slotId/approve` | `requirePermission(timetable.approve)` |  | :id, :slotId |
|  | GET | `/api/classes/my-timetable/today` | signed-in user | own-data | — |
| ● | POST | `/api/classes/subject-assignments` | `requirePermission(class.assignSubject)` |  | body |
| ● | DELETE | `/api/classes/subject-assignments/:assignmentId` | `requirePermission(class.assignSubject)` |  | :assignmentId |
| ● | PATCH | `/api/classes/subject-assignments/:assignmentId` | `requirePermission(class.assignSubject)` |  | :assignmentId, body |
| ● | POST | `/api/classes/subject-assignments/backfill` | `requirePermission(class.assignSubject)` |  | body |
|  | GET | `/api/classes/subject-assignments/mine` | signed-in user | own-data | query |

### exams

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/exams` | `requirePermission(exam.view)` |  | query |
| ● | POST | `/api/exams` | `requirePermission(exam.create)` |  | body |
| ● | DELETE | `/api/exams/:id` | `requirePermission(exam.delete)` |  | :id |
| ● | PATCH | `/api/exams/:id` | `requirePermission(exam.edit)` |  | :id, body |
| ● | POST | `/api/exams/:id/approve` | `requirePermission(exam.approveResults)` |  | :id |
| ● | POST | `/api/exams/:id/correct-marks` | `requirePermission(exam.correctMarksInReview)` |  | :id, body |
| ● | POST | `/api/exams/:id/finalize` | `requirePermission(exam.finalizeMarks)` |  | :id, body |
|  | GET | `/api/exams/:id/marks` | `requirePermission(exam.viewDraftMarks)` |  | :id |
| ● | POST | `/api/exams/:id/marks` | `requirePermission(exam.enterOwnClassMarks)` |  | :id, body |
| ● | POST | `/api/exams/:id/release` | `requirePermission(exam.authorizeRelease)` |  | :id |
| ● | POST | `/api/exams/:id/unlock` | `requirePermission(exam.unlockMarks)` |  | :id, body |
|  | GET | `/api/exams/analytics/class` | `requireRole([admin,high_rank,academic,exam_officer])` |  | query |
|  | GET | `/api/exams/analytics/top-bottom` | `requirePermission(exam.viewClassAnalytics)` |  | query |
| ● | POST | `/api/exams/compute` | `requirePermission(exam.computeResults)` |  | body |
|  | GET | `/api/exams/fee-blocked` | `requirePermission(exam.viewAllResults)` |  | query |
|  | GET | `/api/exams/maneb` | `requireRole([admin,high_rank,exam_officer])` |  | query |
| ● | POST | `/api/exams/maneb` | `requirePermission(exam.manageManebRecords)` |  | body |
| ● | POST | `/api/exams/maneb/bulk` | `requirePermission(exam.manageManebRecords)` |  | body |
| ● | POST | `/api/exams/maneb/recompute` | `requirePermission(exam.manageManebRecords)` |  | body |
|  | GET | `/api/exams/maneb/registrations` | `requireRole([...MANEB_BOARD_ROLES])` |  | query |
| ● | POST | `/api/exams/maneb/registrations` | `requirePermission(exam.manageManebRecords)` |  | body |
| ● | PATCH | `/api/exams/maneb/registrations/:id` | `requirePermission(exam.manageManebRecords)` |  | :id, body |
| ● | POST | `/api/exams/maneb/registrations/:id/withdraw` | `requirePermission(exam.manageManebRecords)` |  | :id, body |
| ● | POST | `/api/exams/maneb/registrations/bulk` | `requirePermission(exam.manageManebRecords)` |  | body |
| ● | POST | `/api/exams/maneb/registrations/lock` | `requirePermission(exam.manageManebRecords)` |  | body |
| ● | POST | `/api/exams/maneb/registrations/numbers` | `requirePermission(exam.manageManebRecords)` |  | body |
| ● | POST | `/api/exams/maneb/registrations/unlock` | `requireRole([admin, high_rank])` |  | body |
| ● | POST | `/api/exams/release-term` | `requirePermission(exam.authorizeRelease)` |  | body |
| ● | POST | `/api/exams/report-card` | `requireRole([admin, exam_officer])` |  | body |
|  | GET | `/api/exams/report-card/:studentId` | signed-in user | object-checked | :studentId, query |
|  | GET | `/api/exams/report-card/:studentId/data` | signed-in user | object-checked | :studentId, query |
| ● | POST | `/api/exams/report-card/mine` | signed-in user | own-data | body |
|  | GET | `/api/exams/report-cards/:classId/:term` | `requireRole([admin, exam_officer])` |  | :classId, :term, query |
|  | GET | `/api/exams/report-comments/:classId/:term` | `requireRole([admin, high_rank, exam_officer, academic, hr, finance, library, lower_rank])` |  | :classId, :term, query |
| ● | PUT | `/api/exams/report-comments/:studentId` | `requireRole([admin, high_rank, exam_officer, academic, hr, finance, library, lower_rank])` |  | :studentId, body |
|  | GET | `/api/exams/results/:studentId` | signed-in user | object-checked | :studentId, query |
|  | GET | `/api/exams/results/:studentId/class-standing` | signed-in user | object-checked | :studentId, query |
| ● | POST | `/api/exams/transcript` | `requireRole([admin, exam_officer])` |  | body |

### financeAccounts

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/finances/financial-accounts` | `requireFinancePermission(financialAccount.view)` |  | query |
| ● | POST | `/api/finances/financial-accounts` | `requireFinancePermission(financialAccount.manage)` |  | body |
|  | GET | `/api/finances/financial-accounts/:id` | `requireFinancePermission(financialAccount.view)` |  | :id |
| ● | PATCH | `/api/finances/financial-accounts/:id` | `requireFinancePermission(financialAccount.manage)` |  | :id, body |
| ● | POST | `/api/finances/financial-accounts/:id/activate` | `requireFinancePermission(financialAccount.approve)` |  | :id, body |
| ● | POST | `/api/finances/financial-accounts/:id/archive` | `requireFinancePermission(financialAccount.approve)` |  | :id, body |
| ● | POST | `/api/finances/financial-accounts/:id/deactivate` | `requireFinancePermission(financialAccount.manage)` |  | :id, body |
| ● | POST | `/api/finances/financial-accounts/:id/decision` | `requireFinancePermission(financialAccount.approve)` |  | :id, body |
|  | GET | `/api/finances/financial-accounts/:id/details` | `requireFinancePermission(financialAccount.viewDetails)` |  | :id |
| ● | POST | `/api/finances/financial-accounts/:id/pending-change/decision` | `requireFinancePermission(financialAccount.approve)` |  | :id, body |
|  | GET | `/api/finances/financial-accounts/:id/revisions` | `requireFinancePermission(financialAccount.view)` |  | :id |
| ● | POST | `/api/finances/financial-accounts/:id/submit` | `requireFinancePermission(financialAccount.manage)` |  | :id |
|  | GET | `/api/finances/financial-accounts/:id/transactions` | `requireFinancePermission(financialAccount.view)` |  | :id |
| ● | POST | `/api/finances/financial-accounts/check-duplicate` | `requireFinancePermission(financialAccount.manage)` |  | body |
|  | GET | `/api/finances/financial-accounts/providers` | `requireFinancePermission(financialAccount.view)` |  | query |
|  | GET | `/api/finances/financial-accounts/selectable` | `requireFinancePermission(financialAccount.select)` |  | query |

### financeAssets

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/finance-assets/depreciation/periods` | `requireFinancePermission(fixedAsset.view)` |  | — |
|  | GET | `/api/finance-assets/depreciation/preview` | `requireFinancePermission(fixedAsset.view)` |  | query |
|  | GET | `/api/finance-assets/depreciation/runs` | `requireFinancePermission(fixedAsset.view)` |  | — |
| ● | POST | `/api/finance-assets/depreciation/runs` | `requireFinancePermission(fixedAsset.manage)` |  | body |
|  | GET | `/api/finance-assets/depreciation/runs/:id` | `requireFinancePermission(fixedAsset.view)` |  | :id |
| ● | POST | `/api/finance-assets/depreciation/runs/:id/reverse` | `requireFinancePermission(fixedAsset.approve)` |  | :id, body |
| ● | POST | `/api/finance-assets/disposals` | `requireFinancePermission(fixedAsset.manage)` |  | body |
| ● | POST | `/api/finance-assets/disposals/:id/approve` | `requireFinancePermission(fixedAsset.approve)` |  | :id, body |
| ● | POST | `/api/finance-assets/disposals/:id/reject` | `requireFinancePermission(fixedAsset.approve)` |  | :id, body |
|  | GET | `/api/finance-assets/disposals/open` | `requireFinancePermission(fixedAsset.view)` |  | — |
|  | GET | `/api/finance-assets/policies` | `requireFinancePermission(fixedAsset.view)` |  | — |
| ● | POST | `/api/finance-assets/policies` | `requireFinancePermission(fixedAsset.manage)` |  | body |
| ● | POST | `/api/finance-assets/policies/:id/approve` | `requireFinancePermission(fixedAsset.approve)` |  | :id, body |
| ● | POST | `/api/finance-assets/policies/:id/reject` | `requireFinancePermission(fixedAsset.approve)` |  | :id, body |
|  | GET | `/api/finance-assets/records` | `requireFinancePermission(fixedAsset.view)` |  | query |
| ● | POST | `/api/finance-assets/records` | `requireFinancePermission(fixedAsset.manage)` |  | body |
| ● | POST | `/api/finance-assets/records/:id/approve` | `requireFinancePermission(fixedAsset.approve)` |  | :id, body |
| ● | POST | `/api/finance-assets/records/:id/reject` | `requireFinancePermission(fixedAsset.approve)` |  | :id, body |
|  | GET | `/api/finance-assets/records/capitalisable` | `requireFinancePermission(fixedAsset.manage)` |  | — |
|  | GET | `/api/finance-assets/records/pending` | `requireFinancePermission(fixedAsset.view)` |  | — |
|  | GET | `/api/finance-assets/summary` | `requireFinancePermission(fixedAsset.view)` |  | — |

### financeControl

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/finance-control/audit-chain` | `requireFinancePermission(auditTrail.view)` |  | — |
|  | GET | `/api/finance-control/audit-trail` | `requireFinancePermission(auditTrail.view)` |  | query |
|  | GET | `/api/finance-control/corrections` | `requireFinancePermission(correction.view)` |  | — |
| ● | POST | `/api/finance-control/corrections/:id/approve` | `requireFinancePermission(correction.approve)` |  | :id, body |
| ● | POST | `/api/finance-control/corrections/:id/cancel` | `requireFinancePermission(correction.view)` |  | :id |
| ● | POST | `/api/finance-control/corrections/:id/reject` | `requireFinancePermission(correction.approve)` |  | :id, body |
|  | GET | `/api/finance-control/corrections/accounts` | `requireFinancePermission(journal.request)` |  | — |
| ● | POST | `/api/finance-control/corrections/expenses/:id` | `requireFinancePermission(correction.reverse)` |  | :id |
| ● | POST | `/api/finance-control/corrections/journals` | `requireFinancePermission(journal.request)` |  | body |
| ● | POST | `/api/finance-control/corrections/journals/:id/reverse` | `requireFinancePermission(correction.reverse)` |  | :id |
| ● | POST | `/api/finance-control/corrections/vouchers/:id` | `requireFinancePermission(correction.reverse)` |  | :id |
|  | GET | `/api/finance-control/go-live` | `requireFinancePermission(goLive.view)` |  | — |
| ● | POST | `/api/finance-control/go-live/sign-offs` | `requireFinancePermission(goLive.sign)` |  | body |
| ● | POST | `/api/finance-control/go-live/sign-offs/:id/withdraw` | `requireFinancePermission(goLive.sign)` |  | :id, body |
|  | GET | `/api/finance-control/summary` | `requireFinancePermission(controlCentre.view)` |  | — |

### financeInventoryValue

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/finance-stock-value/grni` | `requireFinancePermission(stockValue.view)` |  | — |
| ● | POST | `/api/finance-stock-value/opening` | `requireFinancePermission(stockValue.approve)` |  | body |
|  | GET | `/api/finance-stock-value/policies` | `requireFinancePermission(stockValue.view)` |  | — |
| ● | POST | `/api/finance-stock-value/policies` | `requireFinancePermission(stockValue.manage)` |  | body |
| ● | POST | `/api/finance-stock-value/policies/:id/approve` | `requireFinancePermission(stockValue.approve)` |  | :id, body |
| ● | POST | `/api/finance-stock-value/policies/:id/reject` | `requireFinancePermission(stockValue.approve)` |  | :id, body |
|  | GET | `/api/finance-stock-value/report` | `requireFinancePermission(stockValue.view)` |  | — |
|  | GET | `/api/finance-stock-value/unvalued` | `requireFinancePermission(stockValue.view)` |  | — |

### financeLedger

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/finance-ledger/chart` | `requireFinancePermission(chart.view)` |  | query |
| ● | POST | `/api/finance-ledger/chart` | `requireFinancePermission(chart.manage)` |  | body |
|  | GET | `/api/finance-ledger/chart/:id` | `requireFinancePermission(chart.view)` |  | :id |
| ● | PATCH | `/api/finance-ledger/chart/:id` | `requireFinancePermission(chart.manage)` |  | :id, body |
| ● | POST | `/api/finance-ledger/chart/:id/deactivate` | `requireFinancePermission(chart.manage)` |  | :id, body |
| ● | POST | `/api/finance-ledger/chart/:id/reactivate` | `requireFinancePermission(chart.manage)` |  | :id, body |
|  | GET | `/api/finance-ledger/mappings` | `requireFinancePermission(mapping.view)` |  | — |
|  | GET | `/api/finance-ledger/mappings/:key/candidates` | `requireFinancePermission(mapping.view)` |  | :key |
|  | GET | `/api/finance-ledger/mappings/:key/history` | `requireFinancePermission(mapping.view)` |  | :key |
| ● | POST | `/api/finance-ledger/mappings/proposals` | `requireFinancePermission(mapping.propose)` |  | body |
| ● | POST | `/api/finance-ledger/mappings/proposals/:id/decision` | `requireFinancePermission(mapping.decide)` |  | :id, body |
|  | GET | `/api/finance-ledger/periods` | `requireFinancePermission(period.view)` |  | — |
|  | GET | `/api/finance-ledger/periods/:id/checklist` | `requireFinancePermission(period.view)` |  | :id |
| ● | POST | `/api/finance-ledger/periods/:id/close` | `requireFinancePermission(period.close)` |  | :id, body |
| ● | POST | `/api/finance-ledger/periods/:id/reopen` | `requireFinancePermission(period.reopen)` |  | :id, body |
|  | GET | `/api/finance-ledger/periods/:id/report` | `requireFinancePermission(period.view)` |  | :id |
|  | GET | `/api/finance-ledger/periods/:id/report.pdf` | `requireFinancePermission(period.view)` |  | :id |
| ● | POST | `/api/finance-ledger/periods/:id/soft-close` | `requireFinancePermission(period.softClose)` |  | :id |
| ● | POST | `/api/finance-ledger/periods/generate` | `requireFinancePermission(period.generate)` |  | body |

### financeReconciliation

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/finances/cash-counts` | `requireFinancePermission(cashCount.view)` |  | query |
| ● | POST | `/api/finances/cash-counts` | `requireFinancePermission(cashCount.record)` |  | body |
|  | GET | `/api/finances/cash-counts/:id` | `requireFinancePermission(cashCount.view)` |  | :id |
| ● | POST | `/api/finances/cash-counts/:id/approve` | `requireFinancePermission(cashCount.approve)` |  | :id, body |
| ● | POST | `/api/finances/cash-counts/:id/cancel` | `requireFinancePermission(cashCount.record)` |  | :id, body |
| ● | POST | `/api/finances/cash-counts/:id/reject` | `requireFinancePermission(cashCount.approve)` |  | :id, body |
|  | GET | `/api/finances/cash-counts/options` | `requireFinancePermission(cashCount.record)` |  | — |
|  | GET | `/api/finances/cashbook/:accountId` | `requireFinancePermission(cashbook.view)` |  | :accountId, query |
|  | GET | `/api/finances/cashbook/:accountId/export` | `requireFinancePermission(cashbook.view)` |  | :accountId, query |
|  | GET | `/api/finances/cashbook/accounts` | `requireFinancePermission(cashbook.view)` |  | — |
|  | GET | `/api/finances/payment-verification` | `requireFinancePermission(paymentVerification.view)` |  | query |
| ● | POST | `/api/finances/payments/:id/${name}` | `requireFinancePermission(paymentVerification.dispute)` |  | :id, body |
|  | GET | `/api/finances/reconciliation/accounts` | `requireFinancePermission(statement.view)` |  | — |
|  | GET | `/api/finances/reconciliation/accounts/:id/movements` | `requireFinancePermission(statement.view)` |  | :id, query |
|  | GET | `/api/finances/reconciliation/imports` | `requireFinancePermission(statement.view)` |  | query |
| ● | POST | `/api/finances/reconciliation/imports` | `requireFinancePermission(statement.import)` |  | body |
|  | GET | `/api/finances/reconciliation/imports/:id` | `requireFinancePermission(statement.view)` |  | :id |
|  | GET | `/api/finances/reconciliation/imports/:id/lines` | `requireFinancePermission(statement.view)` |  | :id, query |
| ● | POST | `/api/finances/reconciliation/imports/:id/rematch` | `requireFinancePermission(statement.match)` |  | :id |
| ● | POST | `/api/finances/reconciliation/imports/:id/remove` | `requireFinancePermission(statement.import)` |  | :id, body |
|  | GET | `/api/finances/reconciliation/imports/:id/sign-off` | `requireFinancePermission(statement.view)` |  | :id |
|  | GET | `/api/finances/reconciliation/imports/:id/summary` | `requireFinancePermission(statement.view)` |  | :id |
| ● | POST | `/api/finances/reconciliation/imports/preview` | `requireFinancePermission(statement.import)` |  | body |
| ● | POST | `/api/finances/reconciliation/lines/:id/adjust` | `requireFinancePermission(statement.match)` |  | :id, body |
| ● | POST | `/api/finances/reconciliation/lines/:id/exclude` | `requireFinancePermission(statement.match)` |  | :id, body |
| ● | POST | `/api/finances/reconciliation/lines/:id/match` | `requireFinancePermission(statement.match)` |  | :id, body |
| ● | POST | `/api/finances/reconciliation/lines/:id/restore` | `requireFinancePermission(statement.match)` |  | :id |
| ● | POST | `/api/finances/reconciliation/lines/:id/split` | `requireFinancePermission(statement.match)` |  | :id, body |
|  | GET | `/api/finances/reconciliation/lines/:id/suggestions` | `requireFinancePermission(statement.view)` |  | :id |
| ● | POST | `/api/finances/reconciliation/lines/:id/undo-adjustment` | `requireFinancePermission(statement.match)` |  | :id, body |
| ● | POST | `/api/finances/reconciliation/lines/:id/unmatch` | `requireFinancePermission(statement.match)` |  | :id |
|  | GET | `/api/finances/reconciliations` | `requireFinancePermission(reconciliation.view)` |  | query |
| ● | POST | `/api/finances/reconciliations` | `requireFinancePermission(reconciliation.prepare)` |  | body |
|  | GET | `/api/finances/reconciliations/:id` | `requireFinancePermission(reconciliation.view)` |  | :id |
| ● | POST | `/api/finances/reconciliations/:id/approve` | `requireFinancePermission(reconciliation.approve)` |  | :id, body |
| ● | POST | `/api/finances/reconciliations/:id/cancel` | `requireFinancePermission(reconciliation.prepare)` |  | :id, body |
|  | GET | `/api/finances/reconciliations/:id/pdf` | `requireFinancePermission(reconciliation.view)` |  | :id |
| ● | POST | `/api/finances/reconciliations/:id/reject` | `requireFinancePermission(reconciliation.approve)` |  | :id, body |
| ● | POST | `/api/finances/reconciliations/:id/reopen` | `requireFinancePermission(reconciliation.approve)` |  | :id, body |
|  | GET | `/api/finances/reconciliations/readiness` | `requireFinancePermission(reconciliation.view)` |  | query |
|  | GET | `/api/finances/transfers` | `requireFinancePermission(transfer.view)` |  | query |
| ● | POST | `/api/finances/transfers` | `requireFinancePermission(transfer.manage)` |  | body |
|  | GET | `/api/finances/transfers/:id` | `requireFinancePermission(transfer.view)` |  | :id |
|  | GET | `/api/finances/transfers/:id/advice` | `requireFinancePermission(transfer.view)` |  | :id |
| ● | POST | `/api/finances/transfers/:id/approve` | `requireFinancePermission(transfer.approve)` |  | :id, body |
| ● | POST | `/api/finances/transfers/:id/cancel` | `requireFinancePermission(transfer.manage)` |  | :id, body |
| ● | POST | `/api/finances/transfers/:id/receive` | `requireFinancePermission(transfer.manage)` |  | :id, body |
| ● | POST | `/api/finances/transfers/:id/reject` | `requireFinancePermission(transfer.approve)` |  | :id, body |
| ● | POST | `/api/finances/transfers/:id/reverse` | `requireFinancePermission(transfer.approve)` |  | :id, body |
| ● | POST | `/api/finances/transfers/:id/send` | `requireFinancePermission(transfer.manage)` |  | :id, body |
|  | GET | `/api/finances/transfers/options` | `requireFinancePermission(transfer.view)` |  | — |

### financeRepair

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/finance-repair/batches` | `requireFinancePermission(repair.view)` |  | — |
| ● | POST | `/api/finance-repair/batches` | `requireFinancePermission(repair.prepare)` |  | body |
|  | GET | `/api/finance-repair/batches/:id` | `requireFinancePermission(repair.view)` |  | :id |
| ● | POST | `/api/finance-repair/batches/:id/apply` | `requireFinancePermission(repair.apply)` |  | :id |
| ● | POST | `/api/finance-repair/batches/:id/approve` | `requireFinancePermission(repair.approve)` |  | :id |
| ● | POST | `/api/finance-repair/batches/:id/cancel` | `requireFinancePermission(repair.prepare)` |  | :id |
| ● | POST | `/api/finance-repair/batches/:id/reject` | `requireFinancePermission(repair.approve)` |  | :id |
| ● | POST | `/api/finance-repair/batches/:id/reverse` | `requireFinancePermission(repair.reverse)` |  | :id |
|  | GET | `/api/finance-repair/cutover` | `requireFinancePermission(repair.view)` |  | query |
| ● | POST | `/api/finance-repair/cutover` | `requireFinancePermission(repair.prepare)` |  | body |
|  | GET | `/api/finance-repair/review-items` | `requireFinancePermission(repair.view)` |  | — |
| ● | POST | `/api/finance-repair/review-items/:id/assign` | `requireFinancePermission(repair.review)` |  | :id |
| ● | POST | `/api/finance-repair/review-items/:id/resolve` | `requireFinancePermission(repair.review)` |  | :id |
|  | GET | `/api/finance-repair/review-items/assignees` | `requireFinancePermission(repair.view)` |  | — |
| ● | POST | `/api/finance-repair/review-items/sync` | `requireFinancePermission(repair.review)` |  | body |
|  | GET | `/api/finance-repair/scans` | `requireFinancePermission(repair.view)` |  | — |
| ● | POST | `/api/finance-repair/scans` | `requireFinancePermission(repair.scan)` |  | — |
|  | GET | `/api/finance-repair/scans/:id` | `requireFinancePermission(repair.view)` |  | :id |

### financeReports

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/finances/reports/balance-sheet` | `requireFinancePermission(financeReport.view)` |  | query |
|  | GET | `/api/finances/reports/cash-flow` | `requireFinancePermission(financeReport.view)` |  | query |
|  | GET | `/api/finances/reports/control-accounts` | `requireFinancePermission(financeReport.view)` |  | — |
|  | GET | `/api/finances/reports/income-statement` | `requireFinancePermission(financeReport.view)` |  | query |
|  | GET | `/api/finances/reports/payables-ageing` | `requireFinancePermission(financeReport.view)` |  | — |
|  | GET | `/api/finances/reports/receivables-ageing` | `requireFinancePermission(financeReport.view)` |  | — |
|  | GET | `/api/finances/reports/trial-balance` | `requireFinancePermission(financeReport.view)` |  | query |

### finances

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/finances/access` | signed-in user | reference-data | — |
|  | GET | `/api/finances/accounting/income-statement` | `requireFinancePermission(ledger.view)` |  | query |
|  | GET | `/api/finances/accounting/ledger/:code` | `requireFinancePermission(ledger.view)` |  | :code, query |
|  | GET | `/api/finances/accounting/trial-balance` | `requireFinancePermission(ledger.view)` |  | — |
|  | GET | `/api/finances/balance/:studentId` | `requireFinancePermission(balance.view)` |  | :studentId, query |
|  | GET | `/api/finances/billing-standing` | `requireFinancePermission(invoice.list)` |  | query |
|  | GET | `/api/finances/budget` | `requireFinancePermission(budget.view)` |  | query |
| ● | POST | `/api/finances/budget` | `requireFinancePermission(budget.manage)` |  | body |
|  | GET | `/api/finances/budget-windows` | `requireFinancePermission(budgetWindow.view)` |  | query |
| ● | POST | `/api/finances/budget-windows` | `requireFinancePermission(budgetWindow.manage)` |  | body |
| ● | POST | `/api/finances/budget-windows/:id/close` | `requireFinancePermission(budgetWindow.manage)` |  | :id |
| ● | POST | `/api/finances/budget-windows/:id/open` | `requireFinancePermission(budgetWindow.manage)` |  | :id |
| ● | POST | `/api/finances/budget-windows/:id/status` | `requireFinancePermission(budgetWindow.manage)` |  | :id, body |
| ● | POST | `/api/finances/budget/:id/approve` | `requireFinancePermission(budget.approve)` |  | :id |
|  | GET | `/api/finances/budget/:id/detail` | `requireFinancePermission(budget.view)` |  | :id |
| ● | POST | `/api/finances/budget/:id/reject` | `requireFinancePermission(budget.approve)` |  | :id, body |
| ● | POST | `/api/finances/budget/:id/submit` | `requireFinancePermission(budget.submit)` |  | :id |
|  | GET | `/api/finances/budget/position` | `requireFinancePermission(budget.view)` |  | query |
|  | GET | `/api/finances/credits/:studentId` | `requireFinancePermission(credit.view)` |  | :studentId |
|  | GET | `/api/finances/credits/:studentId/refunds` | `requireFinancePermission(credit.view)` |  | :studentId |
|  | GET | `/api/finances/debts` | `requireFinancePermission(expense.view)` |  | — |
|  | GET | `/api/finances/exceptions` | `requireFinancePermission(controlCentre.view)` |  | query |
| ● | POST | `/api/finances/exceptions/:id/acknowledge` | `requireFinancePermission(exception.resolve)` |  | :id |
| ● | POST | `/api/finances/exceptions/:id/resolve` | `requireFinancePermission(exception.resolve)` |  | :id, body |
|  | GET | `/api/finances/expense-payments` | `requireFinancePermission(expensePayment.view)` |  | query |
| ● | POST | `/api/finances/expense-payments/:id/approve` | `requireFinancePermission(expensePayment.approve)` |  | :id |
| ● | POST | `/api/finances/expense-payments/:id/reject` | `requireFinancePermission(expensePayment.approve)` |  | :id, body |
|  | GET | `/api/finances/expenses` | `requireFinancePermission(expense.view)` |  | query |
| ● | POST | `/api/finances/expenses` | `requireFinancePermission(expense.create)` |  | body |
| ● | PATCH | `/api/finances/expenses/:id/approve` | `requireFinancePermission(expense.approve)` |  | :id, body |
|  | GET | `/api/finances/expenses/:id/evidence` | `requireFinancePermission(expenseReceipt.view)` |  | :id |
| ● | PATCH | `/api/finances/expenses/:id/mark-paid` | `requireFinancePermission(expense.markPaid)` |  | :id |
|  | GET | `/api/finances/expenses/:id/payments` | `requireFinancePermission(expensePayment.view)` |  | :id |
| ● | POST | `/api/finances/expenses/:id/payments` | `requireFinancePermission(expensePayment.record)` |  | :id, body |
|  | GET | `/api/finances/expenses/:id/receipt` | `requireFinancePermission(expenseReceipt.view)` |  | :id, query |
| ● | POST | `/api/finances/expenses/:id/receipt` | `requireFinancePermission(expense.create)` |  | :id, body |
| ● | PATCH | `/api/finances/expenses/:id/reject` | `requireFinancePermission(expense.reject)` |  | :id, body |
|  | GET | `/api/finances/fee-commitments` | `requireFinancePermission(feeCommitment.view)` |  | query |
| ● | POST | `/api/finances/fee-commitments` | `requireFinancePermission(feeCommitment.manage)` |  | body |
| ● | PATCH | `/api/finances/fee-commitments/:id` | `requireFinancePermission(feeCommitment.manage)` |  | :id, body |
|  | GET | `/api/finances/fee-structures` | `requireFinancePermission(feeStructure.view)` |  | query |
| ● | POST | `/api/finances/fee-structures` | `requireFinancePermission(feeStructure.manage)` |  | body |
| ● | PATCH | `/api/finances/fee-structures/:id` | `requireFinancePermission(feeStructure.manage)` |  | :id, body |
|  | GET | `/api/finances/forecast` | `requireFinancePermission(forecast.view)` |  | query |
|  | GET | `/api/finances/invoices` | `requireFinancePermission(invoice.list)` |  | query |
|  | GET | `/api/finances/invoices/:id` | `requireFinancePermission(invoice.view)` |  | :id |
| ● | POST | `/api/finances/invoices/:id/apply-credit` | `requireFinancePermission(credit.apply)` |  | :id, body |
| ● | POST | `/api/finances/invoices/:id/credit-notes` | `requireFinancePermission(invoiceAdjustment.request)` |  | :id, body |
|  | GET | `/api/finances/invoices/:id/installments` | `requireFinancePermission(installment.view)` |  | :id |
| ● | POST | `/api/finances/invoices/:id/installments` | `requireFinancePermission(installment.manage)` |  | :id, body |
| ● | POST | `/api/finances/invoices/:id/line-items` | `requireFinancePermission(invoice.edit)` |  | :id, body |
|  | GET | `/api/finances/invoices/:id/notes` | `requireFinancePermission(invoiceNote.view)` |  | :id |
| ● | POST | `/api/finances/invoices/:id/notes` | `requireFinancePermission(invoiceNote.add)` |  | :id, body |
| ● | POST | `/api/finances/invoices/:id/void-requests` | `requireFinancePermission(invoiceAdjustment.request)` |  | :id, body |
| ● | POST | `/api/finances/invoices/bulk-generate` | `requireFinancePermission(invoice.bulkGenerate)` |  | body |
| ● | POST | `/api/finances/invoices/generate` | `requireFinancePermission(invoice.generate)` |  | body |
|  | GET | `/api/finances/library-fines` | `requireFinancePermission(libraryFine.list)` |  | query |
| ● | POST | `/api/finances/library-fines` | `requireFinancePermission(libraryFine.assess)` |  | body |
| ● | POST | `/api/finances/library-fines/:id/cancel-requests` | `requireFinancePermission(libraryFine.requestCancel)` |  | :id, body |
| ● | PATCH | `/api/finances/library-fines/:id/pay` | `requireFinancePermission(libraryFine.receive)` |  | :id |
|  | GET | `/api/finances/library-fines/:id/payments` | `requireFinancePermission(libraryFine.list)` |  | :id |
| ● | POST | `/api/finances/library-fines/:id/payments` | `requireFinancePermission(libraryFine.receivePayment)` |  | :id, body |
| ● | PATCH | `/api/finances/library-fines/:id/waive` | `requireFinancePermission(libraryFine.waiveClosed)` |  | :id |
|  | GET | `/api/finances/library-fines/payment-options` | `requireFinancePermission(libraryFine.list)` |  | — |
|  | GET | `/api/finances/library-fines/payments/:id/receipt` | `requireFinancePermission(libraryFine.list)` |  | :id |
| ● | POST | `/api/finances/library-fines/payments/:id/reversal-requests` | `requireFinancePermission(libraryFine.reversePayment)` |  | :id, body |
| ● | POST | `/api/finances/library-fines/payments/:id/reversal-requests/approve` | `requireFinancePermission(libraryFine.decideReversal)` |  | :id |
| ● | POST | `/api/finances/library-fines/payments/:id/reversal-requests/reject` | `requireFinancePermission(libraryFine.decideReversal)` |  | :id, body |
|  | GET | `/api/finances/library-fines/reports` | `requireFinancePermission(libraryFine.fineReports)` |  | query |
|  | GET | `/api/finances/library-fines/staff-clearance/:staffId` | `requireFinancePermission(libraryFine.staffClearance)` |  | :staffId |
| ● | POST | `/api/finances/payments` | `requireFinancePermission(payment.record)` |  | body |
|  | GET | `/api/finances/payments/:id/receipt` | `requireFinancePermission(receipt.view)` |  | :id |
| ● | POST | `/api/finances/payments/:id/reversal-requests` | `requireFinancePermission(paymentReversal.request)` |  | :id, body |
|  | GET | `/api/finances/refunds` | `requireFinancePermission(refund.view)` |  | query |
| ● | POST | `/api/finances/refunds` | `requireFinancePermission(refund.request)` |  | body |
| ● | POST | `/api/finances/refunds/:id/approve` | `requireFinancePermission(refund.approve)` |  | :id, body |
| ● | POST | `/api/finances/refunds/:id/cancel` | `requireFinancePermission(refund.request)` |  | :id |
| ● | POST | `/api/finances/refunds/:id/pay` | `requireFinancePermission(refund.pay)` |  | :id, body |
| ● | POST | `/api/finances/refunds/:id/reject` | `requireFinancePermission(refund.approve)` |  | :id, body |
|  | GET | `/api/finances/refunds/:id/voucher` | `requireFinancePermission(refund.view)` |  | :id |
|  | GET | `/api/finances/reports/data` | `requireFinancePermission(financeReport.view)` |  | query |
| ● | POST | `/api/finances/reports/export` | `requireFinancePermission(financeReport.view)` |  | body |
|  | GET | `/api/finances/scholarships` | `requireFinancePermission(scholarship.view)` |  | — |
| ● | POST | `/api/finances/scholarships` | `requireFinancePermission(scholarship.manage)` |  | body |
|  | GET | `/api/finances/scholarships/:id/agreement` | `requireFinancePermission(scholarship.view)` |  | :id |
| ● | POST | `/api/finances/scholarships/:id/agreement` | `requireFinancePermission(scholarship.manage)` |  | :id |
| ● | POST | `/api/finances/scholarships/:id/approve` | `requireFinancePermission(scholarship.approve)` |  | :id, body |
| ● | POST | `/api/finances/scholarships/:id/end` | `requireFinancePermission(scholarship.manage)` |  | :id, body |
| ● | POST | `/api/finances/scholarships/:id/reject` | `requireFinancePermission(scholarship.approve)` |  | :id, body |
| ● | POST | `/api/finances/scholarships/:id/submit` | `requireFinancePermission(scholarship.submit)` |  | :id |
| ● | POST | `/api/finances/scholarships/:id/withdraw` | `requireFinancePermission(scholarship.submit)` |  | :id |
| ● | POST | `/api/finances/sponsor-payments/:id/allocate` | `requireFinancePermission(sponsor.payment)` |  | :id, body |
|  | GET | `/api/finances/sponsor-refunds` | `requireFinancePermission(sponsorRefund.view)` |  | query |
| ● | POST | `/api/finances/sponsor-refunds` | `requireFinancePermission(sponsorRefund.request)` |  | body |
| ● | POST | `/api/finances/sponsor-refunds/:id/approve` | `requireFinancePermission(sponsorRefund.approve)` |  | :id, body |
| ● | POST | `/api/finances/sponsor-refunds/:id/cancel` | `requireFinancePermission(sponsorRefund.request)` |  | :id |
| ● | POST | `/api/finances/sponsor-refunds/:id/pay` | `requireFinancePermission(sponsorRefund.pay)` |  | :id, body |
| ● | POST | `/api/finances/sponsor-refunds/:id/reject` | `requireFinancePermission(sponsorRefund.approve)` |  | :id, body |
|  | GET | `/api/finances/sponsors` | `requireFinancePermission(sponsor.view)` |  | — |
| ● | POST | `/api/finances/sponsors` | `requireFinancePermission(sponsor.manage)` |  | body |
|  | GET | `/api/finances/sponsors/:id` | `requireFinancePermission(sponsor.view)` |  | :id |
| ● | PATCH | `/api/finances/sponsors/:id` | `requireFinancePermission(sponsor.manage)` |  | :id, body |
| ● | POST | `/api/finances/sponsors/:id/payments` | `requireFinancePermission(sponsor.payment)` |  | :id, body |
|  | GET | `/api/finances/statements/:studentId` | `requireFinancePermission(balance.view)` |  | :studentId, query |
|  | GET | `/api/finances/summary` | `requireFinancePermission(summary.view)` |  | query |
| ● | POST | `/api/finances/transactions/:id/retry-posting` | `requireFinancePermission(exception.resolve)` |  | :id |

### gallery

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/gallery` | `requireRole([admin, high_rank, lower_rank])` |  | — |
| ● | POST | `/api/gallery` | `requireRole([admin, high_rank, lower_rank])` |  | body |
| ● | DELETE | `/api/gallery/:id` | `requireRole([admin, high_rank, lower_rank])` |  | :id |
| ● | POST | `/api/gallery/upload-ticket` | `requireRole([admin, high_rank, lower_rank])` |  | body |

### guardianClaim

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
| ● | POST | `/api/guardian-claim` | **none (public)** | public-site | body |

### guardians

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/guardians/access-log` | `requirePermission(guardian.viewAccessLog)` |  | query |
|  | GET | `/api/guardians/access-log/recent` | `requirePermission(guardian.viewAccessLog)` |  | query |
| ● | DELETE | `/api/guardians/invitations/:id` | `requirePermission(guardian.invite)` |  | :id |
| ● | POST | `/api/guardians/links/:id/approve` | `requirePermission(guardian.approve)` |  | :id, body |
| ● | PATCH | `/api/guardians/links/:id/capabilities` | `requirePermission(guardian.restrict)` |  | :id, body |
| ● | POST | `/api/guardians/links/:id/evidence` | `requirePermission(guardian.propose)` |  | :id, body |
| ● | POST | `/api/guardians/links/:id/invitations` | `requirePermission(guardian.invite)` |  | :id, body |
| ● | POST | `/api/guardians/links/:id/reinstate` | `requirePermission(guardian.approve)` |  | :id, body |
| ● | POST | `/api/guardians/links/:id/reject` | `requirePermission(guardian.approve)` |  | :id, body |
| ● | POST | `/api/guardians/links/:id/reopen` | `requirePermission(guardian.approve)` |  | :id, body |
| ● | POST | `/api/guardians/links/:id/repoint` | `requirePermission(guardian.propose)` |  | :id, body |
| ● | POST | `/api/guardians/links/:id/reverified` | `requirePermission(guardian.approve)` |  | :id |
| ● | POST | `/api/guardians/links/:id/revoke` | `requirePermission(guardian.restrict)` |  | :id, body |
| ● | POST | `/api/guardians/links/:id/suspend` | `requirePermission(guardian.restrict)` |  | :id, body |
| ● | POST | `/api/guardians/national-ids/backfill` | `requirePermission(guardian.backfill)` |  | body |
|  | GET | `/api/guardians/onboarding/:id` | `requirePermission(guardian.backfill)` |  | :id, query |
| ● | POST | `/api/guardians/onboarding/:id/apply` | `requirePermission(guardian.backfill)` |  | :id, body |
| ● | POST | `/api/guardians/onboarding/:id/rollback` | `requirePermission(guardian.backfill)` |  | :id |
| ● | POST | `/api/guardians/onboarding/dry-run` | `requirePermission(guardian.backfill)` |  | body |
| ● | POST | `/api/guardians/profiles/:id/reinstate` | `requirePermission(guardian.approve)` |  | :id |
| ● | POST | `/api/guardians/profiles/:id/suspend` | `requirePermission(guardian.restrict)` |  | :id, body |
|  | GET | `/api/guardians/queue` | `requirePermission(guardian.view)` |  | query |
|  | GET | `/api/guardians/students` | `requirePermission(guardian.view)` |  | query |
|  | GET | `/api/guardians/students/:studentId` | `requirePermission(guardian.view)` |  | :studentId |
| ● | POST | `/api/guardians/students/:studentId/sync` | `requirePermission(guardian.propose)` |  | :studentId |

### health

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/health` | `requireRole([admin])` |  | — |
|  | GET | `/api/health/ping` | **none (public)** | public-site | — |

### history

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/assets/:id/history` | `requirePermission(assets.viewRegister)` |  | :id |
|  | GET | `/api/attendance/corrections` | `requireAnyPermission([class.markAttendance, student.viewAttendance])` |  | query |
|  | GET | `/api/grading/policy-revisions` | `requireRole([admin, high_rank, exam_officer])` |  | query |
|  | GET | `/api/hr/:id/history` | `requireRole([admin, hr, high_rank])` |  | :id |
|  | GET | `/api/settings/academic-terms` | `requireRole([admin, high_rank])` |  | query |
| ● | PUT | `/api/settings/academic-terms` | `requireRole([admin, high_rank])` |  | body, query |
|  | GET | `/api/students/:studentId/attendance-corrections` | `requireAnyPermission([class.markAttendance, student.viewAttendance])` |  | :studentId, query |
|  | GET | `/api/students/:studentId/documents` | `requirePermission(exam.generateReportCard)` |  | :studentId, query |
|  | GET | `/api/students/:studentId/identity-revisions` | `requirePermission(student.edit)` |  | :studentId |
|  | GET | `/api/students/:studentId/result-versions` | `requirePermission(exam.viewAllResults)` |  | :studentId, query |
|  | GET | `/api/students/:studentId/result-versions/compare` | `requirePermission(exam.viewAllResults)` |  | :studentId, query |
|  | GET | `/api/users/:uid/history` | `requireRole([admin])` |  | :uid |

### holidays

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/holidays` | signed-in user | reference-data | query |
| ● | POST | `/api/holidays` | `requireRole([admin])` |  | body |
| ● | DELETE | `/api/holidays/:id` | `requireRole([admin])` |  | :id |

### hr

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/hr` | `requireRole([...REVIEWERS])` |  | query |
| ● | POST | `/api/hr` | `requireRole([...HR_ADMIN])` |  | body |
|  | GET | `/api/hr/:id` | `requireRole([...REVIEWERS])` |  | :id |
| ● | PATCH | `/api/hr/:id` | `requirePermission(hr.editStaff)` |  | :id, body |
|  | GET | `/api/hr/:id/allowances` | `requireAnyPermission([hr.manageSalaryStructure, finance.manageSalaryStructure])` |  | :id |
| ● | POST | `/api/hr/:id/allowances` | `requireFinancePermission(salaryStructure.manage)` |  | :id, body |
| ● | POST | `/api/hr/:id/photo` | `requireRole([...HR_ADMIN])` |  | :id, body |
| ● | POST | `/api/hr/:id/photo/upload-ticket` | `requireRole([...HR_ADMIN])` |  | :id, body |
| ● | POST | `/api/hr/:id/responsibilities` | `requirePermission(hr.editStaff)` |  | :id, body |
| ● | DELETE | `/api/hr/:id/responsibilities/:responsibilityId` | `requirePermission(hr.editStaff)` |  | :id, :responsibilityId |
| ● | PATCH | `/api/hr/:id/responsibilities/:responsibilityId` | `requirePermission(hr.editStaff)` |  | :id, :responsibilityId, body |
|  | GET | `/api/hr/:id/salary` | `requireAnyPermission([hr.manageSalaryStructure, finance.manageSalaryStructure])` |  | :id |
| ● | PUT | `/api/hr/:id/salary` | `requireFinancePermission(salaryStructure.manage)` |  | :id, body |
| ● | POST | `/api/hr/:id/terminate` | `requirePermission(hr.terminateStaff)` |  | :id, body |
|  | GET | `/api/hr/alerts/contracts` | `requireRole([...HR_ADMIN])` |  | query |
|  | GET | `/api/hr/alerts/contracts-upcoming` | `requireRole([...HR_ADMIN])` |  | query |
| ● | DELETE | `/api/hr/allowances/:allowanceId` | `requireFinancePermission(salaryStructure.manage)` |  | :allowanceId |
| ● | POST | `/api/hr/leave/apply` | signed-in user | own-data | body |
|  | GET | `/api/hr/leave/mine` | signed-in user | own-data | — |
|  | GET | `/api/hr/leave/on-leave` | `requireRole([...REVIEWERS])` |  | — |
|  | GET | `/api/hr/leave/options` | signed-in user | own-data | — |
|  | GET | `/api/hr/leave/requests` | `requireRole([...REVIEWERS])` |  | query |
| ● | PATCH | `/api/hr/leave/requests/:id/cancel` | signed-in user | object-checked | :id |
| ● | PATCH | `/api/hr/leave/requests/:id/review` | `requireRole([...REVIEWERS])` |  | :id, body |
|  | GET | `/api/hr/loans` | `requireFinancePermission(loan.list)` |  | query |
| ● | PATCH | `/api/hr/loans/:id/approve` | `requireFinancePermission(loan.decide)` |  | :id |
| ● | PATCH | `/api/hr/loans/:id/disburse` | `requireFinancePermission(loan.disburse)` |  | :id |
| ● | POST | `/api/hr/loans/:id/disbursement` | `requireFinancePermission(loan.disburse)` |  | :id, body |
| ● | PATCH | `/api/hr/loans/:id/reject` | `requireFinancePermission(loan.decide)` |  | :id, body |
| ● | PATCH | `/api/hr/loans/:id/repay` | `requireFinancePermission(loan.recordRepayment)` |  | :id, body |
| ● | POST | `/api/hr/loans/:id/repayments` | `requireFinancePermission(loan.recordRepayment)` |  | :id, body |
|  | GET | `/api/hr/loans/:id/statement` | `requireFinancePermission(loan.list)` |  | :id |
|  | GET | `/api/hr/loans/:id/statement-pdf` | `requireFinancePermission(loan.list)` |  | :id |
| ● | POST | `/api/hr/loans/:id/write-off` | `requireFinancePermission(loan.writeOff)` |  | :id, body |
|  | GET | `/api/hr/loans/mine` | signed-in user | own-data | — |
|  | GET | `/api/hr/loans/money-mode` | `requireFinancePermission(loan.list)` |  | — |
| ● | POST | `/api/hr/loans/request` | signed-in user | own-data | body |
|  | GET | `/api/hr/me/details` | `requirePermission(hr.editOwnLimitedFields)` |  | — |
| ● | PATCH | `/api/hr/me/details` | `requirePermission(hr.editOwnLimitedFields)` |  | body |
| ● | POST | `/api/hr/performance` | `requireRole([...REVIEWERS])` |  | body |
|  | GET | `/api/hr/salary-roster` | `requireAnyPermission([hr.manageSalaryStructure, finance.manageSalaryStructure, hr.viewAnyPayslips])` |  | — |
|  | GET | `/api/hr/staff-picker` | `requireAnyPermission([assets.allocateItem, hr.viewAnyProfile])` |  | — |
|  | GET | `/api/hr/teacher-roster` | `requireAnyPermission([class.assignTeacher, class.assignSubject, timetable.editDirect, timetable.editWithApproval])` |  | — |

### inventory

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/inventory/items` | `requirePermission(inventory.view)` |  | query |
| ● | POST | `/api/inventory/items` | `requirePermission(inventory.manageItems)` |  | body |
| ● | PATCH | `/api/inventory/items/:id` | `requirePermission(inventory.manageItems)` |  | :id, body |
|  | GET | `/api/inventory/items/:id/balance` | `requirePermission(inventory.view)` |  | :id |
|  | GET | `/api/inventory/transactions` | `requirePermission(inventory.view)` |  | query |
| ● | POST | `/api/inventory/transactions/adjust` | `requirePermission(inventory.manageItems)` |  | body |
| ● | POST | `/api/inventory/transactions/issue` | `requirePermission(inventory.issue)` |  | body |
| ● | POST | `/api/inventory/transactions/receipt` | `requirePermission(inventory.receive)` |  | body |
| ● | POST | `/api/inventory/transactions/transfer` | `requirePermission(inventory.transfer)` |  | body |

### library

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/library` | `requirePermission(library.viewCatalog)` |  | query |
| ● | POST | `/api/library` | `requirePermission(library.manageCatalog)` |  | body |
| ● | DELETE | `/api/library/:id` | `requirePermission(library.manageCatalog)` |  | :id |
|  | GET | `/api/library/:id` | `requirePermission(library.viewCatalog)` |  | :id |
| ● | PATCH | `/api/library/:id` | `requirePermission(library.manageCatalog)` |  | :id, body |
| ● | PATCH | `/api/library/:id/condition` | `requireAnyPermission([library.markDamaged, library.markLost])` |  | :id, body |
|  | GET | `/api/library/barcode/:barcode` | `requireRole([...LIB_STAFF])` |  | :barcode |
| ● | PATCH | `/api/library/borrowings/:id/renew` | `requirePermission(library.issueBook)` |  | :id |
| ● | PATCH | `/api/library/borrowings/:id/return` | `requirePermission(library.processReturn)` |  | :id, body |
| ● | POST | `/api/library/borrowings/issue` | `requirePermission(library.issueBook)` |  | body |
|  | GET | `/api/library/borrowings/list` | `requireRole([...LIB_STAFF, high_rank])` |  | query |
|  | GET | `/api/library/digital` | `requirePermission(library.viewDigitalResources)` |  | query |
| ● | PATCH | `/api/library/digital/:id/approve` | `requirePermission(library.approveDigitalResource)` |  | :id |
| ● | PATCH | `/api/library/digital/:id/reject` | `requirePermission(library.approveDigitalResource)` |  | :id, body |
|  | GET | `/api/library/digital/:id/view` | `requirePermission(library.viewDigitalResources)` |  | :id |
| ● | POST | `/api/library/digital/upload` | `requirePermission(library.uploadDigitalResource)` |  | body |
| ● | POST | `/api/library/digital/upload-ticket` | `requirePermission(library.uploadDigitalResource)` |  | body |
|  | GET | `/api/library/fine-waivers` | `requireFinancePermission(fineWaiver.list)` |  | query |
| ● | POST | `/api/library/fine-waivers` | signed-in user | object-checked | body |
| ● | PATCH | `/api/library/fine-waivers/:id/approve` | `requireFinancePermission(fineWaiver.decide)` |  | :id |
| ● | PATCH | `/api/library/fine-waivers/:id/reject` | `requireFinancePermission(fineWaiver.decide)` |  | :id, body |
| ● | PATCH | `/api/library/fine-waivers/:id/withdraw` | signed-in user | object-checked | :id |
|  | GET | `/api/library/fines` | `requireFinancePermission(libraryFine.report)` |  | query |
| ● | PATCH | `/api/library/fines/:id/clear` | `requireFinancePermission(libraryFine.clearClosed)` |  | :id |
|  | GET | `/api/library/fines/mine` | `requirePermission(library.viewOwnFines)` |  | — |
|  | GET | `/api/library/my/borrowings` | `requirePermission(library.viewOwnBorrowings)` |  | — |
|  | GET | `/api/library/my/fines` | `requirePermission(library.viewOwnFines)` |  | — |
|  | GET | `/api/library/recommendations` | `requirePermission(library.recommendResource)` |  | query |
| ● | POST | `/api/library/recommendations` | `requirePermission(library.recommendResource)` |  | body |
| ● | PATCH | `/api/library/recommendations/:id/approve` | `requirePermission(library.approveRecommendation)` |  | :id, body |
| ● | PATCH | `/api/library/recommendations/:id/reject` | `requirePermission(library.approveRecommendation)` |  | :id, body |
|  | GET | `/api/library/reports/catalog` | `requireRole([...LIB_STAFF, high_rank])` |  | — |
|  | GET | `/api/library/reports/conditions` | `requireRole([...LIB_STAFF, high_rank])` |  | — |
|  | GET | `/api/library/reports/overdue-by-class` | `requireRole([...LIB_STAFF, high_rank])` |  | — |
|  | GET | `/api/library/stats` | `requireRole([...LIB_STAFF, high_rank])` |  | — |

### locations

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/locations/buildings` | `requirePermission(location.view)` |  | query |
| ● | POST | `/api/locations/buildings` | `requirePermission(location.manage)` |  | body |
| ● | PATCH | `/api/locations/buildings/:id` | `requirePermission(location.manage)` |  | :id, body |
|  | GET | `/api/locations/departments` | `requirePermission(location.view)` |  | query |
| ● | POST | `/api/locations/departments` | `requirePermission(location.manage)` |  | body |
| ● | PATCH | `/api/locations/departments/:id` | `requirePermission(location.manage)` |  | :id, body |
|  | GET | `/api/locations/mappings` | `requirePermission(location.manage)` |  | query |
| ● | POST | `/api/locations/mappings/:id/approve` | `requirePermission(location.manage)` |  | :id, body |
| ● | POST | `/api/locations/mappings/:id/reject` | `requirePermission(location.manage)` |  | :id, body |
| ● | POST | `/api/locations/mappings/apply` | `requirePermission(location.manage)` |  | — |
| ● | POST | `/api/locations/mappings/propose-departments` | `requirePermission(location.manage)` |  | — |
| ● | POST | `/api/locations/mappings/propose-locations` | `requirePermission(location.manage)` |  | — |
|  | GET | `/api/locations/rooms` | `requirePermission(location.view)` |  | query |
| ● | POST | `/api/locations/rooms` | `requirePermission(location.manage)` |  | body |
| ● | PATCH | `/api/locations/rooms/:id` | `requirePermission(location.manage)` |  | :id, body |

### monitoring

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/monitoring/alerts` | `requirePermission(monitoring.view)` |  | — |
| ● | PATCH | `/api/monitoring/alerts/:id/toggle` | `requirePermission(monitoring.manage)` |  | :id, body |
|  | GET | `/api/monitoring/feedback` | `requirePermission(monitoring.view)` |  | — |
| ● | POST | `/api/monitoring/feedback` | `requirePermission(monitoring.submitFeedback)` |  | body |
|  | GET | `/api/monitoring/issues` | `requirePermission(monitoring.view)` |  | query |
|  | GET | `/api/monitoring/logs` | `requirePermission(monitoring.view)` |  | query |
|  | GET | `/api/monitoring/releases` | `requirePermission(monitoring.view)` |  | query |
|  | GET | `/api/monitoring/replays` | `requirePermission(monitoring.view)` |  | query |
|  | GET | `/api/monitoring/summary` | `requirePermission(monitoring.view)` |  | — |

### monitoring-vercel

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/monitoring/vercel/alerts` | `requirePermission(monitoring.view)` |  | — |
| ● | PATCH | `/api/monitoring/vercel/alerts/:id/acknowledge` | `requirePermission(monitoring.manage)` |  | :id |
|  | GET | `/api/monitoring/vercel/deployments` | `requirePermission(monitoring.view)` |  | query |
|  | GET | `/api/monitoring/vercel/errors` | `requirePermission(monitoring.view)` |  | query |
|  | GET | `/api/monitoring/vercel/summary` | `requirePermission(monitoring.view)` |  | — |

### notifications

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/notifications/feed` | signed-in user | own-data | — |
| ● | PATCH | `/api/notifications/feed/:id/read` | signed-in user | own-data | :id |
| ● | PATCH | `/api/notifications/feed/read-all` | signed-in user | own-data | — |
| ● | POST | `/api/notifications/register-token` | signed-in user | own-data | body |
|  | GET | `/api/notifications/token-status` | signed-in user | own-data | — |
| ● | DELETE | `/api/notifications/unregister-token` | signed-in user | own-data | body |

### openingBalances

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/finances/opening-balances` | `requireFinancePermission(openingBalance.view)` |  | query |
| ● | POST | `/api/finances/opening-balances` | `requireFinancePermission(openingBalance.prepare)` |  | body |
| ● | POST | `/api/finances/opening-balances/:id/approve` | `requireFinancePermission(openingBalance.approve)` |  | :id |
| ● | POST | `/api/finances/opening-balances/:id/reject` | `requireFinancePermission(openingBalance.approve)` |  | :id |

### parent

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/parent/children` | `requireRole([parent])` |  | — |
|  | GET | `/api/parent/children/:linkId` | `requireRole([parent])` |  | :linkId |
|  | GET | `/api/parent/children/:linkId/attendance` | `requireRole([parent])` |  | :linkId |
|  | GET | `/api/parent/children/:linkId/fees` | `requireRole([parent])` |  | :linkId |
|  | GET | `/api/parent/children/:linkId/report-card` | `requireRole([parent])` |  | :linkId |
|  | GET | `/api/parent/children/:linkId/results` | `requireRole([parent])` |  | :linkId |
|  | GET | `/api/parent/me` | `requireRole([parent])` |  | — |

### payroll

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/payroll` | `requireFinancePermission(payroll.view)` |  | query |
|  | GET | `/api/payroll/:id` | `requireFinancePermission(payroll.view)` |  | :id |
| ● | POST | `/api/payroll/disbursements/:id/confirm` | `requireFinancePermission(payroll.confirmDisbursement)` |  | :id, body |
|  | GET | `/api/payroll/employer-costs` | `requireFinancePermission(payroll.view)` |  | — |
| ● | PATCH | `/api/payroll/employer-costs` | `requireFinancePermission(financeConfig.manage)` |  | body |
|  | GET | `/api/payroll/fine-deductions` | `requireFinancePermission(fineDeduction.view)` |  | query |
| ● | POST | `/api/payroll/fine-deductions` | `requireFinancePermission(fineDeduction.record)` |  | body |
| ● | POST | `/api/payroll/fine-deductions/:id/approve` | `requireFinancePermission(fineDeduction.approve)` |  | :id |
| ● | POST | `/api/payroll/fine-deductions/:id/revoke` | `requireFinancePermission(fineDeduction.revoke)` |  | :id |
|  | GET | `/api/payroll/my-payslips` | signed-in user | own-data | — |
|  | GET | `/api/payroll/my-salary` | signed-in user | own-data | — |
| ● | POST | `/api/payroll/payments/:id/return` | `requireFinancePermission(payroll.confirmDisbursement)` |  | :id, body |
|  | GET | `/api/payroll/payslips/:id/download` | signed-in user | object-checked | :id |
|  | GET | `/api/payroll/remittances` | `requireFinancePermission(statutory.view)` |  | query |
| ● | POST | `/api/payroll/remittances/:id/pay` | `requireFinancePermission(statutory.pay)` |  | :id, body |
| ● | POST | `/api/payroll/run` | `requireFinancePermission(payroll.run)` |  | body |
|  | GET | `/api/payroll/run-window` | `requireFinancePermission(payroll.view)` |  | query |
| ● | POST | `/api/payroll/runs/:id/approve` | `requireFinancePermission(payroll.approve)` |  | :id |
| ● | POST | `/api/payroll/runs/:id/disbursements` | `requireFinancePermission(payroll.disburse)` |  | :id, body |
| ● | POST | `/api/payroll/runs/:id/discard` | `requireFinancePermission(payroll.run)` |  | :id |
| ● | POST | `/api/payroll/runs/:id/lock` | `requireFinancePermission(payroll.lock)` |  | :id |
|  | GET | `/api/payroll/runs/:id/lock-preview` | `requireFinancePermission(payroll.view)` |  | :id |
|  | GET | `/api/payroll/runs/:id/payout` | `requireFinancePermission(payroll.view)` |  | :id |
| ● | POST | `/api/payroll/runs/:id/payslip-pdfs` | `requireFinancePermission(payroll.run)` |  | :id |
| ● | POST | `/api/payroll/runs/:id/return` | `requireFinancePermission(payroll.approve)` |  | :id, body |
| ● | POST | `/api/payroll/runs/:id/rollback` | `requireFinancePermission(payroll.rollbackDecide)` |  | :id, body |
| ● | POST | `/api/payroll/runs/:id/rollback-reject` | `requireFinancePermission(payroll.rollbackDecide)` |  | :id, body |
| ● | POST | `/api/payroll/runs/:id/rollback-request` | `requireFinancePermission(payroll.rollback)` |  | :id, body |
| ● | POST | `/api/payroll/runs/:id/submit-for-approval` | `requireFinancePermission(payroll.run)` |  | :id |
| ● | POST | `/api/payroll/runs/:id/void` | `requireFinancePermission(payroll.void)` |  | :id, body |

### pendingActions

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/pending-actions` | signed-in user | own-data | query |
| ● | POST | `/api/pending-actions` | signed-in user | object-checked | body |
|  | GET | `/api/pending-actions/:id` | signed-in user | object-checked | :id |
| ● | PATCH | `/api/pending-actions/:id/approve` | `requireAnyPermission([student.approvePendingAction, class.approvePendingAction])` |  | :id, body |
| ● | PATCH | `/api/pending-actions/:id/cancel` | signed-in user | object-checked | :id |
| ● | PATCH | `/api/pending-actions/:id/reject` | `requireAnyPermission([student.approvePendingAction, class.approvePendingAction])` |  | :id, body |
|  | GET | `/api/pending-actions/counts` | `requireAnyPermission([student.approvePendingAction, class.approvePendingAction])` |  | — |
|  | GET | `/api/pending-actions/entity/:type/:id` | signed-in user | object-checked | :type, :id |
| ● | POST | `/api/pending-actions/expire-stale` | **none (public)** | cron-or-admin | — |

### placements

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
| ● | PATCH | `/api/placements/:id/approve` | `requirePermission(placement.verifyOutcome)` |  | :id |
| ● | PATCH | `/api/placements/:id/reject` | `requirePermission(placement.verifyOutcome)` |  | :id, body |
| ● | POST | `/api/placements/advisory` | `requirePermission(placement.view)` |  | body |
| ● | POST | `/api/placements/advisory/explain` | `requirePermission(placement.view)` |  | body |
|  | GET | `/api/placements/catalogue` | `requireAnyPermission([placement.view, placement.viewOwn])` |  | — |
|  | GET | `/api/placements/eligible` | `requireAnyPermission([placement.manage, placement.recordOutcome])` |  | query |
|  | GET | `/api/placements/me` | `requirePermission(placement.viewOwn)` |  | — |
| ● | POST | `/api/placements/me/claim` | `requirePermission(placement.recordOwnChoice)` |  | body |
|  | GET | `/api/placements/queue` | `requirePermission(placement.verifyOutcome)` |  | query |
|  | GET | `/api/placements/registry` | `requirePermission(placement.viewAnalytics)` |  | query |
| ● | POST | `/api/placements/staff-entry` | `requireAnyPermission([placement.manage, placement.recordOutcome])` |  | body |

### procurement

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/procurement/goods-receipts` | `requirePermission(procurement.receiveGoods)` |  | query |
| ● | POST | `/api/procurement/goods-receipts` | `requirePermission(procurement.receiveGoods)` |  | body |
| ● | POST | `/api/procurement/goods-receipts/:id/complete` | `requirePermission(procurement.receiveGoods)` |  | :id |
|  | GET | `/api/procurement/purchase-orders` | `requirePermission(procurement.managePurchaseOrders)` |  | query |
| ● | POST | `/api/procurement/purchase-orders` | `requirePermission(procurement.managePurchaseOrders)` |  | body |
| ● | POST | `/api/procurement/purchase-orders/:id/approve` | `requirePermission(procurement.managePurchaseOrders)` |  | :id |
| ● | POST | `/api/procurement/purchase-orders/:id/cancel` | `requirePermission(procurement.managePurchaseOrders)` |  | :id |
| ● | POST | `/api/procurement/purchase-orders/:id/close` | `requirePermission(procurement.managePurchaseOrders)` |  | :id, body |
| ● | POST | `/api/procurement/purchase-orders/:id/send` | `requirePermission(procurement.managePurchaseOrders)` |  | :id |
|  | GET | `/api/procurement/quotations` | `requirePermission(procurement.manageRFQ)` |  | query |
| ● | POST | `/api/procurement/quotations` | `requirePermission(procurement.manageRFQ)` |  | body |
| ● | POST | `/api/procurement/quotations/:id/reject` | `requirePermission(procurement.manageRFQ)` |  | :id |
| ● | POST | `/api/procurement/quotations/:id/select` | `requirePermission(procurement.manageRFQ)` |  | :id |
|  | GET | `/api/procurement/requisitions` | `requirePermission(procurement.viewRequisitions)` |  | query |
| ● | POST | `/api/procurement/requisitions` | `requirePermission(procurement.createRequisition)` |  | body |
| ● | POST | `/api/procurement/requisitions/:id/approve` | `requirePermission(procurement.reviewRequisition)` |  | :id, body |
| ● | POST | `/api/procurement/requisitions/:id/cancel` | `requirePermission(procurement.createRequisition)` |  | :id |
| ● | POST | `/api/procurement/requisitions/:id/reject` | `requirePermission(procurement.reviewRequisition)` |  | :id, body |
| ● | POST | `/api/procurement/requisitions/:id/return` | `requirePermission(procurement.reviewRequisition)` |  | :id, body |
| ● | POST | `/api/procurement/requisitions/:id/submit` | `requirePermission(procurement.createRequisition)` |  | :id |
|  | GET | `/api/procurement/rfqs` | `requirePermission(procurement.manageRFQ)` |  | query |
| ● | POST | `/api/procurement/rfqs` | `requirePermission(procurement.manageRFQ)` |  | body |
| ● | POST | `/api/procurement/rfqs/:id/close` | `requirePermission(procurement.manageRFQ)` |  | :id |
|  | GET | `/api/procurement/supplier-invoices` | `requirePermission(finance.manageSupplierInvoices)` |  | query |
| ● | POST | `/api/procurement/supplier-invoices` | `requirePermission(finance.manageSupplierInvoices)` |  | body |
|  | GET | `/api/procurement/supplier-invoices/:id` | `requirePermission(finance.manageSupplierInvoices)` |  | :id |
| ● | POST | `/api/procurement/supplier-invoices/:id/approve` | `requirePermission(finance.approveSupplierInvoices)` |  | :id, body |
| ● | POST | `/api/procurement/supplier-invoices/:id/dispute` | `requirePermission(finance.manageSupplierInvoices)` |  | :id, body |
| ● | POST | `/api/procurement/supplier-invoices/:id/match` | `requirePermission(finance.manageSupplierInvoices)` |  | :id |
| ● | POST | `/api/procurement/supplier-invoices/:id/void` | `requirePermission(finance.manageSupplierInvoices)` |  | :id, body |
|  | GET | `/api/procurement/supplier-invoices/ageing` | `requirePermission(finance.manageSupplierInvoices)` |  | — |
|  | GET | `/api/procurement/supplier-invoices/awaiting` | `requirePermission(finance.manageSupplierInvoices)` |  | — |
| ● | POST | `/api/procurement/supplier-payment-details/:id/approve` | `requirePermission(finance.approveSupplierInvoices)` |  | :id |
| ● | POST | `/api/procurement/supplier-payment-details/:id/retire` | `requirePermission(finance.manageSupplierInvoices)` |  | :id |
|  | GET | `/api/procurement/suppliers` | `requirePermission(procurement.manageSuppliers)` |  | — |
| ● | POST | `/api/procurement/suppliers` | `requirePermission(procurement.manageSuppliers)` |  | body |
|  | GET | `/api/procurement/suppliers/:id/payment-details` | `requirePermission(finance.manageSupplierInvoices)` |  | :id |
| ● | POST | `/api/procurement/suppliers/:id/payment-details` | `requirePermission(finance.manageSupplierInvoices)` |  | :id, body |

### promotion

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/promotion/:year` | `requireRole([admin, exam_officer, high_rank])` |  | :year |
| ● | POST | `/api/promotion/:year/commit` | `requireRole([admin, exam_officer, high_rank])` + `requirePermission(exam.runPromotionEngine)` |  | :year |
|  | GET | `/api/promotion/:year/eligibility` | `requireRole([admin, exam_officer, high_rank])` |  | :year |
| ● | POST | `/api/promotion/:year/preview` | `requireRole([admin, exam_officer, high_rank])` + `requireRole([admin, exam_officer, high_rank])` |  | :year |

### public

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/public/academic-advertisements` | **none (public)** | public-site | query |
|  | GET | `/api/public/academic-advertisements/:id` | **none (public)** | public-site | :id |
|  | GET | `/api/public/announcements` | **none (public)** | public-site | query |
|  | GET | `/api/public/announcements/:id` | **none (public)** | public-site | :id |
| ● | POST | `/api/public/contact` | **none (public)** | public-site | body |
|  | GET | `/api/public/events` | **none (public)** | public-site | query |
|  | GET | `/api/public/events/:id` | **none (public)** | public-site | :id |
|  | GET | `/api/public/fee-structure` | **none (public)** | public-site | query |
|  | GET | `/api/public/gallery` | **none (public)** | public-site | query |
|  | GET | `/api/public/leadership` | **none (public)** | public-site | — |
|  | GET | `/api/public/maneb-stats` | **none (public)** | public-site | query |
|  | GET | `/api/public/news` | **none (public)** | public-site | query |
|  | GET | `/api/public/news/:id` | **none (public)** | public-site | :id |
|  | GET | `/api/public/newsletter/confirm` | **none (public)** | public-site | query |
| ● | POST | `/api/public/newsletter/subscribe` | **none (public)** | public-site | body |
|  | GET | `/api/public/newsletter/unsubscribe` | **none (public)** | public-site | query |
| ● | POST | `/api/public/password-reset` | **none (public)** | public-site | body |
|  | GET | `/api/public/placement-stats` | **none (public)** | public-site | query |
|  | GET | `/api/public/placements` | **none (public)** | public-site | query |
|  | GET | `/api/public/school-info` | **none (public)** | public-site | — |

### reporting/academic

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/academic/assignments` | `requirePermission(report.viewClassPerformance)` |  | — |
|  | GET | `/api/reporting/academic/attention` | `requirePermission(report.viewClassPerformance)` |  | — |
|  | GET | `/api/reporting/academic/overview` | `requirePermission(report.viewClassPerformance)` |  | — |
|  | GET | `/api/reporting/academic/readiness` | `requirePermission(report.viewClassPerformance)` |  | — |
|  | GET | `/api/reporting/academic/students` | `requirePermission(report.viewClassPerformance)` |  | — |
|  | GET | `/api/reporting/academic/teaching` | `requirePermission(report.viewClassPerformance)` |  | — |

### reporting/admin

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/admin/adoption` | `requirePermission(userMgmt.viewActiveSessions)` |  | — |
|  | GET | `/api/reporting/admin/attention` | `requireAllPermissions([report.viewLoginAttempts, userMgmt.viewActiveSessions])` |  | — |
|  | GET | `/api/reporting/admin/governance` | `requirePermission(report.viewAuditLogs)` |  | query |
|  | GET | `/api/reporting/admin/operations` | `requireAnyPermission([report.viewSystemHealth, monitoring.view])` |  | — |
|  | GET | `/api/reporting/admin/overview` | `requireAllPermissions([report.viewLoginAttempts, userMgmt.viewActiveSessions])` |  | — |
|  | GET | `/api/reporting/admin/security` | `requirePermission(report.viewLoginAttempts)` |  | query |
|  | GET | `/api/reporting/admin/sessions` | `requirePermission(userMgmt.viewActiveSessions)` |  | query |

### reporting/admissions

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/admissions/attention` | `requireAllPermissions([report.viewAdmissionTrends, report.viewStudentRegistration])` |  | — |
|  | GET | `/api/reporting/admissions/enrollment` | `requirePermission(report.viewStudentRegistration)` |  | — |
|  | GET | `/api/reporting/admissions/overview` | `requireAllPermissions([report.viewAdmissionTrends, report.viewStudentRegistration])` |  | — |
|  | GET | `/api/reporting/admissions/pipeline` | `requirePermission(report.viewAdmissionTrends)` |  | query |

### reporting/attendance

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/attendance/attention` | `requireAnyPermission([report.viewAttendanceSummary, class.markAttendance])` |  | — |
|  | GET | `/api/reporting/attendance/overview` | `requireAnyPermission([report.viewAttendanceSummary, class.markAttendance])` |  | — |
|  | GET | `/api/reporting/attendance/report` | `requireAnyPermission([report.viewAttendanceSummary, class.markAttendance])` |  | — |

### reporting/exams

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/exams/attention` | `requireAnyPermission([exam.viewSchoolAnalytics, exam.viewClassAnalytics])` |  | — |
|  | GET | `/api/reporting/exams/maneb-status` | `requirePermission(report.viewSchoolPerformance)` |  | — |
|  | GET | `/api/reporting/exams/mark-completion` | `requireAnyPermission([exam.viewSchoolAnalytics, exam.viewClassAnalytics])` |  | — |
|  | GET | `/api/reporting/exams/overview` | `requireAnyPermission([exam.viewSchoolAnalytics, exam.viewClassAnalytics])` |  | — |
|  | GET | `/api/reporting/exams/pipeline` | `requireAnyPermission([exam.viewSchoolAnalytics, exam.viewClassAnalytics])` |  | — |
|  | GET | `/api/reporting/exams/workflow` | `requireAnyPermission([exam.viewSchoolAnalytics, exam.viewClassAnalytics])` |  | query |

### reporting/executive

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/executive/attention` | `requireAllPermissions([report.viewSchoolPerformance, report.viewFinanceSummary])` |  | — |
|  | GET | `/api/reporting/executive/overview` | `requireAllPermissions([report.viewSchoolPerformance, report.viewFinanceSummary])` |  | — |
|  | GET | `/api/reporting/executive/retention` | `requireAllPermissions([report.viewSchoolPerformance, report.viewFinanceSummary])` |  | — |

### reporting/finance

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/finance/aging` | `requirePermission(report.viewOutstandingBalances)` |  | — |
|  | GET | `/api/reporting/finance/attention` | `requirePermission(report.viewFinanceSummary)` |  | — |
|  | GET | `/api/reporting/finance/overview` | `requirePermission(report.viewFinanceSummary)` |  | — |
|  | GET | `/api/reporting/finance/payment-mix` | `requirePermission(report.viewFeeCollection)` |  | — |

### reporting/hr

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/hr/attention` | `requirePermission(report.viewHRReports)` |  | — |
|  | GET | `/api/reporting/hr/contracts` | `requirePermission(report.viewHRReports)` |  | — |
|  | GET | `/api/reporting/hr/leave` | `requirePermission(report.viewHRReports)` |  | query |
|  | GET | `/api/reporting/hr/loans` | `requirePermission(report.viewHRReports)` |  | — |
|  | GET | `/api/reporting/hr/overview` | `requirePermission(report.viewHRReports)` |  | — |
|  | GET | `/api/reporting/hr/promotions` | `requirePermission(report.viewHRReports)` |  | — |
|  | GET | `/api/reporting/hr/reviews` | `requirePermission(report.viewHRReports)` |  | — |
|  | GET | `/api/reporting/hr/teaching` | `requirePermission(report.viewHRReports)` |  | — |
|  | GET | `/api/reporting/hr/workforce` | `requirePermission(report.viewHRReports)` |  | — |

### reporting/library

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/library/attention` | `requirePermission(report.viewLibraryUsage)` |  | — |
|  | GET | `/api/reporting/library/circulation` | `requirePermission(report.viewLibraryUsage)` |  | query |
|  | GET | `/api/reporting/library/digital` | `requirePermission(report.viewLibraryUsage)` |  | query |
|  | GET | `/api/reporting/library/fines` | `requirePermission(report.viewLibraryUsage)` |  | query |
|  | GET | `/api/reporting/library/overview` | `requirePermission(report.viewLibraryUsage)` |  | — |
|  | GET | `/api/reporting/library/stock` | `requirePermission(report.viewLibraryUsage)` |  | query |

### reporting/operations

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/operations/assets` | `requirePermission(assets.viewInventoryReports)` |  | query |
|  | GET | `/api/reporting/operations/inventory` | `requirePermission(inventory.view)` |  | query |
|  | GET | `/api/reporting/operations/procurement-pipeline` | `requirePermission(procurement.reviewRequisition)` |  | query |
|  | GET | `/api/reporting/operations/procurement-value` | `requirePermission(procurement.reviewRequisition)` |  | query |
|  | GET | `/api/reporting/operations/stocktake-variance` | `requireAnyPermission([inventory.performStocktake, inventory.resolveVariance, procurement.reviewRequisition])` |  | — |
|  | GET | `/api/reporting/operations/stocktakes` | `requireAnyPermission([inventory.performStocktake, inventory.resolveVariance, procurement.reviewRequisition])` |  | query |

### reporting/student

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reporting/student/assignments` | `requirePermission(report.viewOwnPerformance)` |  | — |
|  | GET | `/api/reporting/student/attendance` | `requirePermission(report.viewOwnAttendance)` |  | — |
|  | GET | `/api/reporting/student/attention` | `requirePermission(report.viewOwnPerformance)` |  | — |
|  | GET | `/api/reporting/student/fees` | `requirePermission(report.viewOwnFeeStatement)` |  | — |
|  | GET | `/api/reporting/student/library` | `requirePermission(report.viewOwnPerformance)` |  | — |
|  | GET | `/api/reporting/student/overview` | `requirePermission(report.viewOwnPerformance)` |  | — |
|  | GET | `/api/reporting/student/placement` | `requirePermission(placement.viewOwn)` |  | — |
|  | GET | `/api/reporting/student/progress` | `requirePermission(report.viewOwnPerformance)` |  | — |

### reports

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/reports/academic` | `requirePermission(report.viewClassPerformance)` |  | — |
|  | GET | `/api/reports/admin` | `requirePermission(report.viewSystemHealth)` |  | — |
|  | GET | `/api/reports/audit` | `requirePermission(report.viewAuditLogs)` |  | query |
|  | GET | `/api/reports/exam-officer` | `requirePermission(report.viewSchoolPerformance)` |  | — |
|  | GET | `/api/reports/finance` | `requirePermission(report.viewFeeCollection)` |  | — |
|  | GET | `/api/reports/hr` | `requirePermission(report.viewHRReports)` |  | — |
|  | GET | `/api/reports/library` | `requirePermission(report.viewLibraryUsage)` |  | — |
|  | GET | `/api/reports/school` | `requirePermission(report.viewSchoolPerformance)` |  | — |
|  | GET | `/api/reports/student` | `requireAnyPermission(OWN_PERFORMANCE)` |  | — |

### search

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/search/fallback` | `requirePermission(search.globalSearch)` |  | query |

### sessions

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/sessions` | `requirePermission(userMgmt.viewActiveSessions)` |  | query |
|  | GET | `/api/sessions/:id/activity` | `requirePermission(userMgmt.viewActiveSessions)` |  | :id, query |
| ● | POST | `/api/sessions/:uid/force-logout` | `requirePermission(userMgmt.terminateSession)` |  | :uid |
|  | GET | `/api/sessions/summary` | `requirePermission(userMgmt.viewActiveSessions)` |  | — |

### settings

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/settings/:key` | signed-in user | object-checked | :key |
|  | GET | `/api/settings/academic-policy` | `requireRole([admin, high_rank])` |  | — |
| ● | PATCH | `/api/settings/academic-policy` | `requireRole([admin, high_rank])` |  | body |
|  | GET | `/api/settings/classroom` | `requireRole([academic, admin])` |  | — |
| ● | PATCH | `/api/settings/classroom` | `requireRole([academic, admin])` |  | body |
| ● | POST | `/api/settings/discover-photo/upload-ticket` | `requireRole([admin, hr, high_rank])` |  | body |
|  | GET | `/api/settings/exam` | `requireRole([admin, high_rank, exam_officer])` |  | — |
| ● | PATCH | `/api/settings/exam` | `requireRole([admin, high_rank])` |  | body |
|  | GET | `/api/settings/exam/ca-config` | signed-in user | reference-data | — |
|  | GET | `/api/settings/finance` | `requireRole([admin, finance])` |  | — |
| ● | PATCH | `/api/settings/finance` | `requireFinancePermission(financeConfig.manage)` |  | body |
|  | GET | `/api/settings/finance/rollout` | `requireRole([admin, finance, high_rank])` |  | — |
| ● | POST | `/api/settings/finance/rollout/:module/decision` | `requireRole([high_rank])` |  | :module, body |
| ● | POST | `/api/settings/finance/rollout/propose` | `requireRole([finance])` |  | body |
|  | GET | `/api/settings/grading-scales` | signed-in user | reference-data | — |
| ● | PATCH | `/api/settings/grading-scales` | `requireRole([admin, high_rank])` |  | body |
| ● | POST | `/api/settings/grading-scales/reset` | `requireRole([admin])` |  | body |
|  | GET | `/api/settings/hr` | `requireRole([admin, hr, high_rank])` |  | — |
| ● | PATCH | `/api/settings/hr` | `requireRole([admin, hr, high_rank])` |  | body |
|  | GET | `/api/settings/id-numbers` | `requireRole([admin, hr, high_rank])` |  | — |
| ● | PATCH | `/api/settings/id-numbers` | `requireRole([admin, hr, high_rank])` |  | body |
| ● | POST | `/api/settings/leadership-photo/upload-ticket` | `requireRole([admin, hr, high_rank])` |  | body |
|  | GET | `/api/settings/library` | `requireRole([admin, library])` |  | — |
| ● | PATCH | `/api/settings/library` | `requireRole([admin, library])` |  | body |
|  | GET | `/api/settings/notifications` | signed-in user | own-data | — |
| ● | PATCH | `/api/settings/notifications` | signed-in user | own-data | body |
|  | GET | `/api/settings/public` | signed-in user | reference-data | — |
|  | GET | `/api/settings/school` | `requireRole([admin, hr, high_rank])` |  | — |
| ● | PATCH | `/api/settings/school` | `requireRole([admin, hr, high_rank])` |  | body |
|  | GET | `/api/settings/system` | `requireRole([admin])` |  | — |
| ● | PATCH | `/api/settings/system` | `requireRole([admin])` |  | body |

### signatures

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
| ● | DELETE | `/api/signatures/me` | `requireRole([...SIGNERS])` |  | — |
|  | GET | `/api/signatures/me` | `requireRole([...SIGNERS])` |  | — |
| ● | PUT | `/api/signatures/me` | `requireRole([...SIGNERS])` |  | body |
| ● | PUT | `/api/signatures/settings` | `requireRole([admin, high_rank])` |  | body |

### stocktakes

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/stocktakes` | `requirePermission(inventory.performStocktake)` |  | query |
| ● | POST | `/api/stocktakes` | `requirePermission(inventory.performStocktake)` |  | body |
|  | GET | `/api/stocktakes/:id` | `requirePermission(inventory.performStocktake)` |  | :id |
| ● | POST | `/api/stocktakes/:id/complete` | `requirePermission(inventory.performStocktake)` |  | :id |
| ● | POST | `/api/stocktakes/:id/lines` | `requirePermission(inventory.performStocktake)` |  | :id, body |
| ● | POST | `/api/stocktakes/:id/start` | `requirePermission(inventory.performStocktake)` |  | :id |
| ● | POST | `/api/stocktakes/:id/variances/:varianceId/resolve` | `requirePermission(inventory.resolveVariance)` |  | :id, :varianceId, body |

### students

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/students` | `requirePermission(student.view)` |  | query |
| ● | POST | `/api/students` | `requirePermission(student.create)` |  | body |
| ● | DELETE | `/api/students/:id` | `requirePermission(student.softDelete)` |  | :id, body |
|  | GET | `/api/students/:id` | `requireAnyPermission([student.view, student.viewOwn])` |  | :id |
| ● | PATCH | `/api/students/:id` | `requirePermission(student.edit)` |  | :id, body |
|  | GET | `/api/students/:id/360/academics` | `requirePermission(student.view)` |  | :id |
|  | GET | `/api/students/:id/360/accounts` | `requireAnyPermission([student.viewFeeStatus, student.viewLibraryStatus])` |  | :id |
|  | GET | `/api/students/:id/360/care` | `requireAnyPermission([student.viewWelfare, student.viewRiskStatus])` |  | :id |
| ● | POST | `/api/students/:id/auth-resync` | `requirePermission(student.edit)` + `requireRole([admin])` |  | :id |
| ● | POST | `/api/students/:id/cases` | `requirePermission(student.manageCases)` |  | :id, body |
|  | GET | `/api/students/:id/exit-clearance` | `requirePermission(student.softDelete)` |  | :id |
|  | GET | `/api/students/:id/fee-gate` | `requireAnyPermission([student.viewFeeStatus, student.viewOwn])` |  | :id, query |
|  | GET | `/api/students/:id/guardians` | `requirePermission(student.view)` |  | :id |
| ● | POST | `/api/students/:id/guardians` | `requirePermission(student.edit)` |  | :id, body |
| ● | DELETE | `/api/students/:id/guardians/:guardianId` | `requirePermission(student.edit)` |  | :id, :guardianId |
| ● | PATCH | `/api/students/:id/guardians/:guardianId` | `requirePermission(student.edit)` |  | :id, :guardianId, body |
| ● | POST | `/api/students/:id/link-firebase-uid` | `requireRole([admin])` |  | :id, body |
| ● | POST | `/api/students/:id/photo` | `requirePermission(student.edit)` |  | :id, body |
| ● | POST | `/api/students/:id/photo/upload-ticket` | `requirePermission(student.edit)` |  | :id, body |
|  | GET | `/api/students/:id/placements` | `requirePermission(student.view)` |  | :id |
| ● | PATCH | `/api/students/:id/status` | `requirePermission(student.edit)` |  | :id, body |
|  | GET | `/api/students/:id/support-needs` | `requirePermission(student.viewWelfare)` |  | :id, query |
| ● | POST | `/api/students/:id/support-needs` | `requirePermission(student.editWelfare)` |  | :id, body |
| ● | PATCH | `/api/students/:id/support-needs/:needId` | `requirePermission(student.editWelfare)` |  | :id, :needId, body |
| ● | POST | `/api/students/:id/support-needs/:needId/end` | `requirePermission(student.editWelfare)` |  | :id, :needId, body |
|  | GET | `/api/students/:id/timeline` | `requirePermission(student.view)` |  | :id, query |
|  | GET | `/api/students/:id/welfare` | `requirePermission(student.viewWelfare)` |  | :id |
| ● | PATCH | `/api/students/:id/welfare` | `requirePermission(student.editWelfare)` |  | :id, body |
|  | GET | `/api/students/at-risk` | `requirePermission(student.viewRiskStatus)` |  | query |
| ● | POST | `/api/students/from-application/:applicationId` | `requirePermission(application.convertToStudent)` |  | :applicationId, body |
|  | GET | `/api/students/integrity-report` | `requirePermission(student.view)` + `requireRole([admin])` |  | — |
| ● | POST | `/api/students/integrity-report/reconcile` | `requirePermission(student.edit)` + `requireRole([admin])` |  | — |
|  | GET | `/api/students/me` | `requirePermission(student.viewOwn)` |  | — |
| ● | PATCH | `/api/students/me/registration` | `requirePermission(student.viewOwn)` |  | body |
|  | GET | `/api/students/retention-report` | `requirePermission(student.view)` + `requireRole([admin])` |  | — |
|  | GET | `/api/students/risk-summary` | `requirePermission(student.viewRiskStatus)` + `requireRole([admin, high_rank])` |  | — |
|  | GET | `/api/students/welfare-summary` | `requirePermission(student.viewWelfare)` |  | — |

### users

| M | Method | Path | Access | Declared policy | Client IDs |
|:-:|---|---|---|---|---|
|  | GET | `/api/users` | `requireRole([admin])` |  | query |
| ● | POST | `/api/users` | `requireRole([admin])` |  | body |
| ● | PATCH | `/api/users/:uid/disable` | `requireRole([admin])` |  | :uid, body |
| ● | POST | `/api/users/:uid/reset-password` | `requireRole([admin])` |  | :uid |
| ● | POST | `/api/users/me/clear-password-change-flag` | signed-in user | own-data | — |
|  | GET | `/api/users/me/notification-prefs` | signed-in user | own-data | — |
| ● | PATCH | `/api/users/me/notification-prefs` | signed-in user | own-data | body |
|  | GET | `/api/users/me/sex` | signed-in user | own-data | — |
| ● | PATCH | `/api/users/role` | `requireRole([admin])` |  | body |
