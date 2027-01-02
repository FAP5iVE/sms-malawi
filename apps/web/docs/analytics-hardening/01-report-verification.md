# Verification of the external audit

Checked by reading the source at `54d48b0`. Nothing was executed against a database, and the test suite was not run.
Paths are relative to `apps/web/src`.

## Findings AN-01 to AN-12

| ID | Verdict | Evidence | Correction to the report | Task |
|---|---|---|---|---|
| AN-01 historical enrolment | Confirmed | `server/services/analytics/admissionsAnalytics.ts:133` (`getEnrollment`) counts current active pupils | "New this year" also counts pupils created in any later year | AH-3.3 |
| AN-02 exam completion uses today's roster | Confirmed | `analytics/examAnalytics.ts:83,478` | | AH-3.1 |
| AN-03 assignments use today's class | Confirmed | `analytics/academicAnalytics.ts:239,309`, `analytics/studentAnalytics.ts:42` | Because submissions are counted from all pupils and "expected" from today's roster, a rate can exceed 100% after transfers (from reading the code; not reproduced) | AH-3.2 |
| AN-04 attendance cohort | Partly right | `analytics/attendanceAnalytics.ts:85,88` | Reusing this year's class ids for the previous period only affects the teacher-scoped view. The larger faults are the `ACTIVE`-class filter and the term dates (see F-03) | AH-1.1, AH-3.3 |
| AN-05 teacher effectiveness | Confirmed | `analyticsService.ts:604` groups by class teacher; `ClassSubjectAssignment` already records the subject teacher | The data to do it properly exists | AH-2.3 |
| AN-06 failures shown as "nothing to do" | Confirmed, and wider | `analytics/executiveAnalytics.ts:157-194`; same pattern in `analytics/adminAnalytics.ts:285` (`safe()` returns null and the item disappears) | | AH-4.3 |
| AN-07 money history is not as-of | Confirmed | `analytics/financeAnalytics.ts:53-95` ages current balances | Ageing "as at today" is a deliberate finance choice; the fix is to say so on screen, not to build a second as-of engine | AH-4.2 |
| AN-08 student permission too broad | Confirmed, and wider | `report.viewAnyStudentPerformance` is held by admin, high_rank and finance and opens results, attendance and the fee statement (`server/routes/analytics.ts:371-410`) | Owner decision OD-2 keeps admin. Finance seeing results is open question Q-1. The fee statement route has no screen and is removed | AH-4.1 |
| AN-09 MANEB candidate list | Confirmed | `server/routes/analytics.ts:434` needs only `report.viewSchoolPerformance` (high_rank, exam_officer) | Both roles also hold `student.view`, so today nobody gains access they should not have. The gate should still say what the comment says | AH-4.1 |
| AN-10 fixed thresholds | Confirmed | `server/services/reporting/thresholds.ts:19` | Three other hard-coded floors exist outside that file (F-12) | AH-4.4 |
| AN-11 two generations of API | Confirmed | `/analytics` (42 routes), `/reports` (9), `/reporting` (62) | Ten legacy routes have no caller at all | AH-4.1 |
| AN-12 no lineage | Confirmed | `packages/shared/types/reporting.ts` `ReportKpi` | | AH-4.2 |

## Other claims

| Claim | Verdict |
|---|---|
| 11 domains, 62 GET routes under `/reporting` | Correct |
| `ratioPct` returns null on a zero denominator | Correct. The legacy `pct` and `avg` still return 0 (`analyticsService.ts:314,319`) |
| 25 analytics test files | 26 found. Existence checked, not results |
| Reports page about 3,228 lines, legacy service about 2,050 | Correct |
| PDF tables capped at 60 rows and 8 columns | Correct (`lib/reportExport.ts`) |
| Verify spreadsheet formula injection | Already handled for CSV by `lib/csv.ts`. No change needed |
| Teacher-scoped reporting protects pupils | Not for attendance: see F-05 |
| An early-warning capability should be strengthened | It already exists as `server/services/riskService.ts` with a 0-100 score, a weekly job and configurable settings. The report does not mention it |

## Recommendations: taken, changed or refused

| Recommendation | Outcome | Reason |
|---|---|---|
| Unify metric definitions | Taken, as a code registry (D-02) | Version control is the history; no table needed |
| Rename to "School Intelligence Hub" | Refused | Rulebook R4.7 bans "hub" and "insights" in the interface. The page stays "Reports" |
| Versioned threshold policy with approver | Taken in smaller form (D-02) | Settings entry with audit log; a school does not need an approval chain for a colour threshold |
| `MetricDefinition`, `ReportRun`, `SavedReport`, `ScheduledReport`, `AnalyticsAggregate` tables | Refused | No user need yet; audit log covers export accountability |
| Star schema or warehouse | Refused | One school; indexes and grouped queries are enough until measured otherwise |
| Data quality dashboard | Changed (D-12) | Student 360 owns Data checks. Reports show completeness beside the figure and add checks to that page |
| Three time modes (live, as-of, published) | Changed (D-09) | Each figure states its basis. As-at and published records belong to Historical Continuity |
| Intervention cases | Deferred to Student 360 SIS-5 | Owned there |
| Targets, forecasting, AI summaries, national benchmarking | Refused for this plan | No validated history to build on |
| EMIS or statutory export | Deferred (Q-4) | Needs the Ministry's current form; do not guess it |
| p95 targets of 2, 3 and 5 seconds | Taken as targets to measure, not as claims | AH-6.3 |

## Scores

The report's 7.1/10 and per-area scores are opinion without a method. They are not used anywhere in this plan.
