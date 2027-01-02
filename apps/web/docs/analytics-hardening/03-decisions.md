# Decisions

## Owner decisions (26 December 2026)

| ID | Question | Answer given | How this plan reads it |
|---|---|---|---|
| OD-1 | Should fee debt leave the student risk score? | "should be as is in finance" | **Interpretation, please confirm.** Fee debt stays in the engine. Its figures follow finance's rules (voided and reversed excluded) and it is shown only to people who may see fee status (`student.viewFeeStatus`: admin, high_rank, lower_rank, finance). For everyone else the score and level are worked out without it. If you meant "do not touch the engine", drop task AH-2.4 |
| OD-2 | Teachers only their own classes; should admin lose access to pupil fees and results? | Admin keeps access. Teachers see only the classes they work with | Teacher scope is: class teacher of the class, or subject teacher of a class and subject. No permission is removed from admin |
| OD-3 | Use one shared term-date function now? | Yes, the shared one | New `termCalendarService`, fed by Historical Continuity's `AcademicTerm` table (built 24 December); the old Settings term keys are removed in the same task |

## Engineering decisions

### D-01 One reporting API
- Keep all three families: nothing breaks, but each fix is done twice and figures drift.
- A new v2: clean, and a third rewrite for no user benefit.
- **Chosen: keep `/reporting`, move what is unique out of `/analytics` and `/reports`, delete the rest.** There is no live data or outside client, so no compatibility period. `/finances/reports/*` stays with finance.

### D-02 Where figure definitions and thresholds live
- A database table: editable in the app, but definitions that change without a code change break the meaning of history and need their own screen.
- **Chosen: definitions in code (`packages/shared/metrics/registry.ts`); threshold values in one Settings entry (`report_thresholds`), defaulting to the current constants, audited like other settings.** Every response carries the threshold it used. The attendance floor is the exception: it is its own key, `attendance_min_pct`, because the school sets it as a rule, not as a chart colour.

### D-03 Keeping past exam and assignment figures still
- Wait for Student 360's ledger: it records class placement, not who was due to sit an exam or receive an assignment, and it is not built.
- Work it out from marks and submissions: pupils with nothing recorded vanish, and they are exactly what completion measures.
- **Chosen: write the list down when it happens.** For exams, the roster is the `ExamMark` rows exam hardening D-05 creates (changed 30 December: a separate `ExamCandidate` table would be a second list). For assignments, `AssignmentRecipient`.

### D-04 Class membership on a past date
- Build our own placement history: a second ledger that will disagree with Student 360's.
- **Changed 30 December:** Student 360's ledger and `enrollmentService.classForPeriod` are built, so reporting calls them directly; no `placementPort`. Screens say which pupils were placed by record and which by current class.

### D-05 School days and missing registers
- Count only what was entered (today): cannot see gaps.
- **Chosen: school days = weekdays in the term window, minus `MalawiPublicHoliday`, minus calendar events marked "no school" (the field is added by communications task 3.1). Show "registers taken: X of Y days" next to every attendance rate.** Pupil-day coverage follows once placement history exists.

### D-06 Money figures
- Let reporting keep its own queries: they are how F-01 and F-02 happened.
- **Chosen: one module, `reporting/financeFacts.ts`, is the only place reporting reads invoices and payments. It applies finance's exclusions and follows the finance `reports` flag, so there is one answer at any time.** No posting code changes. Past balances stay with the ledger and the as-at statement.

### D-07 Who sees what
- Role-name checks in each route: the pattern the codebase has been removing.
- **Chosen: one `reportingScope` service returning `school`, `teaching`, `own` or `none`, built from the existing `resolveScope`.** One new permission, `report.viewSchoolAttendance` (high_rank, lower_rank, exam_officer, hr), so `academic` falls to teaching scope without losing anything it needs.

### D-08 One definition of "needs attention"
- Keep separate rules per screen: contradictions stay.
- Replace with a new model: throws away a working engine.
- **Chosen: `riskService` is the engine. Teaching, student and exam views read its factors.** The score is built from the domains the reader may see. The search index holds only the fee-free score.

### D-09 Time basis
- Build live, as-of and published modes: as-of and published already belong to Historical Continuity.
- **Chosen: every section says what its figures cover (`today`, a term, a year, last N days) and shows the period picker only when it uses it.**

### D-10 Speed
- Materialised views or nightly aggregates: stale figures and refresh jobs before any measurement.
- **Chosen: indexes, grouped queries, no per-row loops. Measure with a generated five-year data set, then decide.**

### D-11 Small groups
- Suppress everywhere: staff would lose figures about pupils whose records they can open anyway.
- **Chosen: suppress small groups only on public pages (shared minimum, default 10, the same one exam hardening uses) and on aggregates shown to people without access to the pupil records (under 5).**

### D-12 Data quality
- **Chosen: no new dashboard. Each figure carries its own completeness. Checks (attendance outside every term, exam without candidates, missing registers) are added to Student 360's Data checks page once it exists; until then they appear as warnings on the report that is affected.**

### D-13 Exports
- **Chosen: aggregate tables keep the browser export. Exports that name pupils or staff, or list money per person, are produced by the server, check `report.export` there, and write an audit entry.**

### D-14 Reports page navigation
- A second row of tabs: ruled out by R5.5.
- A separate route per report: a large move that breaks existing `/reports?tab=` links in figures.
- **Chosen: at most five section tabs per role and a "Report" select beside the filters. The existing `tab` values stay as report ids, so links keep working.**

### D-15 How a missing answer is shown
Every figure and list is one of: value, **no records yet**, **incomplete** (value shown with what is missing), **could not load** (with retry), or not shown because the reader may not see it. Zero means zero.

## Decided on 30 December 2026

| ID | Question | Decision |
|---|---|---|
| Q-1 | Should finance see any pupil's results and attendance? | No. AH-2.2 removes `report.viewAnyStudentPerformance` from finance |
| Q-2 | Turn on `finance.v2.reports` at release? | Not here: finance P9-06 flips finance flags. Reporting follows the flag either way |
| Q-3 | Do exam officers keep the results-by-teacher view? | Yes, without ranking |
| Q-4 | Ministry school census return? | Not built |
| Q-5 | Who enters term dates? | Admin or high_rank in Settings, Academic policy, Terms |
| OD-1 | Fee debt in student risk | Confirmed: stays in the engine, finance's rules, shown only to readers who may see fee status |
