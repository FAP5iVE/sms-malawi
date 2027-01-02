# HR and Staff 360: permissions and API

## 1. Permissions

Routes check **permissions** (`requirePermission`), not role lists. The `requireRole` checks in `routes/hr.ts` go. `test/security/accessPolicy.ts` gets one entry per route and `docs/security/endpoint-inventory.md` is regenerated (`pnpm --filter web docs:security`) in the same commit as the route.

`H` = hr, `R` = high_rank, `A` = admin, `F` = finance, `C` = academic, `S` = every signed-in staff role.

| Permission | Holders | New? | Phase |
|---|---|---|---|
| `hr.viewAnyProfile` | H R A | existing | |
| `hr.createStaff`, `hr.editStaff`, `hr.terminateStaff`, `hr.viewStaffSensitive` | H R A | existing | |
| `hr.assignRole` | H R A (limits in D-05) | existing | HR-0 |
| `hr.approveLeave`, `hr.viewAllLeaveRecords` | H R **A** | add to A | HR-0 |
| `hr.adjustLeaveBalance` | H R | existing | |
| self set: `hr.viewOwnProfile`, `hr.editOwnLimitedFields`, `hr.applyLeave`, `hr.viewOwnLeaveHistory`, `hr.applyLoan`, `hr.viewOwnLoanStatus`, `hr.viewOwnPayslips` | S, **now including A** | add to A | HR-1 |
| `hr.manageSalaryStructure` (or `finance.manageSalaryStructure`, existing gate `salaryStructure.manage`): propose pay changes | H R F | existing | |
| `hr.approvePayChange` | R A | new | HR-4 |
| `hr.markStaffAttendance` | H R A, plus the settings list | new | HR-6 |
| `hr.viewStaffAttendance` | H R A | new | HR-6 |
| `hr.assignCover` | H R A C | new | HR-6 |
| `hr.manageAppraisals`, `hr.reviewAppraisal` | H R A | new | HR-7 |
| `hr.promoteStaff` (propose) | H R | existing | HR-7 |
| `hr.approveMovement` | R A | new | HR-7 |
| `hr.manageDiscipline` | H R | existing | HR-8 |
| `hr.fileGrievance` | S | new | HR-8 |
| `hr.manageRecruitment` | H R A | new | HR-9 |
| `settings.manageHRConfig` (leave policies, attendance settings) | H A | add to A if missing | HR-3 |
| `hr.defineHolidays` | H R | existing | HR-0 |
| `hr.viewHRReports` | H R A | existing | |

Removed as unused after HR-7: `hr.addPerformanceNote` stays (notes remain); no permission is left without a route that checks it. HR-10 has a test that asserts this for every `hr.*` permission.

Page access (`packages/shared/constants/pageAccess.ts`, append only, SIS also edits this file):

| Path | Roles | Phase |
|---|---|---|
| `/my-hr` | all staff | HR-1 |
| `/hr` | admin, high_rank, hr, finance (finance sees the Loans tab only) | HR-1 |
| `/hr/performance` | admin, high_rank, hr | HR-7 |
| `/hr/cases` | high_rank, hr | HR-8 |
| `/hr/recruitment` | admin, high_rank, hr | HR-9 |
| `/careers` (public) | add to `PUBLIC_PATHS` in `proxy.ts` | HR-9 |

## 2. API

Base `/api`. Routers in `apps/web/src/server/routes/hr/`, mounted in `lib/api-app.ts` under `/hr` by `routes/hr/index.ts`. Every body and query has a Zod schema in `packages/shared/schemas/hr/`. List responses are `{ items, total, page, pageSize }` with `pageSize` default 25, max 100.

"Self" means the signed-in person's own record, resolved from the token, never from a parameter.

### Staff and employment (HR-1, `routes/hr/staff.ts`)

| Method and path | Permission | Service function | Replaces |
|---|---|---|---|
| GET `/hr/staff` `?q,status,departmentId,role,basis,hasLogin,page,pageSize,sort` | viewAnyProfile | `directoryService.list` | GET `/hr` |
| POST `/hr/staff` | createStaff | `employmentService.createStaff` | POST `/hr` |
| GET `/hr/staff/:id` (header and overview) | viewAnyProfile | `directoryService.getSummary` | GET `/hr/:id` |
| PATCH `/hr/staff/:id` (names, contact, category, teaching flag) | editStaff | `employmentService.updateStaff` | PATCH `/hr/:id` |
| GET, PATCH `/hr/staff/:id/identity` | viewStaffSensitive (+editStaff to write) | `identityService.get/update` | part of `/hr/:id` |
| GET `/hr/staff/:id/employment` | viewAnyProfile | `employmentService.getHistory` | |
| POST `/hr/staff/:id/contracts` (renew or new) | editStaff | `employmentService.addContract` | |
| PATCH `/hr/staff/:id/contracts/:contractId` (correction, reason required) | editStaff | `employmentService.correctContract` | |
| POST `/hr/staff/:id/contracts/:contractId/probation` | editStaff | `employmentService.decideProbation` | |
| POST `/hr/staff/:id/assignments` (department or title change) | editStaff | `employmentService.reassign` | part of PATCH |
| POST `/hr/staff/:id/account` `{ role }` | assignRole | `accountService.grantLogin` | part of POST `/hr` |
| PATCH `/hr/staff/:id/account/role` | assignRole | `accountService.changeRole` | |
| POST `/hr/staff/:id/account/disable`, `/enable` | assignRole | `accountService.setDisabled` | |
| POST `/hr/staff/:id/photo/upload-ticket`, POST `/hr/staff/:id/photo` | editStaff | existing logic | `/hr/:id/photo*` |
| POST, PATCH, DELETE `/hr/staff/:id/responsibilities[/:rid]` (DELETE becomes "end", HR-10 of GPT: no hard delete) | editStaff | `responsibilityService` | `/hr/:id/responsibilities*` |
| GET `/hr/teacher-roster`, `/hr/staff-picker` | unchanged | `directoryService` | same paths |
| GET `/hr/me` | viewOwnProfile | `selfService.getOverview` | |
| GET, PATCH `/hr/me/details` | existing | existing | same paths |
| GET `/hr/staff/:id/history` | owned by Historical Continuity (built as `/hr/:id/history`; HR-1 moves the mount) | | not rebuilt here |

### Documents (HR-2, `routes/hr/documents.ts`)

| Method and path | Permission | Notes |
|---|---|---|
| GET `/hr/staff/:id/documents` | viewAnyProfile | MEDICAL and CASE rows only with viewStaffSensitive / manageDiscipline |
| POST `/hr/staff/:id/documents/upload-ticket`, POST `/hr/staff/:id/documents` | editStaff | |
| PATCH `/hr/staff/:id/documents/:docId` | editStaff | title, dates, archive with reason |
| GET `/hr/me/documents` | viewOwnProfile | own, without CASE |
| POST `/hr/me/documents/upload-ticket`, POST `/hr/me/documents` | applyLeave | MEDICAL only, for a leave request |

File bytes are served by the existing `/api/files/:id` proxy, with an object check in `documentService.canRead(user, fileId)`.

### Leave (HR-3, `routes/hr/leave.ts`)

| Method and path | Permission | Replaces |
|---|---|---|
| GET `/hr/leave/requests` `?status,type,departmentId,from,to,page` | viewAllLeaveRecords | same path, now paged |
| GET `/hr/leave/requests/:id` (with conflicts and balance) | viewAllLeaveRecords | |
| POST `/hr/leave/requests` `{ staffId, … }` (HR records for someone) | approveLeave | |
| PATCH `/hr/leave/requests/:id/review` `{ decision, notes, overrideReason?, version }` | approveLeave | same path |
| PATCH `/hr/leave/requests/:id/cancel` | self or approveLeave | same path |
| POST `/hr/leave/preview` `{ staffId?, type, dates, portions }` → days, split, balance, conflicts | self or approveLeave | `/hr/leave/options` partly |
| GET `/hr/leave/mine`, `/hr/leave/options`, `/hr/leave/on-leave` | existing | same paths |
| POST `/hr/leave/apply` | applyLeave | same path |
| GET `/hr/leave/calendar` `?month,departmentId` | viewAllLeaveRecords | |
| GET `/hr/staff/:id/leave` (balances, ledger, requests) | viewAllLeaveRecords | |
| POST `/hr/staff/:id/leave/adjustments` `{ type, year, days, reason }` | adjustLeaveBalance | |
| GET, POST `/hr/leave/policies` | settings.manageHRConfig | settings keys |

### Pay (HR-4, `routes/hr/pay.ts`)

| Method and path | Permission | Replaces |
|---|---|---|
| GET `/hr/staff/:id/pay` (current, history, requests) | gate `salaryStructure.manage` | GET `/hr/:id/salary`, `/allowances` |
| POST `/hr/staff/:id/pay/changes` | gate `salaryStructure.manage` | PUT `/hr/:id/salary`, POST/DELETE allowances |
| GET `/hr/pay/changes` `?status,page` | approvePayChange or salaryStructure.manage | |
| PATCH `/hr/pay/changes/:id` `{ decision: APPROVE\|REJECT\|CANCEL, note, version }` | approvePayChange (cancel: proposer) | |
| GET `/hr/salary-roster` | unchanged gate | rebuilt on `SalaryPeriod` |

Payroll routes keep their paths. The run request gains `excludeStaffIds: string[]`, and a new GET `/payroll/eligibility?month&year` returns `{ eligible, missingSalary, prorated }`.

### Exit (HR-5, `routes/hr/exit.ts`)

| Method and path | Permission | Replaces |
|---|---|---|
| POST `/hr/staff/:id/exit` | terminateStaff | POST `/hr/:id/terminate` |
| GET `/hr/staff/:id/exit` (record, checklist, clearance) | viewAnyProfile | |
| POST `/hr/staff/:id/exit/cancel` | terminateStaff | |
| POST `/hr/staff/:id/rehire` | createStaff | |
| PATCH `/hr/checklist/:itemId` `{ done, note }` | editStaff, or the item's `ownerRole` | |

### Attendance and cover (HR-6, `routes/hr/attendance.ts`, `cover.ts`)

| Method and path | Permission |
|---|---|
| GET `/hr/attendance?date,departmentId` (register) | viewStaffAttendance or marker |
| PUT `/hr/attendance/:date` `{ entries: [{ staffId, status, portion, arrivalTime?, note?, reason?, version? }] }` | markStaffAttendance or marker |
| GET `/hr/attendance/summary?from,to,departmentId` | viewStaffAttendance |
| GET `/hr/staff/:id/attendance?from,to` | viewStaffAttendance |
| GET `/hr/me/attendance?month` | viewOwnProfile |
| GET `/hr/cover?date` | assignCover |
| GET `/hr/cover/:id/suggestions` | assignCover |
| PATCH `/hr/cover/:id` `{ coverStaffId \| notNeeded, version }` | assignCover |
| GET `/hr/me/cover?from,to` | viewOwnProfile |
| GET, PUT `/hr/attendance/settings` | settings.manageHRConfig |

### Appraisals and movements (HR-7, `appraisals.ts`, `movements.ts`)

| Method and path | Permission |
|---|---|
| GET, POST `/hr/appraisal-cycles`; PATCH `/hr/appraisal-cycles/:id` (`open`, `close`, edit draft) | manageAppraisals |
| GET `/hr/appraisals?cycleId,status,departmentId,page` | reviewAppraisal |
| GET, PATCH `/hr/appraisals/:id` (scores, comments); POST `/hr/appraisals/:id/share`, `/skip-self` | reviewAppraisal |
| GET `/hr/me/appraisals`; PATCH `/hr/me/appraisals/:id/self`; POST `/hr/me/appraisals/:id/acknowledge` | viewOwnProfile |
| GET, POST `/hr/staff/:id/notes` (replaces POST `/hr/performance`) | addPerformanceNote |
| GET `/hr/movements?status,page`; POST `/hr/staff/:id/movements` | promoteStaff |
| PATCH `/hr/movements/:id` `{ decision, note, version }` | approveMovement (cancel: proposer) |

### Cases (HR-8, `cases.ts`)

| Method and path | Permission |
|---|---|
| GET `/hr/cases?type,status,page`; POST `/hr/cases` | manageDiscipline |
| GET, PATCH `/hr/cases/:id`; POST `/hr/cases/:id/events`, `/decision`, `/close`, `/withdraw` | manageDiscipline |
| GET `/hr/me/cases`, `/hr/me/cases/:id` (visible parts only) | viewOwnProfile |
| POST `/hr/me/grievances`; POST `/hr/me/cases/:id/response`, `/appeal` | fileGrievance |

A case the caller may not see answers 404, not 403.

### Recruitment (HR-9, `recruitment.ts`, and `routes/public.ts`)

| Method and path | Permission |
|---|---|
| GET, POST `/hr/vacancies`; GET, PATCH `/hr/vacancies/:id` | manageRecruitment |
| GET `/hr/vacancies/:id/applications`; POST (office entry) | manageRecruitment |
| GET, PATCH `/hr/applications/:id` (stage, rejection reason) | manageRecruitment |
| POST `/hr/applications/:id/interviews`; PATCH `/hr/interviews/:id` | manageRecruitment |
| POST `/hr/applications/:id/hire` | manageRecruitment + createStaff |
| GET `/public/vacancies`, `/public/vacancies/:id` | none; returns only the public fields |
| POST `/public/vacancies/:id/upload-ticket`, POST `/public/vacancies/:id/applications` | none; rate limited, honeypot |

### Overview, alerts, reports (HR-10)

| Method and path | Permission |
|---|---|
| GET `/hr/overview` (counts for the header and dashboard) | viewAnyProfile |
| GET `/hr/alerts?kind` (live list, replaces `/hr/alerts/contracts*`) | viewAnyProfile |
| GET `/reports/hr/*` (existing router, new report keys) | viewHRReports |

### Loans (unchanged)

All `/hr/loans*` routes keep their paths, gates and service (`staffLoanService`). They move into `routes/hr/loans.ts` verbatim in HR-1, and `GET /hr/loans` gains paging.
