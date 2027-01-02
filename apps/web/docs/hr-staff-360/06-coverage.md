# HR and Staff 360: coverage

Two maps: every audit finding to the task that closes it, and every existing file that touches staff data to the phase that changes it. Since 30 December other plans also change many of these files; `docs/parallel-delivery/README.md` section 4 gives the order. Files under `server/services/analytics/`, `reports/` and the dashboards may have moved by the time a phase starts. The file list came from a search of `main` at `54d48b0` for staff, HR, leave, pay and teacher identifiers: 212 files.

## 1. Audit findings

"Proof" is the test that must pass, in the plan named.

### The GPT audit

| ID | Finding | Closed by |
|---|---|---|
| HR-01 | Termination leaves the login active | HR-0 T7 (at once), HR-5 T2 and T3 (scheduled) |
| HR-02 | Simultaneous leave requests exceed entitlement | HR-0 T6, HR-3 T1 and T3 |
| HR-03 | Simultaneous reviews corrupt balances | HR-0 T6, HR-3 T3 |
| HR-04 | Blocking conflicts do not block approval | HR-3 T3 (override needs a reason) |
| HR-05 | Staff creation can half-fail | HR-0 T5, HR-1 T3 and T4 |
| HR-06 | Email and phone not synced to the login | HR-0 T5, HR-1 T4 |
| HR-07 | Payroll picks staff by present status | HR-4 T3 and T4 |
| HR-08 | Employment details overwritten | HR-1 T1 to T3 |
| HR-09 | Permanent confused with full-time | HR-1 T1 (U-04) |
| HR-10 | Teacher checks differ between create and edit | HR-2 T4 |
| HR-11 | Profile returns every sensitive area at once | HR-1 T5 and T8 |
| HR-12 | Two kinds of department can drift | HR-1 T1 and T2 (required id, projected name) |
| HR-13 | Responsibilities can be deleted | HR-1 T5 (end date, row kept) |
| HR-14 | Promotions and reviews cannot be recorded | HR-7 |
| HR-15 | Leave rules lack dates and service periods | HR-3 T2 and T3 |
| HR-16 | Staff list has no paging | HR-1 T5 and T7 |
| HR-17 | Search index can drift | HR-0 T7, HR-1 T5 |
| HR-18 | Student role accepted for staff | HR-0 T2, HR-1 T1 |

### Found in this audit

| Finding | Closed by |
|---|---|
| HR can create admin and high_rank accounts | HR-0 T2 |
| HR can change their own pay | HR-0 T3, HR-4 T2 |
| Routes check role lists, not permissions; screens offer refused actions | HR-0 T3, HR-10 T4 (no `requireRole` in HR routes) |
| Permissions with nothing behind them (discipline, holidays, promotion, role assignment) | HR-8, HR-0 T10, HR-7, HR-1 T4; proven by HR-10 T4 |
| Role change drifts from the staff record | HR-0 T5, HR-1 T4 |
| Raw errors reach the browser | HR-0 T4 |
| Income tax bands out of date | HR-0 T9 |
| Employer pension defaults to 0; pension on all of gross | HR-0 T9, HR-4 T4 |
| Eid, substitute days and the Saturday after Good Friday missing | HR-0 T10 |
| Leave ignores holidays added in Settings | HR-0 T10 |
| Cover warning inverted | HR-0 T8, HR-3 T3 |
| Contract alerts fire only on the exact day | HR-0 T8, HR-10 T1 |
| Staff on leave miss contract, licence and staff announcements | HR-0 T8, HR-1 T10 |
| Leave actions leave no audit trail | HR-0 T6 |
| Nothing can set Suspended | HR-8 T2 |
| Payroll pays orphan salary rows, future joiners and suspended staff; a mid-month leaver gets nothing | HR-4 T1 and T3, HR-8 T2 |
| Admin approves leave without the permission | HR-0 T3 |
| A leaver can request a loan; pending leave stays approvable | HR-0 T7, HR-5 T3 |
| HR page opens on loans; stored codes and mixed date formats on screen; one long profile; salary saves without confirmation | HR-1 T6 to T8, HR-4 T5 |
| No retention rule | HR-10 T3 (applicants); staff and case periods wait for confirmation |

### Legal points

| Requirement | Where |
|---|---|
| Annual leave within six months | Carry-over expires 30 June (HR-3 T4) |
| Sick leave after 12 months with a certificate | HR-3 T3 |
| Maternity and paternity once in three years | HR-3 T3 |
| Written terms within one month | Joining checklist (HR-9 T4), signed contract attached (HR-2 T3) |
| Notice and hearing before a sanction | HR-8 T2 |
| Severance | Shown, not calculated (D-18, HR-5 T3) |
| Sensitive data kept apart and access recorded | HR-1 T5, HR-2 T2, HR-8 T2 |
| Three-year teaching licence | HR-2 T4, alerts HR-10 T1 |

Not covered by the system: breach notification within 72 hours (an office procedure), pension remittance and life cover (finance), an 18-day entitlement for a six-day week (a policy row in Settings).

## 2. Existing files

### 2.1 Named in a plan

| File | Phases |
|---|---|
| `prisma/schema.prisma` | HR-1, HR-2, HR-3, HR-4, HR-5, HR-6, HR-7, HR-8, HR-9, HR-10 |
| `app/(auth)/assets/page.tsx` | HR-1 |
| `app/(auth)/classes/page.tsx` | HR-1 |
| `app/(auth)/hr/[id]/page.tsx` | HR-0, HR-1, HR-2 |
| `app/(auth)/hr/page.tsx` | HR-0, HR-1, HR-6 |
| `app/(auth)/library/page.tsx` | HR-1 |
| `app/(auth)/reports/page.tsx` | HR-1, HR-10 |
| `app/(auth)/settings/page.tsx` | HR-1, HR-3, HR-6 |
| `app/(auth)/user-management/page.tsx` | HR-0, HR-1 |
| `app/(public)/leadership/page.tsx` | HR-1 |
| `app/api/cron/daily-tasks/route.ts` | HR-1, HR-3, HR-5, HR-6, HR-7, HR-10 |
| `app/api/files/[fileId]/route.ts` | HR-2, HR-9 |
| `components/classes/SubjectTeachersPanel.tsx` | HR-1 |
| `components/classes/TimetableSlotForm.tsx` | HR-1 |
| `components/dashboards/AcademicDashboard.tsx` | HR-1, HR-6 |
| `components/dashboards/HRDashboard.tsx` | HR-1, HR-3, HR-10 |
| `components/dashboards/LowerRankDashboard.tsx` | HR-1, HR-6 |
| `components/finances/payroll/MyPayTab.tsx` | HR-4 |
| `components/finances/payroll/PayrollWorkspace.tsx` | HR-4 |
| `components/finances/payroll/SalaryStructureTab.tsx` | HR-4 |
| `components/hr/LeaveConflictWarning.tsx` | HR-3 |
| `components/hr/StaffForm.tsx` | HR-0, HR-1 |
| `components/hr/StaffResponsibilities.tsx` | HR-1 |
| `components/hr/TerminateStaffModal.tsx` | HR-0, HR-5 |
| `components/reports/panels/HrPanels.tsx` | HR-1, HR-3, HR-7, HR-10 |
| `components/settings/HRDepartmentsSettings.tsx` | HR-1 |
| `components/settings/ProfileSettings.tsx` | HR-1 |
| `components/settings/finance/PaymentAccountsFacts.tsx` | HR-1 |
| `components/shared/AddUserTypeDialog.tsx` | HR-0, HR-1 |
| `components/shared/GlobalSearch.tsx` | HR-1 |
| `components/shared/StaffSelect.tsx` | HR-1 |
| `components/shared/TeacherSelect.tsx` | HR-1 |
| `components/shared/WelcomeHeader.tsx` | HR-1 |
| `hooks/useAnalytics.ts` | HR-1 |
| `hooks/useHR.ts` | HR-1 |
| `hooks/useMySex.ts` | HR-1 |
| `hooks/usePayroll.ts` | HR-4 |
| `hooks/usePayrollPayments.ts` | HR-4 |
| `hooks/usePublic.ts` | HR-1 |
| `hooks/useSettings.ts` | HR-1, HR-3 |
| `lib/__tests__/storage.test.ts` | HR-2 |
| `lib/api-client.ts` | HR-1, HR-3, HR-4 |
| `lib/hills/attention.ts` | HR-1, HR-10 |
| `proxy.ts` | HR-9 |
| `server/__integration__/financeClaims.itest.ts` | HR-0, HR-4 |
| `server/jobs/contractExpiryJob.ts` | HR-0, HR-1, HR-10 |
| `server/jobs/overdueLibraryJob.ts` | HR-1 |
| `server/jobs/reconciliationOverdueJob.ts` | HR-1 |
| `server/lib/selfReview.ts` | HR-1 |
| `server/routes/__tests__/financeAccess.test.ts` | HR-0, HR-4 |
| `server/routes/__tests__/hrRouteOrder.test.ts` | HR-0, HR-1 |
| `server/routes/algoliaAdmin.ts` | HR-1 |
| `server/routes/analytics.ts` | HR-1 |
| `server/routes/announcements.ts` | HR-1 |
| `server/routes/assets.ts` | HR-1 |
| `server/routes/calendar.ts` | HR-1, HR-3 |
| `server/routes/finances.ts` | HR-1 |
| `server/routes/hr.ts` | HR-0, HR-1 |
| `server/routes/payroll.ts` | HR-4 |
| `server/routes/public.ts` | HR-1, HR-9 |
| `server/routes/settings.ts` | HR-1, HR-3 |
| `server/services/__tests__/approvalParity.test.ts` | HR-4 |
| `server/services/__tests__/payrollLockService.test.ts` | HR-4 |
| `server/services/accountMappingService.ts` | HR-1 |
| `server/services/algoliaService.ts` | HR-1 |
| `server/services/analytics/adminAnalytics.ts` | HR-1 |
| `server/services/analytics/examAnalytics.ts` | HR-1 |
| `server/services/analytics/hrAnalytics.ts` | HR-1, HR-3, HR-7, HR-10 |
| `server/services/analytics/hrLogic.ts` | HR-3, HR-10 |
| `server/services/analytics/operationsAnalytics.ts` | HR-1 |
| `server/services/analyticsService.ts` | HR-1, HR-3 |
| `server/services/announcementService.ts` | HR-0, HR-1 |
| `server/services/approvals/helpers.ts` | HR-1 |
| `server/services/approvals/hrAdapters.ts` | HR-1, HR-3, HR-4, HR-7 |
| `server/services/approvals/registryAdapters.ts` | HR-1, HR-4 |
| `server/services/assetService.ts` | HR-1 |
| `server/services/assignmentService.ts` | HR-1 |
| `server/services/cashCountService.ts` | HR-1 |
| `server/services/classService.ts` | HR-1, HR-6 |
| `server/services/controlCentreService.ts` | HR-1 |
| `server/services/financialAccountService.ts` | HR-1 |
| `server/services/fineDeductionService.ts` | HR-1 |
| `server/services/hrService.ts` | HR-0, HR-1, HR-3, HR-4, HR-5, HR-7 |
| `server/services/leaveConflictService.ts` | HR-0, HR-3 |
| `server/services/libraryFinePaymentService.ts` | HR-1 |
| `server/services/libraryService.ts` | HR-1 |
| `server/services/libraryWorkflowService.ts` | HR-1 |
| `server/services/loanStatementPdf.ts` | HR-1 |
| `server/services/locationService.ts` | HR-1 |
| `server/services/mappingService.ts` | HR-1 |
| `server/services/monitoringService.ts` | HR-1 |
| `server/services/paymentVerificationService.ts` | HR-1 |
| `server/services/payrollLockService.ts` | HR-4 |
| `server/services/payrollService.ts` | HR-0, HR-1, HR-3, HR-4 |
| `server/services/payrollSupport.ts` | HR-4 |
| `server/services/pdfBranding.ts` | HR-1 |
| `server/services/pendingActionService.ts` | HR-1 |
| `server/services/placementService.ts` | HR-1 |
| `server/services/receiptService.ts` | HR-1, HR-4 |
| `server/services/repairService.ts` | HR-1, HR-4 |
| `server/services/reportService.ts` | HR-1, HR-3 |
| `server/services/sessionService.ts` | HR-1 |
| `server/services/settingsService.ts` | HR-1 |
| `server/services/staffLoanService.ts` | HR-4 |
| `server/services/userManagementService.ts` | HR-0, HR-1 |
| `test/security/accessPolicy.ts` | HR-0, HR-1, HR-2, HR-3, HR-4, HR-5, HR-6, HR-7, HR-8, HR-9 |
| `packages/shared/constants/approvals.ts` | HR-4, HR-7 |
| `packages/shared/constants/audit.ts` | HR-1 |
| `packages/shared/schemas/admin.ts` | HR-1 |
| `packages/shared/schemas/announcement.ts` | HR-1 |
| `packages/shared/schemas/hr.ts` | HR-0, HR-1, HR-5 |
| `packages/shared/types/api.ts` | HR-1, HR-5 |
| `packages/shared/types/permissions.ts` | HR-0, HR-1, HR-4, HR-6, HR-7, HR-8, HR-9 |
| `packages/shared/types/reporting-hr.ts` | HR-1, HR-7, HR-10 |
| `packages/shared/types/settings.ts` | HR-0, HR-3, HR-6, HR-10 |
| `packages/shared/utils/leave.ts` | HR-0 |
| `packages/shared/utils/retirement.ts` | HR-0 |

### 2.2 Handled without being named in a plan task

| File | Phase | Why |
|---|---|---|
| `app/api/cron/contract-alerts/route.ts` | HR-10 | Deleted with its folder; the daily job covers alerts |
| `components/finances/DebtsLoansTab.tsx` | none | Loan routes do not move |
| `components/finances/LibraryFinesTab.tsx` | none | Reads names from library data |
| `components/finances/payroll/FineDeductionsTab.tsx` | none | Permission unchanged |
| `components/hr/LoanMoneyActions.tsx` | none | Loan routes do not move |
| `lib/tempPassword.ts` | HR-1 | Reused by accountService, unchanged |
| `server/middleware/verifyPermission.ts` | none | Used as is by the new routes |
| `server/templates/emails/contract-alert.ts` | HR-10 | Template widened to every alert kind |

### 2.3 Existing tests (47 files)

These build staff, salary or leave fixtures or mention them. The phase that changes a model fixes the fixtures it breaks, keeping each assertion: HR-1 (staff shape), HR-3 (leave balances), HR-4 (salary tables). None is deleted or skipped.

`superUser.test.ts`, `PaymentAccounts.test.tsx`, `exportFilters.test.ts`, `parentFence.test.ts`, `cashCounts.itest.ts`, `libraryFinePayments.itest.ts`, `libraryFineSelfService.itest.ts`, `libraryFines.itest.ts`, `payrollP5.itest.ts`, `reconciliationOverdueJob.test.ts`, `libraryFinePaymentRoutes.test.ts`, `libraryFineSelfServiceRoutes.test.ts`, `routeContract.test.ts`, `accountMappingService.test.ts`, `accountTransferService.test.ts`, `assetAdvanceService.test.ts`, `assignmentService.test.ts`, `budgetService.test.ts`, `cashCountService.test.ts`, `controlCentreService.test.ts`, `expensePaymentService.test.ts`, `fakeAssignmentDb.ts`, `financeClaims.test.ts`, `financeSegregation.test.ts`, `financeV2Flags.test.ts`, `financialAccountService.test.ts`, `fineDeductionService.test.ts`, `libraryFineAssessment.test.ts`, `libraryFinePayments.test.ts`, `libraryFineReports.test.ts`, `libraryFineSelfService.test.ts`, `libraryFineWaivers.test.ts`, `libraryReturn.test.ts`, `loanStatementPdf.test.ts`, `openingBalanceService.test.ts`, `p5MoneyServices.test.ts`, `paymentVerificationService.test.ts`, `payrollApprovalService.lockBalance.test.ts`, `reconciliationSignOffService.test.ts`, `repairService.test.ts`, `staffLoanMath.test.ts`, `supplierInvoiceService.test.ts`, `examLogic.test.ts`, `examWorkflowReport.test.ts`, `operationsReconciliation.test.ts`, `cashControlAdapters.test.ts`, `registryAdapters.test.ts`.

### 2.4 Checked, no planned change (40 files)

They use teacher uids, names, permission keys or loan data in ways these changes keep working: uid and name lookups still resolve for staff who have a login, and a person without one cannot be a teacher. `typecheck` in HR-1 T10 is the backstop.

`app/(auth)/announcements/page.tsx`, `app/(auth)/applications/page.tsx`, `app/(auth)/classes/[id]/page.tsx`, `components/reports/panels/ExamPanels.tsx`, `components/settings/SchoolIdentitySettings.tsx`, `components/settings/finance/PaymentAccountsForm.tsx`, `components/settings/finance/PaymentAccountsFormModel.ts`, `components/shared/SearchableSelect.tsx`, `hooks/useClasses.ts`, `hooks/useFinances.ts`, `hooks/useFinancialAccounts.ts`, `hooks/useLibrary.ts`, `lib/algolia.ts`, `lib/exportFilters.ts`, `lib/pushTopics.ts`, `server/lib/calendarVisibility.ts`, `server/routes/classes.ts`, `server/routes/library.ts`, `server/routes/reporting/attendance.ts`, `server/routes/reporting/exams.ts`, `server/services/analytics/academicAnalytics.ts`, `server/services/analytics/attendanceAnalytics.ts`, `server/services/analytics/examLogic.ts`, `server/services/analytics/libraryAnalytics.ts`, `server/services/approvals/academicAdapters.ts`, `server/services/approvals/libraryAdapters.ts`, `server/services/attendanceService.ts`, `server/services/reconciliationService.ts`, `server/services/repairRules.ts`, `server/services/reportCardService.ts`, `server/services/staffLoanMath.ts`, `server/services/studentService.ts`, `test/security/docGen.ts`, `packages/shared/constants/superUser.ts`, `packages/shared/schemas/assets.ts`, `packages/shared/schemas/finance.ts`, `packages/shared/schemas/library.ts`, `packages/shared/schemas/student.ts`, `packages/shared/types/reporting-exams.ts`, `packages/shared/types/roles.ts`.
