# Tasks

Paths are relative to `apps/web/src` unless they start with `apps/` or `packages/`. `A/` = `server/services/analytics/`, `R/` = `server/routes/`, `S/` = `server/services/`.

Every task: write the failing test first, make it pass, run `typecheck`, `lint` and `test`, add a log line in `README.md`. "Done when" is the acceptance check.

## AH-1 Wrong numbers and broken screens (no schema change)

### AH-1.1 One term calendar (F-03, OD-3)
- **Why changed (30 Dec):** Historical Continuity HC-1.1 is built on `feat/student-360`: it added the `AcademicTerm` table and a "Terms" table under Settings. Finance, report cards and the calendar still read the old Settings keys `term1_start` to `term3_end`. After the merge a school could enter two different sets of dates. This task ends that.
- **Files:** the body of `getTermWindow` and its test. Step zero already moved every reader to it; do not edit the finance, report-card or attendance services.
- **Steps:** `getTermWindow` wraps HC's `getTermCalendar`: the entered row if there is one, else the built-in dates, and it returns which (`source: 'entered' | 'default'`). Move every reader above onto it; `termWindowFor` goes. Delete the six term-date settings keys, their inputs and `getTermDates`. Keep the `HC-SEAM:att-range` line. Term `0` (brought-forward invoices, data import IMP-4.2) has no window. In `useViewingPeriod` and `useSettings`, confirm the current term comes from Settings and record what you find.
- **Care:** invoice accrual and the finance registers move money and period figures. Before changing them, write a test with `AcademicTerm` holding the same dates the Settings keys held and show the results are identical. Update `history/attendanceWindowAgreement.test.ts` and `termDatesCheck.test.ts`; do not delete them.
- **Seam:** tell the settings-hardening owner (the keys leave its catalogue) and the finance owner.
- **Done when:** with `AcademicTerm` holding the 2026/27 dates, a register on 20 April 2027 appears in Term 3 attendance, chronic absence and risk; a year with no entered dates is shown as "term dates not entered, built-in dates used", not as zero.

### AH-1.2 Zero is not the same as unknown
- **Files:** `S/analyticsService.ts` (`pct`, `avg`), callers that move in AH-4; `packages/shared/types`.
- **Steps:** replace with `ratioPct` and a null-returning mean from `reporting/kpi.ts`; charts drop null points; tables print "N/A".
- **Done when:** a class with no marks shows no pass rate, not 0%.

### AH-1.3 Void and reversed excluded (F-01, F-02)
- **Files:** new `S/reporting/financeFacts.ts`; `A/financeAnalytics.ts`, `A/financeLogic.ts`, `A/studentAnalytics.ts`, `S/analyticsService.ts`, `S/reportService.ts`, `S/reportExportService.ts`.
- **Steps:** add `LIVE_INVOICE` and `LIVE_PAYMENT`; route every reporting read through financeFacts; search for `invoice.` and `payment.` under the files above until none is left.
- **Brought-forward debt:** data import IMP-4.2 adds `Invoice.kind = BROUGHT_FORWARD` with term 0. Count it in amounts outstanding and ageing; leave it out of "billed this term" and the term collection rate.
- **Done when:** a fixture with one voided invoice and one reversed payment gives a collection rate and payment mix that ignore both and no "balances differ" warning.

### AH-1.4 Student results tab (F-04)
- **Note (30 Dec):** Student 360 SIS-2 already gates `GET /reports/student` for learners on the branch (released terms only, held terms listed in `withheld`). Keep exactly that rule when moving the panel; read publication only through `S/termPublication.ts`, which exam hardening EX-23 will repoint.
- **Files:** `components/reports/panels/StudentPanels.tsx`, `app/(auth)/reports/page.tsx`, `hooks/useReports.ts`, `R/reports.ts`, `S/reportService.ts`.
- **Steps:** rewrite the "Results" list on `useMyProgress` (`terms` and `withheldTerms` from `GET /reporting/student/progress`); show held terms as held, with no figures; delete `StudentSummaryPanel`, `useStudentReport`, `GET /reports/student` and `getStudentReport`.
- **Done when:** a student sees released terms; a term with an unpaid balance says it is held and shows no numbers; nothing calls `/reports/student`.

### AH-1.5 Departures (F-06)
- **Files:** `S/analyticsService.ts:690`.
- **Steps:** count `Student.exitDate` in the month instead of an audit action.
- **Done when:** archiving a student with an exit date adds one departure.

### AH-1.6 Library fine collections (F-15)
- **Files:** `A/libraryAnalytics.ts`, `A/libraryLogic.ts`.
- **Steps:** find collections by payment date from the fine payment records, independent of when the fine was raised; check how part payments are stored and count them.
- **Done when:** paying part of a last-year fine today raises this month's collected figure by that amount.

### AH-1.7 Errors look like errors (F-07)
- **Files:** `app/(auth)/reports/page.tsx`, `components/shared/ChartCard.tsx`, all files in `components/reports/panels`, `components/dashboards/*`.
- **Steps:** `ChartCard` takes `isError` and `onRetry`; every query on these screens passes them; inline panels use `QueryState` (production hardening F-3; if it is not merged, use the existing component as it is). These edits survive AH-5 because the panels move with them.
- **Also takes over production hardening P0-3** for these screens, including `useAuditLogs` and the other report hooks. Add no `?? 0` or `?? []` on a failed query.
- **Done when:** with the API returning 500, every section says it could not load and offers retry; none says there is no data.

### AH-1.8 Audit log report (F-19)
- **Files:** `S/reportService.ts`, `R/reports.ts`.
- **Steps:** `to` covers the whole day in school time; `limit` between 1 and 200; validate both.
- **Done when:** an event at 23:00 on the end date is listed; `limit=100000` returns 200 rows.

## AH-2 Who sees what, and one "needs attention"

### AH-2.1 Teacher scope for attendance (F-05, OD-2)
- **Files:** new `S/reportingScope.ts`; `A/academicAnalytics.ts`, `A/attendanceAnalytics.ts`, `R/reporting/attendance.ts`, `R/reporting/academic.ts`, `packages/shared/types/permissions.ts`.
- **Steps:** add `report.viewSchoolAttendance`; move `resolveScope`; use the service in overview, attention and report.
- **This is the only scope service in the app.** Exam hardening EX-07 uses it for `/exams/*`. Build it in the first round.
- **Done when:** a teacher of Form 1A receives no name or row from any other class; high_rank, lower_rank, exam_officer and hr see what they see today; admin's access is unchanged.

### AH-2.2 Teacher scope everywhere else (F-08)
- **Files:** `R/analytics.ts` (until AH-4), `A/examAnalytics.ts`, `R/reporting/*`.
- **Steps:** apply scope to class and subject comparison, marks distribution and the other reporting routes. **Remove `report.viewAnyStudentPerformance` from the finance role** (decided 30 December, data minimisation): finance keeps fee status and the Accounts view, not results or attendance. (The permission also opens the unused legacy fee-statement route that AH-4.1 deletes.) `/exams/*` (top-bottom, exam workflow, mark completion, and deleting `/exams/analytics/class` with `useClassAnalytics`) is **exam hardening EX-07's**, using `reportingScope` from AH-2.1.
- **Done when:** for each route, a test with a teacher asking for another class gets 403 or an empty result, and a finance user gets 403 on a pupil's results.

### AH-2.3 Results by subject teacher (AN-05)
- **Also replaces production hardening P0-4.** `docs/production-hardening/06-teacher-view-guide.md` is the input specification: columns, wording for missing data, and the list of what is wrong today.
- **Files:** `A/academicAnalytics.ts`, `R/reporting/academic.ts`, `hooks/reporting/useAcademicReporting.ts`, `components/reports/panels/AcademicPanels.tsx`; delete `getTeacherEffectivenessMatrix`, its route and hook, and the analytics page tab that used it.
- **Steps:** one row per `ClassSubjectAssignment` of the chosen year; marks of that class and subject; one query, no loop per teacher. Sorted by teacher name, then class and subject; no score bar, no rank number. Show: "No teacher assigned" for results with no assignment; "Subject name does not match" where the names differ; "Not recorded" for a mark that does not exist (never 0); unreleased results labelled as such; "Name not recorded" for an assigned person with no staff record.
- **Later:** after EX-10 the join moves to `subjectId` (that task updates this query).
- **Done when:** a class teacher who teaches no subject in the class gets no results against their name, and every case above has a test.

### AH-2.4 Risk score by what the reader may see (F-09, OD-1)
- **Files:** `S/riskService.ts`, `S/riskJob.ts`, `S/algoliaService.ts`, `R/students.ts`, `components/shared/StudentRiskBadge.tsx`.
- **Steps:** keep the raw factors; compute score, level and domain list from the domains in the reader's `RiskVisibility`; index only the score without fees; use financeFacts for fee figures; school summary follows the same rule. Keep the open-case field Student 360 SIS-5.4 added to the badge.
- **Done when:** a student whose only problem is fee debt is not flagged for a teacher and is flagged for finance.

### AH-2.5 One definition of "needs attention" (F-10)
- **Files:** `S/riskService.ts`, `A/academicAnalytics.ts`, `A/studentAnalytics.ts`, `A/examAnalytics.ts`, `components/exams/AnalyticsPanel.tsx`, `AcademicDashboard.tsx`.
- **Steps:** add the two checks the teaching view has and the engine lacks (failing subjects, decline since last term) as factors with settings; make the other views read factors; remove their own rules. Each flag states its reason in words. The attendance floor is the `attendance_min_pct` setting (AH-4.4), not a new one. After EX-12, the exam readers use `outcome` instead of `absent`; that task makes the change.
- **Done when:** the same student has the same flags on the dashboard, the teaching report and the profile.
- **Seam:** Student 360 SIS-5 (cases) is built; a flagged student links to "Open a case". Do not create case storage.

## AH-3 Past terms stay put

### AH-3.1 Exam completion from the exam roster (AN-02)
- **Changed (30 Dec):** the `ExamCandidate` table is dropped. Exam hardening D-05 makes `ExamMark` the roster (one row per candidate from the day marks entry opens, with an outcome and `EXEMPT`), and its EX-12 gives exam staff the roster refresh and audit. Two candidate lists would disagree.
- **Depends on:** EX-12. Until then completion stays as it is today.
- **Files:** `A/examAnalytics.ts`, exam detail screen (counts only).
- **Steps:** completion = rows with outcome `PRESENT` or `ABSENT` divided by rows not `EXEMPT`.
- **Done when:** a student leaving the class after an exam does not change its completion; a late joiner is not expected.

### AH-3.2 Assignment recipients (AN-03)
- **Files:** migration `..._ar_assignment_recipients`, the assignment-recipient service (new; attach it with `onAssignmentPosted` and `onPlacementChanged`), `A/academicAnalytics.ts`, `A/studentAnalytics.ts`.
- **Steps:** `createRecipients` from the `onAssignmentPosted` hook; `syncOpenRecipients(tx, studentId)` from the `onPlacementChanged` hook. No other service is edited. For class lists use `enrollmentService.membersOfClass(classId, date)`; exam EX-12 needs the same function, so whoever gets there first adds it with that signature.
- **Done when:** after promotion last year's submission rates are unchanged and a student still sees last year's assignments; no rate exceeds 100%.

### AH-3.3 Cohorts and school days (AN-01, AN-04, F-11, F-14)
- **Changed (30 Dec):** no `placementPort.ts` (Student 360 already built `enrollmentService.classForPeriod` and `notInClassOn`; HC has its own adapter in `history/ports.ts`), and no calendar column or form change here (communications task 3.1 rebuilds that table and adds `isNonSchoolDay`).
- **Files:** `S/termCalendarService.ts`, `A/attendanceAnalytics.ts`, `A/admissionsAnalytics.ts`, `A/academicAnalytics.ts`.
- **Steps:** remove the `ACTIVE` filter where a year is selected; enrolment and class lists come from `enrollmentService`; `schoolDays` = the working days of the term from HR's one working calendar (`getWorkingCalendar`, HR-0 T10, which already handles holidays and substitute days), minus events marked `isNonSchoolDay`; register coverage; chronic list shows the class at the time. Before communications 3.1 lands, subtract holidays only and say so in the basis label.
- **Done when:** choosing last year gives last year's numbers after a promotion; a class with half its registers missing says so next to its rate.

### AH-3.4 Seeds
- **Files:** `apps/web/scripts/seed/**`.
- **Steps:** create recipients through the service; enter term dates in `AcademicTerm`; spread data over at least two years. Exam rosters are seeded by the exam hardening seed; do not write a second one.
- **Done when:** `seed:demo:validate` passes on a reset database.

### AH-3.5 Indexes (F-21)
- **Files:** migration `..._ar_report_indexes`, `schema.prisma`.
- **First** check the indexes Student 360 SIS-6.1 added; do not add one twice.
- **Done when:** `prisma migrate deploy` succeeds on an empty database.

## AH-4 One API, described figures

### AH-4.1 Move and delete routes (D-01, F-16)
- **Files:** `R/reporting/*`, `R/analytics.ts`, `R/reports.ts`, `R/reporting/index.ts`, `hooks/useAnalytics.ts`, `hooks/useReports.ts`, `hooks/reporting/*`, `S/analyticsService.ts`, `S/reportService.ts`, `A/*`.
- **Steps:** follow `05-api-routes.md` one domain per commit (admin, academic, finance, library, admissions, student, exams, hr); add the zod schema for each query; move the logic out of `analyticsService.ts` into the domain files; repoint the hook in the same commit; delete the old route. Each moved route gets a gate test copied from the old one.
- **Done when:** `R/analytics.ts`, `R/reports.ts`, `analyticsService.ts`, `useAnalytics.ts` and `useReports.ts` are gone and nothing imports them.
- **Shared with:** exam EX-51 (outcome and publication filters), data import IMP-5.1d (book counts) and assets AIH-8 (operations figures) also change these files. Announce before starting; whoever merges second moves the other's change into the new file. Operations figure definitions are AIH-8's; this task only moves them.

### AH-4.2 Figure contract (AN-07, AN-12)
- **Files:** new `packages/shared/metrics/registry.ts`, `packages/shared/types/reporting.ts`, `S/reporting/kpi.ts`, every `A/*` file.
- **Done when:** no `kpi()` call lacks a registry key, basis and quality; a test enforces it.

### AH-4.3 Nothing fails quietly (AN-06)
- **Files:** `A/executiveAnalytics.ts`, `A/adminAnalytics.ts`, every attention function, shared types, `common.tsx`, `ExecutivePanels.tsx`, dashboards.
- **Done when:** forcing each source service to throw puts its name in `unavailable` and never produces a zero.

### AH-4.4 Thresholds and pass marks (AN-10, F-12)
- **One attendance floor.** Settings already has `min_attendance_pct` (default 80, nothing reads it) while the code hardcodes 85. The single key is `attendance_min_pct` (settings hardening renames it). It is **not** repeated inside `report_thresholds`. Default 85, today's behaviour. This task also does what settings hardening ACC-3.2 described.
- **Files:** `S/reporting/thresholds.ts`, `packages/shared/types/settings.ts`, the Settings page `/settings/academic/attendance-and-reports` (settings hardening ACC-2.4 creates it; add the rows there), `A/executiveLogic.ts`, `R/reporting/admissions.ts`, `A/studentAnalytics.ts`, `A/academicAnalytics.ts`.
- **Steps:** `report_thresholds` is added through the settings registry with its consumer named (settings hardening tests that every key has a reader). Pass marks come from `gradeService`; saving grading scales belongs to exam EX-20.
- **Done when:** changing a threshold in Settings changes the status colour and the text of the figure; no literal pass mark or floor remains in reporting code.

### AH-4.5 School time (F-13)
- **Files:** `A/libraryLogic.ts`, `A/platformLogic.ts`, `A/adminAnalytics.ts`, `A/operationsAnalytics.ts`, moved heatmap code.
- **Steps:** use `schoolDayOf` and `SCHOOL_TIME_ZONE` from `packages/shared/utils/schoolTime.ts` (production hardening F-2 moves them there from `assignment.ts`); add `schoolHour` there if it is missing. No new helper file.
- **Done when:** an event at 23:30 UTC on 1 March counts on 2 March.

### AH-4.6 Dead code (F-20)
- **Steps:** delete the routes marked "no caller" and what only they use (`useLibraryDigitalStats` included). Also delete `lib/algolia.ts`: nothing imports it, and using it would put a search key and risk fields in the browser.
- **Done when:** search finds no reference.

## AH-5 Screens

### AH-5.1 Report registry and sections (F-17, D-14)
- **Files:** new `components/reports/registry.ts` (`id, label, section, permission, basis, component, export`), `app/(auth)/reports/page.tsx`, `R/reporting/index.ts` (`/capabilities`), `components/shared/ModuleTabs.tsx` (use, do not copy).
- **Done when:** each role sees at most five tabs; every old `?tab=` link opens its report; a test walks the registry and checks that every entry's permission matches its route gate.

### AH-5.2 Empty the Reports page
- **Files:** as listed in `06-screens.md`. One panel group per commit.
- **Done when:** `page.tsx` is under 200 lines and each removed function is accounted for in the log.

### AH-5.3 Basis, quality and states (D-09, D-15, F-22)
- **Files:** `ReportKpiStrip.tsx`, `ReportFilters.tsx`, `useReportParams.ts`, `common.tsx`, panel files.
- **Done when:** every section shows its period; the picker appears only where it changes figures; definitions open by tap and keyboard.

### AH-5.4 Dashboards
- **Files:** `components/dashboards/*` per `06-screens.md`.
- **Sections owned by others on the same files:** latest posts (communications 2.5), exam work lists (exam EX-54), Settings links (settings ACC-2.3). Keep them; change only figures and layout.
- **Also takes over** production hardening M3's wording work for reports and dashboards: apply its standards (`02-standards.md`) as you rebuild.
- **Done when:** each dashboard figure equals the same figure in its report for the same period (test in 08).

### AH-5.5 Interface sweep (F-18)
- **Steps:** "MWK" (the owner changed the rule on 28 December; see `docs/currency.md`), through the shared formatter; rulebook word list; no pills; 25-row tables; run `hills:ratchets`, `hills:test`, `hills:contrast`, `hills:inventory:check`.
- **Done when:** all pass and each screen in 06 has been opened at 360 px and desktop in both themes, with notes in the log.

## AH-6 Exports, privacy, speed

### AH-6.1 Server export (D-13)
- **Files:** `S/reportExportService.ts`, export routes in `R/reporting/*`, `ReportExport.tsx`, `lib/reportExport.ts`, audit action `report.exported`.
- **Done when:** a caller without `report.export` gets 403; each named-person export has an audit entry with report, filters and row count, and no row data; a truncated PDF says so on the page.

### AH-6.2 Small groups (D-11)
- **One rule with exam EX-33:** public pages use one shared constant `PUBLIC_MIN_GROUP`, default **10** (the stricter of the two plans; owner to confirm). Aggregates shown inside the app to people without access to the pupil records use 5.
- **Files:** `R/public.ts` (placement statistics only; MANEB statistics are EX-33's), placement analytics, the shared constant.
- **Done when:** a public group smaller than the minimum is not shown and cannot be recovered from a total.

### AH-6.3 Measure, then tune (D-10)
- **Steps:** generate 1,000 students a year for 5 years; time every `/reporting` route; record p95. Targets: overview 2 s, report 3 s, five-year query 5 s. Fix only what misses.
- **Done when:** the timing table is in `README.md`.

## AH-7 Release gate
Follow `08-testing-and-release.md`.
