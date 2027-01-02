# Task directions

Size: S, M, L. One task, one pull request (IMP-5.1a to d merge into one feature branch first). "Accept" items are tests that must exist and pass.
Every task also: typecheck, lint, unit tests, log entry.

## Phase 0: fix what is live now
**IMP-0.0 (S) Test baseline.** Done by step zero (task A1).
Accept: clean install runs the suite.

**IMP-0.1** moved to the HR plan (HR-0 T2), which covers all three role paths and own-record changes. It is the more urgent half of HR-0.

**IMP-0.2 (M) Safe workbook reading.** `files/inspectXlsx.ts` and `readWorkbook.ts` (02, Upload safety); use from `statementFile.ts`.
Accept: a generated 250,000-row file under 4 MB is rejected with 422 before ExcelJS loads; 5,000 rows by 20 columns passes; macro, external link, too many entries, corrupt zip and renamed `.exe` rejected; existing statement tests pass.

**IMP-0.3 (S) Safe exports.** Library page (both exports) uses `lib/csv.ts`. The MANEB panel moved to the exam plan.
Accept: a value starting `=`, `+`, `-`, `@` is neutralised in both.

**IMP-0.4** moved to the exam plan (its route and its screen).

## Phase 1: engine (needs 0.2)
Start it early: exam hardening's MANEB upload (IMP-3.4) must work by 1 July 2027.
**IMP-1.1 (M)** Migration `imp_core`, shared schemas and types, permissions, page access.
Accept: permission matrix test; approver cannot equal creator at database level.
**IMP-1.2 (M)** R2 prefix, upload ticket, `batchService` create and discard, transitions.
Accept: other user's key rejected; bytes over 4 MB rejected; illegal transition 409.
**IMP-1.3 (M)** Readers, cell typing, mapping suggestion, staging with encryption; `template.ts` with `_meta`.
Accept: ŵ round trip in XLSX; Windows-1252 warning; leading zeros kept; ambiguous date uses the chosen order; altered `_meta` rejected.
**IMP-1.4 (L)** `checkService`, `commitService` (lease, chunks, per-group transaction, resume), `identityService`, adapter registry, with a test-only adapter.
Accept: two committers, one wins; kill after a chunk then resume with no duplicate; replay writes nothing; permission removed mid-way stops with 403.
**IMP-1.5 (M)** Approval, reverse, result file, retention in the daily cron, audit actions, rate limits.
Accept: stale revision 409; reverse keeps changed records with a reason; purge clears payloads.
**IMP-1.6 (L)** Screens and components of 04 (list, new, detail), sidebar.
Accept: component tests for each state; keyboard pass; 360 px width.

## Phase 2: getting a school in (needs 1.x)
**IMP-2.1 (S)** classes. **IMP-2.2 (S)** subject-teachers (after 2.3).
**IMP-2.3 (M)** Staff importer (after HR-1 and HR-2): rows go through `employmentService.createStaff`; "Give login" from the result screen uses `accountService.grantLogin`.
Accept: 200 staff import makes zero Firebase users and zero mail.
**IMP-2.4 (L)** Optional student fields: migration, types, then every reader of `dateOfBirth` (34 files) and `guardianPhone` (28 files), including Student 360's duplicate check, lifecycle and clearance services: reports, profile PDF, transcript, guardian sync, parent views.
Moving a student back to ACTIVE with blank fields returns 409 naming them, and the screen offers to fill them in.
Accept: typecheck clean with strict nulls; ACTIVE or awaiting-results student without DOB rejected by screen and database; blank allowed for graduated and archived.
**IMP-2.5 (L)** `createStudentRecord` with effects, numbering by counter, students importer. Matching uses `studentDuplicateService`; placement uses `enrollmentService`; effects off also means no notifications.
Accept: screen create behaves as before; 1,000 row import sends no mail; legacy number kept; clash issues a new one and records the old.
**IMP-2.6 (M)** guardians importer.
**IMP-2.7 (M)** Invitations: `AccountInvitation` queue (`id, subjectType, subjectId, email, status, attempts, lastError, sentAt`; small migration), for staff, activation calls HR's `accountService.grantLogin`; for others it creates the Firebase user and sets claims; it sends a set-password link (not a password), daily cap (setting, default 60, leaving room for resets) sent by the cron and by a "Send now" button. Send through communications' `sendWithAllowance` as SECURITY; never call the mail provider directly.
Accept: cap respected; bounce recorded; no resend to a sent row without a click.

## Phase 3: teaching work
**IMP-3.1 (M)** exam-marks and the two buttons on the marks page (after exam EX-13, which makes saving merge-safe).
Accept: file without comments keeps comments; blank row untouched; locked exam 409; teacher of another class 403.
**IMP-3.2 (M)** attendance grid. **IMP-3.3 (M)** timetable. **IMP-3.4 (M)** MANEB registrations and results (PDF reader only with a sample); results after exam EX-30. Replaces exam hardening's own upload.
**IMP-3.5** moved to exam hardening EX-23 (result `source` column and publication rule, with its acceptance test).

## Phase 4: money (finance's cutover P9-04 is built: import balances only after it is applied; finance reviews the posting)
**IMP-4.1 (S)** fee-structures.
**IMP-4.2 (L)** Brought-forward invoices: migration, posting rule, statements, ageing, allocation order, exclusion from bulk billing and penalties; parent portal fees view and `feeReminderJob` text say "Brought forward", never "Term 0"; grep every `studentId_academicYear_term` use and every invoice reader (about 23 files).
Accept (integration, real Postgres): trial balance balances; receivable control account equals sub-ledger; second run for the same student refused; payment clears it first; reversal restores balances.
**IMP-4.3 (M)** student-balances importer with control totals and approval.
**IMP-4.4 (M)** supplier-bills. **IMP-4.5 (M)** staff-loan-balances.
Accept for both: ledger agrees with sub-ledger; no current-year expense or cash movement.

## Phase 5: library, assets, stores
Book copies (08-book-copies.md), released together so no screen runs on the old counters:
**IMP-5.1a (M)** migration, shared types, `bookCopyService`.
**IMP-5.1b (L)** issue, return, status, archive, catalogue routes and services; fine tests.
**IMP-5.1c (L)** library screens and hooks.
**IMP-5.1d (M)** analytics, reports, dashboards, parent and student loan views.
**IMP-5.2 (M)** books and copies. **IMP-5.3 (M)** current loans. **IMP-5.4 (M)** assets (after assets AIH-2). **IMP-5.5 (M)** suppliers, items (items after AIH-1). **IMP-5.6 (M)** opening stock (after AIH-1; replaces the assets plan's own upload). IMP-5.1 starts after settings ACC-3.1.
Accept: counters equal a recount of copy statuses; stock and valuation reports agree.

## Phase 6: history
**IMP-6.1 (M)** former students. **IMP-6.2 (M)** enrolments (SIS-2 is built). **IMP-6.3 (L)** past results (after HC-2.1 and exam EX-23). **IMP-6.4 (S)** placements.

## Phase 7: certification
**IMP-7.1 (M)** 5,000-row runs per importer on a staging branch: time per chunk, database growth, failure injection.
**IMP-7.2 (M)** Full rehearsal with one school's anonymised files, then a reconciliation sheet signed by the bursar and head teacher.
**IMP-7.3 (S)** User guide (one page per importer) and migration runbook (order, restore point, checks, rollback).
