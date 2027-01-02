# Who may edit what

One owner per file. Paths are under `apps/web/src` unless stated. A file not listed belongs to the plan that creates it;
an existing file not listed is frozen until you record a request in your `00-PARALLEL.md`.
Codes: HR, ACC (settings), COM (communications), EXM (exams), AH (analytics), AIH (assets), IMP (import),
PH (production), FIN, SIS, HC (leftovers only), S0 (step zero).

## Shared registries: split into one file per plan

Step zero turns each into an index that joins fragments. A plan edits only its own fragment. Nobody edits the index.

| Registry | Fragment |
|---|---|
| Permissions and role grants | `packages/shared/types/permissions/<plan>.ts` |
| Navigation and page access | `packages/shared/navigation/<plan>.ts`, `pageAccess/<plan>.ts` |
| Setting keys and types | `packages/shared/types/settings/<plan>.ts` |
| Audit action severity | `server/audit/severity/<plan>.ts` |
| Approval sources and renderers | `server/approvals/sources/<plan>.ts`, `components/approvals/renderers/<plan>.tsx` |
| Daily jobs | `server/jobs/registry/<plan>.ts` |
| Storage prefixes and file access | `server/files/<plan>.ts` (read by `app/api/files/[fileId]/route.ts`) |
| Rate limits, public paths, sitemap | `server/security/<plan>.ts` |
| Parent fence allowlist | `server/parentFence/<plan>.ts` |
| Dashboard attention items, report registry | `lib/hills/attention/<plan>.ts`, `server/reports/<plan>.ts` |
| Access-policy test cases | `server/__tests__/accessPolicy/<plan>.ts` |
| Notification handlers | `server/comms/handlers/<plan>.ts` |
| API routers | step zero mounts an empty router for every new route file in `lib/api-app.ts`; plans edit only the router |

If the real file's layout makes a fragment awkward, step zero may pick a different path, and updates this table in the same change.

## Database

- `schema.prisma`: step zero adds one marker block per plan at the end, and per-plan marker lines inside `Student`,
  `StaffProfile` and `Class` for relation fields. Write only under your own marker.
- Fields on other existing models: `StaffProfile` columns HR; `Student` optional-field nullability S0, then IMP;
  `Exam`, `ExamMark`, `TermResult`, `AnnualResult`, `ManebRecord` EXM; `CalendarEvent` COM; `Department.headStaffId` AIH;
  `Borrowing`, `BookConditionLog`, `Invoice.kind` IMP; asset and stock models AIH.

## Server

| Owner | Services (`server/services`) and jobs | Routes (`server/routes`) |
|---|---|---|
| HR | `hrService`, `userManagementService`, `leaveConflictService`, `payroll*`, `staffLoan*`, `loanStatementPdf`, `fineDeductionService`, `analytics/hr*`, `jobs/contractExpiryJob` | `hr`, `payroll`, `users` (except notification preferences), `holidays`, `public/careers`, `calendar/leave`, `calendar/holidays`, `reporting/hr` |
| ACC | `settingsService`, `schoolLogoService`, `signatureService`, `sessionService`, `passwordResetService`, `loginTelemetryService`, `lendingRules`, `billingRules` | `settings` (except finance keys), `signatures`, `sessions`, `auth` |
| COM | `announcementService`, `calendarEventService`, `notification*Service`, `comms/*`, `lib/email.ts`, `lib/push*.ts`, `templates/emails/*`, `algolia/announcements` | `announcements`, `notifications`, `calendar` (aggregator), `public/contact`, `public/newsletter` |
| EXM | `examService`, `gradeService`, `classService`, `assignmentService`, `promotionService`, `manebRegistrationService`, `termPublication`, `reportCardService`, `transcriptService`, `history/{publishedResults,resultSealing,resultVersions,reportCardFromRevision,transcriptFromRevisions,documentService,documentList}` | `exams`, `promotion`, `classes`, `assignments`, `public/maneb`, `calendar/exams` |
| AH | `analyticsService`, `reportService`, `reportExportService`, `reportingScope`, `riskService`, `riskJob`, `registerReportingService`, `analytics/*` (not hr, operations, asset, stock), `algolia/studentsRisk` | `analytics`, `reports`, `reporting/*` (not hr), `public/placement-stats` |
| AIH | `asset*Service`, `mappingService`, `inventory*`, `locationService`, `procurement*`, `stocktakeService`, `analytics/{operations,assetRegister,stockLevel,stocktake,procurementValue}*` | `assets`, `inventory`, `locations`, `procurement`, `stocktakes`, `reporting/operations` |
| IMP | `studentService`, `library*Service`, `digitalViewRecorder`, `algoliaService` core, `import/*`, `jobs/overdueLibraryJob`; term-0 handling only in `feeService`, `bulkInvoiceService`, `invoiceAccrualService`, `studentStatementService` | `students`, `library`, `search`, `algoliaAdmin` |
| PH | `pdfBranding`, `geminiService`, `placement*Service`, `monitoringService`, `systemHealthService`, `vercelMonitoringService` | `public/site`, `gallery`, `placements`, `monitoring*`, `health` |
| FIN | all other finance services; `jobs/{feeReminder,installmentCheck,latePenalties,revenueRecognition,reconciliationOverdue}Job` | `finance*`, `finances`, `openingBalances` |
| SIS | `enrollmentService`, `lifecycleService`, `student{Case,Clearance,Duplicate,Integrity,Access,Timeline,360}Service`, `retentionReportService`, `applicationService`, guardian services | `parent`, `guardians`, `guardianClaim`, `applications`, `cases` |
| HC | `attendanceService`, other `history/*` | `attendance`, `history` |

`server/approvals`, `pendingAction*` and `auditService` are core files: frozen after step zero, extended through fragments.

## Screens

| Owner | Pages (`app`) | Components |
|---|---|---|
| HR | `hr`, `user-management`, public `academic-advertisements` | `hr`, `dashboards/HRDashboard`, `reports/**/HrPanels`, payroll screens in `finances` |
| ACC | `settings` layout, `login`, `change-password`, `complete-registration`, `forgot-password`, `reset-password`, `apply` account steps | `settings/*` (not the slot panels of others, not `settings/finance`) |
| COM | `announcements`, `calendar`, public `newsletter/*`, `news`, `events`, `notices` | `announcements`, `calendar`, `NotificationBell` |
| EXM | `exams`, `classes` | `exams` (not `AnalyticsPanel`), `classes`, `shared/PrintableReportCard` |
| AH | `reports`, `dashboard` | `reports` (not HR or operations panels), `dashboards` (not HR), `exams/AnalyticsPanel` |
| AIH | `assets`, new `procurement` | `assets`, `finances/ProcurementWorkspace`, `reports/**/OperationsPanels`; the one procurement entry in `finances/page.tsx` |
| IMP | `library`, new `imports` | `library`, `imports`, `MarksImportButtons`, `parent/{ParentFees,ParentLoans}` |
| PH | other public pages, `privacy`, `terms`, `gallery-admin`, `placements`, `timetable`, `approvals`, `monitoring` (system) | `shared`, `ui`, `brand`, `motion`, `placements`, `approvals` (not renderers of others), `providers` |
| FIN | `finances` | `finances` (not payroll or procurement), `settings/finance` |
| SIS | `students`, `applications`, `cases`, `guardians`, `monitoring/{data-checks,retention}`, `parent` | `students`, `applications`, `cases`, `guardians`, `parent/ParentShell` |
| HC | `attendance` | `history` |

Slot components belong to the owner named in [CONTRACTS.md](CONTRACTS.md), even inside another plan's folder.

## Words and formats

PH owns the shared formatter (`format.ts`), `QueryState`, `EmptyState`, `FormField`, `ReasonDialog` and `ConfirmDialog`.
PH does not restyle another plan's screens: each owner applies the PH standards (`production-hardening/02-standards.md`)
to the screens it owns.
