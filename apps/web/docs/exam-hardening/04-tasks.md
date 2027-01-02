# Exams Hub hardening: tasks and directions

## Working rules for every session

1. Read `README.md`, the decisions, and the sections of `03` your tasks touch. Read the files you will change before editing them.
2. Branch `exam-hardening/<phase>` from latest `main`. Push the branch and stop. Never push or merge to `main`.
3. One phase per session, tasks in order. Record each task in `IMPLEMENTATION-LOG.md`: what changed, tests, anything that differed from this plan.
4. Edit existing files. Add a file only when the task names one or there is a clear reason.
5. Write the failing test first. Before finishing: type check (Vercel uses `noUncheckedIndexedAccess`), lint, unit tests, UI gates, build.
6. No placeholder screens, "coming soon" text, unused settings, or buttons without a working route.
7. If code differs from this plan, stop that task and ask.

Definition of done for every task: server enforces the rule (not only the screen), permission and ownership tested, audit row in the same transaction as the change, all screen states present, phone width works, inventory in `03` still true.

## Before you start

Step zero must be on `main` ([../step-zero/README.md](../step-zero/README.md)). Nothing else.

## Phase 0: urgent fixes, no schema change

All start after step zero; EX-01 first. Aim: before the Term 2 exams (term closes 25 March 2027).

**EX-00 Re-check.** Confirm findings and names against merged `main`. Flip nothing yet. Copy `repro/examAudit.repro.test.ts` into `apps/web/src/server/services/__tests__/`; as each defect is fixed, turn its assertion round so it guards the fix.

**EX-01 Full marks roster (F-01).**
Files: `server/routes/exams.ts`, `examService.ts` (new `getExamRoster`), `hooks/useExams.ts`, `MarksEntrySheet.tsx`.
Do: `GET /exams/:id/roster` returns every active student of the class with any saved mark, ordered by surname, with the same ownership check as marks entry. The sheet uses it and drops `useStudents`.
Test: 60 students load, save and finalise; a teacher of another subject gets 403.

**EX-02 Safe supplementary promotion (F-02).**
Files: `promotionService.ts`, `PromotionEngine.tsx`.
Do: preview leaves out students whose outcome for that year is already final (promoted, repeated, graduated) and lists them as decided. Commit claims the run with `updateMany where status = PREVIEW` inside the transaction, writes only undecided students, and adds to the totals.
Test: commit, import JCE, preview, commit: Form 2 moves once; no one else moves; two parallel commits give one 409.

**EX-03 Who may compute (F-05).**
Files: `packages/shared/types/permissions.ts`, `routes/exams.ts`, `docs/security/role-resource-matrix.md`.
Do: remove `exam.computeResults` from `academic`; `allowIncompleteCa` also needs `exam.authorizeRelease`. Check every screen that calls compute.
Test: role matrix.

**EX-05 Honest averages and settings (F-03, F-10, F-21).**
Files: `promotionService.ts`, `routes/settings.ts`, `AcademicPolicySettings.tsx`, `ExamGradingSettings.tsx`, shared settings types.
Do: write the Term 3 average into `annualAverage`; apply D-13 to Form 1; one English matcher; delete the unused pass-mark setting (`exam_pass_mark_threshold`; this task owns that deletion, settings hardening does not repeat it).
Test: R2 and R3 reversed.

**EX-06 Remove release-without-results (F-18).**
Delete `POST /exams/:id/release`, `releaseResults`, `useReleaseResults` and the button.

**EX-07 Read access (F-13, F-14, F-15).**
Files: `routes/exams.ts`, `examService.ts`, `StudentResultsView.tsx`, `StudentDashboard.tsx`.
Do: fee check only for students and parents; no counts for students in the exam list; class standing returns own position and class average; teachers limited to their classes for report card data and analytics, using `reportingScope` from analytics AH-2.1 (do not write a second scope check); delete `/exams/analytics/class` and `useClassAnalytics` (no caller); count fee-blocked students once; top-performer notice to staff without names (D-20).
Test: one test per role per route.

**EX-09 Correction integrity (F-08).**
Files: `examService.correctMarksInReview`, `routes/exams.ts`, the marks sheet.
Do: reason required; audit old and new value per student in the same transaction; an approved exam returns to `MARKS_FINAL`.
Test: R6 reversed.

(EX-04, retrying a failed release, is part of EX-23. Until then an exam officer can run compute for the failed class.)

## Phase 1: data foundations

Migrations `exam_subjects` and `exam_mark_outcomes`.

**EX-10 Subject catalogue.**
Do: `Subject` model, seed from shared constants, `subjectId` on exam, class subject, timetable and assignment; subject routes; every write takes an id, reads also return the name. Replace name matching with `isEnglish`. If HR-1 has merged, give staff qualified subjects a `subjectId` too (HR-2 and HR-6 match on it). Move the readers it breaks, including the results-by-teacher query (analytics AH-2.3) and, if merged, the data import subject resolver.
Test: no `english` string comparison remains; unknown subject rejected.

**EX-11 Subject registration (F-04).**
Files: new `subjectRegistrationService.ts`, `routes/classes.ts`, `classes/[id]`, student profile (put subjects in the slot on its Academics tab).
Do: mark offered subjects core or elective; core registers automatically on enrollment (through `onPlacementChanged`); electives by student or in bulk; end a registration with `toTerm` rather than deleting once marks exist. Warn under 6 subjects or without English.
Test: class change keeps registrations; a dropped elective keeps earlier terms.

**EX-12 Candidate roster.**
Do: add `membersOfClass(classId, date)` to `enrollmentService` (analytics AH-3.2 needs the same function; reuse it if it is already there). Roster = members on the exam date who are registered for the subject that term. Creating rows is repeatable; refresh adds and removes only untouched PENDING rows; finalise sets `rosterFrozenAt`.
This roster is also what analytics counts completion from (AH-3.1); there is no separate candidate table.
Replacing `absent` with `outcome` breaks readers in other lanes (analytics services, risk, reports, parent portal): change them in the same pull request, keeping the figure definitions analytics set.
Test: transfer after the exam keeps the student on it; late joiner is absent from earlier papers; non-taker never appears.

**EX-13 Marks entry page.**
Route `app/(auth)/exams/[examId]/marks`.
Do: mark and outcome per row (choosing ABSENT clears the mark); autosave changed rows with their version; a save touches only the rows and fields sent (a missing comment leaves the old comment), because data import's marks upload uses this same service; a 409 shows both values and lets the teacher choose; arrow and Enter keys; paste two columns (registration number, mark) with a preview of errors; done and left counts; warn before leaving with unsaved rows. Keep unsaved marks in memory only, never browser storage. No marks before the exam date.
Test: slow network retry does not duplicate; two editors; 80 rows on a phone.

**EX-14 Workflow and audit (F-19).**
New `examWorkflow.ts`: `transition(tx, examId, from, to, expectedVersion, actor)`. All status changes go through it, except unlock and release which move in Phase 2. Revisions written for every post-submit change. Approver must not be the person who entered the marks. Add `POST /exams/:id/return` with a reason.
Test: parallel approve and correct: exactly one wins; audit failure rolls the change back.

**EX-20 Grading rules** (moved here from Phase 2: it needs only HC-1.3, which is on `main`). Save a whole track in one call (`PUT /settings/grading-scales`), in one transaction. Reject gaps, overlaps, ranges outside 0-100, a track with no passing grade, and duplicate points order. Save creates a policy revision (HC). Unknown grade is an error, never skipped. This replaces settings hardening ACC-1.6; the permission follows its D15 (registry roles), and its Assessment screen (ACC-2.4) calls this route.

## Phase 2: results engine

HC-2 is on `main`. Migration `exam_result_sets`. EX-00 check again for `sealClassResults`, `AcademicPolicyRevision`, `StudentDocument`.

**EX-08 No stale scales (F-12).** Load scales once per request and pass them down; remove the one-hour cache.

**EX-21 Computation.**
Do: per student, gather every paper of the term (across classes if they moved).
- Subject end score = sum of paper percent x paper weight (weights total 100).
- With continuous assessment: slot percent x slot weight, plus end score x (100 - total slot weight).
- EXEMPT paper: re-scale the rest; all exempt: leave the subject out. ABSENT: 0. EXCUSED or PENDING: subject incomplete.
- Integer hundredths, keeping today's rounding rule.
- Forms 1-2: average of registered subjects. Forms 3-4: best six points; fewer than six means no aggregate.
- Shared positions (D-15); incomplete students are not ranked.
- A result marked `source = IMPORTED` (past results loaded by data import) is never recomputed.
Pure function plus one loader; write a whole class in one transaction.
Test: table-driven fixtures including every outcome, ties, transfer, electives.

**EX-22 Completeness.** For each class: expected papers = offered subjects with registrations x (end of term + required CA slots). Report missing paper, missing marks, unapproved, weights not 100, student with unresolved outcome, student with under 6 subjects. A missing paper blocks publication.

**EX-23 Prepare and publish (F-07).**
Do: `prepare` computes and stores issues; repeatable. `publish` in one transaction per class: recheck `inputHash`, require no blocking issue, move exams to released, `sealClassResults`, set PUBLISHED. Change `termPublication` to read the result set. Remove `release-term` and `compute`. Publishing twice is harmless.
- **Imported past results** (taken from data import IMP-3.5): add `source ENTERED|IMPORTED` to `TermResult` and `AnnualResult` in `exam_result_sets`; `termPublication` treats an approved imported row as published, so staff, the student and a verified parent see it, and an unapproved one is hidden from all of them.
- **Seal imported rows.** HC-2 refuses a published term with no saved version ("Results are being finalised"). Approving an import therefore writes a `TermResultRevision` for each imported row, built from the imported figures and marked as imported, through a function this task provides to data import. Test: an imported term produces a report card and appears on the transcript.
- **Comment rule** (taken from settings ACC-3.3): when the setting requiring report card comments is on, publish is refused while one is missing.
- **Results notice:** if communications 4.2 is merged, `release-term` sends it from the outbox; keep that call in `publish`.
Screen: list of classes with state words, issues linking to the exact paper or student, preview table, confirm step.
Test: failure mid-publish leaves nothing changed; stale hash gives 409; R5 reversed.

**EX-24 Amendments (F-09).**
Do: approval type `exam.amend` with exam, students, reason. A different high-rank user approves. Approval reopens that class's set and exam; after correction and re-approval, publish creates the next revision with reason CORRECTION. `unlock` needs a reason and is refused on published results.
Test: requester cannot approve; old revision and old report card remain readable.

**EX-25 Documents.** Report cards and transcripts come from sealed revisions (HC-2.3, HC-2.4, built), and are saved only through HC's `documentService`. A card that is not released carries no school stamp (built, owner 30 December): keep that. Confirm: no PDF for unpublished terms; a new revision or comment change issues a new document and supersedes the old; "not taken" subjects do not print; batch reports per-student failures.

**EX-26 Comments (F-20).** Store `role` (CLASS_TEACHER, HEAD_TEACHER) on `TeacherComment`, unique per result and role. Lock after publish; changes go through an amendment.

## Phase 3: MANEB

Migration `maneb_verification`. The file format is the template data import defines (Q-6); a real export, if one arrives, is added as column aliases.

**EX-30 Verification (F-17).** New `manebResultService.ts`, verification states, manual entry (saved UNVERIFIED, verified by a second user). **No upload here:** file upload, preview and matching are data import's MANEB importer (IMP-3.4), which writes through this service; its approval by a second person is the verification, so imported rows are saved VERIFIED with that approver. One upload engine, one second-person check. Build the service and states first so IMP-3.4 has something to call. **Delete the existing results bulk form** (owner, 30 December): the "Bulk entry" section of `ManebPanel.tsx`, `useBulkCreateManebRecords`, `POST /exams/maneb/bulk` and `bulkCreateManebRecords`. There is no fallback, so IMP-1.x and IMP-3.4 must be live by 1 July 2027. Registering candidates from class lists ("Register N shown") stays.
**EX-31 Correct and re-mark (F-06).** `PATCH /exams/maneb/:id` and re-mark batches: write a revision, return to UNVERIFIED, list promotions affected.
**EX-32 Registration checks.** Prefill subjects from registrations; warn when results and registered subjects differ; need 6 subjects including English for JCE.
**EX-33 Consumers.** Promotion, report cards, placement and public statistics read VERIFIED only; public MANEB groups smaller than `PUBLIC_MIN_GROUP` (10, the constant shared with analytics AH-6.2) are hidden.

## Phase 4: progression

Migration `promotion_cohorts`. Must be live before the August 2027 JCE results.

**EX-40 Runs per form.**
Do: readiness is from data, not the current term setting (F-11): Forms 1 and 3 need published Term 3 sets; Form 2 needs verified JCE per student; Form 4 graduation needs verified MSCE. Next year's classes must exist; remove the current-year fallback. Keep the SIS drift check and `promotionWrites`. A student without a result stays listed and can be decided in a later supplementary commit (EX-02 rule).
Test: the 2026/27 timeline: close Term 3 in July, open the new year in September, JCE in August.

**EX-41 Amending a decision.** After a re-mark changes a result: request, different approver, reverse through `lifecycleService`, record both decisions.

**EX-42 Exceptional decisions.** Head may override an outcome with a written reason, visible on the run.

## Phase 5: screens and reading

**EX-50 Page structure** (5 tabs, results sub-views, student view). Update page access and navigation tests.
**EX-51 Correct reading.** One `publishedResults` helper used by analytics, risk, reports, parent portal and dashboards; denominators use registrations; single queries for the exam list. Analytics AH-4.1 moves those analytics files: check with that lane and edit the files as they are by then.
**EX-52 Scheduling checks and timetable (F-22).** Date inside the term window from `termCalendarService` (analytics AH-1.1), end after start, no class, venue or teacher clash; printable view. Exam entries on the calendar come from the exam source communications 3.2 creates.
**EX-53 Assignment marks to CA** (only if Q-4 is yes). Copy as draft marks into a chosen CA paper; record the source; never live-linked.
**EX-54 Work lists** on exam officer and teacher dashboards, each row linking to the action. Add them as their own section; analytics AH-5.4 owns the rest of those dashboards.

## Phase 6: proof

**EX-60** Integration tests on real Postgres (same approach as `server/__integration__` on the SIS branch).
**EX-61** Concurrency: approve vs correct, two publishes, two promotion commits.
**EX-62** Size: 1,000 students, classes of 80, 12 subjects. Publish one class well inside the function time limit.
**EX-63** Every route against every role.
**EX-64** Walk one school year: register subjects, set exams, enter, approve, publish, amend, import JCE, promote, print. Then update `docs/security/endpoint-inventory.md` and the user guide.
