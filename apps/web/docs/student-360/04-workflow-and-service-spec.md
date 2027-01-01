# Part 4 — Workflow and service spec

**Plan only.** Conventions that apply to every item: Express router + service + Zod schema in `@shared/schemas`; `@/` and `@shared/*` imports; `prisma` singleton from `@/lib/prisma`; academic year/term from `settingsService` (never literals); errors as `{ status: N }` through `sendError`; audit through `auditService`; Algolia sync fire-and-forget after commit; strict TypeScript, no `any`.

## 1. Services

| Service | New? | Responsibility |
|---|---|---|
| `enrollmentService` | new | `openPlacement`, `changeClass`, `closePlacement`, `classForPeriod`, `reconcile`. The **only** writer of `Student.classId` |
| `lifecycleService` | new | `changeStatus` with the matrix (Part 3 §3), exit, reactivation, graduation. The **only** writer of `Student.status`/`exit*`. `studentService.changeStatus` becomes a thin call into it |
| `studentClearanceService` | new, read-only | `compute(studentId)` from existing finance/library services |
| `studentTimelineService` | new, read-only | Derived timeline (§9) |
| `student360Service` | new, read-only | Section aggregators for staff (§10) |
| `resultPublication` helper | new, small | Shared predicate (§7) extracted from `parentPortalService` |
| `studentIntegrityService` | new, read-only | IC-xx checks (Part 6 §4) |
| `studentCaseService` | new, core | Cases and notes (SIS-5) |
| `retentionReportService` | new, read-only | Records past their retention period (SIS-7) |
| `studentService` | changed | Keeps CRUD, guardians, support needs; delegates class/status writes; masks fee/library |
| `promotionService`, `attendanceService`, `classService`, `feeService`, `examService`, `analytics/studentAnalytics` | changed | Targeted edits per task |

No other service is split or moved.

## 2. Class placement and change (SIS-2)

`enrollmentService.changeClass(tx, { studentId, toClassId, reason, override?, actor })`:

1. Load student (status must be ACTIVE or AWAITING for a move) and target class; reject unless the class is `ACTIVE`, in the current academic year (or the stated year at admission), and the same `form` unless `override` by an allowed role with a reason.
2. Close the open row (`CLASS_CHANGE`) with `endDate = today`; open the new row (`CLASS_CHANGE`) with `startDate = today`.
3. Update `Student.classId`.
4. `auditService.log({ action: 'student.class_changed', … before/after, reason }, tx)`.
5. Return `{ feeStructureDiffers: boolean }` for the UI warning (OQ-11). No invoice is touched.

`studentService.update()` calls this inside its existing transaction when `classId` differs, then strips `classId` and `status` from the plain column update. The edit form is unchanged for users; lower_rank edits still become `student.update` pending actions and execute through the same code.

`classForPeriod(studentId, academicYear, term)`: the placement overlapping the term's date range (from `ACADEMIC_TERMS`), else `TermResult/AnnualResult.classId` for that year, else the current class. Used by `studentAnalytics.loadContext` (fixes A10), attendance membership at a date, and the Academics tab.

## 3. Status change and exit (SIS-1.1, SIS-2.4, SIS-4)

`PATCH /students/:id/status`

1. Route: `requirePermission('student.edit')`. If the caller is `lower_rank`, create a `student.statusChange` pending action (already wired end to end, C-02) and return 202 with the pending id, the same as `PATCH /:id` and `DELETE /:id` do.
2. Direct callers (admin, high_rank) and the pending-action executor both call `lifecycleService.changeStatus(studentId, to, input, actor)`.
3. Inside one transaction: read current state `FOR UPDATE`-style by updating with a `where` on the expected status (optimistic), validate the matrix, write ledger rows, update `Student`, set the graduation `StudentYearOutcome` (no more best-effort), write the audit entry with `tx`.
4. After commit: Algolia sync; for `ARCHIVED` (not graduated) disable the Firebase account and revoke refresh tokens; for reactivation re-enable. A Firebase failure writes a HIGH audit entry `student.auth_sync_failed` and does not undo the database change.
5. Pending approval of a stale request (student already moved) fails with the matrix error, not silently.

**Exit with clearance (SIS-4).** `GET /students/:id/exit-clearance` returns the `ClearanceSnapshot` (§4). `PATCH /status` to `ARCHIVED` accepts `clearanceAck: true` and `reason`; if the live snapshot has any outstanding item and the ack is missing the call returns 409 with the snapshot. The snapshot is stored on the closing enrollment row and in the audit entry. A clearance failure can never block a `DECEASED` exit: for that reason the acknowledgement is advisory text, not a gate, and is auto-satisfied for `DECEASED`.

**Re-sync.** `POST /students/:id/auth-resync` (admin) re-applies the enabled/disabled state implied by the current status.

**Entry points.** Exits arrive through the existing `DELETE /students/:id` (what the students-list Archive action calls); graduation, reactivation and corrections through `PATCH /:id/status`. Both call `lifecycleService`. `studentService.softDelete` becomes a thin call. The profile edit form no longer submits `status` (X-12). **Bulk archive** keeps working: one reason and date for the selection; the clearance panel shows how many selected students have outstanding items and asks for one acknowledgement; each student still gets its own snapshot and audit entry, and a student whose transition is rejected is reported by name without blocking the others.

**Placement history.** `GET /students/:id/placements` (`student.view`) returns the ledger rows (class, year, from, to, reason). It feeds the "Class history" card on Overview (SIS-2.10) and later the Academics tab.

## 4. Clearance snapshot (SIS-4.1)

Read-only composition, no new finance rules:

```
ClearanceSnapshot {
  asOf: ISO, academicYear, term,
  fees:     { outstanding, openInvoices: n, unappliedCredit, refundable? }   // from existing invoice/credit services
  schol:    { activeScholarships: n, sponsorBalances? }                      // from scholarship/sponsor services
  library:  { activeLoans: [{ bookTitle, dueDate, overdue }], unpaidFines: n, unpaidFineAmount }
  holds:    string[]   // human-readable list of outstanding items
  clear:    boolean
}
```
V-12 confirms which existing function gives lifetime outstanding. The snapshot is JSON in the audit entry and on the enrollment row; money fields use the same decimal-string convention the finance code uses so they cannot drift.

## 5. Admission conversion (SIS-1.8, SIS-3)

`POST /applications/:id/convert` (existing route, behaviour changed):

1. Duplicate check **before** any write: NRB match (any student) and name + DOB match. Returns `{ duplicates: [...] }`.
   - NRB match with a non-archived student → 409, link to the record.
   - Match with an `ARCHIVED` student → the caller must send `resolution: 'REACTIVATE' | 'CREATE_NEW'` (+ `reason`, typed confirmation for CREATE_NEW).
2. Provision Firebase accounts as today (outside the transaction, rolled back on failure by the existing `rollbackAuthAccount`).
3. One interactive transaction (explicit timeout sized in R-02):
   a. Conditional claim of the application (`updateMany` with status and `convertedStudentId: null`); count ≠ 1 → 409 "already converted".
   b. Create the student (registration number: today's max+1 loop, or `nextNumber(tx,'REG',year)` if SIS-3.6 is adopted).
   c. Open the `ADMISSION` placement (class year validated against the application's year, A4).
   d. Set `application.convertedStudentId` and status `ADMITTED`.
   e. Guardian cards, audit entry (`tx`).
4. After commit: guardian sync, welcome email, Algolia. These stay best-effort and are logged.
5. `REACTIVATE` resolution calls `lifecycleService.changeStatus(…, 'ACTIVE', { reason: 'RETURNEE', applicationId })` in the same claim transaction, links the application, and re-enables the account.

Never wrap the interactive transaction in `withRetry`. Retry only a registration-number `P2002`.

**Manual create** (`POST /students`) runs the same duplicate check: a name + date-of-birth match returns 409 with `duplicates`, and the form resubmits with `confirmNotDuplicate: true` plus a reason. An NRB match already returns 409 today and stays.

## 6. Promotion commit (SIS-1.7, SIS-2.7)

1. Re-check run status and term eligibility (existing).
2. **Drift check:** load all students in the preview in one query; for each entry compare `status` and `classId` with the preview's `fromClassId`. Any mismatch → 409 `{ drift: [{ studentId, expected, actual }] }`; nothing is written. UI offers "Re-run preview".
3. Same array `$transaction` as today, plus set-based ledger statements: one `updateMany` closing the open rows of the affected students (`PROMOTED`/`REPEATED`), one `createMany` opening the new rows. Per-student `student.update` calls stay.
4. Mark the run COMMITTED in the same transaction (existing).
5. Rollback is **not** built (X-11).

## 7. Result publication (SIS-1.9)

`isTermPublished(db, classId, academicYear, term)`: at least one END_TERM exam exists for the class/year/term and **all** are `RESULTS_RELEASED`; anything unknown is unpublished (the parent portal's existing rule). Apply to: `examService.getStudentResults`, `getStudentClassStanding`, `studentAnalytics.getStudentProgress`, the report-card read path. Staff routes unchanged. The fee gate stays and is evaluated **in addition**. Because the predicate reads exam status, `unlockMarks` hides the term everywhere with no data change. No data gate: the database holds no legacy results (OQ-03 resolved).

## 8. Attendance (SIS-1.5, SIS-1.6, SIS-2.9)

- **Stage 1:** before the existing upsert loop, load the submitted student ids; every id must have `Student.classId === classId` and status ACTIVE. Otherwise 409 `{ offenders: [...] }` and no write.
- **Stage 2:** membership is `classForPeriod`-style placement coverage of the **date**, so a back-dated register for a past date uses the placement then.
- `getAttendanceSummaryForTerm` counts distinct dates (`groupBy date` first, or `COUNT(DISTINCT date)` per status with precedence documented).
- Permissions unchanged (`class.markAttendance` + class ownership).

## 9. Storyline (timeline) — chapters, sources, permissions

The timeline is composed at read time. Each chapter reads its own durable table and is included only if the viewer holds the matching permission (verified role sets: finance has `student.view` + `viewFeeStatus`; library has `viewLibraryStatus`; academic has `viewAttendance`, `viewRiskStatus`; hr has `viewWelfare`; exam_officer has `viewRiskStatus`).

| Chapter | Events | Source (durable) | Permission |
|---|---|---|---|
| 1 Admission | Applied, approved, admitted (class, type) | `Application` (via `convertedStudentId`), `Student.admissionType` | `student.view` |
| 2 Class journey | Placed, moved, promoted, repeated, left, returned, graduated | `StudentEnrollment`, `StudentYearOutcome` | `student.view` |
| 3 Academics | Term results **published** (average / aggregate), MANEB registration | `TermResult` filtered by `isTermPublished`, `ManebRegistration` | `report.viewAnyStudentPerformance` (V-11) |
| 4 Attendance | Term attendance summaries; long absence streaks (computed) | `Attendance` | `student.viewAttendance` |
| 5 Accounts | Invoice issued, payment received, credit, refund, scholarship applied | invoices, payments, credits, refunds, scholarships | `student.viewFeeStatus` |
| 6 Library | Loans overdue, fines raised/paid/waived | `Borrowing`, `LibraryFine` | `student.viewLibraryStatus` |
| 7 Care | Support needs recorded, welfare flag (presence only), cases opened/closed | `StudentSupportNeed`, `StudentCase` | `student.viewWelfare` (welfare) / `student.viewRiskStatus` (non-welfare cases) |
| 8 Outcome | Placement offers/acceptances | `UniversityPlacement` | `student.view` |

**Event shape:** `{ id: "<source>:<rowId>:<type>", at, chapter, type, title, summary, actor?: { role }, href? }`. `actor` (and any reason text) comes from the transactional audit entry and is shown to staff only. Welfare events never include content, only that an entry exists, and only for `viewWelfare` holders.

**Query:** `GET /students/:id/timeline?before=<cursor>&limit=30&chapters=…`. Each permitted source returns its newest `limit + 1` events older than the cursor; the service merges, sorts, slices and returns `nextCursor`. Fee amounts are included only for `viewFeeStatus` holders (others never receive the chapter). Published-results filtering uses §7 so the timeline cannot leak what the student cannot see.

**Rejected inputs:** unknown chapters are ignored; a viewer with no permitted chapter other than lifecycle gets lifecycle only.

## 10. Student 360 sections (SIS-6)

| Endpoint | Content | Permission |
|---|---|---|
| `GET /students/:id` | Identity, contact, class/status, guardians flag. `feeBalance` and `currentBorrowings` removed unless the viewer holds the matching permission. Adds `placement` (class name, since) and, for ARCHIVED, `exitRecord` (reason, date, note, clearance snapshot) | `student.view` |
| `GET /students/:id/360/academics` | Class journey (ledger), published term results, attendance by term, repeats | `student.view` + chapter permissions applied per block |
| `GET /students/:id/360/accounts` | Statement summary, open invoices, credits, scholarship, library loans and fines, links to existing finance and library pages | `student.viewFeeStatus` / `student.viewLibraryStatus` per block |
| `GET /students/:id/360/care` | Support-need and welfare summary (existing endpoints stay the detail source), cases | `student.viewWelfare`, `student.viewRiskStatus` |
| `GET /students/:id/timeline` | §9 | `student.view` + chapters |

Aggregators call existing services and never copy their rules. The self-view routes (`/reporting/student/*`, `/students/me`) are not touched except for §7.

## 11. Cases (SIS-5, core)

Purpose: record what the school did about a student the system flagged or a teacher worries about. Hard limits (D-12): opened by a person only, no auto-creation, no escalation or SLA engine, no templates, no new notification channel.

| Endpoint | Behaviour |
|---|---|
| `POST /students/:id/cases` | Body: domain, title, `ownerUid`, optional `dueDate`. The server fills `riskSnapshot` (level, score, factors; never welfare) and year/term from `settingsService`. 409 with the existing case id when an open case of that domain exists. Owner must hold `student.manageCases` |
| `GET /cases` | Filters: `owner=me\|<uid>`, `status`, `domain`, `studentId`, `overdue`; paginated. Returns only what the viewer may see: welfare-domain cases need `student.viewWelfare`; other cases need `student.viewRiskStatus` or ownership |
| `GET /cases/:id` | Case with its notes |
| `POST /cases/:id/notes` | Append-only note |
| `PATCH /cases/:id` | Owner, due date, status OPEN → IN_PROGRESS → CLOSED. Closing requires `outcomeType` (kept after retention) and `outcome` (written; cleared after retention). A closed case is never reopened; a new case is opened instead |

Permissions: `student.manageCases` (admin, high_rank, academic) to open, update and add notes; welfare-domain cases also need `student.editWelfare` to write. Reads of welfare cases write a LOW audit entry. Overdue is derived at read time (`dueDate` before today and not CLOSED); no job.
Audit: `case.opened`, `case.closed`, `case.note_added`, registered in `ACTION_SEVERITY` and written with the transaction.
Risk integration: the risk badge and the at-risk list read open-case state ("Case open · owner") and offer "Open a case" when none exists. `riskJob` itself stays read-only and welfare-free.
Timeline: opened and closed events appear in the Care chapter.

## 12. Integrity report (SIS-0.1)

`GET /students/integrity-report` (admin) and a script entry point with the same code. Output is a list of `{ code, severity, count, sample ids (max 20) }`. Read-only, safe on production. IC-xx definitions in Part 6 §4.

## 12b. Retention review (SIS-7)

Policy: Part 1 D-22. `GET /students/retention-report` (admin) lists, per rule, the count and ids of records past their period, derived from enrollment end dates, application decision dates and case close dates. Read-only. The anonymise/redact action is not built until the first record can become eligible (trigger dates in the SIS-7 runbook). The privacy notice §10 is rewritten to match.

## 13. API catalogue

| Route | Change | Task |
|---|---|---|
| `PATCH /students/:id/status` | pending branch, matrix, clearance ack | SIS-1.1, 2.4, 4.2 |
| `PATCH /students/:id` | class delegated to `enrollmentService` | SIS-2.5 |
| `GET /students`, `GET /students/:id` | mask fee/library | SIS-1.2 |
| `GET /students/:id/exit-clearance` | new | SIS-4.1 |
| `POST /students/:id/auth-resync` | new | SIS-4.4 |
| `GET /students/:id/placements` | new | SIS-2.10 |
| `GET /students/:id/timeline` | new | SIS-6.1 |
| `GET /students/:id/360/{academics,accounts,care}` | new | SIS-6.2–6.4 |
| `GET /students/integrity-report` | new | SIS-0.1 |
| `POST /applications/:id/convert` | claim, duplicate/returnee flow | SIS-1.8, 3.x |
| `GET /applications/:id/duplicate-check` | new (same logic, no write) | SIS-3.4 |
| `POST /attendance` | membership validation | SIS-1.5 |
| `POST /promotion/:year/commit` (existing path) | drift check, ledger | SIS-1.7, 2.7 |
| `POST /classes/:id/archive` (existing) | student guard | SIS-1.3 |
| `POST /students/:id/cases`, `GET /cases`, `GET /cases/:id`, `POST /cases/:id/notes`, `PATCH /cases/:id` | new, core | SIS-5.2 |
| `POST /students` | duplicate prompt (`confirmNotDuplicate`) | SIS-3.4 |
| `DELETE /students/:id` | delegates to `lifecycleService`, clearance ack, bulk | SIS-2.5, SIS-4.2 |
| `POST /students/integrity-report/reconcile` | new (admin) | SIS-2.3 |
| `GET /students/retention-report` | new (admin) | SIS-7.1 |

Route names for existing endpoints are placeholders for the path found at implementation time (V-xx re-reads them).

## 14. Jobs and settings

No new cron and no new setting. `riskJob` gains a read of open cases (label only) in SIS-5.4.
