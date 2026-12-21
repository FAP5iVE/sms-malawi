# Part 5 — Permissions, UI spec and the backend/UI parity manifest

**Plan only.** UI follows the conventions seen in the existing pages: `ModuleSurface`, `FactList`, `PermissionGuard` / `can(...)`, design tokens (`text-muted`, `tone-*`), 44px touch targets, `print:hidden` on sensitive blocks, TanStack Query hooks through `apiFetch` / `queryKeys`, and a loading, error and empty state for every query. Existing files named below were found in the code on 21 Dec 2026.

## 1. Permission rules

**Principle:** the server decides what a viewer receives; the UI only mirrors it.

### Existing permissions reused (verified in `ROLE_PERMISSIONS`)

| Permission | Held by (verified) | Used for |
|---|---|---|
| `student.view` | all eight staff roles | Overview, class history, lifecycle chapter |
| `student.edit` | admin, high_rank, lower_rank | Edit, class change, exit request. lower_rank → pending approval |
| `student.softDelete` | gates the Archive action (`students/page.tsx:293`) | Exit |
| `student.viewFeeStatus` | finance (+ others that hold it) | Fee figures, Accounts tab, Accounts chapter |
| `student.viewLibraryStatus` | library (+ others) | Loans/fines, Library chapter |
| `student.viewAttendance` | academic (+ others) | Attendance chapter |
| `student.viewRiskStatus` | academic, exam_officer (+ others) | Risk, non-welfare cases, `/cases` page |
| `student.viewWelfare` / `editWelfare` | admin, high_rank, hr | Welfare, welfare-domain cases |
| `student.approvePendingAction`, `PENDING_ACTION_REVIEWER_ROLES` | admin, high_rank | Approving lower_rank changes; **reactivation and correction transitions** |
| `class.markAttendance` + class ownership | academic (class teacher) | Attendance writes |
| `report.viewAnyStudentPerformance` | confirm at implementation (V-11) | Academics block and results chapter |

### New permission (core, SIS-5)

| Permission | Granted to | Purpose |
|---|---|---|
| `student.manageCases` | admin, high_rank, academic | Open and update non-welfare cases, add notes. Owners must hold it |

Welfare-domain cases additionally need `student.viewWelfare` to read and `student.editWelfare` to write. Nothing else is added.

## 2. Masking rules (SIS-1.2)

| Endpoint | Field | Returned only if |
|---|---|---|
| `GET /students`, `GET /students/:id` | `feeBalance` | viewer has `student.viewFeeStatus` |
| same | `currentBorrowings` | viewer has `student.viewLibraryStatus` |
| same | risk fields | already gated |
| `GET /students/me` | own balance and loans | always (the student's own record, `StudentDashboard.tsx:159`) |

Absent fields are omitted, not zeroed. The students table (`students/page.tsx:276`) and the profile already check `can(...)`.

## 3. Role visibility on the Student 360 tabs (design target; tested against `ROLE_PERMISSIONS`)

| Role | Overview | Story | Academics | Accounts | Care (incl. cases) |
|---|---|---|---|---|---|
| admin / high_rank | yes | all | yes | yes | all, incl. welfare |
| lower_rank | yes | per permissions held | per held | per held | per held |
| finance | yes | lifecycle + Accounts | class history only | fees | no |
| library | yes | lifecycle + Library | class history only | library block | no |
| academic | yes | lifecycle + Attendance + Academics | yes | no | risk + non-welfare cases (can manage) |
| hr | yes | lifecycle + Care | class history only | no | welfare cases (read; write needs `editWelfare`) |
| exam_officer | yes | lifecycle + Academics | yes | no | risk, read-only |

A tab is hidden, not disabled, when the viewer holds none of its permissions. The server enforces the same rule.

## 4. Screens

### 4.1 Profile (`students/[id]/page.tsx`) → tabs
Header unchanged (back, name, registration number, Edit, Print, Report card) plus a **Change status** menu (§4.2). Tabs (use the sibling-page tab component, V-13): **Overview · Story · Academics · Accounts · Care**.
- **Overview**: today's content. Status chip with the current placement ("Form 3 B · since 12 Jan 2026", from `placement`). **Class history** card (from `/placements`). For ARCHIVED students an **Exit record** card (reason, date, note, clearance snapshot, from `exitRecord`). The edit form loses its `Academic status` select; class remains editable and shows a non-blocking warning when the target class has different fee structures.
- **Story**: vertical timeline grouped by academic year, chapter filter chips (only permitted chapters), "Load older". Empty state: "Nothing recorded yet."
- **Academics**: class journey, published term results with the global viewing period, attendance by term.
- **Accounts**: statement summary, open invoices, credits, scholarship/sponsor lines, library loans and fines, each block linking to its finance/library page. Nothing is edited here.
- **Care**: support-needs summary, `WelfareCard` (still `print:hidden`), and the **Cases card** (§4.8).
Print prints Overview only.

### 4.2 Lifecycle actions (replace the status select; SIS-2.10)
"Change status" (admin, high_rank; lower_rank sees only "Request exit"): **Graduate**, **Reactivate**, **Correct status**. Each opens a dialog with a required reason (corrections and reactivations) and shows the allowed next states from the server's 409 when invalid. For lower_rank the primary button reads "Request approval" and the result appears in the existing approvals page (V-14). **Exit** keeps its home on the students list ("Archive") and gains a profile button "Leave school", both opening the dialog in §4.3.

### 4.3 Leave-school dialog (upgrades the existing Archive dialog; SIS-4.2)
Reason (existing `ExitReason` labels), date (default today), note → **Clearance panel** (live from `exit-clearance`): fees, credit, scholarships, loans, fines with links → acknowledgement checkbox (only when something is outstanding; hidden for Deceased) → confirm. **Bulk**: one reason/date for the selection; the panel shows "N of M students have outstanding items" and asks for one acknowledgement; the result lists any student whose transition was rejected. lower_rank: "Request approval". After an exit with a failed login sync the profile shows a warning banner with an admin **Re-sync login** button.

### 4.4 Reactivate and returnee (SIS-3, SIS-2.10)
ARCHIVED profile shows **Reactivate** (admin, high_rank): reason, earlier exit, outstanding clearance items, class selection under the class rules. In application conversion (`AdmitStudentDialog`) and in manual create (`StudentForm`), a duplicate match shows a match card (name, DOB, registration number, status) with the choices from D-07; "Create new" needs a typed confirmation.

### 4.5 Promotion drift (`PromotionEngine`; SIS-1.7)
On a drift 409, a table (student, expected, actual) and a **Re-run preview** button; commit stays disabled until a fresh preview exists.

### 4.6 Class archive (`classes/page.tsx` via `useArchiveClass`; SIS-1.3)
A 409 shows "N students are still placed in this class" in the confirmation.

### 4.7 Attendance (`AttendanceSheet`; SIS-1.5) and invoices (`InvoicesTab`; SIS-1.4)
Attendance 409: "The class list changed. Reload to continue." and a roster refetch that keeps unsaved marks for unaffected students. Single-invoice generation for an exited student shows the server message inline.

### 4.8 Cases (core, SIS-5)
- **Open a case** dialog from the risk badge, the at-risk list and the Care tab: domain, title, owner (staff holding `student.manageCases`), due date; the risk snapshot is shown read-only.
- **Cases card** on the Care tab: open and recent cases for the student.
- **Case drawer**: header (domain, status, owner, due, overdue flag), risk snapshot as at opening, notes in time order, note composer (append-only), actions: reassign, change due date, move to In progress, **Close** (outcome required).
- **`/cases` page** (new sidebar entry, shown with `student.viewRiskStatus`): tabs Mine · All open · Closed; filters domain, overdue; table student, domain, title, owner, due, status; opens the drawer.
- Welfare-domain cases appear only to `viewWelfare` holders and never print.

### 4.9 Data checks (new page under the existing monitoring area; SIS-0.1)
Table of integrity checks (code, description, severity, count), expandable sample ids linking to profiles. Buttons: **Run logins check** (IC-11, on demand) and **Fix missing placements** (`reconcile`). Admin only.

### 4.10 Retention review (same area; SIS-7.1)
Table per rule from D-22: records past their period, counts, sample ids. Read-only until the anonymise action exists. Admin only.

### 4.11 Student and parent results (SIS-1.9)
When a term is not published: "Results for this term have not been published yet." The parent portal already hides such terms; the student results view, progress and report card now match.

### 4.12 Privacy notice (SIS-7.2)
`app/(public)/privacy/page.tsx` §10 gains the retention table from D-22. Text approved by the owner (OQ-13); final wording in Appendix A.

## 5. States and accessibility
Every new query has a loading skeleton, a retryable error and an empty state. Dialogs trap focus, label every control and use `role="alert"` for errors. Targets ≥ 44px. Chapter chips are buttons with `aria-pressed`. Colour is never the only signal. Layout is mobile first; the timeline is one column at every width.

## 6. Parity manifest — every backend has a screen, every screen has a backend

Rule (D-23): a task is done only when its rows below are real. Status: **E** existing, **C** changed, **N** new.

### 6A. Backend → screen
| # | Backend capability | Screen that exercises it | Status | Task |
|---|---|---|---|---|
| 1 | `PATCH /students/:id` incl. class change, no `status` | `StudentForm` (select removed; fee-structure warning) | C | 2.5, 2.10 |
| 2 | `PATCH /students/:id/status` (graduate, reactivate, correct) | Profile "Change status" menu and dialogs. Today **no screen calls this route** | N | 2.4, 2.10 |
| 3 | `DELETE /students/:id` (exit), single and bulk | Students list Archive + profile "Leave school" dialog | C | 2.5, 4.2 |
| 4 | `GET /students/:id/exit-clearance` | Clearance panel; Exit record card | N | 4.1, 4.2 |
| 5 | Pending types `student.statusChange`, `softDelete`, `update` | Approvals page (`app/(auth)/approvals`) | E | 1.1, V-14 |
| 6 | Masked list/detail | Students table, profile | C | 1.2 |
| 7 | `GET /students/:id` + `placement`, `exitRecord` | Status chip, Exit record card | N | 2.10, 4.2 |
| 8 | `GET /students/:id/placements` | Class history card; Academics tab | N | 2.10 |
| 9 | `POST /students/:id/auth-resync`, `student.auth_sync_failed` | Profile banner + button | N | 4.4 |
| 10 | Class archive guard | Classes page confirmation | C | 1.3 |
| 11 | Single-invoice status guard | `InvoicesTab` inline error | C | 1.4 |
| 12 | Attendance membership 409 | `AttendanceSheet` | C | 1.5, 2.9 |
| 13 | Attendance distinct-date totals | Existing attendance displays (numbers corrected; no new element) | E | 1.6 |
| 14 | Promotion drift 409 | `PromotionEngine` | C | 1.7 |
| 15 | Conversion claim, class-year check, duplicate-check, reactivate | `AdmitStudentDialog`, `applications/[id]` | C | 1.8, 3.2–3.5 |
| 16 | `POST /students` duplicate prompt | `StudentForm` (create) | C | 3.4 |
| 17 | `isTermPublished` on student results, standing, progress, report card | Student results view, progress, report card | C | 1.9 |
| 18 | `classForPeriod` | Past-year assignments in analytics; Academics tab | C/N | 2.8, 6.2 |
| 19 | `GET /students/:id/timeline` | Story tab | N | 6.1, 6.5 |
| 20 | `GET /students/:id/360/{academics,accounts,care}` | Academics, Accounts, Care tabs | N | 6.2–6.5 |
| 21 | Cases endpoints | Open-case dialog, Cases card, case drawer, `/cases` page | N | 5.2, 5.3 |
| 22 | Open-case state read by risk | Risk badge, at-risk list label | C | 5.4 |
| 23 | Integrity report, `reconcile`, logins check | Data checks page | N | 0.1, 2.3 |
| 24 | Retention report | Retention review page | N | 7.1 |
| 25 | Audit entries (`student.welfare_viewed`, `case.*`, `student.class_changed`, `student.auth_sync_failed`) | Existing `AuditLogViewer` (labels registered) | C | 5.2, 6.6 |
| 26 | Guardian one-primary index | `GuardiansCard` maps the error to a clear message | C | 2.1b |
| 27 | Retention wording | Privacy notice page | C | 7.2 |

### 6B. Screen element → backend
| # | Screen element | Backend that supplies it |
|---|---|---|
| 1 | Tabs and their blocks | Rows 19–21 above |
| 2 | Chapter filter chips | `chapters` parameter of the timeline |
| 3 | "Load older" | `before` cursor of the timeline |
| 4 | Status chip with placement | `placement` on `GET /students/:id` |
| 5 | Exit record card | `exitRecord` on `GET /students/:id` |
| 6 | Class history card | `GET /students/:id/placements` |
| 7 | Class-change fee warning | `feeStructureDiffers` in the class-change response |
| 8 | Change status menu and allowed states | `PATCH /:id/status`; allowed set in the 409 body |
| 9 | Clearance panel and acknowledgement | `exit-clearance`; `clearanceAck` on exit |
| 10 | Bulk archive summary | Per-student clearance calls, aggregated client-side from the same endpoint |
| 11 | Re-sync login button | `POST /students/:id/auth-resync` |
| 12 | Drift table, Re-run preview | Drift 409 body; existing preview endpoint |
| 13 | Offender message | Attendance 409 body |
| 14 | Duplicate match card | `duplicates` in the 409 body and `GET …/duplicate-check` |
| 15 | Open-case dialog, case drawer, note composer, close dialog | Case endpoints (§11 of Part 4) |
| 16 | `/cases` page filters | `GET /cases` query parameters |
| 17 | "Case open" label on risk badge | Open-case read in the risk assessment |
| 18 | Data checks page and its two buttons | Integrity report, logins check, `reconcile` |
| 19 | Retention review page | `GET /students/retention-report` |
| 20 | "Results not published yet" state | `isTermPublished` result in the results responses |
| 21 | Removal of the edit-form status select | none (removal); status now only via row 8 |

### 6C. Internal only, no user-facing behaviour (the only exceptions)
REG counter (if adopted), SQL constraints and indexes, audit severity registry entries, `isTermPublished` helper internals. Anything else without a screen is a defect in the plan.

### 6D. How the manifest is enforced
Each task lists the manifest rows it closes; its definition of done requires a component or integration test per row (a screen test that hits the mocked endpoint, or an integration test that a route is reachable from the permission set that sees the screen). The reviewer checks §6A and §6B before the task is logged complete.

## Appendix A — Approved wording for the privacy notice, section 10 (OQ-13)

Replaces the body of "10. How long we keep your information" in `app/(public)/privacy/page.tsx`. Applied in SIS-7.2; the plan itself does not edit the page. The heading, section ids and the cross-reference to section 12 (your rights) stay as they are.

> We keep personal data only for as long as necessary for the purposes described in this Policy, including our legal, academic record-keeping and safeguarding obligations. In practice:
>
> - **Academic record** (identity, enrolment history, term and annual results, outcomes and transcripts): kept permanently, so that former students can ask for transcripts and verification.
> - **Support needs, welfare information and student-support case records:** while the student is enrolled and for 2 years after they leave or graduate. After that the written details are removed; only the fact that support was given, and its outcome, remain.
> - **Parent and guardian contact details:** while the student is enrolled and for 2 years after they leave, unless fees remain owing.
> - **Applications that did not lead to enrolment:** 12 months after our decision, then anonymised.
> - **Portal login accounts of students who leave without graduating:** disabled when they leave and deleted 2 years later. Accounts of graduates remain while they are in use.
> - **Financial and audit records:** kept as our accounting and legal obligations require.
>
> When a period ends we securely delete or anonymise the data. To ask about your data, see Section 12.

The periods match Part 1 D-22 one for one; if either changes, change both.
