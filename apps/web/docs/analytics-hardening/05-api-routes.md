# Route dispositions

Generated from the router source at `54d48b0`; the generator fails if a legacy route has no disposition. "Gate" is what the route line declares; a dash means the gate is on the router or inside the handler.

## Legacy `/analytics` (removed by the end of AH-4)

| Route | Gate today | Action | Where it goes / why | Task |
|---|---|---|---|---|
| `/analytics/admin/login-trend` | `report.viewLoginAttempts` | Delete | AdminDashboard reads `/reporting/admin/security` | AH-4.1 |
| `/analytics/admin/activity-heatmap` | `report.viewAuditLogs` | Move | into `/reporting/admin/governance`; hours in school time | AH-4.1, AH-4.5 |
| `/analytics/admin/entity-activity` | `report.viewAuditLogs` | Move | into `/reporting/admin/governance` | AH-4.1 |
| `/analytics/admin/action-breakdown` | `report.viewAuditLogs` | Move | into `/reporting/admin/governance` | AH-4.1 |
| `/analytics/admin/audit-volume` | `report.viewAuditLogs` | Move | into `/reporting/admin/governance` | AH-4.1 |
| `/analytics/school/performance-trend` | `report.viewSchoolPerformance` | Move | `/reporting/academic/school-trend` | AH-4.1 |
| `/analytics/school/class-comparison` | `report.viewClassPerformance` | Move | `/reporting/academic/class-comparison`; teaching scope | AH-2.2, AH-4.1 |
| `/analytics/school/subject-comparison` | `report.viewClassPerformance` | Move | `/reporting/academic/subject-comparison`; teaching scope; pass mark from gradeService | AH-2.2, AH-4.4 |
| `/analytics/school/teacher-effectiveness` | `report.viewTeacherEffectiveness` | Replace | `/reporting/academic/subject-teacher-results`, from `ClassSubjectAssignment`, no ranking | AH-2.3 |
| `/analytics/school/enrollment-trend` | `report.viewStudentRegistration` | Move | into `/reporting/admissions/enrollment`; exits from `exitDate` | AH-1.5, AH-4.1 |
| `/analytics/school/financial-summary` | `report.viewFinanceSummary` | Delete | use `/reporting/finance/overview` | AH-4.1 |
| `/analytics/school/attendance-summary` | `report.viewAttendanceSummary` | Delete | use `/reporting/attendance/report` | AH-4.1 |
| `/analytics/finance/collection-by-day` | `report.viewFeeCollection` | Move | `/reporting/finance/collections?groupBy=day` (financeFacts) | AH-1.3, AH-4.1 |
| `/analytics/finance/collection-by-month` | `report.viewFeeCollection` | Move | `/reporting/finance/collections?groupBy=month` | AH-1.3, AH-4.1 |
| `/analytics/finance/outstanding-by-class` | `report.viewOutstandingBalances` | Move | `/reporting/finance/outstanding` | AH-4.1 |
| `/analytics/finance/expense-breakdown` | `report.viewExpenseBreakdown` | Move | `/reporting/finance/expenses` | AH-4.1 |
| `/analytics/finance/budget-vs-actual` | `report.viewExpenseBreakdown` | Move | into `/reporting/finance/expenses` | AH-4.1 |
| `/analytics/finance/cash-flow` | `report.viewFinanceSummary` | Move | `/reporting/finance/cash-flow` | AH-4.1 |
| `/analytics/finance/payroll-trend` | `report.viewPayrollSummary` | Move | `/reporting/finance/payroll` | AH-4.1 |
| `/analytics/finance/payroll-breakdown` | `report.viewPayrollSummary` | Move | into `/reporting/finance/payroll` | AH-4.1 |
| `/analytics/finance/scholarship-summary` | `report.viewScholarshipSummary` | Move | `/reporting/finance/scholarships` | AH-4.1 |
| `/analytics/library/borrowing-trend` | `report.viewLibraryUsage` | Move | into `/reporting/library/circulation` | AH-4.1 |
| `/analytics/library/inventory-health` | `report.viewInventoryStatus` | Move | into `/reporting/library/stock` | AH-4.1 |
| `/analytics/library/top-borrowed` | `report.viewLibraryUsage` | Move | into `/reporting/library/circulation` | AH-4.1 |
| `/analytics/library/digital-stats` | `report.viewLibraryUsage` | Delete | hook has no consumer; `/reporting/library/digital` exists | AH-4.6 |
| `/analytics/lower-rank/applications-funnel` | `report.viewAdmissionTrends` | Move | into `/reporting/admissions/pipeline` | AH-4.1 |
| `/analytics/lower-rank/application-trend` | `report.viewAdmissionTrends` | Delete | no caller | AH-4.6 |
| `/analytics/lower-rank/enrollment-by-form` | `report.viewStudentRegistration` | Delete | no caller | AH-4.6 |
| `/analytics/academic/subject-performance` | `report.viewClassPerformance` | Delete | covered by `/reporting/academic/teaching` and subject-comparison | AH-4.1 |
| `/analytics/academic/assignment-completion` | `report.viewAssignmentCompletion` | Delete | no caller; wrong denominator | AH-4.6 |
| `/analytics/academic/marks-distribution` | `report.viewClassPerformance` | Move | `/reporting/exams/marks-distribution`; check the exam is in scope | AH-2.2, AH-4.1 |
| `/analytics/student/performance-trend` | `OWN_PERFORMANCE` | Move | into `/reporting/student/progress` (`?studentId=` for holders of `report.viewAnyStudentPerformance`) | AH-4.1 |
| `/analytics/student/subject-breakdown` | `OWN_PERFORMANCE` | Delete | no caller | AH-4.6 |
| `/analytics/student/fee-statement` | `OWN_FEE_STATEMENT` | Delete | no caller; finance screens own statements | AH-4.6 |
| `/analytics/student/attendance` | `OWN_ATTENDANCE` | Move | into `/reporting/student/attendance` (same `?studentId=` rule) | AH-4.1 |
| `/analytics/maneb/school-stats` | `report.viewSchoolPerformance` | Move | into `/reporting/exams/maneb-status` | AH-4.1 |
| `/analytics/maneb/candidates` | `report.viewSchoolPerformance` | Move | `/reporting/exams/maneb-candidates`; needs `student.view` and `report.viewSchoolPerformance` | AH-4.1 |
| `/analytics/hr/staff-by-department` | `report.viewHRReports` | Move | into `/reporting/hr/workforce` | AH-4.1 |
| `/analytics/hr/leave-by-type` | `report.viewHRReports` | Delete | no caller | AH-4.6 |
| `/analytics/hr/leave-trend` | `report.viewHRReports` | Delete | no caller | AH-4.6 |
| `/analytics/placements` | `placement.viewAnalytics` | Move | `/reporting/academic/placements`; suppress groups under 5 for readers without pupil access | AH-4.1, AH-6.2 |
| `/analytics/capabilities` | - | Move | `/reporting/capabilities`, now listing the reports the caller may open | AH-5.1 |

## Legacy `/reports` (removed by the end of AH-4)

| Route | Gate today | Action | Where it goes / why | Task |
|---|---|---|---|---|
| `/reports/admin` | `report.viewSystemHealth` | Delete | use `/reporting/admin/overview` | AH-4.1 |
| `/reports/school` | `report.viewSchoolPerformance` | Delete | use `/reporting/executive/overview` | AH-4.1 |
| `/reports/finance` | `report.viewFeeCollection` | Delete | use `/reporting/finance/overview` | AH-4.1 |
| `/reports/library` | `report.viewLibraryUsage` | Delete | no caller | AH-4.6 |
| `/reports/hr` | `report.viewHRReports` | Delete | no caller | AH-4.6 |
| `/reports/academic` | `report.viewClassPerformance` | Delete | `/reporting/academic/teaching` already returns the teacher's classes | AH-4.1 |
| `/reports/exam-officer` | `report.viewSchoolPerformance` | Delete | no caller | AH-4.6 |
| `/reports/student` | `OWN_PERFORMANCE` | Delete | the Results tab uses `/reporting/student/progress`, which already applies release and the fee gate | AH-1.4 |
| `/reports/audit` | `report.viewAuditLogs` | Move | `/reporting/admin/audit`; inclusive end date; page size capped at 200 | AH-1.8, AH-4.1 |

## `/reporting` (kept)

| Route | Change |
|---|---|
| `/reporting/academic/overview` | scope service; registry keys |
| `/reporting/academic/attention` | scope service; `unavailable` list |
| `/reporting/academic/teaching` | scope service; exam roster |
| `/reporting/academic/assignments` | recipients (AH-3.2) |
| `/reporting/academic/students` | riskService factors (AH-2.5) |
| `/reporting/academic/readiness` | scope service |
| `/reporting/admin/overview` | `unavailable` instead of dropped items |
| `/reporting/admin/attention` | `unavailable` list |
| `/reporting/admin/security` | school-time days |
| `/reporting/admin/sessions` | school-time days |
| `/reporting/admin/governance` | gains heatmap, entity and action breakdowns |
| `/reporting/admin/adoption` | school-time days |
| `/reporting/admin/operations` | `unavailable` list |
| `/reporting/admissions/overview` | registry keys |
| `/reporting/admissions/attention` | threshold from settings; `unavailable` |
| `/reporting/admissions/pipeline` | gains the applications funnel |
| `/reporting/admissions/enrollment` | placement-based; gains trend; exits by `exitDate` |
| `/reporting/attendance/overview` | scope service; register coverage |
| `/reporting/attendance/attention` | scope service; `unavailable` |
| `/reporting/attendance/report` | term calendar; all classes of the year; register coverage; class on the date |
| `/reporting/exams/overview` | exam roster |
| `/reporting/exams/attention` | `unavailable` list |
| `/reporting/exams/mark-completion` | exam roster (AH-3.1, after EX-12) |
| `/reporting/exams/pipeline` | registry keys |
| `/reporting/exams/workflow` | registry keys |
| `/reporting/exams/maneb-status` | gains school statistics |
| `/reporting/executive/retention` | term calendar; exits by `exitDate` |
| `/reporting/executive/overview` | `unavailable` covers previous-period and class-comparison failures |
| `/reporting/executive/attention` | returns `{items, unavailable}` |
| `/reporting/finance/overview` | financeFacts (void excluded) |
| `/reporting/finance/attention` | financeFacts; `unavailable` |
| `/reporting/finance/aging` | labelled "as at today" |
| `/reporting/finance/payment-mix` | reversed payments excluded |
| `/reporting/hr/overview` | basis "today" |
| `/reporting/hr/attention` | `unavailable` list |
| `/reporting/hr/workforce` | no change beyond the shared figure contract |
| `/reporting/hr/teaching` | no change beyond the shared figure contract |
| `/reporting/hr/contracts` | no change beyond the shared figure contract |
| `/reporting/hr/leave` | no change beyond the shared figure contract |
| `/reporting/hr/loans` | no change beyond the shared figure contract |
| `/reporting/hr/reviews` | no change beyond the shared figure contract |
| `/reporting/hr/promotions` | no change beyond the shared figure contract |
| `/reporting/library/overview` | basis labels |
| `/reporting/library/attention` | `unavailable` list |
| `/reporting/library/circulation` | gains borrowing trend and top titles |
| `/reporting/library/fines` | collections by payment date (AH-1.6) |
| `/reporting/library/digital` | no change beyond the shared figure contract |
| `/reporting/library/stock` | gains inventory health |
| `/reporting/operations/procurement-pipeline` | no change beyond the shared figure contract |
| `/reporting/operations/stocktake-variance` | no change beyond the shared figure contract |
| `/reporting/operations/assets` | no change beyond the shared figure contract |
| `/reporting/operations/stocktakes` | no change beyond the shared figure contract |
| `/reporting/operations/procurement-value` | no change beyond the shared figure contract |
| `/reporting/operations/inventory` | no change beyond the shared figure contract |
| `/reporting/student/overview` | results only after release and fee gate |
| `/reporting/student/attention` | own risk factors only |
| `/reporting/student/progress` | term calendar; gains trend |
| `/reporting/student/assignments` | recipients |
| `/reporting/student/library` | no change beyond the shared figure contract |
| `/reporting/student/attendance` | term calendar; `?studentId=` rule |
| `/reporting/student/fees` | live invoices only |
| `/reporting/student/placement` | no change beyond the shared figure contract |

## `/finances/reports` (kept, owned by finance, no change)

| Route |
|---|
| `/finances/reports/trial-balance` |
| `/finances/reports/income-statement` |
| `/finances/reports/balance-sheet` |
| `/finances/reports/cash-flow` |
| `/finances/reports/receivables-ageing` |
| `/finances/reports/payables-ageing` |
| `/finances/reports/control-accounts` |

## New routes

| Route | Access | Task |
|---|---|---|
| `GET /reporting/academic/school-trend` | school | AH-4.1 |
| `GET /reporting/academic/class-comparison` | school or teaching | AH-4.1 |
| `GET /reporting/academic/subject-comparison` | school or teaching | AH-4.1 |
| `GET /reporting/academic/subject-teacher-results` | `report.viewTeacherEffectiveness` | AH-2.3 |
| `GET /reporting/academic/placements` | `placement.viewAnalytics` | AH-4.1 |
| `GET /reporting/exams/marks-distribution` | school or teaching | AH-4.1 |
| `GET /reporting/exams/maneb-candidates` | `report.viewSchoolPerformance` and `student.view` | AH-4.1 |
| `GET /reporting/finance/collections` | `report.viewFeeCollection` | AH-4.1 |
| `GET /reporting/finance/outstanding` | `report.viewOutstandingBalances` | AH-4.1 |
| `GET /reporting/finance/expenses` | `report.viewExpenseBreakdown` | AH-4.1 |
| `GET /reporting/finance/cash-flow` | `report.viewFinanceSummary` | AH-4.1 |
| `GET /reporting/finance/payroll` | `report.viewPayrollSummary` | AH-4.1 |
| `GET /reporting/finance/scholarships` | `report.viewScholarshipSummary` | AH-4.1 |
| `GET /reporting/admin/audit` | `report.viewAuditLogs` | AH-4.1 |
| `GET /reporting/capabilities` | signed in | AH-5.1 |
| `GET /reporting/{domain}/{report}/export` | the report gate and `report.export`; audited | AH-6.1 |

## Related routes outside the three families

| Route | Disposition |
|---|---|
| `GET /exams/analytics/class` | Delete: no screen uses it and `academic` can read any class (done by exam EX-07) |
| `GET /exams/analytics/top-bottom` | Keep; teaching scope from `reportingScope` (done by exam EX-07) |
| `GET /exams/results/:studentId/class-standing` | Keep; already gated for release and fees |
| `GET /students/risk-summary`, `GET /students/:id/risk` | Keep; score built from the reader's visible domains (AH-2.4) |
| `GET /public/maneb-stats`, `GET /public/placement-stats` | Keep; suppress groups under the public minimum (placement: AH-6.2; MANEB: exam EX-33) |
| `GET /finances/summary`, `/finances/library-fines/reports`, `/finance-control/summary`, ledger period reports | Finance-owned. Unchanged. The finance dashboard must agree with reporting (test in 08) |
| `GET /library/stats`, `/library/reports/*`, `GET /assets/stats`, `GET /approvals/summary` | Module screens, not reporting. Unchanged |
| `GET /monitoring/summary` and Vercel monitoring | Platform health. Out of scope |
