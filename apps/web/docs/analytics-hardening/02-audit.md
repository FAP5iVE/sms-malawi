# Independent audit

Source reading at `54d48b0`, plus outside research. Paths are relative to `apps/web/src`.
Severity: **S1** wrong figure, exposed data or a broken screen that people will meet in normal use. **S2** misleading or fragile. **S3** tidiness with a real cost.

## Strengths to keep

- A newer `/reporting` layer of 11 domains with one shape per response (`scope`, `kpis`, `insights`, `warnings`).
- `ratioPct` returns null when there is nothing to divide by.
- Insights are rules, not generated text, so they can be reproduced.
- `academicAnalytics.resolveScope` already works out what a teacher teaches: their own class, plus each class and subject pair.
- Exam results reach students only after release, and the results, standing, trend and progress views apply the fee gate.
- `riskService` redacts detail by what the viewer may see.
- Library reporting says openly what is not recorded (`DIGITAL_NOT_RECORDED`, `STOCK_NOT_RECORDED`). Copy this habit everywhere.
- CSV export neutralises formula injection (`lib/csv.ts`).
- Shared `QueryState`, `ReportTable` and `ReportKpiStrip` components give a sound base for the screens.

## Defects the external report missed

### Money

**F-01 (S1) Voided invoices are still counted as billed.**
`analytics/financeAnalytics.ts:58,104,159` and `financeLogic.ts:66` do not exclude `status = VOID`. A voided invoice keeps `totalAmount` with nothing paid and nothing owing, so the collection rate falls and `billed - collected - outstanding` is no longer zero, which raises the "balances differ" warning when nothing is wrong. Task AH-1.3.

**F-02 (S1) Reversed payments are still counted as money received.**
`getPaymentMix` (`financeAnalytics.ts:97`) and the daily and monthly collection queries (`analyticsService.ts:744,769`) do not exclude `Payment.status = REVERSED`. Task AH-1.3.

### Time

**F-03 (S1) Term dates come from two places, and the attendance one is wrong for this year.**
Finance uses the dates in Settings (`registerReportingService.ts:111`). Attendance, risk, assignments and student reports use month-day constants (`attendanceService.ts:165`, `riskService.ts:451`, `executiveAnalytics.ts:200`). The constants are Term 1 1 Sep to 15 Dec, Term 2 10 Jan to 15 Apr, Term 3 5 May to 25 Jul. The published 2026/27 calendar is 14 Sep to 18 Dec, 4 Jan to 25 Mar, 12 Apr to 16 Jul [1]. Result: **21 weekdays of teaching (3 in Term 1, 5 in Term 2, 13 in Term 3) fall in no coded term**, so attendance on those days is invisible, and 12 to 15 April is counted in Term 2. Task AH-1.1.

### Broken screens

**F-04 (S1) The student "Results" tab is always empty.**
`/reports/student` passes the login id where the student record id is needed (`server/routes/reports.ts:85`). The tab shows "No released results yet". Fixing only the id there would show results held back for fees, because that route has no gate. `/reporting/student/progress` already returns the released, gated terms, so the tab should use it. Task AH-1.4.

**F-06 (S1) "Departures" in the enrolment trend is always zero.**
The query looks for audit action `STUDENT_ARCHIVED` (`analyticsService.ts:690`). The system writes `student.archive` (`studentService.ts:1262`). Task AH-1.5.

**F-07 (S1) A failed request looks like an empty school.**
The 3,227-line Reports page has 46 loading states and no error state. In `components/reports/panels` tables are wrapped in `QueryState`, but none of the 56 chart cards receives an error: `ChartCard` has no such prop. Task AH-1.7.

### Access

**F-05 (S1) Teachers see the whole school's attendance, with pupil names.**
The route grants school scope to anyone with `report.viewAttendanceSummary` (`server/routes/reporting/attendance.ts:18-22`), and the `academic` role holds it. The teacher scope written for this is never used. Task AH-2.1.

**F-08 (S1) Teachers can read any class's top ten results (student ids and averages).**
`GET /exams/analytics/class` (`server/routes/exams.ts:568`) checks role only. No screen uses it. Already noted as unconfirmed in `docs/security`. Task AH-2.2.

**F-09 (S1) The risk score carries the fee signal to people who cannot see fees.**
`redactAssessment` (`riskService.ts:705`) hides the fee detail but keeps the score, level and domain list. Task AH-2.4.

### Definitions

**F-10 (S2) At least three meanings of "needs attention".** `riskService` (weighted score), `academicAnalytics` (four flags), student and exam views (own rules). A pupil can be flagged on one screen and not another. Task AH-2.5.

**F-11 (S2) "Attendance rate" says nothing about missing registers.** Rate is present and late over records entered. No screen shows how many registers were never taken. `MalawiPublicHoliday` and `CalendarEvent` exist, so school days can be worked out. Task AH-3.3.

**F-12 (S2) Pass marks and floors are hard-coded outside the thresholds file.** `>= 50` at `analyticsService.ts:581,1307`; `CLASS_PASS_FLOOR = 60` in `executiveLogic.ts:13`; attendance `85` in the admissions route and student attention. Task AH-4.4.

**F-13 (S2) Days and hours are bucketed in UTC.** The school is at UTC+2 and `SCHOOL_TIME_ZONE` already exists in `packages/shared/utils/assignment.ts`, but reporting does not use it. The activity heatmap is two hours out; late-evening events fall on the previous day. Task AH-4.5.

**F-14 (S2) Past-year class reports filter on `status = ACTIVE`** (`attendanceAnalytics.ts:85`, `academicAnalytics.ts:51`). If last year's classes are archived their records drop out of school totals. Whether classes are archived at year end was not confirmed; the fix is harmless either way. Task AH-3.3.

**F-15 (S2) Library fine collections miss older fines.** `getLibraryFines` (`libraryAnalytics.ts:100`) loads only fines created in the window, then buckets by payment date, so money paid now on an older fine is not counted. Task AH-1.6.

**F-16 (S2) Two finance truths behind one flag.** `finance.v2.reports` switches some legacy figures to the register and leaves `/reporting/finance` reading invoices. Task AH-4.1.

### Screens and code

**F-17 (S2) Tab counts break the rulebook.** R5.5 allows five tabs on desktop. Reports shows high_rank 22, finance 14, admin 9, student 8, academic 7, exam_officer 7, hr 7, library 6. Task AH-5.1.

**F-18 withdrawn (30 December).** The owner changed the rule on 28 December: money is written "MWK" (`docs/currency.md`, R4.8). Reports that write MWK are right; any "MK" left is the defect, fixed in AH-5.5.

**F-19 (S3) Audit log report:** the "to" date excludes that day, and `limit` has no cap (`reportService.ts:246-256`). Task AH-1.8.

**F-20 (S3) Dead code.** Ten legacy routes without a caller, two hooks without a consumer, one assignment-completion query with the wrong denominator that nothing calls (`analyticsService.ts:1329`). Task AH-4.6.

**F-21 (S2) Missing indexes for report queries.** `AuditLog` has none on `createdAt` or `action`, although every security and governance report filters on them. Similar gaps on `Attendance.date`, `Borrowing.issuedAt`, `UserSession.loginAt`. Task AH-3.5.

**F-22 (S3) Some reports ignore the year and term picker** (library, operations windows, HR "today" figures) without saying so. Task AH-5.3.

## Research and what it changes

| Subject | Finding | Effect on the plan |
|---|---|---|
| Malawi school calendar 2026/27 [1] | Term dates differ from the coded ones | F-03; term dates must be stored and editable |
| Data Protection Act 2024 [2] | Profiling includes evaluating economic situation. Section 30 requires an impact assessment, submitted before processing, for automated profiling. Section 25 covers automated decisions. Section 17 gives parents the child's rights. In force since 3 June 2024; the 24-month exemption for smaller controllers in section 53 ran out on 3 June 2026 | The risk score appears to be profiling. A release-gate item: the owner gets legal advice and files the assessment. This is not legal advice |
| Early-warning research [3] | Indicators rest on attendance, behaviour and course performance | No behaviour data is held. Fee debt is not a learning indicator; see OD-1 |
| Small groups [4] | Education publishers suppress counts below a minimum, commonly somewhere from 3 to 10 | D-11: suppress below 5 where the reader has no access to the underlying records |
| Interface rules | `docs/hills/RULEBOOK.md` | Binding for every screen in `06-screens.md` |

Sources:
[1] https://www.education.gov.mw/ and https://malawi24.com/2026/09/14/2026-27-school-year-begins/ (confirm against the Ministry notice the school holds; dates can be revised during a year)
[2] https://cdh-malawi.com/wp-content/uploads/2025/09/Data-Protection-Act-2024.pdf
[3] https://ies.ed.gov/ncee/wwc/Docs/practiceguide/wwc_dp_summary_101717.pdf
[4] https://ies.ed.gov/sites/default/files/national-forum-education-statistics-nfes/document/2025/12/S2018_Seastrom_508_compliant.pdf

## Not covered

- Nothing was run. Every defect above is from reading code and should get a failing test before its fix.
- Query speed was not measured.
- Monitoring and error-tracking screens (platform health, not school reporting) were not audited.
- Finance statements and control screens were audited by the finance lane and were not re-audited.
