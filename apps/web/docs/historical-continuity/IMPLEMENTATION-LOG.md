# Historical Continuity: implementation log

[CHANGE TYPE]: NEW (HC-0.3). Newest entries go at the bottom. Record every HV check run, question answered and ruling made (see `DECISIONS.md`).

---

## 2026-12-22: HV checks before HC-0

| Check | Result |
|---|---|
| HV-01 | `main` at `9e9bc56`. No Student 360 implementation branch, no SIS or HC code on `main`, no `HC-SEAM` marker yet. HC-0 changes no function named in Part 7 §5.2. |
| HV-15 | HC-0 has no migration. Latest on `main`: `20270111000000_period_close_guards`. The unmerged `finance-hardening/p9-historical-repair` (`59e5abc`) adds `20270112000000_repair_scan_reports`, so **every `*_hc_*` (and `*_sis_*`) migration must be dated after `20270112000000`**. |
| HV-17 | `typecheck`, `lint`, `test:unit`, `test:integration`, `hills:test` and `hills:contrast` exist in `apps/web/package.json`. Part 5 §6 matches. |

Not run yet (each is due before its own task): HV-02 to HV-14, HV-16, HV-18 to HV-20.

## 2026-12-22: HC-0 scaffolding

**Added:** `server/services/history/` (`contracts.ts`, `ports.ts`, and the empty `timelineSources.ts`, `integrityChecks.ts`, `retention.ts`); `server/__tests__/history/` (four test files and `laneRules.ts`); the HC block marker at the end of `schema.prisma`. No route, screen, permission or migration, so behaviour does not change (the plan's declared exception to the parity rule).

**Using the guard tests**

- A new `// HC-SEAM:<id>` line needs an entry in `PLACED_SEAMS` in the same change.
- HC-1.5 filters the five existing support-need reads in `studentService.ts` and empties `PENDING_READERS`.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | The support-need reader test keeps a baseline of the 5 reads that exist today | Part 5 wants it green now, but those reads exist and `endedAt` does not until HC-1.5 | A sixth unfiltered read in the same file still fails; removing one and adding one would pass |
| R2 | The detector also catches reads through the student (`supportNeeds: true`, `some: {}`) | C5 names only `studentSupportNeed.*`, which misses the welfare include and the summary count | An `Application` select of its `supportNeeds` JSON field would be a false alarm |
| R3 | As C5 says, a query that mentions `endedAt` passes | Matches the spec | A query that only selects `endedAt` without filtering on it passes |
| R4 | "Student 360 files" for the import rule are its service names, its student page and the shared files of Part 7 §5.2 | Student 360 has no files yet to list | A new SIS file with another name is not guarded until it is added to `laneRules.ts` |
| R5 | The timeline viewer is `{ uid, role }` | Student 360 has not shipped its type | INT-1 adapts it (HV-19) |
| R6 | A recorded class whose row no longer exists gives `null`, not the current class | Today's class on an old document would be wrong | A caller shows no class where it could show a guess |

**For HC-2.4:** the contract's last fallback (current class when the year is the current one) can return last year's class between the year changing and promotion running.

**Verification**

- The four history test files pass (45 tests). Each of the three guard tests failed when a real violation was planted in the source tree, and passed after it was removed.
- `typecheck`, ESLint on the new folders and `prisma validate`: clean.
- `hills:test` and `hills:contrast` pass. `hills:inventory:check` and `hills:ratchets` exit 1 both before and after, with the same output.
- The port was tested against the in-memory Prisma fake, **not against a database**. The integration suite was not run.
- Review: self-review by the author; no second reviewer.

## 2026-12-22: unit test setup dependency (owner request, not an HC task)

`test/setup.ts` imports `@testing-library/jest-dom`, which `apps/web/package.json` did not declare, so every unit test file failed to load on a fresh install. Declared it at `^6.9.1` (the version already in `pnpm-lock.yaml`) and added the three matching importer lines to the lockfile. No other package changed; `pnpm install --frozen-lockfile` accepts it.

With the suite running again: 3,816 tests pass and **23 fail in 10 files**. The same 23 fail with HC's schema change removed. They are not fixed here:

`settings.actions` 7, `guardianSchemaMigration` 4, `FlatSurface` 3, `AdmitStudentDialog` 2, `routeContract` 2, `dashboardStructure` 1, `financeClaimRoutes` 1, `assignmentService` 1, `passwordResetService` 1, `riskService` 1.

`financeClaimRoutes` ("a replayed request answers 200 and says it is a replay") fails under the project's `vitest.config` and passes under a minimal config; the cause was not investigated.

## 2026-12-24: HC-1.1 academic terms

| Check | Result |
|---|---|
| HV-01 | `main` at `0381b83`; since `9e9bc56` it has only the finance P9 and P8-05/06 work. No Student 360 implementation on any branch, so no Student 360 region was touched. |
| HV-10 | Terms API is mounted at `/api/settings/academic-terms`, ahead of `/api/settings` (its `GET /:key` would otherwise answer for the path). The screen is part of Settings, Academic policy. |
| HV-13 | `markAttendance` is unchanged. In `getAttendanceSummaryForTerm` only the date window changed, marked `HC-SEAM:att-range`. |
| HV-15 | HC migration is `20270114000000_hc_academic_terms`, after `20270113020000_inventory_valuation`, the latest on `main`. |
| HV-16 | The route has a screen that calls it, the component is imported by a page section, and no permission key was added. |

**Added:** `AcademicTerm` model and migration; `services/history/academicTerms.ts`; `routes/history.ts`; `packages/shared/schemas/history.ts`; `components/history/AcademicTermsTable.tsx`; check IC-18 (attendance in a year with no term dates); a retention row.

**Behaviour:** attendance totals use the term dates entered for that year, and the built-in dates for a term with none. Staff and parents see the range counted.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R7 | The older `term1_start`…`term3_end` settings stay, relabelled as calendar, report card and finance term dates | The plan did not mention them. They drive the calendar, the next-term date on report cards, fee revenue recognition and finance reports | A school enters term dates in two places; joining them is its own task |
| R8 | Every attendance count uses the new window, not only `getAttendanceSummaryForTerm` | Otherwise the dashboard, risk flags and reports disagree with a student's own total | Wider change than the plan listed |
| R9 | Assignment, library and enrolment windows are unchanged | They are not attendance | Those figures can use different dates from attendance |
| R10 | Order and overlap are checked against the calendar in force (entered and built-in), including the neighbouring years; dates must fall in the year's two calendar years | Checking entered rows alone let terms overlap | A school with an unusual year cannot enter it |
| R11 | `PUT` requires `expected` and answers 409 if the stored rows differ; it replaces the year's set | A stale screen would otherwise delete another admin's entry | Any other caller must send `expected` |
| R12 | The table also has CHECK constraints (term 1 to 3, start before end); the audit action is medium severity | The rules hold for any writer | A later change to the rules needs a migration |
| R13 | Analytics files that call the new window have no `HC-SEAM` marker | They only import from `attendanceService` | A small merge conflict with SIS-1.6 |

**Deferred**

- The terms table does not follow a change to "Current academic year" saved in the form above it until the page is reopened.

**Verification (on `main` `0381b83` merged with HC-0 `779f331`)**

- Unit: 4,121 pass, 23 fail. The same 23 fail without this task's changes.
- `typecheck` clean; `lint` 2 errors and 3 warnings, the same as without the changes.
- `hills:test`, `hills:contrast` and `next build` (without migrations) pass. `hills:ratchets` exits 1, as it did before.
- The service, check and retention queries ran against Postgres (PGlite) through Prisma's WebAssembly query compiler, not the native engine production uses. Concurrent saves were not exercised.
- Not run: the integration suite, and the screen inside the running app.
- Review: one independent reviewer; its two correctness findings and one data-loss finding are fixed.

**Seen on `main`, not part of HC**

- The production build of `0381b83` failed: `20270113010000_fixed_assets` inserts into `account_mappings` without `"updatedAt"` (`20270113020000_inventory_valuation` has the same insert). The owner is fixing it. HC-1.1 cannot deploy until it is fixed and the failed migration is resolved.

## 2026-12-25: HC-1.2 attendance corrections

| Check | Result |
|---|---|
| HV-01 | `main` still at `0381b83`. No Student 360 implementation on any branch, so no Student 360 region was touched. |
| HV-10 | The register is `components/classes/AttendanceSheet.tsx` on the class page. There is no separate staff screen for one student's attendance, so the term list (A5) sits inside the register's history panel. |
| HV-13 | `markAttendance` preamble and class audit entry are unchanged; only the upsert loop was replaced, marked `HC-SEAM:att-upsert`. |
| HV-15 | HC migration is `20270115000000_hc_attendance_corrections`, after HC-1.1's. `prisma migrate deploy` still cannot replay an empty database (see "Seen on `main`" above). With the two finance inserts corrected in a scratch copy, all 92 migrations applied in order with `psql`. |
| HV-16 | Both new routes have a screen that calls them, every new component is imported, and no permission key was added. |

**Added:** `Attendance.updatedAt`, `AttendanceCorrection` model and migration; `services/history/attendanceCorrections.ts`; `GET /attendance/corrections` and `GET /students/:studentId/attendance-corrections`; reason rule on `POST /attendance/class/:classId`; `components/history/` dialog, day history and register hook (`HC-SEAM:ui-att`); check IC-17 (latest correction disagrees with the register); a retention row; a timeline source.

**Behaviour:** changing an existing mark keeps the old value and who set it. For a past day (Africa/Blantyre) the server refuses the change until a reason is given. A first mark, a re-save with no change and a same-day change need no reason.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R14 | `Attendance.updatedAt` has a database default as well as `@updatedAt` | Existing rows, and writes made while the old build is still serving, need a value | Existing rows show the migration time as their last change |
| R15 | Saves for one class and day run one at a time (transaction advisory lock) | Two concurrent saves otherwise record the same "previous" value | A second save for the same class and day waits for the first |
| R16 | `OTHER` requires a note, up to 200 characters; no other reason accepts one | A bare "Other" explains nothing | One more step for that choice |
| R17 | A student listed twice in one request takes the last entry | Matches the old upsert loop | None known |
| R18 | The "popover" is a panel under the student's row | It holds a list that grows, on small phones | Visual preference |
| R19 | Reading history needs `class.markAttendance` or `student.viewAttendance`, not the class itself | The same keys Part 6 lists | A teacher can read another class's history |
| R20 | The timeline shows the reason's label and never the typed note | The note is free text about a child | The note is visible only on the register |
| R21 | The terms table follows a saved change of current academic year, waiting while it has unsaved dates (closes HC-1.1's deferred item) | The page should not need reopening, and typed dates should not be lost | The table can lag behind until the dates are saved or cleared |

**Deferred**

- If a save fails for a reason other than the missing reason, after the date picker has moved to another day, the rollback puts the earlier day's marks on screen until the next refresh. `main` does the same.
- Closing the page or changing tab before the server has answered a past-day change drops the question; nothing is saved.

**Verification (on the HC-1.1 base)**

- Unit: 4,187 pass, 23 fail. The same 23 fail without this task's changes.
- `typecheck` clean; `lint` 2 errors and 3 warnings, the same as without the changes.
- `next build` (without migrations) passes. `hills:ratchets` exits 1, as it did before.
- The migration ran twice on local Postgres 16. The service, the IC-17 query and the timeline source ran there through Prisma's JavaScript query compiler, including concurrent saves; with the lock removed those tests failed.
- Not run: the integration suite, and the screen inside the running app.
- Review: self-review only. The independent review stopped at a usage limit before reporting. The self-review found two faults in the register (a late answer dropped, and two days' marks mixed into one question); both are fixed with tests that failed first.


## 2026-12-26: HC-1.3 grading scale and academic policy history

| Check | Result |
|---|---|
| HV-01 | `main` at `54d48b0` (the two finance inserts now set `updatedAt`). No Student 360 implementation on any branch. |
| HV-05 | Promotion rules and continuous-assessment weights are stored in `system_settings`, so HD-09 covers them: `PROMOTION_RULES` and `CA_CONFIG` revisions are recorded. |
| HV-15 | HC migration is `20270116000000_hc_policy_revisions`, after HC-1.2's. All 93 migrations now apply in order to an empty database with `psql`. |
| HV-16 | The list route and the batch save are both called by Settings, Exam and grading. No permission key was added. |

**Added:** `AcademicPolicyRevision` model, `PolicyKind` enum and migration; `services/history/` `policyRevisions.ts`, `policyDescriptions.ts`, `canonical.ts`; `GET /grading/policy-revisions?kind=`; `PATCH /settings/grading-scales` (all changed rows at once); optional `reason` on that, on the reset and on `PATCH /settings/exam`; `components/history/PolicyHistory.tsx` drawer; audit actions `grading_scale.updated`, `grading_scale.reset`, `promotion_rules.updated`, `ca_config.updated`; a retention row.

**Removed:** `PATCH /settings/grading-scales/:id` and `gradeService.updateGradeScale`. The settings screen was the only caller.

**Behaviour:** a change writes the revision and the audit row in the same transaction as the change. Saving what is already in use writes neither. The screen saves changed rows from every exam type, not only the tab showing, and sends only the promotion and continuous-assessment fields that changed.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R22 | When the version in use is not the latest on file (first change ever, or a change made elsewhere), it is filed first with no author | Without it the scale replaced by the first change is lost | The first change shows two entries |
| R23 | One batch save replaces the per-row save | One click made one request per row, so one save would have made many revisions | An old open tab gets 404 on save until reloaded |
| R24 | Each changed row carries what was loaded; a mismatch answers 409 | One person's save must not silently undo another's | The second person reloads and types again |
| R25 | All policy writes take one advisory lock | Each revision must be compared with the one really before it | A second save waits for the first |
| R26 | `createdAt` is set by the service, at least 1 ms after the latest of its kind | Two rows written in one transaction would otherwise carry the same time | None known |
| R27 | The unused server action `updateExamSettings` saves through the history too | No writer of these values should bypass it | None: nothing imports it |
| R28 | The reason is optional | The roadmap asks for a field, not a rule | Some entries say nothing about why |

**Deferred**

- HC-2.1 must read the head revision, not `gradeService`'s cache, when it seals results: the cache is per server instance and lasts one hour.
- The screen shows Save to `exam_officer`, and Reset to `high_rank`, though the server refuses both. `main` does the same.
- A grade row accepts a lowest mark above its highest, and overlapping bands. `main` does the same.

**Verification (on `main` `54d48b0` with HC-0, HC-1.1 and HC-1.2)**

- Unit: 4,236 pass, 23 fail. The same 23 fail without this task's changes.
- `typecheck` clean; `lint` 2 errors and 3 warnings, the same as without the changes.
- `next build` (without migrations) passes. `hills:ratchets` exits 1 with the same findings as before.
- The migration ran twice on local Postgres 16. Saves, reset, concurrent saves, rollback and the list ran there through Prisma's JavaScript query compiler.
- Not run: the integration suite, the screen inside the running app, and the Neon adapter.
- Review: self-review. The independent review stopped at a usage limit before reporting.

## 2026-12-26: HC-1.4 identity edit history

| Check | Result |
|---|---|
| HV-01 | `main` still at `54d48b0`. No Student 360 implementation on any branch. |
| HV-12 | Reading uses the existing `student.edit` key (admin, high_rank, lower_rank). No key was added. |
| HV-15 | HC migration is `20270117000000_hc_identity_revisions`, after HC-1.3's. All 94 migrations apply in order to an empty database with `psql`. |
| HV-16 | The list route is called by the student profile page. |

**Added:** `StudentIdentityRevision` model and migration; `services/history/identityHistory.ts`; `GET /students/:studentId/identity-revisions`; `components/history/IdentityEditHistory.tsx` on the student profile; a timeline source (chapter `records`) and a retention row; `HC-SEAM:identity` and `HC-SEAM:ui-identity`.

**Behaviour:** the change and its revision commit together, and only fields that differ are kept. Saving the form unchanged writes nothing. A class or status change alone writes nothing. The `student.edit` audit entry now commits with the change too: if it cannot be written, the edit is undone.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R29 | Revisions are also written for the guardians card (which copies the primary guardian onto the student) and the first-login registration form, not only `studentService.update` | Both overwrite identity fields, and the acceptance asks that every editable identity field appears | Remove three marked lines |
| R30 | The panel is on `students/[id]/page.tsx`, not `StudentIdentity.tsx` as Part 7 says | `StudentIdentity.tsx` is the signed-in student's own status line, not the staff record | Move one mount line |
| R31 | `before` and `after` are nullable | Part 2 has redaction null them | None |
| R32 | The photo is not recorded | The column is a file key, which says nothing in a list | A replaced photo leaves no entry |
| R33 | The student row is locked (`FOR NO KEY UPDATE`) before it is read | Two edits at once would otherwise record the same "before" | A second save waits for the first |
| R34 | The audit entry keeps the fields it had; it was not widened to match the revision | The revision holds the values, behind `student.edit` | The audit viewer still lists fewer fields |
| R35 | An edit approved from a pending request is recorded under the approver | The approval path passes only the approver, as the audit does | The requester is read from Approvals |

**Also fixed (from the HC-1.3 review):** when the exam settings could not be loaded, Settings, Exam and grading showed defaults and a save could write them over the real ones. It now shows the error and a reload button, with no form, Save or Reset until the real values load. `main` has the same fault.

**Deferred**

- The retention row reports nothing eligible: counting it needs the leaving date Student 360 records (INT-6).
- IC-15..18 have no identity check.
- Already on `main`, not changed: Edit student opens with the email box empty, and the form will not save until it is typed again (`mapStudentToFormValues` omits it).

**Verification (on HC-1.3)**

- Unit: 23 fail, the same 23 as before this task.
- `typecheck` clean; `lint` 2 errors and 3 warnings, unchanged. `next build` (without migrations) passes.
- `hills:test` and `hills:contrast` pass. `hills:ratchets` and `hills:inventory:check` fail with the same findings as before; the inventory also lists the new component.
- The three writers ran against local Postgres 16 through Prisma's JavaScript query compiler: two edits at once, a failed revision write rolling the edit back, and two guardians made primary at once (one is refused, no deadlock).
- Independent review found two faults, both fixed test-first. (1) A new deadlock: saving an NRB number while a primary guardian was added. Reproduced in 35 of 40 tries on Postgres; 0 of 40 after the guardian writers lock the student before any guardian row. (2) Reset stayed usable after a failed settings load.
- Not run: the integration suite, the screen inside the running app, and the Neon adapter.

## 2026-12-27: HC-1.5 special needs are ended, not deleted

| Check | Result |
|---|---|
| HV-01 | `main` still at `54d48b0`. `feat/student-360-sis-2` (`c3228b2`) is not merged. It adds no reader of `student_support_needs`. |
| HV-04 | Readers: `getWelfare`, `updateSupportNeed` and the two welfare summary queries, all now filtered. Writers: `addSupportNeed` and enrolment from an application (both create current rows), `updateSupportNeed`, and `deleteSupportNeed` (removed). Deleting a student still cascades. |
| HV-10 | The routes sit on the students router. The screen is `WelfareCard` on the student profile. |
| HV-12 | `student.editWelfare` ends a need, `student.viewWelfare` reads past ones. No key was added. |
| HV-15 | HC migration is `20270118000000_hc_support_need_end`, after HC-1.4's. All 95 migrations apply in order to an empty database with `psql`. |
| HV-16 | Both new routes have a screen that calls them. |

**Added:** `endedAt`, `endedReason` and `endedByUid` on `StudentSupportNeed`; `services/history/supportNeeds.ts`; `GET /students/:id/support-needs?includeEnded=true` and `POST /students/:id/support-needs/:needId/end`; "End this need" and "Past needs" on the welfare card; a timeline source (chapter `care`) and a retention row; `HC-SEAM:support-need`. The DELETE route is gone.

**Behaviour:** the end and its audit entry commit together. The reason is not written to the audit. Ending an ended need is refused, and so is editing one. An ended type can be added again. An ended need cannot be reopened or removed.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R36 | New seam id `support-need`, with its row in Part 7 §5.2 | `studentService.ts` is shared with Student 360, so the import line needs a marker | Remove one row |
| R37 | A reason is required (up to 300 characters) | A past need with no reason says little | Make one field optional |
| R38 | Screens and the timeline say "Special need", not "Support need" | The rest of the app already does | Rename the strings |
| R39 | The two routes are in `routes/students.ts`, not `routes/history.ts` | They sit beside the other support-need routes and share their router | Move two handlers |
| R40 | The edit's write filters on current needs, not only its read | An end can land between the two | None |
| R41 | The retention row counts ended needs only | Current ones are not history | Change one filter |

**Deferred**

- The retention row reports nothing eligible: counting it needs the leaving date Student 360 records (INT-6).
- A need entered by mistake can only be ended, so it stays under "Past needs" and on the timeline.

**Verification (on HC-1.4)**

- History tests: 308 pass. Unit: 23 fail, the same 23 as before this task.
- `typecheck` clean; `lint` 2 errors and 3 warnings, unchanged. `next build` (without migrations) passes.
- `hills:test` and `hills:contrast` pass. `hills:ratchets` and `hills:inventory:check` fail with the same findings as before; the inventory also lists the new and changed components.
- The services ran against local Postgres 16 through Prisma's JavaScript query compiler: twelve ends at once (one succeeds, one audit entry), a failed audit write rolling the end back, and twenty edit-against-end races with no deadlock.
- The independent review stopped at a usage limit before reporting. A self-review found one fault, fixed test-first: after a refused end, the card still listed the need as current.
- Not run: the integration suite, the screen inside the running app, and the Neon adapter.

## 2026-12-27: HC-1.6 rejected and cancelled requests

| Check | Result |
|---|---|
| HV-01 | `main` still at `54d48b0`. `hc/1.5-support-needs` (`db9e6f2`) matches the tree this was built on. `feat/student-360` (`e80f93d`), which contains SIS-2 to SIS-4, does not edit `pendingActionService` and adds no reader of `student_support_needs`. Part 7 §5.2 gives these two paths to HC, so there is no seam marker. |
| HV-12 | Who may reject or cancel is unchanged. |
| HV-15 | No migration. |
| HV-16 | No new route or screen (Part 6 §1 exception). |

**Behaviour:** rejecting or cancelling a request saves the decision and its audit entry together. If the entry cannot be written, the request stays pending. If someone else has decided it in the meantime, the answer is 409 and nothing changes. Cancel no longer queues its entry through `logAsync`.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R42 | Decision and entry share one transaction; the spec asked only for a synchronous `log` | A failed write would otherwise leave a decision with no entry | A failed audit write now fails the rejection |
| R43 | Both paths update only a request that is still pending | A late rejection could mark an already applied change as rejected | None |
| R44 | Cancel keeps the action name `student.pending_action_rejected` | The task keeps entries showing as before | The audit log reads a cancellation as a rejection; `cancelledBy` tells them apart |

**Deferred**

- `approve` writes its entry after the change is applied, not in one transaction with it: the change runs through other services.
- The High Rank dashboard panel does not reload its list after a refused decision.
- `logAsync` remains for signature printing and request logging, which record no change to a record.

**Verification (on HC-1.5)**

- The six new tests failed before the change and pass after it.
- History tests: 314 pass. Unit: 23 fail, the same 23 as before this task.
- `typecheck` clean; `lint` 2 errors and 3 warnings, unchanged.
- Against local Postgres 16: forty reject-against-cancel races (one wins, one is refused, one entry), no rejection over a competing approval, and a failed audit insert rolling both paths back.
- Not run: the integration suite, the screen inside the running app, and the Neon adapter.
- Review was a self-review.

## 2026-12-28: HC-2.1 sealed result versions

| Check | Result |
|---|---|
| HV-01 | `main` at `54d48b0`. Built on `feat/student-360` (`29d3b3e`), which contains HC-1.3 to HC-1.6 and SIS up to SIS-5. SIS does not edit `releaseTermEndResults`, `unlockMarks`, `computeTermResults` or `saveComment`. |
| HV-12 | No permission key added. Reopening still needs `exam.unlockMarks`. |
| HV-15 | One migration, `20270120000000_hc_result_revisions`. SIS-5 already uses `20270119000000`. Finance `p9-repair-apply` adds nothing this late. |
| HV-16 | Reopen dialog and "not finalised" list added to `ResultsReleaseWorkflow` (HC-owned). |

**Added**

- `term_result_revisions` and `term_results.currentRevisionId`.
- `services/history/resultSealing.ts`; `ReopenResultsDialog.tsx`; check IC-15; a retention row; a timeline source.
- Seam `comment-seal` in `reportCardService.saveComment`.

**Behaviour**

- Releasing end-of-term results saves a version of each student's result. Pressing Release again changes nothing.
- Reopening published marks needs a reason. The next release saves a new version carrying it.
- A sealed class and term cannot be recalculated until an exam is reopened.
- A comment edited after release saves a new version that differs only in that comment.
- Results released before this change are saved, as they stand then, the next time Release is pressed.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R45 | A null `currentRevisionId` means "not finalised", including while marks are reopened | Pressing Release again can then repair any stopped step | Readers must fall back to the latest version |
| R46 | A reason is required only once results are published or sealed | Draft marks are reopened routinely | None |
| R47 | Recalculation is refused once sealed, not merely once released | A release that failed part-way must stay repairable | None |
| R48 | A new content hash is compared with the latest version only; no unique index on the hash | Marks can be corrected and later corrected back | Two versions may hold the same content |
| R49 | A comment edit copies the sealed content and changes only the comment | It must not pick up today's scale or teacher | None |
| R50 | Recalculation skips a student whose result belongs to another class and who has no mark in these exams | It would otherwise overwrite their figures with zeros | None |
| R51 | The release check calls SIS `isTermPublished` | One rule for "released" | A change to that rule also changes sealing |

**Deferred**

- A recalculation covers only students still in the class. SIS `classForPeriod` could lift this.

**Verification (on `feat/student-360`)**

- New tests failed before the change and pass after it.
- History and reopen tests: 354 pass. Unit: 4452 pass, 21 fail, the same 21 as the untouched branch.
- `typecheck` clean; `lint` 2 errors and 4 warnings, unchanged. `hills:ratchets` and one `hills:test` case fail the same way on the untouched branch.
- Against local Postgres 16: all 100 migrations apply; release of 120 students (0.8 s), repeat release, refused recalculation, reopen and re-release, comment edit, two concurrent seals.
- Not run: the integration suite, the screen inside the running app, and the Neon adapter.
- Review was a self-review.

## 2026-12-29: HC-2.4 report cards and transcripts read the sealed version

| Check | Result |
|---|---|
| HV-01 | `main` at `8727a5d` (finance P9-02 to P9-04). Built on `feat/student-360` (`29d3b3e`) and HC-2.1. |
| HV-12 | No permission key added. |
| HV-15 | No migration. |
| HV-16 | No new route. The "Provisional" label is on the existing printable report card. |

**Added**

- `services/history/publishedResults.ts`, `reportCardFromRevision.ts`, `transcriptFromRevisions.ts`.
- Seams `reportcard` and `transcript`.

**Behaviour**

- For a published term, report cards and transcripts show the sealed version: marks, grades, scale, position, class, comments, teachers and attendance. Later changes to scales, staff or classes do not alter them.
- Name, registration number, sex, date of birth and school details are still read live.
- An unpublished report card preview is labelled "Provisional".
- A published term with no saved version is refused with 409 "Results are being finalised", including on the single report-card routes.
- Transcripts now list MANEB results and end-of-year outcomes.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R52 | Use the current version, else the latest one | A reopened exam that does not change the figures leaves the pointer empty | None |
| R53 | No version at all means 409, not a rebuild from today's data | A rebuild could print figures that were never released | Release must be pressed once for each term released before HC-2.1 |
| R54 | A Term 3 outcome comes only from a recorded year outcome | It was previously worked out from today's figures | Cards printed before promotion show no outcome |
| R55 | A MANEB term with no placement takes its form from the MANEB record | There is no term result to say which class | Class name shows as a dash |
| R56 | The SIS test `studentPublication.itest.ts` now seals the terms it releases | A real release always seals | None |

**Deferred**

- The issue date on a card is still today's date (HC-2.3 stores issued documents).
- A provisional card still carries the school's validation stamp. Owner decision.
- Batch generation still returns an already stored report card (HC-2.3).

**Verification (on `feat/student-360`)**

- Unit: 4466 pass, 21 fail, the same count as the untouched branch.
- `typecheck` clean; `lint` 2 errors and 4 warnings, unchanged. `hills:contrast` passes. `hills:ratchets` findings match the untouched branch; one `hills:test` case fails as it did there.
- Student integration tests on local Postgres 16: 88 pass, 1 fails (`harness.itest` chart-of-accounts count, not touched by HC; not checked on the untouched branch).
- Not run: the screens inside the running app, the Neon adapter, `next build`.
- Review was a self-review.

## 2026-12-29: HC-2.3 register of issued report cards and transcripts

| Check | Result |
|---|---|
| HV-12 | No permission key added. |
| HV-15 | Migration `20270121000000_hc_student_documents`: one new table and two new types. It only adds. |
| HV-16 | New route `GET /students/:studentId/documents` (`exam.generateReportCard`). Endpoint inventory regenerated. |

**Added**

- `services/history/documentService.ts` (the one way a report card or transcript is saved) and `documentList.ts`.
- "Issued" list under each student on the report card screen, with "Re-issue" when a copy is out of date.
- Timeline source `documents`, integrity check IC-16, a retention rule.
- Seam `doc-serve`.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R57 | Two copies are the same when what they say about the learner is the same. Issue date, letterhead, signature pictures and the transcript's live head teacher and grade key are not compared | These change without the record changing | A new letterhead appears only when the record changes, or the template number is raised |
| R58 | A provisional preview is saved but not registered and does not move the stored key | It must not replace the issued copy | One unused file for each preview |
| R59 | Batch generation no longer returns a stored key without looking | It could hand out a stale or provisional PDF | Each card is built again, but saved only if it differs |
| R60 | If the record returns to what an earlier copy says, that copy becomes current again | The file already says it | None |
| R61 | A file is saved before its row is written | A failure then leaves an unused file, never a row without a file | Unused files are not cleaned up (no automatic deletion) |

**Deferred**

- Documents issued before this change are not in the register. The next request for each one registers a copy.

**Verification (on `feat/student-360`)**

- Unit: 4494 pass, 21 fail, the same count as the untouched branch.
- `typecheck` clean; `lint` 2 errors and 4 warnings, unchanged. `hills:contrast` passes. `hills:ratchets` findings match the untouched branch.
- Local Postgres 16: all migrations replay. Student integration tests 88 pass, 1 fails (`harness.itest` chart-of-accounts count). A throwaway test of the register with concurrent requests passed.
- Not run: the screens inside the running app, the Neon adapter, `next build`.
- Review was a self-review.

## 2026-12-29: HC-2.2 result versions and compare

| Check | Result |
|---|---|
| HV-10 | Paths are `GET /students/:studentId/result-versions` and `/compare`, with `academicYear` and `term` as query values, because a school year contains a slash. |
| HV-12 | The staff results routes use `exam.viewAllResults` (admin, high_rank, exam_officer). No key added. |
| HV-15 | No migration. |

**Added**

- `services/history/resultVersions.ts` and `ResultVersionHistory`.
- Seam `ui-versions`, on `StudentResultsView` and on the student profile page.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R62 | Read access is `exam.viewAllResults` | It is who can already read any student's results. `report.viewAnyStudentPerformance` leaves out exam officers, who reopen marks | Part 4 also lists `academic`; that role does not hold the key, so it cannot see versions |
| R63 | The history is also mounted on the student profile page | `StudentResultsView` is shown only to learners, so the mount the plan names would reach no member of staff | One section to remove |
| R64 | Compare also lists attendance, signing teachers and next term date | A change in one of them alone makes a new version | None |

**Verification (on `feat/student-360`)**

- Unit: 4517 pass, 21 fail, the same count as the untouched branch.
- `typecheck` clean; `lint` 2 errors and 4 warnings, unchanged. `hills:contrast` passes. `hills:ratchets` findings match the untouched branch; one `hills:test` case fails as it did there.
- Not run: the screens inside the running app, a real-database test of the two new reads, `next build`.
- Review was a self-review.


## 2026-12-31: HC-3 staff, user and asset history (HC-3.1 to HC-3.4)

Built on `hc/3-change-history` from `feat/student-360` at `8935f85` (`main` was `485b606`). Before the merge back, `feat/student-360` moved to `9b92e7c` (SIS-6 and finance P9) and was merged into this branch.

| Check | Result |
|---|---|
| HV-01 | Re-read `auditService`, `userManagementService`, `hrService`, `assetService` and the three screens. |
| HV-06 | `auditService.log` takes a transaction client. `queryByEntity` is unchanged. |
| HV-07 | HR fields are `jobTitle`, `department`, `contractExpiry` and `status`. An edit cannot change `role` or `status`. Writers of the listed asset fields: `assetService` and the approval of a fixed-asset disposal. |
| HV-10 | The staff read path is `GET /hr/:id/history` (the HR API is mounted at `/hr`). The others are `GET /users/:uid/history` and `GET /assets/:id/history`. |
| HV-12 | Users: admin. Staff: admin, HR, high_rank (who can open the record). Assets: `assets.viewRegister`. No key added. |
| HV-15 | No migration. |
| HV-16 | Three routes added. Endpoint inventory regenerated. |

**Added**

- `queryByEntityPage`, `services/history/entityHistoryService.ts`, `EntityHistoryList`.
- History on each account in User management, a History tab on a staff record, a History tab on an asset.
- Account changes, HR field changes and asset changes are recorded with the old and new value.
- The change-password screen says when the new password was saved and only the last step failed.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R65 | Work on `hc/3-change-history`, merged into `feat/student-360` with `--no-ff` | As HC-1 and HC-2. `main` is not touched | None |
| R66 | `list(subject, before)` has no `viewer` argument | The route gate is the only gate; nothing shown differs by viewer | A field that depends on the viewer needs a signature change |
| R67 | `queryByEntityPage` also takes `actions`; the cursor is time and id | Filtering in the query avoids short pages | None |
| R68 | An entry with no listed field changed is left out, except events that mean something alone | Empty lines are noise | An edit to another field is seen only in the audit log |
| R69 | A retry after a failed history write records the event but not the old value. Nothing is reverted | Reverting a disable would reopen an account | One line without a "from" |
| R70 | If `createUser` cannot record, nothing is deleted | No automatic deletion | An admin sends a password reset by hand |
| R71 | `user.created` is also written when a staff member is added | That is the path "Add user → Staff" takes | None |
| R72 | A student's login switching on exit or return is read from `student.auth_synced` | No edit to a Student 360 file | Renaming that action removes the lines |
| R73 | User management History is a button on each row opening a dialog, not a tab | There is no page for one user | A small UI change |
| R74 | `employmentType` is not listed | The plan's field list does not have it | A move to full time shows only as the contract end date cleared |
| R75 | Automatic Active and On leave switches are not recorded | Leave records have their own trail | No "On leave" lines |
| R76 | Role changes show in account history only | A staff profile's role never changes after creation | HR looks in the wrong place |
| R77 | Allocate and return write a second audit entry on the asset | The custody entries had no old value and are read by assignment | Two audit log lines for each |
| R78 | Approved fixed-asset disposals are read from the finance table (status only) | No finance file changed | Depends on finance keeping `APPROVED` and `LOST` |
| R79 | An asset change and its audit entry are saved together or not at all | The same rule as staff | A fault in the audit table blocks asset edits |
| R80 | The change-password page was edited, outside the HC folders | HC-3.2 added a new way for its last step to fail | A merge conflict if another lane edits it |

**Deferred**

- Creating a student or parent account writes no "Account created" line.
- Assets created by procurement have no "Added to the register" line.
- Allocations and returns made before this change are not in asset history. Custody history still shows them.
- Two people editing one staff member or asset at the same moment can record a stale old value.
- A hand-typed cursor with an impossible date answers 500, not 400.
- `PATCH /hr/:id` returns the raw error text on a 500. This is older behaviour.

**Verification (merged with `feat/student-360` `9b92e7c`)**

- Unit: 4670 pass, 21 fail. The same 21 fail on the untouched branch.
- `typecheck` clean; `lint` 2 errors and 4 warnings, unchanged. `next build` passes. `hills:contrast` passes. `hills:test` output matches the untouched branch.
- `hills:ratchets` and `hills:inventory:check` fail as they do on the untouched branch. The inventory now also lists the new buttons, tabs and `EntityHistoryList`.
- Trial merge with `main` `f508f01`: typecheck clean, the same 21 unit failures.
- Local Postgres 16, before `feat/student-360` was merged in (no table HC-3 reads changed in that merge): all migrations applied; paging under concurrent inserts, rollback of HR and asset changes, and the two outside sources passed (5 tests, not committed).
- Not run: the screens inside the running app, the Neon adapter.
- Review was a self-review.

## 2026-12-31: integration tasks INT-3 to INT-8 (on `feat/student-360`)

| Task | State |
|---|---|
| INT-3 | Done. Data checks runs IC-15 to IC-18. |
| INT-4 | Done except the as-at statement picker, which is part of HC-4. `ResultVersionHistory` moved from the profile's Overview to the Academics tab (seam `ui-versions`), with the issued documents. |
| INT-5 | Done. `placementReader` asks the placement history first. `ports.ts` may import `enrollmentService`; the lane test allows that one import. |
| INT-6 | Done. The retention review passes the due ids to the HC contribution. |
| INT-7 | Verified: `PENDING_READERS` is empty. |
| INT-8 | Done: `studentStory.itest.ts`. |

**Changed in HC files:** the "results published" timeline line now carries year, average and pass, because it replaces
Student 360's line for viewers who see versions. Admin, head and finance hold the key; the academics chapter is still
what shows it.

HC-3 was merged into the branch the same day, after this work was committed; the two were then merged and checked
together. HC-4 is not built. Verification is in the Student 360 log. Self-review only.

## 2027-01-01: INT-1 to INT-8 checked against their acceptance rules (on `feat/student-360`)

Each task was checked against its rule in Part 7 §7, not against the entry above. All the wiring was in place. Four
rules had no test, or a missing runbook row; those are now closed. No production code changed.

| Task | Found | Done now |
|---|---|---|
| INT-1 | The story test had no ended special need, so four of the five history sources were shown end to end. | The story records and ends a need; no role's story carries its written details. |
| INT-2 | Covered by unit tests and the seam test; nothing asserted it on a real database. | One revision and one audit entry for a phone edit; none for a class move or leaving. |
| INT-3 | The checks were shown to report, not to clear. | IC-15 to IC-18 each go to zero once the problem is put right. |
| INT-4 | Mounted, with show and hide tests. The as-at statement picker is HC-4. | Nothing. |
| INT-5 | Met, with a report card test. | Nothing. A published term still prints the class sealed with it (HC-2.4). |
| INT-6 | The report and script covered the history tables; the runbook did not list them. | A table in the retention runbook, and a test that it names every table the review counts. |
| INT-7 | Met. | Nothing. |
| INT-8 | Met apart from the care step above. | As INT-1. |

Skipped, waiting for HC-4: the as-at date picker in the Accounts statement block (INT-4).

Checks: typecheck and lint of the changed tests clean; unit 4,691 pass with the same 21 failures as before; on a local
Postgres stand-in, the same 26 finance and library failures as before. Nothing was run on Neon or in a browser.
Self-review only.


## 2027-01-01: HC-4.1, the as-at statement

**Built**

- `services/history/statementAsAt.ts`: a term statement as it stood at the end of a chosen day, rebuilt from the dated rows (fee lines, payments and reversals, credit used, cancellations) and drawn by the same row builder as today's statement.
- `GET /finances/statements/:studentId?asAt=YYYY-MM-DD`. Without `asAt` the route answers as before.
- The PDF names the day and, when it is known, the class of that term.
- A date picker in the Fees block of the student's Accounts tab. This was the last open part of INT-4.
- No migration, no new permission, nothing is written.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R81 | Figures come from the dated finance rows, not `FinancialTransaction` rows as spec 03 §11 words it | Records made before the register have no register row. Checked against the journal instead | A balance change with a register row but no dated finance row would be missed |
| R82 | What the dated rows do not explain (a discount at billing, old credit, an invoice with no fee lines) applies from the day the invoice was raised | Nothing says when it happened | A later correction with no date also shows on earlier days |
| R83 | The part of a payment that came off the invoice is the amount less the larger of `creditAmount` and the credit the payment created | Old payments record no `creditAmount` | Earlier days would overstate by the overpaid part |
| R84 | `buildStatementRows` is unchanged; the as-at logic is in a new HC file | One builder for both statements | None seen |
| R85 | The class is printed, not the enrolment status | The placement port does not answer status | The status is missing until the port gives it |
| R86 | Unused credit and refunds are left off an as-at statement | Only today's values are stored | A family sees them only on the current statement |
| R87 | Small edits to `studentStatementService.ts` and `finances.ts`, although Part 5 says no finance file in the diff | Spec 03 §11 needs the route parameter and the wording | A merge conflict with `main` |
| R88 | The picker is on the staff Accounts tab only, not the student portal's statement page | Part 7 places it there | A family asks the bursar |
| R89 | The picker shows with `balance.view` and the new receivables rules, not `student.viewFeeStatus` as Part 6 row A20 says | Same access as the statement route | A role with `viewFeeStatus` alone sees no picker |
| R90 | No `HC-SEAM` marker on `AccountsTab.tsx` or `finances.ts` | No seam is named for them | A rewrite could drop the mount; `SectionTabs.test.tsx` would fail |
| R91 | The class comes from `placementReader` (INT-5) | `feat/student-360` gained it during this work | None |
| R92 | A credit belongs to a payment by `paymentId`, else by `sourcePaymentId` | The old payment path fills only `sourcePaymentId`; found in self-review, where earlier days overstated by the overpaid part | None |

**Deferred**

- On both statements, a fee or credit note added after billing is dated at the billing day (older behaviour).
- A late-penalty line added later by the penalty repair understates the days between the penalty and the repair.
- The printed name is the student's current name.
- A cancelled invoice with no cancellation date is treated as always cancelled.

**Verification (with `feat/student-360` `6b6747f`)**

- Unit: 4735 pass, 21 fail. The same 21 fail on the untouched branch.
- `typecheck` clean; `lint` 2 errors and 4 warnings, unchanged. `hills:contrast` passes. `hills:test` and `hills:ratchets` fail as on the untouched branch. `hills:inventory:check` fails as before, with one more line for `StatementAsAt.tsx`.
- `next build` passes.
- Local Postgres 16 with a stand-in Prisma client (the engine download is blocked here): `studentStatementAsAt.itest.ts` passes 5 tests; the statement owes what ledger account 1100 owed on ten days. It also passed 4 tests on a trial merge with `main` `5e4cc22`, before R92.
- All integration tests on the same setup, before R92: 336 pass, 26 fail, 112 skipped. The untouched branch: 333, 25, 112. The one extra failure (`accountTransfers`, two transfers started at once) also fails on the untouched branch when run alone.
- Not run: the screens inside the running app, the Neon adapter, Prisma's own query engine.
- Review was a self-review.

**After the merge with `0e76c6e`**

- Unit: 4736 pass, the same 21 fail; `typecheck` clean; `lint` and `hills` unchanged; `next build` passes.
- `studentStatementAsAt`, `studentStory` and `historyDataChecks` integration tests: 19 pass.
- The picker the entry above skips for INT-4 is built here, so INT-1 to INT-8 have nothing left.

## 2027-01-01: merged with `main` and released to it (Student 360 SIS-0 to SIS-7, HC-0 to HC-4, INT-1 to INT-8)

- `main` `5e4cc22` (finance P9-06 and P9-07) merged into `feat/student-360`. Conflicts: `prisma/schema.prisma` (both
  blocks kept) and the generated endpoint inventory (regenerated).
- Checks on the merged code: typecheck clean; `next build` passes; unit 4,763 pass, 21 fail, all failing before; lint
  unchanged (2 errors, 4 warnings). Local Postgres stand-in: 344 pass, 27 fail, 117 skipped.
- Two of the 27 are new: `corrections.itest.ts` and `goLive.itest.ts` from `main` set up the 2026 fiscal year, which is
  refused from 1 January 2027 until 2027 exists. Both pass with the clock on 31 December 2026.
- Upgrade rehearsal: the 12 new migrations applied on top of `main`'s 94 give the same columns and indexes as a fresh
  install. Two can be refused by existing data (second primary guardian card; second first-admission application or a
  missing converted student); the checks to run are in the migration files.
- Not run: anything on Neon, Vercel or in a browser.
