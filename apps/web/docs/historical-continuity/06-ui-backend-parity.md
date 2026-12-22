# Part 6: UI ↔ backend parity (nothing ships on one side only)

[CHANGE TYPE]: MODIFY (Revision 3, 22 Dec 2026: rows for the Journey tab, follow-ups, findings page, redaction and retention removed; rows for integration added). Specification only. Routes are **logical** paths; HV-10 maps them to the repository's real router paths before each task. Same rule and manifest style as Student 360's Part 5 §6, kept separate so the lanes do not edit each other's manifests.

---

## 1. The rule (HD-20)

1. **A task is not done until both halves ship in it:** the API/service, **and** a screen or control that exercises it, **and** the permission check, **and** a test that touches both.
2. **No backend-only history.** Every history row a service writes is visible in a screen reachable by a role that may see it.
3. **No UI-only affordances.** Every filter, marker, date picker and button names the endpoint or parameter behind it (§3).
4. **Joint rows are closed by an INT task.** Where the visible home is a Student 360 surface (Story tab, Data checks page, retention report, tabs), the row has **two** closure points: HC's own screen at the capture task, and the Student 360 surface at the INT task (§4).
5. **Reuse before inventing.** Prefer adding to `StudentIdentity`, `WelfareCard`, `ResultsReleaseWorkflow`, `StudentResultsView`, `ReportCardGenerator`, `ExamGradingSettings`, `AcademicPolicySettings`, the attendance page.
6. **Parity check in every PR:** the PR description carries the §2/§3 rows it implements with route, UI file, permission key and test name filled in; an empty cell blocks the merge.

**Declared exceptions** (a property of an existing capability, no new capability, so no new screen): synchronous audit for pending-action rejection/cancel (HC-1.6); `unlockMarks` becoming atomic (the Reopen dialog in HC-2.1 is its screen); the `computeTermResults` released-class guard (its 409 message appears in the existing recompute action); the `// HC-SEAM` insertions themselves; the HC-0 scaffolding.

## 2. Backend → UI

| # | Backend (route / service / property) | Screen that uses it | Perm | Task |
|---|---|---|---|---|
| A1 | `GET/PUT /settings/academic-terms` | `AcademicPolicySettings` "Terms" table | admin, high_rank | HC-1.1 |
| A2 | `getAttendanceSummaryForTerm` reads `AcademicTerm` | existing attendance summaries (range shown as the term dates) | existing | HC-1.1 |
| A3 | `markAttendance` 422 `REASON_REQUIRED` + `reasonCode/Text` | attendance page `AttendanceCorrectionDialog` | `class.markAttendance` | HC-1.2 |
| A4 | `GET /attendance/corrections?classId&date` | "Edited" marker + day popover | `class.markAttendance`/`student.viewAttendance` | HC-1.2 |
| A5 | `GET /students/:id/attendance-corrections` | student attendance view list | `student.viewAttendance` | HC-1.2 |
| A6 | Grade-scale save with `reason`; `GET /grading/policy-revisions` | `ExamGradingSettings` reason field + "Policy history" drawer | existing | HC-1.3 |
| A7 | `PATCH /students/:id` identity diff; `GET /students/:id/identity-revisions` | `StudentIdentity` "Edit history" | `student.edit` | HC-1.4 |
| A8 | `POST …/support-needs/:needId/end`; `GET …/support-needs?includeEnded` | `WelfareCard` "End this need" + "Past needs" | `student.editWelfare`/`viewWelfare` | HC-1.5 |
| A9 | Release response `sealed`, `notSealed` | `ResultsReleaseWorkflow` "Sealed as version N", retry note for `notSealed` | `exam.authorizeRelease` (existing) | HC-2.1 |
| A10 | `unlockMarks` with `reason` | `ResultsReleaseWorkflow` Reopen dialog; approvals "send back" reason passes through | `exam.unlockMarks` | HC-2.1 |
| A11 | `computeTermResults` released-class 409 | existing recompute action shows "reopen first" | existing | HC-2.1 |
| A12 | Report card / transcript from revisions; 409 "being finalised" | `ReportCardGenerator`, transcript action, student and parent portals | existing | HC-2.4 |
| A13 | `documentService.issue`; `GET /students/:id/documents` | `StudentDocumentsList`, `ReportCardGenerator` (existing copy, Re-issue when outdated) | `exam.generateReportCard`† | HC-2.3 |
| A14 | "Mine" routes serve the stored CURRENT document | student and parent portal downloads | student / guardian | HC-2.3 |
| A15 | `GET …/results/:year/:term/revisions`, `…/compare` | `ResultVersionHistory` in `StudentResultsView` | view-any-performance† | HC-2.2 |
| A16 | `queryByEntityPage` + `entityHistoryService` | `EntityHistoryList` | per subject | HC-3.1 |
| A17 | `GET /users/:uid/history` | `user-management` History tab | admin | HC-3.2 |
| A18 | `GET /staff/:id/history` | `hr/[id]` History tab | HR read† | HC-3.3 |
| A19 | `GET /assets/:id/history` | asset detail History tab | asset read† | HC-3.4 |
| A20 | Statement `?asAt=` | fee/statement view date picker | `student.viewFeeStatus` | HC-4.1 |

## 3. UI → backend (reverse)

| # | Screen element | Backend |
|---|---|---|
| B1 | Terms table add/edit/delete row | A1 |
| B2 | Reason dialog options and text | A3 (`reasonCode`, `reasonText`) |
| B3 | "Edited" marker, popover list | A4 |
| B4 | Policy history drawer, "reason for change" field | A6 |
| B5 | "Edit history" disclosure | A7 |
| B6 | "End this need" (reason), "Past needs" | A8 |
| B7 | "Sealed as version N", "Not sealed, release again" note | A9 |
| B8 | Reopen dialog (required reason) | A10 |
| B9 | "Provisional" label on unreleased card | A12 (flag in the report-card response) |
| B10 | Documents list, Current/Superseded/Outdated badge, "Re-issue", download of any version | A13 |
| B11 | "Version history", "Compare with vN" | A15 |
| B12 | History tab list, "Load older" | A16 + A17/A18/A19 (`before` cursor) |
| B13 | As-at date picker | A20 |
| B14 | Load/empty/error/denied states of each screen | the same endpoint's status codes (403 → denied) |

## 4. Joint rows: closed at integration

| # | Joint surface (Student 360 owns the screen) | HC supplies | Closed by |
|---|---|---|---|
| J1 | Story tab items: attendance corrections, result versions, documents, support-need end, identity edits (chapters 3, 4, 7 and new 9) | `timelineSources.ts` (Part 7 C1) | INT-1 |
| J2 | Data checks page: IC-15..18 | `integrityChecks.ts` (C2) | INT-3 |
| J3 | Academics tab: versions and documents; Overview: identity history; Care tab: past needs; Accounts tab: as-at picker | components A7, A8, A13, A15, A20 | INT-4, INT-7 |
| J4 | Report card class from the placement ledger | port (C4) | INT-5 |
| J5 | Retention review rows and runbook | `retentionContribution` (C3) | INT-6 |

## 5. Ops surfaces

HC has **no headless job**, so it needs no ops page: sealing runs inside release (re-press Release to repair), documents are issued on demand, and every integrity concern is a Data check (IC-15..18) on Student 360's page once INT-3 lands. Until then each check is reachable only by its test, which is why INT-3 is listed in the owner's pre-go-live review, though not a gate.

## 6. Orphan checks (V-grep, run in every PR)

- Every route file under `routes/history*.ts` has at least one client caller in `src/components/**` or `app/**`.
- Every component under `components/history/**` is imported by a page or a component.
- No new permission key is introduced (`ROLE_PERMISSIONS` diff shows only Student 360's `student.manageCases`).
- `DELETE …/support-needs/:id` no longer exists and has no caller.
