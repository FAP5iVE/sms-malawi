# Part 6: UI ↔ backend parity (nothing ships on one side only)

[CHANGE TYPE]: NEW FILE. Added after the owner asked that **every UI has its supporting backend and every backend has its supporting UI**. Specification only. Where this part conflicts with Parts 2-5, this part wins and those parts were edited to match (see §7).

---

## 1. The rule (D-28)

1. **A task is not done until both halves ship in the same phase task:** the API/service/job *and* a screen, control or ops surface that exercises it, *and* the permission check, *and* a test that touches both.
2. **No backend-only history.** If a service writes a history row, a person must be able to see it somewhere reachable in the product. "It's in the database" does not count.
3. **No UI-only affordances.** Every filter, toggle, date picker, marker and button on a screen names the endpoint or query parameter behind it (§4).
4. **Headless jobs get an ops surface.** Anything that runs without a user (projector, integrity rules, seal/backfill jobs, retention report) is visible and triggerable by an admin on one page: **Settings → Data history** (§3, §5).
5. **Reuse before inventing.** Prefer adding to a component that already exists (`StudentIdentity`, `WelfareCard`, `StudentForm`, `ResultsReleaseWorkflow`, `ReportCardGenerator`, `PromotionEngine`, `ExamGradingSettings`, `AcademicPolicySettings`, `StudentFeeStructure`, `AuditLogViewer`) over adding pages.
6. **Parity check in every PR:** the PR description carries the §3 row(s) it implements with the API route, the UI file(s), the permission key and the test name filled in. A PR with an empty cell is not mergeable.

Consequence for the roadmap: the **basic Journey list ships in C1** (not C4), because C1 starts writing events and nobody could otherwise see them. C4 becomes "Journey complete" (chapters, filters, finance, then-and-now).

## 2. Screens: new and changed

| Screen | Status | Hosts |
|---|---|---|
| Student record → **Journey** tab (`app/(auth)/students/[id]`) | NEW tab | timeline, chapters, documents, follow-ups, class history, identity edit history, ended support needs |
| `StudentIdentity` / `StudentForm` | CHANGED | "Edit history" disclosure; optional "Reason for change"; class change becomes "Move class" dialog |
| `WelfareCard` | CHANGED | "End this need" (replaces delete), "Past needs" list |
| Attendance page (`app/(auth)/attendance`) | CHANGED | "Edited" marker on corrected days, reason dialog, per-day history popover |
| `ExamGradingSettings` | CHANGED | reason on save, "Policy history" drawer with who/when/what changed |
| `AcademicPolicySettings` | CHANGED | "Terms" table (add/edit term dates per year) |
| `ResultsReleaseWorkflow` | CHANGED | "Sealed as version N" on release; **Reopen** dialog with required reason |
| `StudentResultsView` | CHANGED | "Version history" with then-and-now comparison |
| `ReportCardGenerator` + transcript action | CHANGED | issues through the registry; shows existing issued copy instead of regenerating; "Re-issue" when stale |
| `PromotionEngine` | CHANGED | after commit: per-student outcome list with link to each Journey (what was recorded) |
| Class page (`classes/[id]`) | CHANGED | "Roster as at" date picker (reads enrollment episodes) |
| `StudentFeeStructure` / student fees view | CHANGED | "As at" date picker on the statement |
| Follow-ups: dashboard card + `Follow-ups` list page | NEW | "My follow-ups", filters, close dialog; attention badge (R6) |
| Risk list (existing risk display) | CHANGED | "Create follow-up" button (staff-initiated) |
| `user-management` | CHANGED | per-user "History" (role, claims, suspension) using `AuditLogViewer` |
| `hr/[id]` staff page | CHANGED | "History" tab (role/job title/department/status/contract changes) |
| `assets` detail | CHANGED | "History" tab (condition/status/location changes) next to the existing custody history |
| **Settings → Data history** (admin) | NEW section in the existing settings page | terms-health, findings list, run-checks, seal/backfill jobs, projector status, redaction tool, retention report, feature toggles |

`AuditLogViewer.tsx` exists and is unused today; it is reused for the user-management history rather than building a second viewer.

## 3. Parity matrix (backend ↔ UI ↔ permission ↔ test)

API routes are named logically; the exact mount path follows the existing Express router conventions (V-17). "Perm" uses existing keys only (D-17); admin-only screens use the existing settings/admin gate.

### C1: Stop the loss

| # | Capability | Backend | UI | Perm | Test (touches both) |
|---|---|---|---|---|---|
| C1-00/07 | Spine + **Journey v0** | `history_events`, `emitStudentEvent`; `GET /students/:id/journey?cursor&limit&domains` | Journey tab: flat list, "Load older", domain filter chips; empty state | per-domain keys (Part 4 §2) | API role-matrix test + component test renders items from fixture |
| C1-01 | Academic terms | `academic_terms`; `GET/PUT /settings/academic-terms` | `AcademicPolicySettings` → "Terms" table; attendance views show the term range source | settings admin | Save a term in UI → attendance summary range changes |
| C1-02 | Attendance corrections | `AttendanceCorrection`; `markAttendance` accepts `reason`; `GET /attendance/:attendanceId/corrections` | Attendance page: "Edited" marker, reason dialog when changing a saved day older than today (OQ-07), history popover; Journey item | existing attendance-edit key; read: `student.viewAttendance` | Flip A→P in UI → one correction visible in popover and Journey |
| C1-03 | Policy revisions | `AcademicPolicyRevision`; save accepts `reason`; `GET /grading/policy-revisions` | `ExamGradingSettings`: reason field in the existing confirm dialog + "Policy history" drawer | settings admin | Change a grade boundary → drawer shows one new row; identical save → none |
| C1-04 | Identity revisions | `StudentIdentityRevision`; update accepts `reason`; `GET /students/:id/identity-revisions` | `StudentForm` optional reason; `StudentIdentity` "Edit history" (field names + before/after only for `student.edit`; NRB shows "changed") | `student.edit` | Edit village in UI → history row; NRB value never in payload (assert) |
| C1-05 | Support need end | `endedAt/endedReason/endedByUid`; `POST /students/:id/support-needs/:nid/end`; list returns `includeEnded` | `WelfareCard`: "End this need" dialog (reason), "Past needs" disclosure | `student.viewWelfare` | End a need → disappears from active, appears in Past; RESTRICTED event hidden from role without key |
| C1-06 | Atomic audit + user/role audit | `auditService.log(…, tx)`; user role/claims/disable write audit rows | `user-management`: per-user "History" via `AuditLogViewer`; Approvals detail shows rejection/cancel entries | admin | Change a role in UI → History shows the row; forced audit failure rolls the change back |

### C2: Results and documents that stay true

| # | Capability | Backend | UI | Perm | Test |
|---|---|---|---|---|---|
| C2-01 | Seal at release | `TermResultRevision`; release flow writes revision + `releasedAt` | `ResultsReleaseWorkflow`: confirm text "will be sealed as version N"; success shows "Sealed" | existing release key | Release in UI → revision 1 listed in student's results |
| C2-02 | Reopen | `unlockMarks` takes required `reason`; marks docs STALE; creates follow-up | `ResultsReleaseWorkflow`: Reopen dialog (reason required) | existing unlock key | Reopen without reason rejected; with reason → documents show "Stale" |
| C2-03 | Version history + compare | `GET /results/:termResultId/revisions`, `GET …/revisions/:a/compare/:b` | `StudentResultsView`: "Version history", compare drawer (subjects, class, scale used, attendance) | results visibility for the role | Two revisions → compare shows the changed subject |
| C2-04 | Document registry | `StudentDocument`; `GET /students/:id/documents`; `POST /students/:id/documents/issue`; signed download | Journey → Documents table (kind, term, issued by/on, status, download any version); `ReportCardGenerator` returns existing copy, "Re-issue" only when stale | `student.printProfile` / results visibility | Click "Generate" twice → one document row; change inputs → old row "Superseded", still downloadable |
| C2-05 | Report card/transcript from revisions | readers switch on flags | Student page "mine" route and parent portal serve CURRENT stored file | existing | Golden: class/teacher/scale change after release → same PDF content |
| C2-06 | Seal legacy terms | dry-run/apply job + report in R2 | **Data history** → "Seal past terms": Run dry-run, download report, Approve & apply | admin | Dry-run counts shown; apply twice is a no-op |
| C2-07 | Read flags | settings keys | **Data history** → toggles "Report cards from sealed results", "Transcripts from sealed results" | admin | Toggle off → old behaviour |

### C3: Enrollment and lifecycle

| # | Capability | Backend | UI | Perm | Test |
|---|---|---|---|---|---|
| C3-01/02 | Enrollment service | `StudentEnrollment`; ops admit/move/promote/repeat/exit/graduate/readmit; `GET /students/:id/enrollments` | Journey **chapters**; `StudentForm`: class change → **Move class** dialog (effective date, reason); status change dialogs capture date/reason/note per episode | `student.edit`; `exitNote` read needs `student.viewWelfare` | Move class in UI → new chapter, old chapter closed |
| C3-03 | Rewired writers | choke point | none new (behaviour identical) → covered by the existing student/promotion screens | existing | Existing UI tests green; grep test for direct writes |
| C3-04 | Promotion outcomes recorded | per-student event + audit | `PromotionEngine` after commit: result list with "View journey" links | existing promotion key | Commit promotion → every row has an event; link opens the chapter |
| C3-05 | Class roster as at | `GET /classes/:id/enrollments?asAt=` | Class page "Roster as at" date picker | class view key | Pick a past date → roster differs from today |
| C3-06 | Integrity findings | `DataQualityFinding`; `GET /admin/history/findings`; `POST …/:id/ack|resolve`; `POST /admin/history/run-integrity` | **Data history** → Findings list (rule, subject link, first/last seen), Acknowledge/Resolve with note, "Run checks now"; dashboard attention badge when open findings exist | admin | Seed mismatch → finding appears, resolves after fix |
| C3-07 | Enrollment backfill | dry-run/apply + report | **Data history** → "Rebuild class history": dry-run, report (counts by confidence, unresolved list), Approve & apply | admin | Report matches seeded data; apply idempotent |

### C4: Journey complete

| # | Capability | Backend | UI | Perm | Test |
|---|---|---|---|---|---|
| C4-01 | Finance projector | job + per-student catch-up on read; status endpoint `GET /admin/history/projector` | Journey finance items; **Data history** → "Projection status" (last run, lag, errors) and "Run now" | finance domain key / admin | Post a payment → appears in Journey; status shows lag |
| C4-02 | Filters, date range, chapter | `domains`, `from`, `to`, `chapter` params | filter chips (removable, count, Clear all), date range, chapter expand | per domain | Each control changes the request (spy test) |
| C4-03 | Then-and-now | compare endpoint (C2-03) | Journey item "What changed" disclosure | results visibility | Open on a revised result → diff shown |
| C4-04 | Reconstructed / redacted | `confidence`, `redactedAt` in payload | quiet "Reconstructed from records" marker (tooltip evidence); "Details removed on request" row | per domain | Backfilled row shows marker; redacted row shows placeholder |
| C4-05 | View audit for RESTRICTED | audit entry on read | none visible to staff; surfaced in `AuditLogViewer` for admins ("who viewed welfare timeline") | admin | Read as welfare role → audit row exists and is listed |

### C5: Follow-ups and as-at

| # | Capability | Backend | UI | Perm | Test |
|---|---|---|---|---|---|
| C5-01 | Follow-ups | `FollowUp`; `GET /follow-ups?mine&status&student`, `POST`, `PATCH /:id/close|reassign` | Journey section + dashboard card + `Follow-ups` list page + close dialog (outcome note) + attention badge; risk list "Create follow-up" button | create/close: staff with `student.edit`; risk button also needs `student.viewRiskStatus` | Create from risk list → appears in My follow-ups; close with outcome |
| C5-02 | Auto triggers | `unlockMarks` → `DOCUMENTS_STALE`; exit → `EXIT_CLEARANCE` | same lists | n/a | Reopen results → follow-up exists and links to the document |
| C5-03 | As-at statement | `GET …/statement?asAt=&knownBy=` | fee view date picker; Journey "As at" header | `student.viewFeeStatus` | Past date shows past balance; control changes request |

### C6: Adapters, integrity, retention

| # | Capability | Backend | UI | Perm | Test |
|---|---|---|---|---|---|
| C6-01 | Staff/user events | spine adapters; `GET /staff/:id/history`, `GET /users/:id/history` | `hr/[id]` "History" tab; user-management "History" | HR / admin | Change staff role → row in History |
| C6-02 | Asset events | `GET /assets/:id/history` | asset detail "History" tab | assets key | Change condition → row appears |
| C6-03 | HINV-03..07 | `history-integrity` route (`guardCron`) | findings list (C3-06) + "Run checks now" | admin | Seeded violation per rule |
| C6-04 | Redaction | `POST /admin/history/redact` (scope, reason); writes audit | **Data history** → "Redact student history": search student, choose scope, type registration number to confirm, reason | owner/admin only | Redact → Journey shows placeholders; finance/results untouched |
| C6-05 | Retention report | `GET /admin/history/retention-report` | **Data history** → "Retention report" table + CSV | admin | Counts equal seeded data |
| C6-06 | Optional library/inventory projections | projector extension | Journey items | `student.viewLibraryStatus` | as finance |

## 4. UI → backend reverse check (every control has a source)

| Control / marker | Backed by |
|---|---|
| Journey list, "Load older" | `GET /students/:id/journey` keyset cursor |
| Domain chips, date range | `domains`, `from`, `to` params |
| Chapter expand | enrollments endpoint + `chapter` param |
| "As at" header | enrollment lookup by date + statement `asAt` |
| "What changed" disclosure | revisions compare endpoint |
| "Reconstructed from records" marker | `confidence` + `evidenceRef` fields |
| "Details removed on request" | `redactedAt` |
| Documents table, download, Re-issue | documents endpoints (issue is idempotent) |
| "Stale" word | `StudentDocument.status` |
| "Edited" marker on attendance | `AttendanceCorrection` count by `attendanceId` (included in the existing attendance fetch to avoid N+1) |
| Move class / Exit / Readmit dialogs | `enrollmentService` operations |
| "End this need", "Past needs" | support-need end endpoint, `includeEnded` |
| Policy history drawer | policy revisions endpoint |
| Terms table | academic-terms endpoints |
| Follow-ups page, dashboard card, badge | follow-ups endpoints (counts endpoint for the badge) |
| Data history toggles | settings keys |
| Run checks / Run now / Approve & apply buttons | admin endpoints (each audited, each idempotent) |

## 5. Ops surface: Settings → Data history

One admin-only section in the existing settings page (`case` entry beside `academic-policy` and exam grading), five cards:

1. **Health**: open findings count by rule, last integrity run, "Run checks now".
2. **Findings**: filterable list, acknowledge/resolve with note, links to the subject.
3. **Jobs**: Seal past terms, Rebuild class history, Projection status. Each is dry-run → report → approve → apply, shows the last run and the report link, and is hidden once complete.
4. **Privacy**: Redact student history; Retention report (dry-run only until OQ-03/OQ-05 are answered).
5. **Switches**: read flags (report cards/transcripts from sealed results; Journey visible).

Every action here writes an `AuditLog` row, is admin-gated and idempotent. Hills rules apply (R7 lists, R8 dialogs, StatusText for statuses).

## 6. Verification of parity (V-16 to V-18 in `DECISIONS.md`)

- **V-16** Before each phase: for every route/service/job the phase adds, `grep` shows at least one client call or job registration; for every new component prop/control, `grep` shows the API or query it uses. List the result in the phase log.
- **V-17** Confirm router mount conventions and the settings-section pattern (`app/(auth)/settings/page.tsx` switch) so the logical routes above are named correctly.
- **V-18** Confirm where the risk list and the student-page tab structure live (the student page header comment refers to existing tabs) before placing the "Create follow-up" button and the Journey tab.

## 7. What changed in the other parts because of this rule

- Part 5: Journey v0 + API moved into **C1**; every task now has an "API + UI + perm + test" acceptance line (§3 supersedes the acceptance columns); "Data history" page tasks added to C2/C3/C4/C6.
- Part 4: screen list extended (§2 above is authoritative).
- Part 3 §14: timeline API is available from C1 (finance items appear from C4).
- `DECISIONS.md`: D-28 (parity rule), OQ-12 (Data history placement), V-16..V-18.
