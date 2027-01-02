# Screens

"Panels" are in `components/reports/panels`. Names like `HighRankClassPanel` are functions written inside `app/(auth)/reports/page.tsx`; all of those leave that file in AH-5.2.

## Rules for every screen here

- `docs/hills/RULEBOOK.md` applies: one surface, no nested cards, status as coloured text with a dot (R2.1), "MWK" (R4.8), no "hub" or "insights" (R4.7), one row of at most five tabs (R5.5), tables of 25 rows (R7.1), chart limits (R3.5).
- Use the existing `QueryState`, `ReportTable`, `ReportKpiStrip`, `ReportCard`, `ChartCard`, `Chart`, `FilterBar`. Do not add a second table, card or chart component.
- Each section handles the five states of D-15.
- Each section says what it covers ("Term 1, 2026/2027", "As at today", "Last 90 days").
- Headings name the thing ("Attendance by class"). No slogans, no explanatory filler, no decorative icons beside headings, no colour without a word, no figure shown as 0 when it is unknown.
- Check each screen at 360 px and desktop width, light and dark, keyboard only.

## Reports page: sections per role

The `tab` value in the URL stays the report id (D-14). Section = tab; report = entry in the "Report" select.

| Role | Sections and their reports |
|---|---|
| admin | **Overview**: overview. **Security**: security, sessions, audit. **Usage**: governance, adoption. **Operations**: operations, assets, inventory |
| high_rank | **Overview**: overview. **Students**: enrollment, admissions, attendance, placements. **Teaching**: performance, classes, teachers, completion, teaching. **Money**: finance, aging, procurement, stocktake, assets, inventory. **Staff and school**: workforce, leave, contracts, circulation, governance |
| finance | **Overview**: overview. **Fees**: collection, outstanding, aging, payments, scholarships. **Spending**: expenses, cashflow, payroll. **Stores**: procurement, stocktake, assets, inventory |
| library | **Overview**: overview. **Loans**: circulation, borrowing, fines. **Collection**: digital, stock |
| lower_rank | **Admissions**, **Enrollment**, **Attendance** |
| academic | **Teaching**: teaching. **Marks**: marks, readiness. **Students**: students, attendance. **Assignments**: assignments |
| exam_officer | **Marks**: completion, marks, subjects. **Workflow**: pipeline. **MANEB**: maneb, candidates, placements |
| hr | **Overview**: overview. **Staff**: workforce, contracts, reviews. **Time**: leave, teaching. **Loans**: loans |
| student | **Overview**: overview. **Results**: summary, progress, placement. **Class work**: assignments, attendance. **Library**: library. **Fees**: fees |

A report appears only if the caller's permissions allow it (`GET /reporting/capabilities`), not because of the role name. A super user's extra permissions add reports the same way.

The three "summary" tabs for high_rank, finance and academic repeat the overview and are removed. The student "summary" tab is the results list and stays, labelled "Results".

## Reports page: what happens to each in-page panel

| Function (line) | Data today | Action |
|---|---|---|
| `KpiCard`, `ChartCard`, `SectionHeader`, `SkeletonChart`, `EmptyState` (379-457) | local copies | Delete; use the shared components |
| `RoleTabs` (458) | `ROLE_TABS` by role | Replace with the registry and `ModuleTabs` |
| `AdminOverviewPanel`, `AdminActionBreakdownChart`, `AdminHeatmapPanel` (497-691) | legacy admin, `/reports/admin` | Move into `panels/AdminPanels.tsx` on governance and overview data |
| `AdminAuditPanel` (714) | `/reports/audit` | Move into `panels/AdminPanels.tsx`; keep server paging and resizable columns |
| `HighRankPerformancePanel` (905) | school trend, MANEB stats | Move into `panels/AcademicPanels.tsx` |
| `HighRankClassPanel` (1000) | class and subject comparison, embeds exam panels | Move into `panels/AcademicPanels.tsx` |
| `HighRankTeachersPanel` (1128) | teacher effectiveness | Replace with "Results by subject teacher" table: class, subject, teacher, marks entered, average, pass rate. Sorted by class. No score bar, no ranking |
| `HighRankEnrollmentPanel` (1256) | enrolment trend | Delete; `AdmissionsPanels` `EnrollmentTab` gains the trend |
| `HighRankFinancePanel` (1311) | `/analytics/school/financial-summary` plus finance panels | Move into `panels/FinancePanels.tsx` |
| `FinanceCollectionPanel`, `FinanceOutstandingPanel`, `FinanceExpensesPanel`, `FinanceCashFlowPanel`, `FinancePayrollPanel`, `FinanceScholarshipsPanel` (1415-2366) | legacy finance | Move into `panels/FinancePanels.tsx` on the new routes |
| `LibraryOverviewPanel`, `LibraryBorrowingPanel` (1896-2017) | legacy library | Merge into `panels/LibraryPanels.tsx` |
| `AcademicSubjectsPanel` (2018) | legacy subject performance | Delete; "subjects" uses the teaching and subject-comparison data |
| `ManebAnalyticsPanel`, `ManebCandidatesPanel` (2120, 2439) | legacy MANEB | Move into `panels/ExamPanels.tsx` |
| `MarksDistributionPanel` (2367) | legacy marks distribution | Move into `panels/ExamPanels.tsx` |
| `SummaryStat`, `HighRankSummaryPanel`, `FinanceSummaryPanel`, `AcademicSummaryPanel` (2519-2815) | `/reports/*` | Delete (duplicates of the overviews) |
| `StudentSummaryPanel` (2816) | `/reports/student` (broken) | Rewrite in `panels/StudentPanels.tsx` as "Results" on the gated progress report, with a plain message when fees hold a term back |
| `ReportsContent` (2896) | page shell | Stays as the page, under 200 lines |

## Existing panel files

| File | Changes |
|---|---|
| `panels/common.tsx` | `OverviewSection` and `AttentionCard` show `unavailable` entries with retry; show basis |
| `panels/AttendancePanels.tsx` | Error state on all four charts; "registers taken X of Y days" above the rate; "Every active class" becomes the classes of the chosen year |
| `panels/AcademicPanels.tsx` | Error states; completeness on marks and assignments |
| `panels/AdmissionsPanels.tsx` | Enrolment by placement, with a note when current class was used; trend; exits |
| `panels/AdminPanels.tsx` | Error states on 11 charts; gains moved panels |
| `panels/ExamPanels.tsx` | Candidate-based completion; error states |
| `panels/ExecutivePanels.tsx` | Render `unavailable` for attention, not only overview warnings |
| `panels/FinancePanels.tsx` | Error states; "As at today" on outstanding and ageing |
| `panels/HrPanels.tsx` | Error states; "As at today" where the picker does not apply |
| `panels/LibraryPanels.tsx` | Error states; window labels |
| `panels/OperationsPanels.tsx` | Error states; any "MK" to "MWK" |
| `panels/StudentPanels.tsx` | New results section; money through the shared formatter |
| `ui/ReportKpiStrip.tsx` | Quality and basis under the value; definition reachable by tap and keyboard, not only hover |
| `ui/ReportFilters.tsx`, `ui/useReportParams.ts` | Period picker shown only for reports whose basis uses it |
| `ui/ReportExport.tsx` | Server export for named-person tables (D-13) |
| `components/shared/ChartCard.tsx` | `isError`, `onRetry` |

## Dashboards (`components/dashboards`)

| File | Change |
|---|---|
| `HighRankDashboard.tsx` | Enrolment, performance, class comparison, staff and borrowing data move to the new routes; attention shows what could not be checked |
| `AdminDashboard.tsx` | Login trend from the security report; `unavailable` |
| `StudentDashboard.tsx` | Trend and attendance from `/reporting/student/*`; fee-held results never drawn |
| `AcademicDashboard.tsx` | Pupils to watch come from the one attention definition, own classes only |
| `FinanceDashboard.tsx` | `useFinanceSummary` and `useFinanceOverview` must show the same totals; if they cannot, show one |
| `LibraryDashboard.tsx` | Borrowing trend from circulation |
| `HRDashboard.tsx`, `ExamOfficerDashboard.tsx`, `LowerRankDashboard.tsx` | Error and `unavailable` states; no other data change |
| `DashboardSections.tsx`, `DashboardReport.tsx`, `DashboardIntro.tsx` | Shared states only |

## Other screens

| Screen | Change |
|---|---|
| Exams page: `components/exams/AnalyticsPanel.tsx` (includes `StudentAnalyticsPanel`) | Teaching scope; roster counts (after exam EX-12); no second definition of at-risk |
| Exam detail | **New**: "Candidates" list with count; add and remove with reason for exam_officer and high_rank |
| Assignment detail (teacher) | Submission list built from recipients |
| Calendar event form | **New**: "No school on these days" checkbox |
| Settings | **New** "Report thresholds" and attendance floor rows on the Attendance and reports page (settings ACC-2.4). Term dates are entered in the existing Terms table (HC-1.1) |
| Student profile risk badge, `components/shared/StudentRiskBadge.tsx` | Level from visible domains |
| Finance page: `ReportsExportPanel`, `LedgerStatements`, `IncomeExpenseChart`, `payroll/PayrollInsightsTab` | Finance-owned. Only check they have error states and use the same totals |
| Public home page statistics | Hide groups under 5 |
| Parent pages | No change |
