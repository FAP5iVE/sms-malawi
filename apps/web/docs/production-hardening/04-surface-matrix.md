# Part 4: Surface coverage matrix

> **30 Dec:** the task tags below (M0 to M6) say where a finding belongs by module. Where `docs/parallel-delivery/README.md` gives the file or screen to another lane, that lane does the work to Part 2's standards and it leaves this plan. The "overlap" column predates the merge of `feat/student-360`.

Generated from `main` @ 54d48b0 on 28 Dec 2026 by an AST scan, so no file in scope is skipped. **Counts are candidates for a person to judge, not confirmed defects** (a `MWK` count includes correct uses that only need the shared formatter; "No error state" is a heuristic). Excluded: tests, stories, `components/ui` (primitives, covered by F-4/F-5), seed scripts (git-ignored, not in the repo).

**Task:** M0 shared shell and everything not owned by one module, M1 finance and approvals, M2 students and academics, M3 reports and monitoring, M4 HR, library, assets, M5 admissions, guardians, placements, communication, admin, M6 public site, documents, email. **Branch:** `overlap` = an unmerged branch also edits this file. Nothing is merged by this work; Part 7 lists the line ranges to leave alone. Checked 28 Dec 2026 against all unmerged branches.

## 1. Screens (every page.tsx)

| Route | Task | Branch | Error boundary today | Verify states |
|---|---|---|---|---|
| `/announcements` (auth) | M5 | free | none | loading, empty, filtered, error, forbidden, success |
| `/applications/[id]` (auth) | M5 | free | none | loading, empty, filtered, error, forbidden, success |
| `/applications` (auth) | M5 | overlap | none | loading, empty, filtered, error, forbidden, success |
| `/approvals` (auth) | M1 | free | none | loading, empty, filtered, error, forbidden, success |
| `/assets` (auth) | M4 | free | none | loading, empty, filtered, error, forbidden, success |
| `/attendance` (auth) | M2 | overlap | none | loading, empty, filtered, error, forbidden, success |
| `/calendar` (auth) | M5 | free | none | loading, empty, filtered, error, forbidden, success |
| `/classes/[id]` (auth) | M2 | free | none | loading, empty, filtered, error, forbidden, success |
| `/classes` (auth) | M2 | overlap | none | loading, empty, filtered, error, forbidden, success |
| `/dashboard` (auth) | M3 | free | none | loading, empty, filtered, error, forbidden, success |
| `/exams` (auth) | M2 | free | none | loading, empty, filtered, error, forbidden, success |
| `/finances` (auth) | M1 | free | none | loading, empty, filtered, error, forbidden, success |
| `/gallery-admin` (auth) | M6 | free | none | loading, empty, filtered, error, forbidden, success |
| `/guardians` (auth) | M5 | free | none | loading, empty, filtered, error, forbidden, success |
| `/hr/[id]` (auth) | M4 | free | none | loading, empty, filtered, error, forbidden, success |
| `/hr` (auth) | M4 | free | none | loading, empty, filtered, error, forbidden, success |
| `/library` (auth) | M4 | free | none | loading, empty, filtered, error, forbidden, success |
| `/monitoring` (auth) | M3 | overlap | none | loading, empty, filtered, error, forbidden, success |
| `/placements` (auth) | M5 | free | none | loading, empty, filtered, error, forbidden, success |
| `/reports` (auth) | M3 | overlap | none | loading, empty, filtered, error, forbidden, success |
| `/settings` (auth) | M5 | free | none | loading, empty, filtered, error, forbidden, success |
| `/students/[id]` (auth) | M2 | overlap | none | loading, empty, filtered, error, forbidden, success |
| `/students` (auth) | M2 | overlap | none | loading, empty, filtered, error, forbidden, success |
| `/timetable` (auth) | M2 | free | none | loading, empty, filtered, error, forbidden, success |
| `/user-management` (auth) | M5 | free | none | loading, empty, filtered, error, forbidden, success |
| `/parent/[linkId]` (parent) | M5 | free | none | loading, empty, filtered, error, forbidden, success |
| `/parent` (parent) | M5 | free | none | loading, empty, filtered, error, forbidden, success |
| `/academic-advertisements/[id]` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/academic-advertisements` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/academics` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/admissions` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/apply` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/change-password` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/complete-registration` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/events/[id]` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/events` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/forgot-password` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/gallery` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/leadership` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/login` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/news/[id]` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/news` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/notices/[id]` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/notices` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/placement-results` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/privacy` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/reset-password` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/student-life` (public) | M6 | free | none | loading, empty, error, unconfigured |
| `/terms` (public) | M6 | free | none | loading, empty, error, unconfigured |

## 2. UI files: pages and layouts (78 files)

| File | Task | Branch | Tells | Fields without label | No error state | MWK/money calls | Date calls | Browser dialogs | Visual review |
|---|---|---|---|---|---|---|---|---|---|
| `app/(auth)/announcements/page.tsx` | M5 | free |  |  |  |  | 2 |  |  |
| `app/(auth)/applications/[id]/page.tsx` | M5 | free |  |  |  |  | 2 |  |  |
| `app/(auth)/applications/page.tsx` | M5 | overlap |  |  | check |  | 1 |  |  |
| `app/(auth)/assets/page.tsx` | M4 | free |  | 2 |  | 6 | 4 |  |  |
| `app/(auth)/attendance/page.tsx` | M2 | overlap |  |  | check |  |  |  |  |
| `app/(auth)/classes/page.tsx` | M2 | overlap |  |  | check |  |  |  |  |
| `app/(auth)/dashboard/page.tsx` | M3 | free |  |  |  |  | 1 |  |  |
| `app/(auth)/exams/page.tsx` | M2 | free |  |  | check |  | 3 |  |  |
| `app/(auth)/finances/page.tsx` | M1 | free |  |  |  | 4 |  |  |  |
| `app/(auth)/gallery-admin/page.tsx` | M6 | free |  |  |  |  |  |  | 1 |
| `app/(auth)/hr/[id]/page.tsx` | M4 | free |  | 1 |  | 7 | 5 |  |  |
| `app/(auth)/hr/page.tsx` | M4 | free |  | 5 |  | 16 | 2 |  |  |
| `app/(auth)/layout.tsx` | M0 | free |  |  | check |  |  |  |  |
| `app/(auth)/library/page.tsx` | M4 | free | 1 | 2 |  | 11 | 6 | 3 |  |
| `app/(auth)/monitoring/page.tsx` | M3 | overlap |  |  | check |  |  |  |  |
| `app/(auth)/placements/page.tsx` | M5 | free |  |  | check |  |  |  |  |
| `app/(auth)/reports/page.tsx` | M3 | overlap |  |  | check | 21 | 21 |  |  |
| `app/(auth)/settings/_components/HolidaysManager.tsx` | M5 | free |  | 3 |  |  |  |  |  |
| `app/(auth)/students/[id]/page.tsx` | M2 | overlap |  |  |  | 1 | 2 |  |  |
| `app/(auth)/timetable/page.tsx` | M2 | free |  |  | check |  |  |  |  |
| `app/(auth)/user-management/page.tsx` | M5 | free | 2 | 1 | check |  | 3 |  |  |
| `app/(public)/academic-advertisements/[id]/page.tsx` | M6 | free |  |  | check |  |  |  |  |
| `app/(public)/academic-advertisements/page.tsx` | M6 | free |  |  | check |  |  |  |  |
| `app/(public)/academics/page.tsx` | M6 | free | 1 |  | check |  |  |  |  |
| `app/(public)/admissions/page.tsx` | M6 | free |  |  | check | 3 | 1 |  |  |
| `app/(public)/apply/page.tsx` | M6 | free | 3 | 1 |  |  |  |  |  |
| `app/(public)/complete-registration/page.tsx` | M6 | free | 2 |  |  |  | 1 |  |  |
| `app/(public)/events/[id]/page.tsx` | M6 | free |  |  | check |  |  |  |  |
| `app/(public)/events/page.tsx` | M6 | free |  |  | check |  | 2 |  |  |
| `app/(public)/gallery/page.tsx` | M6 | free |  |  | check |  |  |  |  |
| `app/(public)/leadership/page.tsx` | M6 | free |  |  | check |  |  |  |  |
| `app/(public)/news/[id]/page.tsx` | M6 | free |  |  | check |  |  |  |  |
| `app/(public)/news/page.tsx` | M6 | free |  |  | check |  |  |  |  |
| `app/(public)/notices/[id]/page.tsx` | M6 | free |  |  | check |  |  |  |  |
| `app/(public)/notices/page.tsx` | M6 | free |  |  | check |  |  |  |  |
| `app/(public)/page.tsx` | M6 | free |  | 5 | check |  | 1 |  | 4 |
| `app/(public)/placement-results/page.tsx` | M2 | free |  |  | check |  |  |  |  |
| `app/(public)/privacy/page.tsx` | M6 | free | 5 |  |  |  |  |  |  |
| `app/(public)/terms/layout.tsx` | M2 | free | 1 |  |  |  |  |  |  |
| `app/(public)/terms/page.tsx` | M2 | free | 12 |  |  |  |  |  |  |

**No scanner signal (38). Still read once for copy and states in the named task:** `app/(auth)/approvals/page.tsx` M1; `app/(auth)/calendar/page.tsx` M5; `app/(auth)/classes/[id]/page.tsx` M2; `app/(auth)/guardians/page.tsx` M5; `app/(auth)/settings/page.tsx` M5; `app/(auth)/students/page.tsx` (overlap) M2; `app/(parent)/layout.tsx` M5; `app/(parent)/parent/[linkId]/page.tsx` M5; `app/(parent)/parent/page.tsx` M5; `app/(public)/academic-advertisements/[id]/layout.tsx` M6; `app/(public)/academic-advertisements/layout.tsx` M6; `app/(public)/academics/layout.tsx` M6; `app/(public)/admissions/layout.tsx` M6; `app/(public)/apply/layout.tsx` M6; `app/(public)/change-password/layout.tsx` M6; `app/(public)/change-password/page.tsx` M6; `app/(public)/events/[id]/layout.tsx` M6; `app/(public)/events/layout.tsx` M6; `app/(public)/forgot-password/layout.tsx` M6; `app/(public)/forgot-password/page.tsx` M6; `app/(public)/gallery/layout.tsx` M6; `app/(public)/layout.tsx` M6; `app/(public)/leadership/layout.tsx` M6; `app/(public)/login/layout.tsx` M6; `app/(public)/login/page.tsx` M6; `app/(public)/news/[id]/layout.tsx` M6; `app/(public)/news/layout.tsx` M6; `app/(public)/notices/[id]/layout.tsx` M6; `app/(public)/notices/layout.tsx` M6; `app/(public)/placement-results/layout.tsx` M2; `app/(public)/privacy/layout.tsx` M6; `app/(public)/reset-password/layout.tsx` M6; `app/(public)/reset-password/page.tsx` M6; `app/(public)/student-life/layout.tsx` M2; `app/(public)/student-life/page.tsx` M2; `app/global-error.tsx` M0; `app/layout.tsx` M0; `app/not-found.tsx` M0

## 3. UI files: components (263 files)

| File | Task | Branch | Tells | Fields without label | No error state | MWK/money calls | Date calls | Browser dialogs | Visual review |
|---|---|---|---|---|---|---|---|---|---|
| `components/approvals/ApprovalCard.tsx` | M1 | free |  |  |  | 1 |  |  |  |
| `components/approvals/ApprovalDetailDialog.tsx` | M1 | overlap |  |  |  | 1 |  |  |  |
| `components/approvals/approvalDisplay.tsx` | M1 | free |  |  |  | 2 | 3 |  |  |
| `components/assets/AdvanceDialogsV2.tsx` | M4 | free |  |  | check | 2 |  |  |  |
| `components/assets/InventoryOperationsTab.tsx` | M4 | free |  | 10 |  |  | 1 |  |  |
| `components/assets/LocationsTab.tsx` | M4 | free |  | 10 |  |  |  |  |  |
| `components/assets/StocktakesTab.tsx` | M4 | free |  | 3 | check |  |  |  |  |
| `components/calendar/MobileCalendarView.tsx` | M5 | free |  | 1 |  |  |  |  |  |
| `components/classes/AssignmentForm.tsx` | M2 | free |  | 6 |  |  |  | 1 |  |
| `components/classes/ClassSubjectsField.tsx` | M2 | free |  |  | check |  |  |  |  |
| `components/classes/TimetableSlotForm.tsx` | M2 | free |  |  | check |  |  |  |  |
| `components/dashboards/AdminDashboard.tsx` | M3 | free |  |  |  |  | 1 |  |  |
| `components/dashboards/DashboardIntro.tsx` | M3 | free |  |  |  |  | 1 |  |  |
| `components/dashboards/DashboardSections.tsx` | M3 | free |  |  |  |  | 1 |  |  |
| `components/dashboards/ExamOfficerDashboard.tsx` | M2 | free |  |  |  |  | 1 |  |  |
| `components/dashboards/FinanceDashboard.tsx` | M1 | free |  |  | check |  |  |  |  |
| `components/dashboards/HRDashboard.tsx` | M3 | free |  |  |  |  | 2 |  |  |
| `components/dashboards/LowerRankDashboard.tsx` | M3 | free |  |  |  |  | 2 |  |  |
| `components/dashboards/StudentDashboard.tsx` | M2 | overlap |  |  |  | 2 |  |  |  |
| `components/exams/ExamForm.tsx` | M2 | free |  |  | check |  |  |  |  |
| `components/exams/ManebPanel.tsx` | M2 | free |  | 1 | check |  |  |  |  |
| `components/exams/ManebRegistrationPanel.tsx` | M2 | free |  | 6 |  |  |  |  |  |
| `components/exams/MarksEntrySheet.tsx` | M2 | free |  |  | check |  | 1 |  |  |
| `components/exams/PromotionEngine.tsx` | M2 | overlap |  | 2 |  |  |  |  |  |
| `components/exams/ReportCardGenerator.tsx` | M2 | free |  | 1 |  |  |  |  |  |
| `components/exams/ResultsReleaseWorkflow.tsx` | M2 | free |  |  |  | 1 | 2 |  |  |
| `components/finances/AccountingLedgerTab.tsx` | M1 | free |  | 3 |  | 4 | 1 |  |  |
| `components/finances/BudgetTab.tsx` | M1 | free | 1 |  |  | 9 |  | 1 |  |
| `components/finances/BudgetWindowsPanel.tsx` | M1 | free |  |  |  |  | 2 |  |  |
| `components/finances/BulkInvoiceGenerator.tsx` | M1 | free |  | 2 |  | 11 |  |  |  |
| `components/finances/CashbookTab.tsx` | M1 | free |  |  |  | 11 | 1 |  |  |
| `components/finances/ControlCentreTab.tsx` | M1 | free |  |  |  |  | 1 |  |  |
| `components/finances/CreditsRefundsTab.tsx` | M1 | free |  | 1 | check | 7 | 1 |  |  |
| `components/finances/DebtsLoansTab.tsx` | M1 | free |  |  |  | 6 |  |  |  |
| `components/finances/ExpensePaymentDialog.tsx` | M1 | free |  |  | check | 2 |  |  |  |
| `components/finances/ExpensePaymentsPanel.tsx` | M1 | free |  |  | check | 2 |  | 1 |  |
| `components/finances/ExpensesTab.tsx` | M1 | free |  | 2 |  | 3 |  |  |  |
| `components/finances/FeeCollectionRadial.tsx` | M1 | free |  |  | check |  |  |  |  |
| `components/finances/FeeStructureTab.tsx` | M1 | free |  |  |  | 1 |  |  |  |
| `components/finances/FinanceFeeStructureTab.tsx` | M1 | free |  | 2 | check | 8 |  |  | 1 |
| `components/finances/FixedAssetsTab.tsx` | M1 | free |  |  |  |  | 1 |  |  |
| `components/finances/ForecastPanel.tsx` | M1 | free |  | 1 |  | 5 |  |  |  |
| `components/finances/IncomeExpenseChart.tsx` | M1 | free |  |  |  | 1 |  |  |  |
| `components/finances/InstallmentPanel.tsx` | M1 | free |  |  |  | 5 | 1 |  |  |
| `components/finances/InvoiceNotes.tsx` | M1 | free |  | 1 | check |  |  |  |  |
| `components/finances/InvoicesTab.tsx` | M1 | free |  | 3 |  | 35 | 5 |  |  |
| `components/finances/LedgerStatements.tsx` | M1 | free |  |  |  | 2 | 1 |  |  |
| `components/finances/LibraryFinesTab.tsx` | M1 | free |  |  |  | 22 | 1 |  |  |
| `components/finances/PaymentVerification.tsx` | M1 | free |  |  |  | 9 | 1 |  |  |
| `components/finances/ProcurementWorkspace.tsx` | M1 | free |  | 31 |  | 2 |  | 2 |  |
| `components/finances/ReconciliationTab.tsx` | M1 | free |  |  |  | 18 | 2 |  |  |
| `components/finances/RepairConsoleTab.tsx` | M1 | overlap |  |  |  |  | 5 |  |  |
| `components/finances/ReportsExportPanel.tsx` | M1 | free |  |  |  | 2 | 1 |  |  |
| `components/finances/ScholarshipTab.tsx` | M1 | free |  |  | check | 2 |  |  |  |
| `components/finances/SponsorRefundsPanel.tsx` | M1 | free |  | 1 | check | 3 | 1 |  |  |
| `components/finances/SponsorsTab.tsx` | M1 | free |  |  | check | 13 | 1 |  |  |
| `components/finances/StudentPortalStatementTab.tsx` | M1 | free | 1 |  | check | 5 | 3 |  |  |
| `components/finances/SupplierInvoicesTab.tsx` | M1 | free |  |  | check | 3 |  | 1 |  |
| `components/finances/TransfersTab.tsx` | M1 | free |  |  |  | 13 | 2 |  |  |
| `components/finances/payroll/FineDeductionsTab.tsx` | M1 | free |  |  |  | 3 |  |  |  |
| `components/finances/payroll/MyPayTab.tsx` | M1 | free |  | 1 | check | 18 |  |  |  |
| `components/finances/payroll/PayrollInsightsTab.tsx` | M1 | free |  | 1 | check | 4 |  |  |  |
| `components/finances/payroll/PayrollPayoutPanel.tsx` | M1 | free |  | 1 |  | 5 |  |  |  |
| `components/finances/payroll/PayrollRunExtras.tsx` | M1 | free |  | 1 | check | 7 |  |  |  |
| `components/finances/payroll/PayrollRunsTab.tsx` | M1 | free |  | 5 | check | 19 |  |  |  |
| `components/finances/payroll/PayrollSettingsTab.tsx` | M1 | free |  | 8 |  |  |  |  |  |
| `components/finances/payroll/RemittancesTab.tsx` | M1 | free |  |  |  | 4 |  |  |  |
| `components/finances/payroll/SalaryStructureTab.tsx` | M1 | free |  | 7 |  | 4 |  |  |  |
| `components/guardians/GuardianAccessLogTab.tsx` | M5 | free |  |  |  |  | 1 |  |  |
| `components/guardians/GuardianLinkCard.tsx` | M5 | free |  |  |  |  | 1 |  |  |
| `components/hr/LeaveConflictWarning.tsx` | M4 | free |  |  |  |  | 2 |  |  |
| `components/hr/LoanMoneyActions.tsx` | M1 | free |  | 1 |  | 12 |  |  |  |
| `components/hr/StaffForm.tsx` | M4 | free |  |  |  |  | 5 |  |  |
| `components/hr/StaffResponsibilities.tsx` | M4 | free |  |  |  |  | 1 |  |  |
| `components/library/DigitalResourceViewer.tsx` | M4 | free |  |  |  |  |  |  | 1 |
| `components/library/MyLibrary.tsx` | M4 | free |  |  |  | 12 | 1 |  |  |
| `components/monitoring/AlertsPanel.tsx` | M3 | free |  |  | check |  | 1 |  |  |
| `components/monitoring/ErrorsOutagesPanel.tsx` | M3 | free |  |  |  |  | 1 |  |  |
| `components/monitoring/FeedbackPanel.tsx` | M1 | free |  |  | check |  | 1 |  |  |
| `components/monitoring/LogsPanel.tsx` | M3 | free |  |  |  |  | 1 |  | 1 |
| `components/monitoring/ReleasesPanel.tsx` | M3 | free |  |  | check |  | 1 |  |  |
| `components/monitoring/ReplaysPanel.tsx` | M3 | free |  |  | check |  |  |  |  |
| `components/monitoring/VercelAlertsPanel.tsx` | M3 | free |  |  | check |  | 1 |  |  |
| `components/monitoring/VercelDeploymentsPanel.tsx` | M3 | free |  |  | check |  | 1 |  |  |
| `components/monitoring/VercelErrorsPanel.tsx` | M3 | free |  |  |  |  | 1 |  | 1 |
| `components/monitoring/VercelPlatformPanel.tsx` | M3 | free |  |  | check |  |  |  |  |
| `components/motion/Reveal.tsx` | M0 | free |  |  | check |  |  |  |  |
| `components/parent/ParentPanels.tsx` | M5 | overlap |  |  |  | 5 | 1 |  |  |
| `components/parent/ParentShell.tsx` | M5 | free |  |  | check |  |  |  | 1 |
| `components/placements/ClaimsVerificationPanel.tsx` | M5 | free |  |  |  |  | 2 |  |  |
| `components/placements/PlacementAnalyticsPanel.tsx` | M3 | free |  |  | check |  |  |  |  |
| `components/placements/PlacementDestinationFields.tsx` | M5 | free |  | 2 |  |  |  |  |  |
| `components/placements/PlacementRecommendationCard.tsx` | M5 | free |  | 1 | check |  |  |  |  |
| `components/placements/PlacementRegistryPanel.tsx` | M5 | free |  | 3 |  |  |  |  |  |
| `components/placements/StaffPlacementEntryPanel.tsx` | M4 | free |  | 3 |  |  |  |  |  |
| `components/placements/StudentClaimPanel.tsx` | M2 | free | 1 | 2 |  |  | 1 |  |  |
| `components/providers/AuthProvider.tsx` | M0 | free | 1 |  |  |  |  |  |  |
| `components/reports/AdminSessionsPanel.tsx` | M3 | free |  |  |  |  | 1 |  |  |
| `components/reports/panels/AdminPanels.tsx` | M3 | free |  |  |  |  | 2 |  |  |
| `components/reports/panels/FinancePanels.tsx` | M1 | free |  |  |  | 2 |  |  |  |
| `components/reports/panels/HrPanels.tsx` | M3 | free |  |  |  | 4 |  |  |  |
| `components/reports/panels/LibraryPanels.tsx` | M3 | free |  |  |  | 2 |  |  |  |
| `components/reports/panels/OperationsPanels.tsx` | M3 | free |  |  |  | 8 | 1 |  |  |
| `components/reports/panels/StudentPanels.tsx` | M2 | overlap |  |  |  | 8 | 2 |  |  |
| `components/reports/ui/ReportExport.tsx` | M3 | free |  |  | check |  |  |  |  |
| `components/reports/ui/ReportKpiStrip.tsx` | M3 | free |  |  |  |  | 1 |  |  |
| `components/reports/ui/ReportTable.tsx` | M3 | free |  |  |  |  | 2 |  |  |
| `components/settings/AcademicPolicySettings.tsx` | M5 | overlap |  | 4 |  |  |  |  |  |
| `components/settings/ClassroomSettings.tsx` | M2 | free |  | 4 |  |  |  |  |  |
| `components/settings/ExamGradingSettings.tsx` | M2 | overlap |  | 6 |  |  |  | 2 |  |
| `components/settings/FinanceSettings.tsx` | M1 | free |  | 14 |  |  |  |  |  |
| `components/settings/HRDepartmentsSettings.tsx` | M4 | free |  | 3 |  |  |  |  |  |
| `components/settings/LibrarySettings.tsx` | M4 | free |  | 2 |  |  |  |  |  |
| `components/settings/ProfileSettings.tsx` | M5 | free |  | 6 |  |  |  |  |  |
| `components/settings/SchoolIdentitySettings.tsx` | M5 | free |  | 17 |  |  |  |  |  |
| `components/settings/SignatureSettings.tsx` | M5 | free |  |  | check |  |  |  |  |
| `components/settings/SystemConfigSettings.tsx` | M5 | free |  | 1 |  |  |  |  |  |
| `components/settings/finance/ChartOfAccounts.tsx` | M1 | free |  |  |  |  | 1 |  |  |
| `components/settings/finance/EmployerCosts.tsx` | M1 | free |  |  | check |  |  |  |  |
| `components/settings/finance/FeatureRollout.tsx` | M1 | free |  |  |  |  | 1 |  |  |
| `components/settings/finance/FinancialPeriods.tsx` | M1 | free |  |  |  |  | 2 |  |  |
| `components/settings/finance/PaymentAccounts.tsx` | M1 | free | 1 |  |  |  |  |  |  |
| `components/settings/finance/PaymentAccountsFacts.tsx` | M1 | free |  |  | check |  |  |  |  |
| `components/settings/finance/PaymentAccountsForm.tsx` | M1 | free | 1 |  |  |  |  |  |  |
| `components/settings/finance/PaymentAccountsShared.tsx` | M1 | free |  |  |  | 3 | 2 |  |  |
| `components/settings/finance/PeriodClosePanel.tsx` | M1 | free |  |  |  |  | 1 |  |  |
| `components/settings/finance/PostingMap.tsx` | M1 | free |  |  |  |  | 1 |  |  |
| `components/shared/AcademicYearSelect.tsx` | M0 | free |  |  | check |  |  |  |  |
| `components/shared/AddUserTypeDialog.tsx` | M5 | free |  |  |  |  |  |  | 1 |
| `components/shared/AuditLogViewer.tsx` | M5 | free |  |  |  |  | 2 |  |  |
| `components/shared/ChartCard.tsx` | M3 | free | 1 |  |  |  |  |  |  |
| `components/shared/ConfirmDialog.tsx` | M0 | free |  |  |  |  |  | 1 | 1 |
| `components/shared/DataTable.tsx` | M0 | free |  |  | check |  |  |  | 1 |
| `components/shared/HierarchicalPhotoGrid.tsx` | M0 | free |  |  |  |  |  |  | 1 |
| `components/shared/InactivityWarningDialog.tsx` | M0 | free |  |  |  |  |  |  | 1 |
| `components/shared/ListCard.tsx` | M0 | free | 1 |  |  |  |  |  |  |
| `components/shared/ListPager.tsx` | M0 | free |  |  | check |  |  |  |  |
| `components/shared/MobileBottomNav.tsx` | M0 | free |  |  | check |  |  |  | 1 |
| `components/shared/Modal.tsx` | M0 | free |  |  |  |  |  |  | 1 |
| `components/shared/MotionBottomSheet.tsx` | M0 | free |  |  |  |  |  |  | 1 |
| `components/shared/PageHeader.tsx` | M0 | free | 2 |  | check |  |  |  |  |
| `components/shared/PendingActionsPanel.tsx` | M1 | free | 1 |  |  |  |  |  |  |
| `components/shared/PlaceholderWidget.tsx` | M0 | free | 1 |  |  |  |  |  |  |
| `components/shared/PrintLetterhead.tsx` | M6 | free |  |  | check |  |  |  |  |
| `components/shared/PrintableReportCard.tsx` | M2 | free | 1 |  | check |  |  |  |  |
| `components/shared/PublicArchive.tsx` | M6 | free |  |  |  |  | 1 |  | 1 |
| `components/shared/PublicHeader.tsx` | M6 | free |  |  |  |  |  |  | 1 |
| `components/shared/PublicThemeToggle.tsx` | M6 | free |  |  | check |  |  |  |  |
| `components/shared/RichTextEditor.tsx` | M0 | free | 1 |  | check |  |  | 2 | 2 |
| `components/shared/Sidebar.tsx` | M0 | free |  |  | check |  |  |  | 2 |
| `components/shared/StatCard.tsx` | M3 | free |  |  |  |  | 1 |  |  |
| `components/shared/StudentRiskBadge.tsx` | M2 | free |  |  |  |  |  |  | 1 |
| `components/shared/TeacherSelect.tsx` | M4 | free |  | 1 |  |  |  |  |  |
| `components/shared/WelcomeHeader.tsx` | M0 | free |  |  | check |  |  |  |  |
| `components/shared/chart/RechartsRenderer.tsx` | M3 | free |  |  |  | 1 |  |  |  |
| `components/shared/chart/chartLabels.tsx` | M3 | free |  |  |  | 2 | 1 |  |  |
| `components/students/StudentFeeStructure.tsx` | M1 | free |  |  | check | 5 | 1 |  |  |
| `components/students/StudentForm.tsx` | M2 | overlap |  |  |  |  |  |  | 2 |
| `components/students/StudentFormSections.tsx` | M2 | overlap | 2 | 5 |  |  |  |  |  |
| `components/students/StudentIdentity.tsx` | M2 | free |  |  | check |  |  |  |  |
| `components/students/WelfareCard.tsx` | M2 | overlap |  |  |  |  | 1 |  |  |

**No scanner signal (102). Still read once for copy and states in the named task:** `components/announcements/AnnouncementForm.tsx` M5; `components/applications/AdmitStudentDialog.tsx` (overlap) M2; `components/approvals/ApprovalDecisionDialog.tsx` (overlap) M1; `components/approvals/ApprovalsCenter.tsx` M1; `components/brand/StudioWordmark.tsx` M0; `components/calendar/CalendarEventFormDialog.tsx` M5; `components/calendar/CalendarEventListItem.tsx` M5; `components/calendar/CategoryFilterBar.tsx` M5; `components/calendar/CategoryFilterDropdown.tsx` M5; `components/calendar/DesktopCalendarView.tsx` M5; `components/calendar/MiniMonthCalendar.tsx` M5; `components/classes/AttendanceSheet.tsx` (overlap) M2; `components/classes/SubjectTeachersPanel.tsx` M2; `components/classes/assignments/AssignmentBody.tsx` M2; `components/classes/assignments/AssignmentCard.tsx` M2; `components/classes/assignments/AssignmentChips.tsx` M2; `components/classes/assignments/AssignmentDetailModal.tsx` M2; `components/classes/assignments/AssignmentsTab.tsx` M2; `components/classes/assignments/FilterPills.tsx` M2; `components/classes/assignments/MarkDialog.tsx` M2; `components/classes/assignments/RosterPanel.tsx` M2; `components/classes/assignments/SubmissionPanel.tsx` M2; `components/dashboards/AcademicDashboard.tsx` (overlap) M3; `components/dashboards/DashboardReport.tsx` M3; `components/dashboards/HighRankDashboard.tsx` M3; `components/dashboards/LibraryDashboard.tsx` M3; `components/exams/AnalyticsPanel.tsx` (overlap) M2; `components/exams/StudentResultsView.tsx` (overlap) M2; `components/finances/AssetDecision.tsx` M1; `components/finances/FixedAssetDepreciation.tsx` M1; `components/finances/FixedAssetPolicyPanel.tsx` M1; `components/finances/PayrollTab.tsx` M1; `components/finances/StatementDownloadButton.tsx` M1; `components/finances/StockValueTab.tsx` M1; `components/finances/payroll/MoneyOutForm.tsx` M1; `components/finances/payroll/PayrollWorkspace.tsx` M1; `components/guardians/GuardianClaimForm.tsx` M5; `components/guardians/GuardianLinkDialogs.tsx` M5; `components/guardians/GuardianOnboardingTab.tsx` M5; `components/guardians/GuardianQueueTab.tsx` M5; `components/guardians/GuardianSearchBox.tsx` M5; `components/guardians/GuardianStudentBrowser.tsx` M2; `components/guardians/GuardianStudentPicker.tsx` M2; `components/guardians/GuardianStudentTab.tsx` M2; `components/hr/TerminateStaffModal.tsx` M2; `components/monitoring/MonitoringKpiStrip.tsx` M3; `components/motion/ScrollProgress.tsx` M0; `components/placements/PlacementAdvisoryChecker.tsx` M5; `components/placements/PlacementStatusBadge.tsx` M5; `components/providers/QueryProvider.tsx` (overlap) M0; `components/providers/ThemeProvider.tsx` M0; `components/reports/panels/AcademicPanels.tsx` M3; `components/reports/panels/AdmissionsPanels.tsx` M3; `components/reports/panels/AttendancePanels.tsx` M2; `components/reports/panels/ExamPanels.tsx` M2; `components/reports/panels/ExecutivePanels.tsx` M3; `components/reports/panels/common.tsx` M3; `components/reports/ui/InsightList.tsx` M3; `components/reports/ui/ReportCard.tsx` M2; `components/reports/ui/ReportFilters.tsx` M3; `components/reports/ui/ReportHeatmap.tsx` M3; `components/reports/ui/ReportStates.tsx` M3; `components/settings/AlgoliaSeedPanel.tsx` M5; `components/settings/IdNumberSettings.tsx` M5; `components/settings/NotificationSettings.tsx` M5; `components/settings/finance/PaymentAccountsDetail.tsx` M1; `components/settings/finance/PaymentAccountsDialogs.tsx` M1; `components/settings/finance/PaymentAccountsOpeningBalance.tsx` M1; `components/shared/AttentionBadge.tsx` M0; `components/shared/AuthShell.tsx` M0; `components/shared/AuthShellSkeleton.tsx` M0; `components/shared/CookieNotice.tsx` M6; `components/shared/CopyableId.tsx` M0; `components/shared/ErrorBoundary.tsx` M0; `components/shared/FlatSurface.tsx` M0; `components/shared/GlobalSearch.tsx` M0; `components/shared/HillsCelestial.tsx` M0; `components/shared/HillsSigningScene.tsx` M0; `components/shared/ModeToggle.tsx` M0; `components/shared/ModuleSurface.tsx` M0; `components/shared/ModuleTabs.tsx` M0; `components/shared/PeriodSwitcher.tsx` M0; `components/shared/PermissionGuard.tsx` M0; `components/shared/PhotoLightbox.tsx` M0; `components/shared/PublicAmbientBackground.tsx` M6; `components/shared/PublicPageLayout.tsx` M6; `components/shared/PublicPostSeoLayout.tsx` M6; `components/shared/QuickActions.tsx` M0; `components/shared/ReportProblemModal.tsx` M3; `components/shared/RoleGuard.tsx` M0; `components/shared/SchoolJsonLd.tsx` M6; `components/shared/SchoolMark.tsx` M0; `components/shared/SearchableSelect.tsx` M0; `components/shared/StaffSelect.tsx` M4; `components/shared/StatusText.tsx` M0; `components/shared/SuperUserRoleSwitcher.tsx` M5; `components/shared/TodaysTimetableList.tsx` M2; `components/shared/chart/ApexChartRenderer.tsx` M3; `components/shared/chart/index.tsx` M3; `components/shared/themeOptions.tsx` M0; `components/students/FactList.tsx` M2; `components/students/GuardiansCard.tsx` M2

## 4. Hooks and client libraries (144 files)

| File | Task | Branch | Messages | With em dash | Raw enum in message | Money calls | Date calls |
|---|---|---|---|---|---|---|---|
| `hooks/useFinances.ts` | M1 | free | 1 |  |  |  |  |
| `hooks/useParentPortal.ts` | M5 | overlap |  |  |  | 1 |  |
| `lib/api-app.ts` | M0 | overlap | 1 |  |  |  |  |
| `lib/api-client.ts` | M0 | overlap | 3 |  |  |  |  |
| `lib/cronAuth.ts` | M0 | free | 1 |  |  |  |  |
| `lib/directUpload.ts` | M0 | free | 4 |  | 2 |  |  |
| `lib/email.ts` | M6 | free | 11 | 4 |  |  |  |
| `lib/guardianSlip.ts` | M5 | free |  |  |  |  | 1 |
| `lib/hills/attention.ts` | M0 | free | 9 |  |  |  |  |
| `lib/hills/paging.ts` | M0 | free | 1 |  |  |  |  |
| `lib/idempotency-core.ts` | M0 | free | 3 |  |  |  |  |
| `lib/money.ts` | M1 | free | 10 |  |  |  |  |
| `lib/openFinancePdf.ts` | M1 | free | 1 |  |  |  |  |
| `lib/parentFence.ts` | M5 | free | 13 |  |  |  |  |
| `lib/parentPortalFormat.ts` | M5 | free | 1 |  |  | 1 | 2 |
| `lib/pdfPreview.ts` | M6 | free | 7 |  |  |  |  |
| `lib/push.ts` | M0 | free | 2 |  |  |  |  |
| `lib/ratelimit-core.ts` | M0 | free | 5 |  |  |  |  |
| `lib/ratelimit-policies.ts` | M0 | free | 23 | 22 |  |  |  |
| `lib/reportExport.ts` | M3 | free |  |  |  |  | 2 |
| `lib/reportFormat.ts` | M3 | overlap |  |  |  | 9 | 6 |
| `lib/requestLimits.ts` | M0 | free | 9 |  |  |  |  |
| `lib/roleChangePolicy.ts` | M0 | free | 3 |  |  |  |  |
| `lib/serialize.ts` | M0 | free |  |  |  | 1 |  |
| `lib/storage.ts` | M0 | free | 13 | 1 |  |  |  |
| `lib/verifyAuth.ts` | M0 | free | 6 |  |  |  |  |

**No scanner signal (118). Still read once for copy and states in the named task:** `hooks/reporting/shared.ts` M3; `hooks/reporting/useAcademicReporting.ts` M3; `hooks/reporting/useAdminReporting.ts` M3; `hooks/reporting/useAdmissionsReporting.ts` M3; `hooks/reporting/useAttendanceReporting.ts` M2; `hooks/reporting/useExamsReporting.ts` M2; `hooks/reporting/useExecutiveReporting.ts` M3; `hooks/reporting/useFinanceReporting.ts` M1; `hooks/reporting/useHrReporting.ts` M3; `hooks/reporting/useLibraryReporting.ts` M3; `hooks/reporting/useOperationsReporting.ts` M3; `hooks/reporting/useStudentReporting.ts` M2; `hooks/use-mobile.ts` M0; `hooks/useAccountTransfers.ts` M1; `hooks/useAdmin.ts` M0; `hooks/useAdvancesV2.ts` M0; `hooks/useAnalytics.ts` M3; `hooks/useAnnouncements.ts` M5; `hooks/useApplications.ts` (overlap) M5; `hooks/useApprovals.ts` M1; `hooks/useAssets.ts` M4; `hooks/useAssetsInventory.ts` M4; `hooks/useAttendance.ts` M2; `hooks/useCalendarEvents.ts` M5; `hooks/useCashbook.ts` M1; `hooks/useClasses.ts` (overlap) M2; `hooks/useExams.ts` M2; `hooks/useFinanceAssets.ts` M1; `hooks/useFinanceControl.ts` M1; `hooks/useFinanceLedger.ts` M1; `hooks/useFinanceRepair.ts` (overlap) M1; `hooks/useFinanceStatements.ts` M1; `hooks/useFinanceStockValue.ts` M1; `hooks/useFinancialAccounts.ts` M1; `hooks/useGuardians.ts` M5; `hooks/useHR.ts` M4; `hooks/useHasMounted.ts` M0; `hooks/useInactivityTimer.ts` M0; `hooks/useLibrary.ts` M4; `hooks/useLocations.ts` M4; `hooks/useManebRegistration.ts` M2; `hooks/useMonitoring.ts` M3; `hooks/useMySex.ts` M0; `hooks/useNavigation.ts` M0; `hooks/useNotificationFeed.ts` M1; `hooks/useOpeningBalances.ts` M1; `hooks/usePaymentVerification.ts` M1; `hooks/usePayroll.ts` M1; `hooks/usePayrollPayments.ts` M1; `hooks/usePendingActions.ts` M1; `hooks/usePermissions.ts` M0; `hooks/usePlacements.ts` M5; `hooks/useProcurement.ts` M4; `hooks/usePublic.ts` M6; `hooks/useReceivables.ts` M5; `hooks/useReconciliation.ts` M1; `hooks/useReporting.ts` M3; `hooks/useReports.ts` M3; `hooks/useResizableColumns.ts` M5; `hooks/useSessionHeartbeat.ts` M5; `hooks/useSessions.ts` M5; `hooks/useSettings.ts` M5; `hooks/useSignature.ts` M5; `hooks/useStudents.ts` (overlap) M2; `hooks/useSupplierInvoices.ts` M1; `hooks/useVercelMonitoring.ts` M3; `hooks/useViewingPeriod.ts` M0; `lib/academicYears.ts` M0; `lib/algolia.ts` M0; `lib/businessDay.ts` M0; `lib/chartPalette.ts` M3; `lib/chartUtils.ts` M3; `lib/csv.ts` M0; `lib/dashboardTiers.ts` M3; `lib/env.ts` M0; `lib/escapeHtml.ts` M0; `lib/examFilters.ts` M2; `lib/exportFilters.ts` M0; `lib/feedback.ts` M1; `lib/fileCaller.ts` M0; `lib/firebase.ts` M0; `lib/hills/celestial.ts` M0; `lib/hills/chip.ts` M0; `lib/hills/moreSheet.ts` M0; `lib/hills/motion.ts` M0; `lib/hills/navGroups.ts` M0; `lib/hills/parentNav.ts` M5; `lib/hills/ripple.ts` M0; `lib/hills/sky.ts` M0; `lib/hills/statusWord.ts` M0; `lib/hills/studentClass.ts` M2; `lib/hills/studio.ts` M0; `lib/hills/unsaved.ts` M0; `lib/hills/usePagedRows.ts` M0; `lib/hills/useTypingRipple.ts` M0; `lib/invoiceStatus.ts` M1; `lib/logger.ts` M0; `lib/mathRender.ts` M0; `lib/motion.ts` M0; `lib/passwordResetRequest.ts` M6; `lib/pdfFontData.ts` M6; `lib/placementCatalogueHelpers.ts` M5; `lib/prisma.ts` M0; `lib/publicPostSeo.ts` M6; `lib/pushTopics.ts` M0; `lib/ratelimit.ts` M0; `lib/receiptNumber.ts` M1; `lib/redis.ts` M0; `lib/schoolLogoData.ts` M0; `lib/sentry-scrub.ts` M0; `lib/serverAuth.ts` M0; `lib/site.ts` M0; `lib/tempPassword.ts` M6; `lib/utils.ts` M0; `store/authStore.ts` M0; `store/motionStore.ts` M0; `store/periodStore.ts` M0; `store/themeStore.ts` M0

## 5. API route modules and every endpoint

Base path `/api`. Every endpoint gets the message standard (S4): plain error text, no ids, no raw status codes, validation errors named by field label.

| Module | Task | Branch | Count | Endpoints |
|---|---|---|---|---|
| `algoliaAdmin.ts` | M0 | free | 11 | POST /seed-students, POST /seed-staff, POST /seed-books, POST /seed-user-accounts, POST /seed-applications, POST /seed-invoices, POST /seed-placements, POST /seed-assets, POST /seed-announcements, POST /configure-indices, GET /status |
| `analytics.ts` | M3 | overlap | 42 | GET /admin/login-trend, GET /admin/activity-heatmap, GET /admin/entity-activity, GET /admin/action-breakdown, GET /admin/audit-volume, GET /school/performance-trend, GET /school/class-comparison, GET /school/subject-comparison, GET /school/teacher-effectiveness, GET /school/enrollment-trend, GET /school/financial-summary, GET /school/attendance-summary, GET /finance/collection-by-day, GET /finance/collection-by-month, GET /finance/outstanding-by-class, GET /finance/expense-breakdown, GET /finance/budget-vs-actual, GET /finance/cash-flow, GET /finance/payroll-trend, GET /finance/payroll-breakdown, GET /finance/scholarship-summary, GET /library/borrowing-trend, GET /library/inventory-health, GET /library/top-borrowed, GET /library/digital-stats, GET /lower-rank/applications-funnel, GET /lower-rank/application-trend, GET /lower-rank/enrollment-by-form, GET /academic/subject-performance, GET /academic/assignment-completion, GET /academic/marks-distribution, GET /student/performance-trend, GET /student/subject-breakdown, GET /student/fee-statement, GET /student/attendance, GET /maneb/school-stats, GET /maneb/candidates, GET /hr/staff-by-department, GET /hr/leave-by-type, GET /hr/leave-trend, GET /placements, GET /capabilities |
| `announcements.ts` | M5 | free | 12 | GET /, GET /pending, GET /drafts, POST /draft, PATCH /:id/draft, PATCH /:id/publish, POST /image/upload-ticket, POST /, PATCH /:id, PATCH /:id/approve, PATCH /:id/reject, DELETE /:id |
| `applications.ts` | M5 | overlap | 6 | POST /public, GET /, GET /:id, POST /, PATCH /:id/status, POST /:id/convert |
| `approvals.ts` | M1 | free | 6 | GET /, GET /summary, GET /badge, POST /bulk, GET /:source/:id, POST /:source/:id/decision |
| `assets.ts` | M4 | free | 25 | GET /stats, GET /rooms, GET /my-assigned, GET /requests, GET /requests/by-department, POST /requests, GET /requests/mine, PATCH /requests/:id/approve, PATCH /requests/:id/reject, GET /advances, GET /requests/:id/advances, POST /requests/:id/advances, GET /advances/:id/reconciliations, POST /advances/:id/reconciliations, PATCH /advances/:id/reconcile, PATCH /advances/:id/write-off, GET /, POST /, GET /:id, PATCH /:id, PATCH /:id/condition, POST /:id/dispose, POST /:id/allocate, GET /:id/assignments, POST /assignments/:assignmentId/return |
| `assignments.ts` | M2 | free | 12 | GET /, POST /, POST /attachments/${kind}/upload-ticket, GET /:id, POST /:id/view, PATCH /:id, DELETE /:id, GET /:id/roster, PUT /:id/submissions/:studentId, GET /:id/submissions/:studentId/file, POST /:id/submit/upload-ticket, POST /:id/submit |
| `attendance.ts` | M2 | overlap | 3 | GET /class/:classId, POST /class/:classId, GET /student/:studentId |
| `audit.ts` | M5 | free | 7 | GET /, GET /security-events, GET /login-attempts, GET /stats, GET /entity/:type/:id, GET /actor/:uid, GET /:id |
| `auth.ts` | M0 | free | 4 | POST /log-login-success, POST /heartbeat, POST /log-logout, POST /log-login-failed |
| `calendar.ts` | M5 | free | 4 | GET /events, POST /events, PATCH /events/:id, DELETE /events/:id |
| `classes.ts` | M2 | free | 17 | GET /, GET /:id, POST /, PATCH /:id, DELETE /:id, GET /:id/subjects, PUT /:id/subjects, GET /subject-assignments/mine, GET /:id/subject-assignments, POST /subject-assignments, POST /subject-assignments/backfill, PATCH /subject-assignments/:assignmentId, DELETE /subject-assignments/:assignmentId, GET /my-timetable/today, GET /:id/timetable, POST /:id/timetable, PATCH /:id/timetable/:slotId/approve |
| `exams.ts` | M2 | overlap | 38 | GET /report-cards/:classId/:term, GET /, POST /, PATCH /:id, DELETE /:id, POST /:id/marks, GET /:id/marks, POST /:id/correct-marks, GET /fee-blocked, POST /release-term, POST /:id/finalize, POST /:id/approve, POST /:id/release, POST /:id/unlock, GET /results/:studentId, GET /results/:studentId/class-standing, POST /compute, GET /report-comments/:classId/:term, PUT /report-comments/:studentId, GET /report-card/:studentId, GET /report-card/:studentId/data, POST /report-card, POST /report-card/mine, POST /transcript, GET /analytics/class, GET /analytics/top-bottom, GET /maneb, POST /maneb, POST /maneb/bulk, GET /maneb/registrations, POST /maneb/registrations, POST /maneb/registrations/bulk, POST /maneb/registrations/numbers, POST /maneb/registrations/lock, POST /maneb/registrations/unlock, PATCH /maneb/registrations/:id, POST /maneb/registrations/:id/withdraw, POST /maneb/recompute |
| `financeAccounts.ts` | M1 | free | 16 | GET /, GET /selectable, GET /providers, POST /check-duplicate, GET /:id, GET /:id/details, GET /:id/revisions, GET /:id/transactions, POST /, PATCH /:id, POST /:id/submit, POST /:id/decision, POST /:id/pending-change/decision, POST /:id/deactivate, POST /:id/activate, POST /:id/archive |
| `financeAssets.ts` | M1 | free | 21 | GET /summary, GET /records, GET /records/pending, GET /records/capitalisable, GET /disposals/open, GET /policies, GET /depreciation/periods, GET /depreciation/preview, GET /depreciation/runs, GET /depreciation/runs/:id, POST /records, POST /records/:id/approve, POST /records/:id/reject, POST /disposals, POST /disposals/:id/approve, POST /disposals/:id/reject, POST /policies, POST /policies/:id/approve, POST /policies/:id/reject, POST /depreciation/runs, POST /depreciation/runs/:id/reverse |
| `financeControl.ts` | M1 | free | 3 | GET /summary, GET /audit-chain, GET /audit-trail |
| `financeInventoryValue.ts` | M1 | free | 8 | GET /report, GET /grni, GET /policies, GET /unvalued, POST /policies, POST /policies/:id/approve, POST /policies/:id/reject, POST /opening |
| `financeLedger.ts` | M1 | free | 19 | GET /chart, GET /chart/:id, POST /chart, PATCH /chart/:id, POST /chart/:id/deactivate, POST /chart/:id/reactivate, GET /mappings, GET /mappings/:key/history, GET /mappings/:key/candidates, POST /mappings/proposals, POST /mappings/proposals/:id/decision, GET /periods, POST /periods/generate, GET /periods/:id/checklist, POST /periods/:id/soft-close, POST /periods/:id/close, POST /periods/:id/reopen, GET /periods/:id/report, GET /periods/:id/report.pdf |
| `financeReconciliation.ts` | M1 | free | 51 | GET /transfers, GET /transfers/options, GET /transfers/:id, GET /transfers/:id/advice, POST /transfers, POST /transfers/:id/approve, POST /transfers/:id/reject, POST /transfers/:id/cancel, POST /transfers/:id/send, POST /transfers/:id/receive, POST /transfers/:id/reverse, GET /reconciliation/accounts, POST /reconciliation/imports/preview, POST /reconciliation/imports, GET /reconciliation/imports, GET /reconciliation/imports/:id, GET /reconciliation/imports/:id/lines, GET /reconciliation/imports/:id/summary, GET /reconciliation/accounts/:id/movements, GET /reconciliation/lines/:id/suggestions, POST /reconciliation/imports/:id/rematch, POST /reconciliation/imports/:id/remove, POST /reconciliation/lines/:id/match, POST /reconciliation/lines/:id/unmatch, POST /reconciliation/lines/:id/split, POST /reconciliation/lines/:id/exclude, POST /reconciliation/lines/:id/restore, POST /reconciliation/lines/:id/adjust, POST /reconciliation/lines/:id/undo-adjustment, GET /reconciliation/imports/:id/sign-off, GET /reconciliations, GET /reconciliations/readiness, GET /reconciliations/:id, GET /reconciliations/:id/pdf, POST /reconciliations, POST /reconciliations/:id/approve, POST /reconciliations/:id/reject, POST /reconciliations/:id/cancel, POST /reconciliations/:id/reopen, GET /cashbook/accounts, GET /cashbook/:accountId, GET /cashbook/:accountId/export, GET /cash-counts, GET /cash-counts/options, GET /cash-counts/:id, POST /cash-counts, POST /cash-counts/:id/approve, POST /cash-counts/:id/reject, POST /cash-counts/:id/cancel, GET /payment-verification, POST /payments/:id/${name} |
| `financeRepair.ts` | M1 | overlap | 3 | GET /scans, GET /scans/:id, POST /scans |
| `financeReports.ts` | M1 | free | 7 | GET /trial-balance, GET /income-statement, GET /balance-sheet, GET /cash-flow, GET /receivables-ageing, GET /payables-ageing, GET /control-accounts |
| `finances.ts` | M1 | free | 106 | GET /access, GET /summary, GET /fee-structures, POST /fee-structures, PATCH /fee-structures/:id, GET /fee-commitments, POST /fee-commitments, PATCH /fee-commitments/:id, GET /invoices, GET /billing-standing, GET /invoices/:id, POST /invoices/generate, POST /invoices/:id/line-items, POST /invoices/:id/apply-credit, POST /payments/:id/reversal-requests, POST /invoices/:id/void-requests, POST /invoices/:id/credit-notes, GET /refunds, POST /refunds, POST /refunds/:id/approve, POST /refunds/:id/reject, POST /refunds/:id/cancel, POST /refunds/:id/pay, GET /refunds/:id/voucher, GET /balance/:studentId, GET /credits/:studentId, GET /credits/:studentId/refunds, GET /statements/:studentId, POST /payments, GET /payments/:id/receipt, GET /expenses, POST /expenses, POST /expenses/:id/receipt, GET /expenses/:id/receipt, POST /expenses/:id/payments, GET /expenses/:id/payments, GET /expense-payments, POST /expense-payments/:id/approve, POST /expense-payments/:id/reject, GET /expenses/:id/evidence, PATCH /expenses/:id/approve, PATCH /expenses/:id/mark-paid, GET /debts, PATCH /expenses/:id/reject, GET /scholarships, POST /scholarships, POST /scholarships/:id/submit, POST /scholarships/:id/approve, POST /scholarships/:id/reject, POST /scholarships/:id/withdraw, POST /scholarships/:id/end, POST /scholarships/:id/agreement, GET /scholarships/:id/agreement, GET /sponsors, POST /sponsors, PATCH /sponsors/:id, GET /sponsors/:id, POST /sponsors/:id/payments, GET /sponsor-refunds, POST /sponsor-refunds, POST /sponsor-refunds/:id/approve, POST /sponsor-refunds/:id/reject, POST /sponsor-refunds/:id/cancel, POST /sponsor-refunds/:id/pay, POST /sponsor-payments/:id/allocate, GET /budget, POST /budget, GET /budget/position, GET /budget/:id/detail, POST /budget/:id/submit, POST /budget/:id/approve, POST /budget/:id/reject, GET /accounting/income-statement, GET /accounting/trial-balance, GET /accounting/ledger/:code, GET /forecast, POST /invoices/:id/installments, GET /invoices/:id/installments, GET /invoices/:id/notes, POST /invoices/:id/notes, POST /invoices/bulk-generate, GET /library-fines, POST /library-fines, PATCH /library-fines/:id/pay, GET /library-fines/staff-clearance/:staffId, GET /library-fines/reports, GET /library-fines/payment-options, POST /library-fines/:id/payments, POST /library-fines/:id/cancel-requests, GET /library-fines/:id/payments, GET /library-fines/payments/:id/receipt, POST /library-fines/payments/:id/reversal-requests, POST /library-fines/payments/:id/reversal-requests/approve, POST /library-fines/payments/:id/reversal-requests/reject, PATCH /library-fines/:id/waive, GET /exceptions, POST /exceptions/:id/acknowledge, POST /exceptions/:id/resolve, POST /transactions/:id/retry-posting, POST /reports/export, GET /reports/data, GET /budget-windows, POST /budget-windows, POST /budget-windows/:id/status, POST /budget-windows/:id/open, POST /budget-windows/:id/close |
| `gallery.ts` | M6 | free | 4 | GET /, POST /upload-ticket, POST /, DELETE /:id |
| `guardianClaim.ts` | M5 | free | 1 | POST / |
| `guardians.ts` | M5 | free | 25 | GET /queue, GET /students, GET /students/:studentId, GET /access-log/recent, GET /access-log, POST /students/:studentId/sync, POST /links/:id/evidence, POST /links/:id/repoint, POST /links/:id/approve, POST /links/:id/reject, POST /links/:id/reinstate, POST /links/:id/reopen, POST /links/:id/reverified, POST /links/:id/suspend, POST /links/:id/revoke, PATCH /links/:id/capabilities, POST /links/:id/invitations, DELETE /invitations/:id, POST /onboarding/dry-run, GET /onboarding/:id, POST /onboarding/:id/apply, POST /onboarding/:id/rollback, POST /national-ids/backfill, POST /profiles/:id/suspend, POST /profiles/:id/reinstate |
| `health.ts` | M0 | free | 2 | GET /, GET /ping |
| `holidays.ts` | M5 | free | 3 | GET /, POST /, DELETE /:id |
| `hr.ts` | M4 | free | 43 | GET /, GET /salary-roster, GET /teacher-roster, GET /staff-picker, GET /loans, POST /:id/terminate, POST /:id/responsibilities, PATCH /:id/responsibilities/:responsibilityId, DELETE /:id/responsibilities/:responsibilityId, GET /:id, PATCH /:id, GET /:id/salary, PUT /:id/salary, GET /:id/allowances, POST /:id/allowances, DELETE /allowances/:allowanceId, POST /, POST /:id/photo/upload-ticket, POST /:id/photo, GET /alerts/contracts, GET /alerts/contracts-upcoming, GET /leave/mine, GET /leave/options, GET /leave/on-leave, GET /leave/requests, POST /leave/apply, PATCH /leave/requests/:id/cancel, PATCH /leave/requests/:id/review, GET /me/details, PATCH /me/details, GET /loans/mine, POST /loans/request, PATCH /loans/:id/approve, PATCH /loans/:id/reject, PATCH /loans/:id/disburse, PATCH /loans/:id/repay, GET /loans/:id/statement-pdf, GET /loans/money-mode, GET /loans/:id/statement, POST /loans/:id/disbursement, POST /loans/:id/repayments, POST /loans/:id/write-off, POST /performance |
| `inventory.ts` | M4 | free | 9 | GET /items, POST /items, PATCH /items/:id, GET /items/:id/balance, GET /transactions, POST /transactions/receipt, POST /transactions/issue, POST /transactions/transfer, POST /transactions/adjust |
| `library.ts` | M4 | free | 35 | GET /, GET /stats, GET /reports/catalog, GET /reports/overdue-by-class, GET /reports/conditions, GET /barcode/:barcode, GET /fines, PATCH /fines/:id/clear, GET /borrowings/list, POST /borrowings/issue, PATCH /borrowings/:id/return, PATCH /:id/condition, PATCH /borrowings/:id/renew, GET /digital, POST /digital/upload-ticket, POST /digital/upload, GET /digital/:id/view, PATCH /digital/:id/approve, PATCH /digital/:id/reject, GET /recommendations, POST /recommendations, PATCH /recommendations/:id/approve, PATCH /recommendations/:id/reject, GET /my/borrowings, GET /my/fines, GET /fines/mine, GET /fine-waivers, POST /fine-waivers, PATCH /fine-waivers/:id/approve, PATCH /fine-waivers/:id/withdraw, PATCH /fine-waivers/:id/reject, GET /:id, POST /, PATCH /:id, DELETE /:id |
| `locations.ts` | M4 | free | 15 | GET /departments, POST /departments, PATCH /departments/:id, GET /buildings, POST /buildings, PATCH /buildings/:id, GET /rooms, POST /rooms, PATCH /rooms/:id, GET /mappings, POST /mappings/propose-departments, POST /mappings/propose-locations, POST /mappings/:id/approve, POST /mappings/:id/reject, POST /mappings/apply |
| `monitoring-vercel.ts` | M3 | free | 5 | GET /summary, GET /deployments, GET /errors, GET /alerts, PATCH /alerts/:id/acknowledge |
| `monitoring.ts` | M3 | free | 9 | GET /summary, GET /issues, GET /alerts, PATCH /alerts/:id/toggle, GET /replays, GET /releases, GET /logs, GET /feedback, POST /feedback |
| `notifications.ts` | M5 | free | 6 | GET /feed, PATCH /feed/read-all, PATCH /feed/:id/read, POST /register-token, DELETE /unregister-token, GET /token-status |
| `openingBalances.ts` | M1 | free | 4 | GET /, POST /, POST /:id/approve, POST /:id/reject |
| `parent.ts` | M5 | free | 7 | GET /me, GET /children, GET /children/:linkId, GET /children/:linkId/results, GET /children/:linkId/report-card, GET /children/:linkId/fees, GET /children/:linkId/attendance |
| `payroll.ts` | M1 | free | 30 | GET /, GET /run-window, POST /run, GET /my-payslips, GET /my-salary, GET /payslips/:id/download, POST /runs/:id/submit-for-approval, POST /runs/:id/approve, POST /runs/:id/return, POST /runs/:id/lock, POST /runs/:id/rollback, POST /runs/:id/discard, POST /runs/:id/void, POST /runs/:id/rollback-request, POST /runs/:id/rollback-reject, GET /runs/:id/lock-preview, POST /runs/:id/payslip-pdfs, GET /runs/:id/payout, POST /runs/:id/disbursements, POST /disbursements/:id/confirm, POST /payments/:id/return, GET /remittances, POST /remittances/:id/pay, GET /fine-deductions, POST /fine-deductions, POST /fine-deductions/:id/approve, POST /fine-deductions/:id/revoke, GET /employer-costs, PATCH /employer-costs, GET /:id |
| `pendingActions.ts` | M1 | free | 9 | POST /expire-stale, GET /, GET /counts, GET /entity/:type/:id, GET /:id, POST /, PATCH /:id/approve, PATCH /:id/reject, PATCH /:id/cancel |
| `placements.ts` | M5 | free | 11 | GET /me, POST /me/claim, POST /advisory, POST /advisory/explain, GET /registry, GET /catalogue, GET /eligible, POST /staff-entry, GET /queue, PATCH /:id/approve, PATCH /:id/reject |
| `procurement.ts` | M4 | free | 38 | GET /requisitions, POST /requisitions, POST /requisitions/:id/submit, POST /requisitions/:id/approve, POST /requisitions/:id/reject, POST /requisitions/:id/return, POST /requisitions/:id/cancel, GET /suppliers, POST /suppliers, GET /rfqs, POST /rfqs, POST /rfqs/:id/close, GET /quotations, POST /quotations, POST /quotations/:id/select, POST /quotations/:id/reject, GET /purchase-orders, POST /purchase-orders, POST /purchase-orders/:id/approve, POST /purchase-orders/:id/send, POST /purchase-orders/:id/cancel, GET /supplier-invoices, GET /supplier-invoices/awaiting, GET /supplier-invoices/ageing, GET /supplier-invoices/:id, POST /supplier-invoices, POST /supplier-invoices/:id/match, POST /supplier-invoices/:id/dispute, POST /supplier-invoices/:id/void, POST /supplier-invoices/:id/approve, GET /suppliers/:id/payment-details, POST /suppliers/:id/payment-details, POST /supplier-payment-details/:id/approve, POST /supplier-payment-details/:id/retire, POST /purchase-orders/:id/close, GET /goods-receipts, POST /goods-receipts, POST /goods-receipts/:id/complete |
| `promotion.ts` | M2 | overlap | 4 | GET /:year, GET /:year/eligibility, POST /:year/preview, POST /:year/commit |
| `public.ts` | M6 | free | 20 | GET /school-info, GET /maneb-stats, GET /announcements, GET /announcements/:id, GET /news, GET /news/:id, GET /academic-advertisements, GET /academic-advertisements/:id, GET /events, GET /events/:id, POST /newsletter/subscribe, GET /newsletter/confirm, GET /newsletter/unsubscribe, POST /password-reset, POST /contact, GET /placements, GET /placement-stats, GET /gallery, GET /leadership, GET /fee-structure |
| `reporting/_shared.ts` | M3 | free | 0 |  |
| `reporting/academic.ts` | M3 | free | 6 | GET /overview, GET /attention, GET /teaching, GET /assignments, GET /students, GET /readiness |
| `reporting/admin.ts` | M3 | free | 7 | GET /overview, GET /attention, GET /security, GET /sessions, GET /governance, GET /adoption, GET /operations |
| `reporting/admissions.ts` | M3 | free | 4 | GET /overview, GET /attention, GET /pipeline, GET /enrollment |
| `reporting/attendance.ts` | M2 | free | 3 | GET /overview, GET /attention, GET /report |
| `reporting/exams.ts` | M2 | free | 6 | GET /overview, GET /attention, GET /mark-completion, GET /pipeline, GET /workflow, GET /maneb-status |
| `reporting/executive.ts` | M3 | free | 3 | GET /retention, GET /overview, GET /attention |
| `reporting/finance.ts` | M1 | free | 4 | GET /overview, GET /attention, GET /aging, GET /payment-mix |
| `reporting/hr.ts` | M3 | free | 9 | GET /overview, GET /attention, GET /workforce, GET /teaching, GET /contracts, GET /leave, GET /loans, GET /reviews, GET /promotions |
| `reporting/index.ts` | M3 | free | 0 |  |
| `reporting/library.ts` | M3 | free | 6 | GET /overview, GET /attention, GET /circulation, GET /fines, GET /digital, GET /stock |
| `reporting/operations.ts` | M3 | free | 6 | GET /procurement-pipeline, GET /stocktake-variance, GET /assets, GET /stocktakes, GET /procurement-value, GET /inventory |
| `reporting/student.ts` | M2 | free | 8 | GET /overview, GET /attention, GET /progress, GET /assignments, GET /library, GET /attendance, GET /fees, GET /placement |
| `reports.ts` | M3 | overlap | 9 | GET /admin, GET /school, GET /finance, GET /library, GET /hr, GET /academic, GET /exam-officer, GET /student, GET /audit |
| `search.ts` | M0 | free | 1 | GET /fallback |
| `sessions.ts` | M5 | free | 4 | GET /, GET /summary, GET /:id/activity, POST /:uid/force-logout |
| `settings.ts` | M5 | overlap | 11 | GET /exam/ca-config, GET /grading-scales, PATCH /grading-scales/:id, POST /grading-scales/reset, GET /finance/rollout, POST /finance/rollout/propose, POST /finance/rollout/:module/decision, POST /leadership-photo/upload-ticket, POST /discover-photo/upload-ticket, GET /public, GET /:key |
| `signatures.ts` | M5 | free | 4 | GET /me, PUT /me, DELETE /me, PUT /settings |
| `stocktakes.ts` | M4 | free | 7 | GET /, POST /, GET /:id, POST /:id/start, POST /:id/lines, POST /:id/complete, POST /:id/variances/:varianceId/resolve |
| `students.ts` | M2 | overlap | 25 | GET /, GET /at-risk, GET /risk-summary, GET /welfare-summary, PATCH /me/registration, GET /me, GET /:id, POST /, POST /:id/photo/upload-ticket, POST /:id/photo, PATCH /:id, DELETE /:id, PATCH /:id/status, GET /:id/welfare, PATCH /:id/welfare, POST /:id/support-needs, PATCH /:id/support-needs/:needId, DELETE /:id/support-needs/:needId, GET /:id/guardians, POST /:id/guardians, PATCH /:id/guardians/:guardianId, DELETE /:id/guardians/:guardianId, POST /:id/link-firebase-uid, POST /from-application/:applicationId, GET /:id/fee-gate |
| `users.ts` | M5 | free | 9 | GET /, POST /, PATCH /role, PATCH /:uid/disable, POST /:uid/reset-password, GET /me/sex, GET /me/notification-prefs, PATCH /me/notification-prefs, POST /me/clear-password-change-flag |

Endpoints listed: 833. Route handlers under `src/app/api`:

- `[[...slug]]/route.ts` (free)
- `cron/contract-alerts/route.ts` (free)
- `cron/daily-tasks/route.ts` (free)
- `cron/fee-reminders/route.ts` (free)
- `cron/installment-check/route.ts` (free)
- `cron/late-penalties/route.ts` (free)
- `cron/overdue-library/route.ts` (free)
- `cron/revenue-recognition/route.ts` (free)
- `cron/risk-detection/route.ts` (free)
- `cron/scheduled-announcements/route.ts` (free)
- `cron/vercel-sync/route.ts` (free)
- `files/[fileId]/route.ts` (overlap)
- `webhooks/resend/route.ts` (free)
- `webhooks/sentry/route.ts` (free)

## 6. Route modules: message signals (63 files)

| File | Task | Branch | Messages | With em dash | Raw enum in message | Money calls | Date calls |
|---|---|---|---|---|---|---|---|
| `server/routes/algoliaAdmin.ts` | M0 | free | 3 | 1 |  |  |  |
| `server/routes/analytics.ts` | M3 | overlap | 4 |  |  |  |  |
| `server/routes/announcements.ts` | M5 | free | 14 |  |  |  |  |
| `server/routes/applications.ts` | M5 | overlap | 6 |  |  |  |  |
| `server/routes/approvals.ts` | M1 | free | 8 |  |  |  |  |
| `server/routes/assets.ts` | M4 | free | 31 |  |  |  |  |
| `server/routes/assignments.ts` | M2 | free | 8 |  |  |  |  |
| `server/routes/attendance.ts` | M2 | overlap | 6 |  |  |  |  |
| `server/routes/audit.ts` | M5 | free | 11 |  |  |  |  |
| `server/routes/auth.ts` | M0 | free | 1 |  |  |  |  |
| `server/routes/calendar.ts` | M5 | free | 15 | 5 |  |  |  |
| `server/routes/classes.ts` | M2 | free | 21 |  |  |  |  |
| `server/routes/exams.ts` | M2 | overlap | 33 |  |  |  |  |
| `server/routes/financeReconciliation.ts` | M1 | free | 1 |  |  |  |  |
| `server/routes/finances.ts` | M1 | free | 33 |  |  |  | 1 |
| `server/routes/gallery.ts` | M6 | free | 1 | 1 |  |  |  |
| `server/routes/guardianClaim.ts` | M5 | free | 1 |  |  |  |  |
| `server/routes/guardians.ts` | M5 | free | 1 |  |  |  |  |
| `server/routes/hr.ts` | M4 | free | 10 | 1 |  |  |  |
| `server/routes/inventory.ts` | M4 | free | 8 |  |  |  |  |
| `server/routes/library.ts` | M4 | free | 6 | 1 |  |  |  |
| `server/routes/locations.ts` | M4 | free | 16 |  |  |  |  |
| `server/routes/monitoring.ts` | M3 | free | 1 |  |  |  |  |
| `server/routes/notifications.ts` | M5 | free | 1 |  |  |  |  |
| `server/routes/openingBalances.ts` | M1 | free | 1 |  |  |  |  |
| `server/routes/payroll.ts` | M1 | free | 9 |  |  |  |  |
| `server/routes/pendingActions.ts` | M1 | free | 18 |  |  |  |  |
| `server/routes/procurement.ts` | M4 | free | 42 |  |  |  |  |
| `server/routes/promotion.ts` | M2 | overlap | 1 |  |  |  |  |
| `server/routes/public.ts` | M6 | free | 16 |  |  |  |  |
| `server/routes/reporting/exams.ts` | M2 | free | 1 |  |  |  |  |
| `server/routes/reporting/library.ts` | M3 | free | 6 |  |  |  |  |
| `server/routes/reporting/student.ts` | M2 | free | 1 |  |  |  |  |
| `server/routes/reports.ts` | M3 | overlap | 1 |  |  |  |  |
| `server/routes/sessions.ts` | M5 | free | 3 | 1 |  |  |  |
| `server/routes/settings.ts` | M5 | overlap | 11 |  |  |  |  |
| `server/routes/signatures.ts` | M5 | free | 2 |  |  |  |  |
| `server/routes/stocktakes.ts` | M4 | free | 10 |  |  |  |  |
| `server/routes/students.ts` | M2 | overlap | 37 | 1 |  |  |  |
| `server/routes/users.ts` | M5 | free | 2 |  |  |  |  |

**No scanner signal (23). Still read once for copy and states in the named task:** `server/routes/financeAccounts.ts` M1; `server/routes/financeAssets.ts` M1; `server/routes/financeControl.ts` M1; `server/routes/financeInventoryValue.ts` M1; `server/routes/financeLedger.ts` M1; `server/routes/financeRepair.ts` (overlap) M1; `server/routes/financeReports.ts` M1; `server/routes/health.ts` M0; `server/routes/holidays.ts` M5; `server/routes/monitoring-vercel.ts` M3; `server/routes/parent.ts` M5; `server/routes/placements.ts` M5; `server/routes/reporting/_shared.ts` M3; `server/routes/reporting/academic.ts` M3; `server/routes/reporting/admin.ts` M3; `server/routes/reporting/admissions.ts` M3; `server/routes/reporting/attendance.ts` M2; `server/routes/reporting/executive.ts` M3; `server/routes/reporting/finance.ts` M1; `server/routes/reporting/hr.ts` M3; `server/routes/reporting/index.ts` M3; `server/routes/reporting/operations.ts` M3; `server/routes/search.ts` M0

## 7. Services, middleware and server libraries (241 files)

| File | Task | Branch | Messages | With em dash | Raw enum in message | Money calls | Date calls |
|---|---|---|---|---|---|---|---|
| `server/jobs/latePenaltiesJob.ts` | M0 | free | 1 |  |  |  |  |
| `server/jobs/reconciliationOverdueJob.ts` | M1 | free | 2 |  |  |  |  |
| `server/lib/chequeClearing.ts` | M0 | free | 1 |  |  |  |  |
| `server/lib/fieldCrypto.ts` | M0 | free | 5 |  |  |  |  |
| `server/lib/financialUnitOfWork.ts` | M1 | free | 5 |  |  |  |  |
| `server/lib/guardian/claimResponse.ts` | M5 | free | 4 |  |  |  |  |
| `server/lib/guardian/invitationCode.ts` | M5 | free | 1 |  |  |  |  |
| `server/lib/guardian/linkStateMachine.ts` | M5 | free | 8 |  |  |  |  |
| `server/lib/statementFile.ts` | M0 | free | 1 |  |  | 1 | 1 |
| `server/middleware/inputSanitise.ts` | M0 | free | 20 | 1 |  |  |  |
| `server/middleware/verifyPermission.ts` | M0 | free | 8 |  |  |  |  |
| `server/services/accountMappingService.ts` | M1 | free | 18 |  |  |  |  |
| `server/services/accountTransferService.ts` | M1 | free | 28 |  |  | 1 |  |
| `server/services/accountingService.ts` | M1 | free | 23 | 2 |  |  |  |
| `server/services/algoliaService.ts` | M0 | free | 1 |  |  |  |  |
| `server/services/analytics/academicAnalytics.ts` | M3 | overlap | 27 | 1 |  |  |  |
| `server/services/analytics/adminAnalytics.ts` | M3 | free | 31 | 1 |  |  |  |
| `server/services/analytics/adminLogic.ts` | M3 | free | 12 |  |  |  | 1 |
| `server/services/analytics/admissionsAnalytics.ts` | M3 | free | 34 |  |  |  |  |
| `server/services/analytics/attendanceAnalytics.ts` | M2 | overlap | 17 |  |  |  | 1 |
| `server/services/analytics/attendanceLogic.ts` | M2 | free |  |  |  |  | 1 |
| `server/services/analytics/digitalUsageLogic.ts` | M3 | free | 1 |  |  |  | 1 |
| `server/services/analytics/examAnalytics.ts` | M2 | free | 24 |  |  |  | 2 |
| `server/services/analytics/examLogic.ts` | M2 | free | 11 |  |  |  |  |
| `server/services/analytics/executiveAnalytics.ts` | M3 | free | 14 | 1 |  |  |  |
| `server/services/analytics/financeAnalytics.ts` | M1 | free | 27 | 1 |  | 5 | 9 |
| `server/services/analytics/hrAnalytics.ts` | M3 | free | 38 |  |  |  |  |
| `server/services/analytics/hrLogic.ts` | M3 | free | 5 |  |  |  |  |
| `server/services/analytics/libraryAnalytics.ts` | M3 | free | 29 |  |  |  | 3 |
| `server/services/analytics/libraryLogic.ts` | M3 | free |  |  |  |  | 1 |
| `server/services/analytics/operationsAnalytics.ts` | M3 | free | 1 |  |  |  |  |
| `server/services/analytics/operationsLogic.ts` | M3 | free | 5 |  |  |  |  |
| `server/services/analytics/platformLogic.ts` | M3 | free | 15 | 3 |  |  |  |
| `server/services/analytics/procurementValueLogic.ts` | M3 | free | 6 |  |  |  |  |
| `server/services/analytics/stockLevelLogic.ts` | M3 | free |  |  |  |  | 1 |
| `server/services/analytics/studentAnalytics.ts` | M2 | overlap | 32 |  |  | 2 | 2 |
| `server/services/analytics/studentPlacementLogic.ts` | M2 | free | 6 |  |  |  |  |
| `server/services/analyticsService.ts` | M3 | overlap |  |  |  | 1 |  |
| `server/services/announcementService.ts` | M5 | free | 11 | 1 |  |  |  |
| `server/services/approvalHubService.ts` | M1 | free | 2 |  |  |  |  |
| `server/services/approvals/academicAdapters.ts` | M1 | free | 2 | 2 |  |  |  |
| `server/services/approvals/admissionsAdapters.ts` | M1 | free | 2 | 2 |  |  |  |
| `server/services/approvals/assetProcurementAdapters.ts` | M1 | free | 2 | 2 |  |  |  |
| `server/services/approvals/cashControlAdapters.ts` | M1 | free | 3 | 3 |  |  |  |
| `server/services/approvals/financeAdapters.ts` | M1 | free | 2 | 2 |  |  |  |
| `server/services/approvals/helpers.ts` | M1 | overlap |  |  |  | 1 | 2 |
| `server/services/approvals/hrAdapters.ts` | M1 | free | 2 | 2 |  |  |  |
| `server/services/approvals/libraryAdapters.ts` | M1 | free | 3 | 2 |  |  |  |
| `server/services/approvals/payrollRollbackAdapter.ts` | M1 | free | 1 | 1 |  |  |  |
| `server/services/approvals/receivablesAdapters.ts` | M1 | free | 3 | 3 |  |  |  |
| `server/services/approvals/registryAdapters.ts` | M1 | free | 1 | 1 |  | 1 |  |
| `server/services/assetAdvanceService.ts` | M4 | free | 43 |  |  | 4 |  |
| `server/services/assetService.ts` | M4 | free | 19 | 3 |  |  |  |
| `server/services/assignmentService.ts` | M2 | free | 7 | 3 |  |  |  |
| `server/services/attendanceService.ts` | M2 | overlap | 1 | 1 |  |  |  |
| `server/services/budgetService.ts` | M1 | free | 10 |  | 1 | 1 |  |
| `server/services/budgetWindowService.ts` | M1 | free | 25 |  |  | 3 |  |
| `server/services/bulkInvoiceService.ts` | M1 | free | 2 |  |  |  |  |
| `server/services/calendarEventService.ts` | M5 | free | 2 |  |  |  |  |
| `server/services/cashCountService.ts` | M1 | free | 15 |  |  |  |  |
| `server/services/cashFlowService.ts` | M1 | free | 2 |  |  |  |  |
| `server/services/cashbookService.ts` | M1 | free | 2 |  |  |  | 2 |
| `server/services/chartOfAccountsService.ts` | M1 | free | 30 |  | 2 |  |  |
| `server/services/classService.ts` | M2 | overlap | 14 | 2 |  |  |  |
| `server/services/depreciationService.ts` | M1 | free | 19 |  | 1 |  | 1 |
| `server/services/examService.ts` | M2 | overlap | 19 | 1 |  |  |  |
| `server/services/expenseApprovalService.ts` | M1 | free | 14 | 3 |  | 1 | 1 |
| `server/services/expensePaymentService.ts` | M1 | free | 25 |  |  | 1 |  |
| `server/services/expenseService.ts` | M1 | free | 13 |  |  |  |  |
| `server/services/feeService.ts` | M1 | overlap | 13 |  |  | 5 | 2 |
| `server/services/financialAccountService.ts` | M1 | free | 44 |  |  |  |  |
| `server/services/financialPeriodService.ts` | M1 | free | 6 |  |  |  |  |
| `server/services/financialRegisterService.ts` | M1 | free | 6 |  |  |  |  |
| `server/services/fineDeductionService.ts` | M1 | free | 14 |  | 1 |  |  |
| `server/services/fixedAssetService.ts` | M1 | free | 41 |  | 3 |  |  |
| `server/services/forecastService.ts` | M0 | free |  |  |  |  | 5 |
| `server/services/gradeService.ts` | M2 | overlap | 2 |  |  |  |  |
| `server/services/guardian/errors.ts` | M5 | free | 1 |  |  |  |  |
| `server/services/guardian/guardianClaimService.ts` | M5 | free | 1 |  |  |  |  |
| `server/services/guardian/guardianInvitationService.ts` | M5 | free | 1 |  |  |  |  |
| `server/services/guardian/parentController.ts` | M1 | free | 3 |  |  |  |  |
| `server/services/guardian/parentPortalService.ts` | M5 | overlap |  |  |  | 2 |  |
| `server/services/hrService.ts` | M4 | free | 23 | 2 |  |  |  |
| `server/services/installmentReconciliationService.ts` | M1 | free | 6 |  |  |  |  |
| `server/services/installmentService.ts` | M1 | free | 3 |  |  |  |  |
| `server/services/integrityMonitorService.ts` | M3 | free | 29 |  |  |  |  |
| `server/services/inventoryService.ts` | M4 | free | 13 | 4 |  |  |  |
| `server/services/inventoryValuationService.ts` | M1 | free | 18 |  | 1 |  |  |
| `server/services/invoiceAccrualService.ts` | M1 | free | 14 |  |  |  |  |
| `server/services/invoiceAdjustmentService.ts` | M1 | free | 7 |  |  |  |  |
| `server/services/invoiceNumberService.ts` | M1 | free | 3 |  |  |  |  |
| `server/services/leaveConflictService.ts` | M4 | free | 5 |  |  |  | 2 |
| `server/services/ledgerStatementService.ts` | M1 | free | 14 |  |  |  |  |
| `server/services/libraryFinePaymentService.ts` | M1 | free | 20 | 1 |  |  |  |
| `server/services/libraryService.ts` | M4 | free | 13 |  |  | 4 | 1 |
| `server/services/libraryWorkflowService.ts` | M4 | free | 19 | 3 |  | 1 |  |
| `server/services/locationService.ts` | M4 | free | 9 |  |  |  |  |
| `server/services/manebRegistrationService.ts` | M2 | free | 1 |  |  |  |  |
| `server/services/mappingService.ts` | M0 | free | 8 | 2 |  |  |  |
| `server/services/monitoringService.ts` | M3 | free | 3 |  | 2 |  |  |
| `server/services/notificationService.ts` | M5 | free | 9 |  |  |  | 2 |
| `server/services/openingBalanceService.ts` | M1 | free | 14 |  |  |  |  |
| `server/services/passwordResetService.ts` | M6 | free | 1 |  |  |  |  |
| `server/services/paymentV2Service.ts` | M1 | free | 20 | 1 |  | 2 | 2 |
| `server/services/paymentVerificationService.ts` | M1 | free | 8 |  |  |  |  |
| `server/services/payrollApprovalService.ts` | M1 | free | 15 | 1 | 2 |  |  |
| `server/services/payrollCalculation.ts` | M1 | free | 1 |  |  |  |  |
| `server/services/payrollDisbursementService.ts` | M1 | overlap | 17 |  | 1 |  |  |
| `server/services/payrollLockService.ts` | M1 | free | 23 | 1 |  |  |  |
| `server/services/payrollService.ts` | M1 | free | 12 |  | 1 | 1 |  |
| `server/services/payrollSupport.ts` | M1 | free | 8 |  |  |  |  |
| `server/services/pdfBranding.ts` | M6 | free |  |  |  | 2 |  |
| `server/services/pendingActionService.ts` | M1 | overlap | 11 |  | 3 |  |  |
| `server/services/periodCloseReportService.ts` | M1 | free | 1 |  |  |  | 1 |
| `server/services/periodCloseService.ts` | M1 | free | 31 |  | 1 |  |  |
| `server/services/placementAdvisoryAIService.ts` | M5 | free | 1 |  |  |  |  |
| `server/services/placementMatchingService.ts` | M1 | free | 1 |  |  |  |  |
| `server/services/postingRecoveryService.ts` | M0 | free | 8 |  | 1 |  |  |
| `server/services/procurementPostingService.ts` | M4 | free | 4 |  |  |  |  |
| `server/services/procurementService.ts` | M4 | free | 66 | 7 | 1 |  |  |
| `server/services/promotionService.ts` | M2 | overlap | 11 | 5 |  |  |  |
| `server/services/receiptService.ts` | M1 | free | 8 |  |  |  |  |
| `server/services/receiptV2Service.ts` | M1 | free | 1 |  |  |  |  |
| `server/services/receivablesReversalService.ts` | M0 | free | 42 |  |  | 5 |  |
| `server/services/reconciliationReportService.ts` | M1 | free | 2 |  |  |  |  |
| `server/services/reconciliationService.ts` | M1 | free | 32 |  |  |  |  |
| `server/services/reconciliationSignOffService.ts` | M1 | free | 20 |  |  |  |  |
| `server/services/refundService.ts` | M0 | free | 34 |  |  | 3 |  |
| `server/services/refundVoucherService.ts` | M0 | free | 3 |  |  |  |  |
| `server/services/repairRules.ts` | M1 | overlap | 27 |  |  |  |  |
| `server/services/repairService.ts` | M1 | free | 1 |  |  |  | 1 |
| `server/services/reportCardService.ts` | M2 | free | 12 |  |  |  |  |
| `server/services/reportExportService.ts` | M3 | free | 1 |  |  |  | 1 |
| `server/services/reporting/insights.ts` | M3 | free | 18 |  |  | 1 | 1 |
| `server/services/reporting/thresholds.ts` | M3 | free | 4 |  |  |  |  |
| `server/services/riskService.ts` | M2 | overlap | 10 |  |  | 5 |  |
| `server/services/scholarshipService.ts` | M1 | free | 20 |  |  |  |  |
| `server/services/settingsService.ts` | M5 | free | 4 |  |  |  |  |
| `server/services/signatureService.ts` | M5 | free | 2 |  |  |  |  |
| `server/services/sponsorRefundService.ts` | M1 | free | 21 |  |  | 2 |  |
| `server/services/sponsorService.ts` | M1 | free | 26 |  |  | 3 |  |
| `server/services/staffLoanMath.ts` | M4 | free | 2 |  |  |  |  |
| `server/services/staffLoanService.ts` | M4 | free | 17 | 3 | 3 |  |  |
| `server/services/statutoryRemittanceService.ts` | M0 | free | 7 | 1 | 1 |  |  |
| `server/services/stocktakeService.ts` | M4 | free | 17 | 1 |  |  |  |
| `server/services/studentCreditService.ts` | M2 | free | 4 |  |  |  |  |
| `server/services/studentService.ts` | M2 | overlap | 38 | 1 | 1 |  |  |
| `server/services/studentStatementService.ts` | M2 | free | 3 |  |  |  |  |
| `server/services/supplierInvoiceService.ts` | M1 | free | 35 |  |  |  |  |
| `server/services/transcriptService.ts` | M2 | overlap | 7 |  |  |  |  |
| `server/services/transferAdviceService.ts` | M0 | free | 1 |  |  |  |  |
| `server/services/userManagementService.ts` | M5 | overlap | 4 | 1 |  |  |  |
| `server/services/vercelMonitoringService.ts` | M3 | free | 3 |  | 2 |  |  |
| `server/templates/emails/announcement.ts` | M5 | free | 3 |  |  |  |  |
| `server/templates/emails/application-received.ts` | M5 | free | 3 |  |  |  |  |
| `server/templates/emails/contract-alert.ts` | M6 | free | 8 |  |  |  |  |
| `server/templates/emails/fee-reminder.ts` | M1 | free | 5 |  |  |  |  |
| `server/templates/emails/leave-update.ts` | M4 | free | 6 |  |  |  |  |
| `server/templates/emails/newsletter-confirm.ts` | M6 | free | 1 |  |  |  |  |
| `server/templates/emails/overdue-library.ts` | M4 | free | 5 |  |  |  |  |
| `server/templates/emails/password-reset.ts` | M6 | free | 1 |  |  |  |  |
| `server/templates/emails/placement-update.ts` | M5 | free | 3 |  |  |  |  |
| `server/templates/emails/result-release.ts` | M2 | free | 4 |  |  |  |  |

**No scanner signal (78). Still read once for copy and states in the named task:** `actions/settings.actions.ts` (overlap) M5; `server/jobs/contractExpiryJob.ts` M0; `server/jobs/feeReminderJob.ts` M1; `server/jobs/installmentCheckJob.ts` M1; `server/jobs/overdueLibraryJob.ts` M4; `server/jobs/revenueRecognitionJob.ts` M1; `server/lib/calendarVisibility.ts` M5; `server/lib/evidenceFileUpload.ts` M0; `server/lib/guardian/invitationEmail.ts` M5; `server/lib/guardian/matching.ts` M1; `server/lib/guardian/names.ts` M5; `server/lib/guardian/nationalId.ts` M5; `server/lib/guardian/parentDto.ts` (overlap) M5; `server/lib/guardian/phone.ts` M5; `server/lib/guardian/proposal.ts` M5; `server/lib/guardian/relationship.ts` M5; `server/lib/paymentVisibility.ts` M1; `server/lib/sanitizeRichText.ts` M0; `server/lib/selfReview.ts` M0; `server/lib/sendError.ts` M0; `server/lib/sequenceNumbers.ts` M0; `server/lib/statementMatching.ts` M1; `server/middleware/activityLog.ts` M0; `server/middleware/idempotency.ts` M0; `server/services/ageingService.ts` M1; `server/services/analytics/academicLogic.ts` M3; `server/services/analytics/admissionsLogic.ts` M3; `server/services/analytics/assetRegisterLogic.ts` M3; `server/services/analytics/examWorkflowLogic.ts` M2; `server/services/analytics/executiveLogic.ts` M3; `server/services/analytics/financeAging.ts` M1; `server/services/analytics/financeLogic.ts` M1; `server/services/analytics/stocktakeLogic.ts` M3; `server/services/analytics/studentLogic.ts` M2; `server/services/analytics/studentPlacementReport.ts` M2; `server/services/applicationService.ts` M5; `server/services/approvals/announcementAdapter.ts` M1; `server/services/approvals/pendingActionAdapter.ts` (overlap) M1; `server/services/approvals/registry.ts` (overlap) M1; `server/services/approvals/types.ts` M1; `server/services/auditService.ts` (overlap) M5; `server/services/controlAccountService.ts` M1; `server/services/controlCentreService.ts` M1; `server/services/depreciationMath.ts` M1; `server/services/digitalViewRecorder.ts` M0; `server/services/geminiService.ts` M5; `server/services/guardian/config.ts` M5; `server/services/guardian/db.ts` M5; `server/services/guardian/firebaseIdentity.ts` M5; `server/services/guardian/guardianAccess.ts` M5; `server/services/guardian/guardianDirectorySync.ts` M5; `server/services/guardian/guardianIdentityService.ts` M5; `server/services/guardian/guardianLinkService.ts` M5; `server/services/guardian/guardianNationalIdService.ts` M5; `server/services/guardian/guardianOnboardingService.ts` M5; `server/services/guardian/prismaDb.ts` M5; `server/services/inventoryBalance.ts` M4; `server/services/inventoryCosting.ts` M4; `server/services/loanStatementPdf.ts` M6; `server/services/loginTelemetryService.ts` M6; `server/services/matching/diversify.ts` M1; `server/services/matching/index.ts` M1; `server/services/matching/scoring.ts` M1; `server/services/matching/taxonomy.ts` M1; `server/services/matching/types.ts` M1; `server/services/notificationFeedService.ts` M1; `server/services/pendingActionExecutor.ts` (overlap) M1; `server/services/placementService.ts` M5; `server/services/registerReportingService.ts` M3; `server/services/reportService.ts` (overlap) M3; `server/services/reporting/kpi.ts` M3; `server/services/riskJob.ts` (overlap) M2; `server/services/schoolLogoService.ts` M0; `server/services/sessionService.ts` M5; `server/services/syncState.ts` M0; `server/services/systemHealthService.ts` M0; `server/templates/documents/letterhead.ts` M6; `server/templates/emails/base.ts` M6

## 8. Shared package (68 files)

| File | Task | Branch | Messages | With em dash | Raw enum in message | Money calls | Date calls |
|---|---|---|---|---|---|---|---|
| `packages/shared/constants/approvals.ts` | M1 | overlap |  |  |  | 1 |  |
| `packages/shared/constants/chartOfAccounts.ts` | M1 | free | 57 |  |  |  |  |
| `packages/shared/constants/exams.ts` | M2 | free | 10 |  |  |  |  |
| `packages/shared/constants/malawi/academic.ts` | M0 | free | 8 | 1 |  |  |  |
| `packages/shared/constants/malawi/currency.ts` | M0 | free |  |  |  | 3 |  |
| `packages/shared/constants/malawi/finance.ts` | M1 | free | 3 |  |  | 3 |  |
| `packages/shared/constants/universities.ts` | M0 | free | 25 |  |  |  |  |
| `packages/shared/schemas/announcement.ts` | M5 | free | 1 |  |  |  |  |
| `packages/shared/schemas/assets.ts` | M4 | free | 1 |  |  |  |  |
| `packages/shared/schemas/assetsInventoryProcurement.ts` | M4 | free | 2 |  |  |  |  |
| `packages/shared/schemas/calendarEvent.ts` | M5 | free | 1 |  |  |  |  |
| `packages/shared/schemas/finance.ts` | M1 | free | 21 |  |  |  | 1 |
| `packages/shared/schemas/guardianPortal.ts` | M5 | free | 1 |  |  |  |  |
| `packages/shared/schemas/hr.ts` | M4 | free | 5 |  |  |  |  |
| `packages/shared/schemas/library.ts` | M4 | free | 1 |  |  | 1 |  |
| `packages/shared/schemas/placement.ts` | M5 | free | 1 |  |  |  |  |
| `packages/shared/schemas/settings.ts` | M5 | free | 5 |  |  |  |  |
| `packages/shared/schemas/student.ts` | M2 | overlap | 5 |  |  |  |  |
| `packages/shared/types/api.ts` | M0 | overlap |  |  |  | 1 |  |
| `packages/shared/types/reporting-student.ts` | M2 | overlap |  |  |  | 2 |  |
| `packages/shared/types/settings.ts` | M5 | free | 110 | 2 |  | 3 |  |

**No scanner signal (47). Still read once for copy and states in the named task:** `packages/shared/constants/admissions.ts` (overlap) M6; `packages/shared/constants/audit.ts` M5; `packages/shared/constants/breakpoints.ts` M0; `packages/shared/constants/countries.ts` M0; `packages/shared/constants/guardianPortal.ts` M5; `packages/shared/constants/malawi/demographics.ts` M0; `packages/shared/constants/malawi/districts.ts` M0; `packages/shared/constants/malawi/holidays.ts` M5; `packages/shared/constants/malawi/identity.ts` M0; `packages/shared/constants/malawi/index.ts` M0; `packages/shared/constants/malawi/registration.ts` M0; `packages/shared/constants/malawi/subjects.ts` M0; `packages/shared/constants/matching.ts` M1; `packages/shared/constants/pageAccess.ts` (overlap) M0; `packages/shared/constants/pendingActions.ts` M1; `packages/shared/constants/signature.ts` M5; `packages/shared/constants/storage.ts` M0; `packages/shared/constants/superUser.ts` M5; `packages/shared/schemas/admin.ts` M0; `packages/shared/schemas/approvals.ts` M1; `packages/shared/schemas/exam.ts` M2; `packages/shared/schemas/finance-assets.ts` M1; `packages/shared/schemas/problemReport.ts` M3; `packages/shared/types/calendar.ts` M5; `packages/shared/types/finance-assets.ts` M1; `packages/shared/types/finance-control.ts` M1; `packages/shared/types/finance-period-close.ts` M1; `packages/shared/types/finance-repair.ts` (overlap) M1; `packages/shared/types/finance-statements.ts` M1; `packages/shared/types/monitoring.ts` M3; `packages/shared/types/permissions.ts` (overlap) M0; `packages/shared/types/reporting-academic.ts` M3; `packages/shared/types/reporting-admin.ts` M3; `packages/shared/types/reporting-admissions.ts` M3; `packages/shared/types/reporting-attendance.ts` M2; `packages/shared/types/reporting-exams.ts` M2; `packages/shared/types/reporting-executive.ts` M3; `packages/shared/types/reporting-finance.ts` M1; `packages/shared/types/reporting-hr.ts` M3; `packages/shared/types/reporting-library.ts` M3; `packages/shared/types/reporting-operations.ts` M3; `packages/shared/types/reporting.ts` M3; `packages/shared/types/roles.ts` M0; `packages/shared/types/vercel-monitoring.ts` M3; `packages/shared/utils/assignment.ts` M2; `packages/shared/utils/leave.ts` M4; `packages/shared/utils/retirement.ts` M0

## 9. Database

174 Prisma models, 143 enums, 90 migrations on `main`. This initiative adds **no migration** (plan, section "Database"). Every enum needs a label map entry (task F-3):

ExitReason, YearOutcome, OrphanStatus, SupportNeedType, AdmissionType, StudentStatus, Sex, ClassStatus, SubmissionStatus, AttendanceStatus, ApplicationStatus, Weekday, TimetableType, FeeCategory, FeeSchedule, FeeCommitmentStatus, InvoiceStatus, PaymentMethod, ExpenseCategory, ExpenseStatus, PayrollStatus, SponsorType, DiscountType, InstallmentStatus, LibraryFinePaymentStatus, LibraryFinePaymentSource, FineKind, FineStatus, AccountType, StatementSection, AccountMappingStatus, FinancialAccountCategory, FinancialAccountStatus, FinancialAccountUse, JournalStatus, FinancialPeriodStatus, JournalEntryKind, FinancialSourceType, PartyType, FinancialTransactionType, FinancialDirection, FinancialTransactionStatus, IdempotencyStatus, PostingExceptionKind, PostingExceptionSeverity, PostingExceptionStatus, FinancialEvidenceKind, OpeningBalanceStatus, ExamType, ExamStatus, ManebExamType, ManebStatus, ManebRegistrationStatus, ManebRegistrationSource, StaffRole, EmploymentType, EmploymentCategory, QualificationLevel, TrainingRoute, StaffExitReason, StaffStatus, LeaveType, LeaveStatus, LoanStatus, BookCategory, BorrowerType, BorrowStatus, BorrowCondition, DigitalResType, PendingActionStatus, PromotionStatus, StaffPromotionStatus, ReviewStatus, PlacementStatus, PlacementEntrySource, AssetCategory, AssetCondition, AssetStatus, AssetAssigneeType, AssetAssignmentStatus, AssetRequestStatus, AssetAdvanceStatus, BudgetWindowType, BudgetWindowStatus, BudgetCommitmentStatus, AssetClassification, AssetSourceType, ProcurementSource, ProcurementStatus, ProcurementLineClassification, RFQStatus, QuotationStatus, PurchaseOrderStatus, GoodsReceiptStatus, InventoryTransactionType, StocktakeStatus, VarianceType, VarianceStatus, LegacyMappingType, LegacyMappingStatus, GuardianProfileStatus, GuardianContactKind, GuardianContactVerification, GuardianLinkStatus, GuardianLinkSource, GuardianEvidence, GuardianInvitationChannel, GuardianInvitationStatus, GuardianRequestStatus, GuardianBatchStatus, GuardianBatchItemAction, RecognitionStatus, InvoiceLineKind, PaymentStatus, PaymentVerificationStatus, StudentCreditStatus, AdjustmentRequestStatus, InvoiceAdjustmentKind, RefundStatus, RefundSource, ScholarshipFunding, ScholarshipApproval, SponsorChargeStatus, BudgetApprovalStatus, ExpensePaidStatus, ExpensePaymentStatus, SupplierInvoiceStatus, SupplierPaymentDetailStatus, PayrollDisbursementStatus, PayslipPaymentStatus, StatutoryRemittanceKind, StatutoryRemittanceStatus, StaffLoanRepaymentSource, FineDeductionConsentStatus, AccountTransferKind, AccountTransferStatus, StatementImportStatus, StatementFormat, StatementLineStatus, ReconciliationMatchMethod, ReconciliationAdjustmentKind, ReconciliationStatus, CashCountStatus
