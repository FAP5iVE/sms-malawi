# Decisions, settled questions and re-verify checks

[CHANGE TYPE]: MODIFY (Revision 3, 22 Dec 2026). Source of truth for this plan's decisions (**HD-xx**), settled owner questions (**HQ-xx**), re-verify checks (**HV-xx**) and corrections to the pasted audit (**HK-xx**). The prefixes differ from Student 360's `D-xx`/`OQ-xx`/`V-xx`/`C-xx` on purpose, so the two documents can be quoted together without ambiguity. Add a line to `IMPLEMENTATION-LOG.md` (created by HC-0.3) when a check is run or a question answered.

**Revision 3 summary:** Student 360 is accepted and in progress, so this plan became its **complement** and was redesigned to be built **in parallel** with it (Part 7). Revision 2's decisions D-02, D-04..D-07, D-19, D-20, D-22, D-23, D-25..D-27, D-29, D-32, D-34..D-37 are superseded or absorbed as shown in the "was" column below.

---

## 1. Decisions

| New ID | Decision | Was |
|---|---|---|
| HD-01 | Capture what would otherwise be lost; derive or read what is already kept | D-01 |
| HD-02 | **Complement, not parallel build of the same thing.** Student 360 owns the enrollment ledger, lifecycle, derived timeline, tabs, cases, Data checks and retention; HC keeps only the captures it does not cover | new (supersedes D-02, D-06, D-07, D-19, D-27, D-32, D-35) |
| HD-03 | No event table; the story is derived at read time from durable rows plus transactional audit (adopts SIS D-10); HC supplies extra timeline sources | supersedes D-02, D-03, D-04, D-05, D-25, D-26 |
| HD-04 | Seal at publication; publication visibility stays derived from exam status (SIS D-13); reopen needs a reason; "outdated document" is derived | D-08 refined |
| HD-05 | Time model: record time everywhere; ranges only for terms and support needs | D-09 |
| HD-06 | No global hash chain for student data; no change to the finance chain; no finance projector | D-10 (+ D-03 dropped) |
| HD-07 | No automatic deletion, ever; retention periods and the anonymise/redact runbook belong to Student 360 (SIS D-22, SIS-7); HC tables follow them | D-11 + D-37 + D-34 absorbed |
| HD-08 | `AcademicTerm` table instead of constants and a mutable "current" setting | D-12 |
| HD-09 | One generic `AcademicPolicyRevision` (grading scale now; other kinds only if stored as settings) with hash dedupe | D-13 |
| HD-10 | Document registry with `inputHash` dedupe and a non-null `scopeKey`; never overwrite R2 keys | D-14 |
| HD-11 | No persisted risk-score history; human-reviewed cases are Student 360's | D-15 |
| HD-12 | Assignment resubmission revisions deferred | D-16 |
| HD-13 | Reuse existing permission keys; staff-only; no new keys | D-17 |
| HD-14 | Atomic audit only for history-bearing writes; no rewrite of `logAsync` | D-21 |
| HD-15 | `logAsync` Redis loss window downgraded from P0 to P2 (three non-critical callers) | D-24 |
| HD-16 | Staff, user and asset history: complete atomic audit entries read back by entity with a per-subject whitelist; no event table; pay data never shown | D-22 + D-36 amended |
| HD-17 | Attendance correction reason: one tap, required only when the **register date is before today** (Africa/Blantyre) | D-33 refined |
| HD-18 | Ordinary non-Hills work, same conventions as finance hardening and Student 360 | D-31 |
| HD-19 | Greenfield: no backfill, no legacy sealing, no flags, constraints from the first migration | D-30 |
| HD-20 | UI ↔ backend parity per task, in HC's own manifest; joint rows closed by INT tasks | D-28 |
| HD-21 | **Parallel delivery:** disjoint tables and files, region ownership for shared functions, seam markers with a test, five narrow contracts, integration tasks executed by the second finisher | new |
| HD-22 | Identity revisions copy changed identity fields only; NRB never; class/status/exit are the ledger's, not duplicated here | new |
| HD-23 | Support needs are ended, not deleted; every reader filters `endedAt: null` through one helper, enforced by a grep test | D-14 area, new rule |
| HD-24 | HC migrations `*_hc_*`, order-independent of `*_sis_*`; models in a delimited block | new |
| HD-25 | As-at statement is a pure-builder parameter; class line comes from the placement port and is omitted when unknown | new |

### Details of the decisions that were debated

**HD-02 Complement.** Options: (a) keep both designs and let the lanes collide; (b) HC as Student 360's later phase; (c) subtract the overlap and run both lanes in parallel. Evidence: both plans defined `StudentEnrollment`, a timeline, follow-ups/cases, an integrity page and retention rules; the owner accepted Student 360 and has begun it; the owner asked for no conflict, no overlap and concurrent implementation. Chosen **(c)**. Would change my mind: Student 360 drops a chapter or table HC relies on (the contracts in Part 7 §6 isolate HC from that).

**HD-03 No event table.** Options: write-time curated events (Revisions 1-2), pure projection from audit, derived read from durable rows (Student 360). Evidence: SIS D-10 rejects the event table because every writer must emit and drift between table and truth is the class of bug being removed; HC's new tables are all durable rows that can be read directly (corrections, revisions, documents, ended needs). Chosen **derived** with HC sources. Cost accepted: each Story page performs a few more indexed reads (per-source limits, SIS V-10 indexes). Would change my mind: measured timeline latency over budget (then add a cache, not an event store).

**HD-04 Seal at publication.** Options: version `TermResult` on every compute; seal at release; require a manual term close. Chosen **seal at release**, per class, self-repairing (Part 3 §4). Student 360 hides a term by exam status, so reopening needs no data change in its model; HC adds the reason and the version so the *restated* result is visible next to the original. Would change my mind: a school needs to prove a draft mark set shown to teachers.

**HD-10 `scopeKey`.** A unique index over `(studentId, kind, academicYear, term, ...)` with NULL year/term would not dedupe transcripts (Postgres treats NULLs as distinct). A non-null `scopeKey` ("TERM:2025/2026:1" or "TRANSCRIPT") fixes it.

**HD-16 Staff/user/asset via audit.** Options: event table subjects (Revisions 1-2), new per-subject revision tables, complete audit read by entity. Evidence: `AuditLog` already has the `[entityType, entityId]` index; asset and HR services already write entries (new value only / field names only); only users have none. Chosen **complete audit**. Why: three new tables for low-volume admin facts is over-building; the audit service already takes a `tx`. Risk: older audit rows may hold pay fields, so reads use a whitelist projection. Would change my mind: a need to query these histories by field across subjects.

**HD-17 Reason rule.** Revision 2 said "same calendar day"; ambiguous (day of marking vs day of register). The rule is now exact: reason required when the register date is before today in Blantyre; free for same-day hygiene.

**HD-21 Parallel delivery.** Options: (a) strict sequence (Student 360 first); (b) parallel with a shared coordination file; (c) parallel with disjoint ownership, seams and end-integration. Chosen **(c)**: (a) wastes the owner's time and Student 360 has begun anyway; (b) creates a hot file both lanes edit. Part 7 holds the full design. Would change my mind: the seam test fires repeatedly (then merge the offending function ownership into one lane).

---

## 2. Owner questions: all settled

| ID | Question | Settled answer | Source | Reversal cost |
|---|---|---|---|---|
| HQ-01 | Is production data real? | **No.** Demo data; DB reset to empty on 21 Dec; greenfield | Owner | n/a |
| HQ-02 | Automatic deletion | **None, ever** | Owner | n/a |
| HQ-03 | Reconcile with Student 360; implement both in parallel with no conflict | **Done (Revision 3, Part 7)** | Owner, 22 Dec | n/a |
| HQ-04 | Staff, user, asset capture before go-live | Yes (HC-3), via audit not an event table | Planner | Low |
| HQ-05 | Who sees history | Staff only, by existing permissions; guardian/student views later (the document registry already lets the parent portal show issued report cards) | Planner | Low |
| HQ-06 | Reopen results after release | Yes, with a required reason, behind `exam.unlockMarks` | Planner | Low |
| HQ-07 | Attendance correction reason | HD-17 | Planner | Low |
| HQ-08 | Keep superseded PDFs | Yes, forever | Planner | Low |
| HQ-09 | Who maintains terms | Settings → Academic policy roles (admin, high_rank) | Planner | Low |
| HQ-10 | Hills placement | Ordinary non-Hills work | Planner | n/a |
| HQ-11 | Chapter 9 "Records" in the Story tab for identity edits | Yes (reversible in INT-1) | Planner | Low |
| HQ-12 | Retention periods | Student 360 D-22 (owner-approved); HC adds none | Owner | n/a |

---

## 3. Re-verify checks (HV-xx)

Run (read-only) before the named task; a failure means correct the plan text **before** coding. Because Student 360 is in flight, **HV-01 runs before every task.**

| ID | Before | Check |
|---|---|---|
| HV-01 | every task | `main` HEAD and open Student 360 branches: which SIS tasks have merged; re-read the functions in Part 7 §5.2 that the task touches; confirm every `HC-SEAM` marker still exists |
| HV-02 | HC-2.1 | Signatures and callers of `releaseTermEndResults`, `unlockMarks`, `computeTermResults`, `correctMarksInReview`; whether the approvals hub hands `approvals/academicAdapters.ts` the "send back" reason; every caller of `computeTermResults` (for the released-class guard) |
| HV-03 | HC-2.3 | Every reader of `reportCardKey` / `transcriptKey` (UI, parent portal, student "mine" routes) |
| HV-04 | HC-1.5 | Every reader and writer of `StudentSupportNeed` (including cascade paths) so each gets `activeSupportNeedWhere` |
| HV-05 | HC-1.3 | Where promotion rules and CA configuration are stored (settings vs code); decides whether `PROMOTION_RULES`/`CA_CONFIG` kinds exist in v1 |
| HV-06 | HC-3.1 | `auditService.log` still accepts `tx`; `queryByEntity` unchanged; `logAsync` callers still exactly three; entity type names used for staff (`StaffProfile`), assets (`Asset`) and users |
| HV-07 | HC-3.2..3.4 | Every writer of user role/claims/disable (services and admin scripts); the exact HR field names on `StaffProfile`; where asset condition/status/location are written; confirm no pay field can enter a `StaffProfile`/`Asset` audit entry |
| HV-08 | HC-2.1 | Transaction size and time for sealing a class (~60 rows) on the target database; set the interactive timeout from the measurement |
| HV-09 | HC-2.3 | R2 key conventions in `docs/storage` |
| HV-10 | every UI task | Router mount conventions, settings-section switch, attendance page, student page tab structure (Student 360 may have changed it), so Part 6's logical routes get correct paths |
| HV-11 | HC-2.1 | Where `teacherComment`/`headComment` (and `TeacherComment`) are written; whether edits after release are possible |
| HV-12 | HC-1.5, 2.x | Permission keys: `student.editWelfare`, `student.viewWelfare`, `report.viewAnyStudentPerformance`, `exam.generateReportCard`, `exam.authorizeRelease`, `exam.unlockMarks`, HR and asset read permissions |
| HV-13 | HC-1.1, 1.2 | Re-read `markAttendance` and `getAttendanceSummaryForTerm` after SIS-1.5/1.6/2.9 (region boundaries still as Part 7 §5.2) |
| HV-14 | HC-2.4 | Re-read `getReportCardData`/`getTranscriptData` after SIS-1.9 (publication guard location) and where the parent portal calls them |
| HV-15 | each migration | Latest migration name/timestamp; new `*_hc_*` sorts after it; replay on an empty database succeeds |
| HV-16 | every PR | Parity and orphan greps (Part 6 §6) |
| HV-17 | HC-0.3 | Root script names for typecheck/lint/test/hills in `apps/web/package.json`; correct Part 5 §6 if they differ |
| HV-18 | HC-4.1 | Where the student statement builder and its fee-view screen live |
| HV-19 | INT tasks | The actual signatures SIS shipped for its timeline source list, chapter map, integrity check list, retention report and `classForPeriod`; adapt the HC contracts to them (adapters, not rewrites) |

---

## 4. Corrections to the pasted audit (HK-xx)

| ID | Audit statement | Correction |
|---|---|---|
| HK-01 | Audit writes are unreliable because of Redis async | Only three non-critical callers use it; the real issue is audit written *after* the transaction on history-bearing paths |
| HK-02 | Student fee statements cannot be as-at | Ledger statements already are; only the student-level statement needs `asAt` |
| HK-03 | Risk history should be persisted | Deliberately removed (R5) |
| HK-04 | Need event outbox and event-link tables | Not needed in a single-Postgres system |
| HK-05 | Exit data is lost on readmission | Partly: reason/date are in the `student.archive` audit; only `exitNote` is lost (Student 360 keeps it on the closing ledger row) |
| HK-06 | (Revision 2 error) `academicYear` is an integer | It is a `String` ("2025/2026") everywhere; corrected in Part 2 |

## 5. Sources

- Martin Fowler, *Temporal Patterns* (actual vs record time; "know which you have in your model and which you leave to the audit log"): https://martinfowler.com/eaaDev/timeNarrative.html
- Malawi Data Protection Act, 2024 (child, consent, minimisation, accuracy, storage limitation, rectification, erasure): copy at cdh-malawi.com (PDF); summarised by Student 360 D-20. Not legal advice.
- Prisma documentation, transactions (interactive transaction defaults `maxWait` 2000 ms, `timeout` 5000 ms): https://www.prisma.io/docs/orm/prisma-client/queries/transactions
- PostgreSQL documentation: a unique index treats NULLs as distinct (reason for HD-10's `scopeKey`).
- Repository documents: `docs/student-360/*` (the companion plan, read-only reference), `docs/finance-hardening/*` (conventions and carry-over rules), `docs/hills/RULEBOOK.md`.
