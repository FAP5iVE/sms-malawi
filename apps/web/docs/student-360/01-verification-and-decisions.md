# Part 1 — Verification, findings, debates and decisions

**Verified against:** `FAP5iVE/sms-malawi` @ `973ae20` (main), 21 Dec 2026. Line numbers below are at that commit.
**Input audited:** the "Student Information System deep-dive audit" (written before finance hardening finished).
**Rule applied:** nothing in the audit was taken as true until it was found in the code. Every claim below is marked CONFIRMED, PARTLY, CORRECTED or DROPPED.

---

## 1. What changed since the audit (finance hardening is done)

| Fact | Consequence for this plan |
|---|---|
| `bulkInvoiceService.bulkGenerateInvoices` and `feeService.listStudentBillingStanding` already filter `status: 'ACTIVE'`. | The audit's "finance ignores student status" is **half stale**. Bulk paths are safe. The single-invoice path is not (X-04). |
| `invoiceNumberService.nextNumber(tx, key, scope)` is a transaction-scoped counter over `sequence_counters`. | A counter now exists for registration numbers; no new infrastructure needed (D-06). |
| `studentStatementService`, `studentCreditService`, `refundService`, `scholarshipService`, `sponsorService`, `libraryFinePaymentService` exist. | Exit clearance can be **composed** from existing services. No new finance logic (D-08). |
| `auditService.log(entry, tx)` accepts a transaction client (P1-08). | Lifecycle audit entries can be written **inside** the same transaction as the change. |
| The repo already uses raw-SQL CHECKs/partial structures inside migrations (e.g. `library_fines_one_borrower_check`). | Partial unique indexes and CHECKs in a Prisma migration are an established pattern here (D-01). Prisma 6 cannot express them in `schema.prisma`; the Prisma docs say to add them by editing the generated migration (`--create-only`). |

---

## 2. Audit claims verified against the code

| # | Audit claim | Verdict | Evidence |
|---|---|---|---|
| A1 | `PATCH /students/:id/status` bypasses lower_rank approval | **CONFIRMED** | `routes/students.ts:544–579` calls `studentService.changeStatus` directly after `requirePermission('student.edit')`. Sibling routes `PATCH /:id` (438) and `DELETE /:id` (494) do branch to a pending action. `student.edit` is held by admin, high_rank **and lower_rank**. **No screen calls this route.** The path users actually take is the profile edit form's `Academic status` select (`StudentFormSections.tsx:368`) → `PATCH /:id` → `update`, plus the students-list Archive action (`useArchiveStudent` → `DELETE /:id`); see X-12. |
| A2 | Fee and library data returned beyond permission | **CONFIRMED** | `studentService.list` (525) and `getById` (650) always return `feeBalance` and `currentBorrowings`. Only risk is viewer-gated. The students UI hides the column with `can('student.viewFeeStatus')` (`students/page.tsx:276`), so masking server-side will not break the UI. `/students/me` (self) must keep its own balance (`StudentDashboard.tsx:159`). |
| A3 | Admission conversion is not atomic or concurrency-safe | **CONFIRMED** | `createFromApplication` (1496–1777): checks status/`convertedStudentId` outside the transaction; the `application.update` inside `$transaction([...])` is unconditional; `convertedStudentId` is written in a **separate later** `withRetry` update; the column is a plain `String?` with no unique or FK (`schema.prisma` Application, ~394). Two concurrent conversions can create two students. |
| A4 | Admission class is not checked against the application year | **CONFIRMED** | Class existence, `ACTIVE` and form are checked; `academicYear` is not. `Application.academicYear` is optional. |
| A5 | NRB clash silently admits without NRB | **CONFIRMED** | Warn log + audit flag `nrbSkippedAsClash`; no task, no block. See X-01 for why this is worse than the audit says. |
| A6 | No status transition matrix; general update bypasses class rules | **CONFIRMED** | `changeStatus` (1283–1340) accepts any enum value; `update` (1083–1216) writes `classId` and `status` straight from input. |
| A7 | Graduation outcome is best-effort | **CONFIRMED** | `recordGraduationOutcome` (158–181) is try/catch with a warn log, run after the update. |
| A8 | Registration number should use a counter | **PARTLY** | Current `nextRegistrationNo` (87–105) = max + 1 with 5 retries on `P2002`. Correct under concurrency; costs a scan. Polish, not a defect (C-04). |
| A9 | Attendance does not check class membership | **CONFIRMED** | `markAttendance` upserts by `studentId_classId_date` for every id supplied. Unique key allows the same student on one date in two classes. **New effect:** `getAttendanceSummaryForTerm` (attendanceService ~190) counts **rows** by status, so a second-class row double counts (X-05). |
| A10 | Historical assignments use the current class | **CONFIRMED** | `studentAnalytics.loadContext` uses the student's current `classId`; asking for an old year returns the new class's work. |
| A11 | Promotion commit applies a stale preview | **CONFIRMED** | `commitPromotion` (518–631) re-checks only term eligibility and run status. It does not compare each student's current class/status with the preview. Writes at 590/597/607. **No rollback exists** (X-15). |
| A12 | No enrollment ledger | **PARTLY** | History exists per year (`StudentYearOutcome`, `AnnualResult.classId`, `TermResult.classId`, `Exam.classId`, `Attendance.classId`). Missing: mid-year moves, exit stints, exit history after reactivation (C-03, X-02). |
| A13 | No unified exit/clearance | **CONFIRMED** | `softDelete` (1237) and `changeStatus` never touch finance, library, guardians or Firebase. |
| A14 | Archived students keep logins | **CONFIRMED** | No Firebase call in `softDelete`/`changeStatus`. `verifyAuth` checks token/role/revocation only. Parent access is already gated by `isEnrolledForParent` (ACTIVE and AWAITING only). |
| A15 | First-login registration is not atomic with Firebase claims | **CORRECTED** | True but unfixable as stated; current DB-first order is the safe failure (C-05). |
| A16 | Guardian primary/emergency invariants lack DB constraints | **PARTLY** | Only "one primary" is DB-expressible (C-06). |
| A17 | Risk has no intervention workflow | **CONFIRMED** | `riskJob` assesses ACTIVE students, logs and pushes score/level to Algolia only. Welfare is deliberately kept out of risk scoring and must stay out. |
| A18 | Student profile is a record, not a hub | **CONFIRMED** | `students/[id]/page.tsx` is 348 lines: identity, contact, admission, class/status, guardians, welfare, fee balance, risk. No timeline, results, attendance, finance or library view. Staff-scoped aggregators do not exist; `/reporting/student/*` is self-only. |
| A19 | Student and parent result policies disagree | **CONFIRMED, with a twist** | Parent path (`guardian/parentPortalService.releasedTermKeys`, 54) is class-scoped and fail-closed: a term shows only if **every** END_TERM exam is `RESULTS_RELEASED`. Student paths (`examService.getStudentResults` 721, `getStudentClassStanding` ~800, `studentAnalytics.getStudentProgress`, report card) gate on the **fee balance and the existence of a `TermResult` only**. `unlockMarks` (~705) rewinds the exam but does not touch `TermResult`, so after an unlock the parent loses the term and the student keeps stale marks. The owner confirmed (21 Dec) that the database holds no legacy results, so the rule can be unified with no data migration (OQ-03 resolved). |

---

## 3. Corrections to the audit (C-xx)

- **C-01** Audit predates finance hardening: finance is not "blind" to status in bulk paths. Only the single-invoice path is unguarded (X-04).
- **C-02** "Status change bypass" is a much smaller fix than the audit implies: the pending type `student.statusChange` is already wired in `pendingActionService.ts:23`, `pendingActionExecutor.ts:94`, `routes/pendingActions.ts:58` and the shared label list. **Nothing creates one.** The fix is a lower_rank branch in one route.
- **C-03** A full enrollment-episode ledger as the source of truth is **not** justified (see D-01). A slim placement ledger is.
- **C-04** Registration numbering is not unsafe. Downgraded to optional polish bundled with the conversion rewrite.
- **C-05** First-login registration order (DB first, then claim) is the correct fail-safe: if the claim fails the user stays "pending" and retries; the opposite order would let a user past the gate with an incomplete record. Keep it; make it idempotent and test it.
- **C-06** "At least one emergency contact" cannot be a DB constraint. Only "at most one primary" can (partial unique index). Everything else stays in the transactional service.
- **C-07** The audit's seven-service decomposition of `studentService` (2,211 lines) is a refactor, not a hardening. Dropped. This plan adds only the small services it needs (Part 4 §1).
- **C-08** Maturity scores (8.2 / 6.8) and the 30/25/20/15/10 effort split are unverifiable opinions. Dropped.
- **C-09** The audit treats result publication as one rule. It is three code paths with two rules (A19).

## 4. Findings the audit missed (X-xx)

- **X-01 Returnee is a label, not a process.** `RETURNEE` appears only in the form/constants; no server code matches a returning person to an old record. A returnee becomes a **new** `Student` with a new `registrationNo`. If their NRB matches the old record, A5 then drops the NRB silently. Result: duplicate persons, split history, split finance.
- **X-02 Exit history is destroyed on reactivation.** `changeStatus` out of `ARCHIVED` clears `exitReason/exitDate/exitNote`. The only remaining record is the best-effort audit log.
- **X-03 `classService.archiveClass` (362) does not check for students** placed in the class. An archived class can strand ACTIVE students; `getClass` then lists them nowhere.
- **X-04 `feeService.generateInvoice` (single path) has no student-status guard**, unlike the bulk path.
- **X-05 Attendance summary counts rows, not distinct dates** (A9 consequence).
- **X-06 The audit log cannot be the timeline's source of truth.** Non-financial entries may go through `logAsync` (queue, can drop), `queryByEntity` is capped at 200 and only matches the `Student` entity id, so invoices, attendance, exams are invisible to it.
- **X-07 `Application.convertedStudentId` has no relation, index or uniqueness** (A3 root cause).
- **X-08 Only five places write `Student.classId`**: `create` (967), `update` (1129), `createFromApplication` (1658), `promotionService` (597, 607). This makes funnelling all class writes through one service realistic.
- **X-09 Promotion commit is one array `$transaction` with one `student.update` per student.** Fine today; the ledger adds writes, so it needs a timing test at ~1,000 students (R-03).
- **X-10 `/students/:id` fee/library leak is read-side only**; writes are correctly permissioned.
- **X-11 Promotion cannot be undone.** `PromotionStatus.ROLLED_BACK` exists in the schema but no code sets it (grep for rollback in `promotionService.ts` is empty). A wrong commit is permanent today. This plan does not build rollback (scope), but the ledger makes one possible later, and the drift check makes a wrong commit less likely.
- **X-12 The real status back door is the edit form.** `StudentFormSections` renders an `Academic status` select that submits `status` through `PATCH /:id` → `studentService.update`, which writes it with no matrix and no side effects. `PATCH /:id/status` has **no UI caller** (searched hooks, components, pages). Consequence for the plan: removing the select is part of closing the hole, and the status route needs a screen (Part 5 §6).
- **X-13 Archive has a UI, graduate and reactivate do not.** The students list offers Archive (single and bulk, reason + date). Nothing in the UI graduates a student or reactivates an archived one except the same edit-form select.

---

## 5. Debates and decisions (D-xx)

Each decision lists the options considered. Nothing here was taken from the audit without a check.

### D-01 Enrollment ledger — **slim placement ledger, projection kept**
- **A. Full episode ledger as source of truth** (audit). Every one of the many readers of `student.classId` / `status` would have to move. Rejected: large blast radius for a solo maintainer.
- **B. Status quo + audit log.** Rejected: X-02 and X-06 show it loses data.
- **C. Slim `StudentEnrollment` placement rows; `Student.classId/status/exit*` stay as the current-state projection**, written only through `enrollmentService` in the same transaction. **Chosen.** Five writers (X-08), reads untouched, and no history to migrate (the owner confirmed the database holds no production data).
- One table serves both "class journey" and "school stints": a stint is a run of rows separated by an `EXITED` end. The exit reason is copied onto the closing row so it survives reactivation (fixes X-02).
- Semantics: a row covers `[startDate, endDate)` (half-open) so a same-day move has no overlap.
- Enforced in SQL: one open row per student (partial unique), date CHECKs. Optional overlap exclusion only if Neon offers `btree_gist` (V-09). The plan does not depend on it.

### D-02 No backfill — **strict from day one, plus an idempotent reconcile**
Because the database holds no production data, reconstructing history (approximate dates, year-by-year rows) is dropped. The ledger is strict from the first record: a student with a class always has exactly one open row. A small admin action, `reconcile`, opens a row for any student that has a class but none (seed or test data). It is idempotent, reported by IC-03, and has a button on the Data checks page.

### D-03 Lifecycle — **transition matrix in the service, not the DB**
Matrix, guards and who-may-do-it in Part 3 §3. Corrections (e.g. GRADUATED → ACTIVE) are restricted to the existing reviewer roles (admin, high_rank) with a mandatory reason. lower_rank always goes through `student.statusChange` pending approval (C-02). A DB trigger was rejected: the matrix will evolve, and the service already owns audit and side effects.

### D-04 Single write path for class and status
`update()` stops writing `status` and `classId` directly. A class change inside `update()` delegates to `enrollmentService.changeClass` in the same transaction, so existing pending-action `student.update` flows and the edit form keep working with no new pending type. Status only changes via `lifecycleService`, reached through `PATCH /:id/status` (graduate, reactivate, correction) and `DELETE /:id` (the existing Archive action, i.e. exit); both call the same function. The edit form's `Academic status` select is removed and replaced by lifecycle actions on the profile (X-12); otherwise the form stays a back door.

### D-05 Class-change policy
Target class must exist, be `ACTIVE`, belong to the current academic year (or the application's year at admission) and have the same `form` unless `override` is set with a reason by admin/high_rank (OQ-04). No automatic invoice changes on a class move; the response flags when fee structures differ (OQ-11).

### D-06 Admission conversion — **conditional claim, unique link, duplicate-aware**
- Interactive transaction: conditional claim `updateMany({ where: { id, status in (APPROVED, AWAITING_ADMISSION), convertedStudentId: null } })` → count must be 1, else 409; then create student, enrollment row, set `convertedStudentId`, audit — all in the same transaction.
- Additive migration: `@unique` + FK on `Application.convertedStudentId` (pre-flight duplicate check, V-04).
- Validate class `academicYear` = application year (or current year when null).
- Do **not** wrap the whole interactive transaction in a blind `withRetry` (a commit whose acknowledgement was lost would then run twice). Retry only the registration-number collision.
- Registration number via `nextNumber(tx,'REG', year)` is bundled here **because these lines are being rewritten anyway**. The counter must be seeded from the current maximum; the `P2002` retry stays as a belt. If the owner prefers zero format risk, drop this sub-task; nothing else depends on it.

### D-07 Returnee and duplicate people — **match, then choose**
At conversion and at manual create, run a duplicate check (NRB, then name + date of birth). If it matches an `ARCHIVED` student, staff choose **Reactivate existing record** (default: same `registrationNo`, new enrollment row with reason `REACTIVATION`, history and finance stay together) or **Create new** (requires a typed confirmation and reason). An NRB clash with a non-archived student **blocks** with a link to the existing record. The silent "admit without NRB" path is removed.

### D-08 Exit clearance — **inform and snapshot, never block**
- Hard-blocking an exit on unpaid fees or unreturned books would also block recording a death, a dismissal or a transfer. Rejected.
- Chosen: a read-only `studentClearanceService.compute(studentId)` composed from existing services (open invoice balance, unapplied credit, scholarship/sponsor positions, active borrowings, unpaid fines). The exit dialog shows it; if anything is outstanding the user must acknowledge it. The snapshot is stored on the closing enrollment row and in a transactional audit entry.
- Library: unreturned loans become a visible list for the librarian. The system never auto-raises a fine.
- Release of documents (transfer letter, certificate) against clearance stays a **school policy** and an OQ; the existing fee gate on results is untouched.

### D-09 Access after exit
- Disable the Firebase account and revoke refresh tokens on `ARCHIVED`; re-enable on reactivation. `GRADUATED` and `AWAITING_MANEB_RESULTS` keep access (placement and results need it).
- Order: commit the database change, then call Firebase; on failure write a HIGH audit entry and show "account sync needs attention" with an admin **Re-sync** action. No cron. The reactivation path always re-enables.
- Add a guard on `generateInvoice`: only `ACTIVE` or `AWAITING_MANEB_RESULTS` (X-04).

### D-10 Timeline / storyline — **derived read model, no event table**
- **Event table (outbox)** was considered: fast, uniform, but every write path must emit, and drift between the table and the truth is the exact class of bug this plan removes. Rejected.
- **Audit log only** — rejected (X-06).
- **Chosen:** compose the timeline at read time from the durable domain rows (Part 4 §9), each source behind its own permission; merge by time; cursor-paginated. Lifecycle actors and reasons come from the (now transactional) audit entries.
- School scale (one school, low thousands of students) keeps this cheap. Index needs are checked in V-10.

### D-11 Student 360 — **evolve the existing page; per-section endpoints; server-side masking**
No rewrite and no mega-payload. Keep `/students/[id]` and add tabs. Each section has its own endpoint and permission, so a role that cannot see money never receives money. Fixes A2 at the same time.

### D-12 Intervention cases — **core, slim, manual-open** (OQ-06 decided)
The owner asked for a decision, not an option. Debate:
- **For building it now.** (1) It is the one audit gap that is a missing capability rather than a defect: `riskJob` computes risk daily and only pushes it to search; nobody can record that someone acted (A17). (2) Without it the storyline's *Care* chapter is empty and the 360 shows alarms with no follow-through. (3) It is cheapest now: no data to migrate, and it copies patterns the welfare code already uses. (4) If the system gives teachers nowhere to log follow-up, they keep it on paper and WhatsApp, which is the fragmentation this feature exists to remove.
- **Against.** It is the only wholly new surface (two tables, one permission, one page, one drawer), the maintainer is one person, such features drift into ticketing, and the data is sensitive.
- **Verdict: build it as core**, inside hard limits: opened by a person only (never by the risk job); one open case per student and domain; append-only notes; no escalation engine, SLA clock, templates or new notification channel; welfare-domain cases behind the welfare permissions; the risk engine stays welfare-free. It depends only on `Student`, so it is sequenced after the lifecycle and exit work and **before** the 360 tabs, so the Care tab ships with content (SIS-5).

### D-13 Result publication — **one rule, derived**
Extract the parent portal's class-scoped, fail-closed predicate into a shared helper and apply it to the student result, standing, progress and report-card paths. Because publication is derived from exam status, `unlockMarks` automatically hides the term for everyone and no `TermResult` mutation is needed. Staff views are unaffected. No data gate: the database holds no legacy results (OQ-03 resolved).

### D-14 One resolver for "which class was the student in"
`enrollmentService.classForPeriod(studentId, year, term)`: placement overlapping the term → `TermResult/AnnualResult.classId` → current class. Used by analytics (A10), attendance validation and the Academics tab.

### D-15 Attendance — **validate atomically; count distinct dates; no DB constraint**
Reject the whole request with 409 and the list of offending students ("roster changed — reload"). Summary counts distinct dates. A DB unique on (student, date) is rejected: a same-day class transfer legitimately leaves two rows (OQ-10).

### D-16 Promotion commit — **block on drift, write ledger set-based**
Commit compares each entry's current `classId`/`status` with the preview; any drift returns 409 with the list and asks for a re-preview (preview is cheap, commit is irreversible, X-11). Ledger writes are set-based (`updateMany` to close, `createMany` to open) inside the existing array transaction.

### D-17 Class archive guard
`archiveClass` rejects with 409 and a count when ACTIVE or AWAITING students are still placed in the class.

### D-18 Guardian primary index
Partial unique index `(studentId) WHERE isPrimary` after a duplicate pre-flight. The emergency-contact rule stays in the service.

### D-19 Integrity report
A read-only admin report with the IC-xx checks (Part 6 §4). It is the gate before and after every migration and after `reconcile`. It replaces the audit's "data-quality dashboard".

### D-20 Compliance posture (Malawi Data Protection Act 2024)
Facts from the Act's text (CDH copy): "child" = under 18 (s.2); controller needs the guardian's consent for a child's data (s.14(1)(b), s.17); storage limitation (s.12); sensitive data includes health status and religion with safeguards (s.2, s.16); breach notice within 72 hours (s.36); entities processing more than 10,000 data subjects must register (s.2, s.41). Owner answers (21 Dec): the school processes fewer than 10,000 data subjects, so the significant-controller registration threshold is not met (OQ-09). The public privacy notice (§5) states that core processing rests on the contract with the family and the school's legal obligations, with consent used only for optional uses such as photographs, so no registration-time consent field is needed (OQ-08). The notice's retention section (§10) names no periods, so this plan sets them (D-22). Plan consequences: sensitive-section reads (welfare, welfare cases) are audited; no hard deletes; retention is reported, not automated. This is not legal advice.

### D-21 Dropped
Boarding, transport, discipline, extracurricular, an alumni module, a document register, bulk import, the seven-service split, maturity scoring. Reasons in Part 2.

### D-22 Retention policy — **decided here because the privacy notice names no periods**
Privacy notice §10 says only "as long as necessary" and that academic records are kept for transcript requests. This plan fixes the periods; the notice wording is updated to match (SIS-7.2); the owner approved the periods and the text on 21 Dec 2026 (OQ-13). Chosen as conventional for a school and as the minimum that still supports transcripts, safeguarding follow-up and fee recovery. Not legal advice.

| Data | Rule |
|---|---|
| Permanent academic record: identity, enrollment ledger, term and annual results, outcomes, transcript | Kept indefinitely (purpose: transcripts and verification for former students) |
| Support needs, welfare entries, cases and case notes | While enrolled + **2 years** after exit or graduation, then free text is redacted; the fact that a case existed and its outcome type stay |
| Guardian contact cards, and the parent portal's copies of the same details | While enrolled + **2 years** after exit or graduation, unless fees are still owing (library fines do not count). A parent with another child in school is kept |
| Applications never admitted (denied, withdrawn) | **12 months** after the decision, then anonymised |
| Login accounts of exited (ARCHIVED) students | Disabled at exit; deleted **2 years** after exit. Graduates' accounts stay while enabled |
| Audit entries and finance records | Not changed by this plan; finance follows the school's accounting obligations |

Mechanism: a read-only **Retention review** (report + page) lists what has passed its period; no automatic deletion (project policy forbids hard delete). The anonymise/redact action is **not built now**: nothing can become eligible before the first denied application ages 12 months, so it is scheduled with a trigger date and a runbook (SIS-7.3).

### D-23 Parity rule — every backend has a screen, every screen has a backend
Part 5 §6 is a two-way manifest. A task is not done until its manifest rows are real: each new or changed endpoint is reachable from a screen (or is an internal-only item listed in §6C), and each new screen element is backed by an endpoint. Two existing parity failures are fixed by the plan: the orphan `PATCH /:id/status` route (X-12) and the edit-form status select that bypasses the lifecycle service.

---

## 6. Open questions (OQ-xx) — status after the owner's answers of 21 Dec 2026

| ID | Question | Status |
|---|---|---|
| OQ-01 | Do dismissed / transferred / dropped students lose login immediately? | **Resolved: yes.** ARCHIVED accounts are disabled; GRADUATED and AWAITING_MANEB_RESULTS keep access (D-09) |
| OQ-02 | Returnee with an old unpaid balance: warn or block? | Open, default stands: warn and require acknowledgement (SIS-3) |
| OQ-03 | Legacy terms with results but unreleased exams | **Resolved: no legacy data.** Unify the publication rule now (SIS-1.9) |
| OQ-04 | Who approves a cross-form class move? | Open, default stands: admin / high_rank with a reason (SIS-2) |
| OQ-05 | Approximate dates for backfilled history | **Resolved, moot:** no backfill (D-02) |
| OQ-06 | Case management: build or stop? | **Resolved: build, as core** (D-12), phase SIS-5 |
| OQ-07 | Retention periods | **Resolved: decided in D-22** because the notice names none |
| OQ-08 | Guardian consent at registration | **Resolved:** notice §5 rests core processing on contract and legal obligation; consent only for optional uses (e.g. photographs). Nothing to add to registration |
| OQ-09 | 10,000-data-subject threshold | **Resolved:** below the threshold (owner) |
| OQ-10 | Same-day class transfer leaves attendance in both classes | Open, default stands: accept (SIS-2) |
| OQ-11 | Re-assess fees on a form-changing class move | Open, default stands: no, show a warning (SIS-2) |
| OQ-12 | Welfare-case visibility = existing welfare permissions | Open, default stands: yes (SIS-5) |
| OQ-13 | Publish the retention wording in the privacy notice §10 | **Resolved: approved by the owner (21 Dec).** Final text is Appendix A of Part 5; it is applied to the page in SIS-7.2 |

Defaults on the open rows are the working decisions; none blocks a phase before its own number.

---

## 7. Re-verification checklist (V-xx) — run before each phase

The database holds no production data, so V-04 to V-07 are one-line sanity queries, not gates.

- **V-01** `routes/students.ts` `PATCH /:id/status` still lacks a lower_rank branch; `grep student.statusChange` shows no creator.
- **V-02** `Student.classId` writers are still only the five in X-08 (`grep -rn "student\.\(update\|create\)"`).
- **V-03** `Application.convertedStudentId` still has no unique/FK in `schema.prisma`.
- **V-04** Pre-flight: no two applications share a `convertedStudentId`; no `ADMITTED` application has it null.
- **V-05** Pre-flight: no two students share an `nrbNumber` (already unique) and list name + DOB look-alikes for manual review.
- **V-06** Pre-flight: no student has two `isPrimary` guardian cards.
- **V-07** Sanity: confirm the database still holds no legacy results (OQ-03 resolved).
- **V-08** Next free migration folder sorts after `20270111000000_period_close_guards` and has a unique, descriptive name; file is `migration.sql` (lowercase).
- **V-09** Check whether Neon offers `btree_gist` before adopting the optional overlap exclusion.
- **V-10** Indexes exist for the timeline reads: `invoices(studentId, createdAt)`, `attendance(studentId, date)`, `library_fines(studentId)`, `borrowings(studentId)`; add only what is missing.
- **V-11** Which roles hold `report.viewAnyStudentPerformance` (used by the Academics tab).
- **V-12** Which existing function gives lifetime outstanding balance (used by clearance): confirm at SIS-4 start.
- **V-13** The tab component convention used by sibling module pages.
- **V-14** The approvals page renders the `student.statusChange` and `student.softDelete` pending types (label exists in the shared constants; confirm the screen).
- **V-15** Where the risk badge and any at-risk list live, so the cases hooks attach to the right components (SIS-5.4).
