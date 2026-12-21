# Decisions, open questions and re-verify checks

[CHANGE TYPE]: NEW FILE. Source of truth for the historical-continuity plan's **D-xx** (decisions), **OQ-xx** (owner questions, each with a default so you can answer "approve defaults") and **V-xx** (checks to re-run against the code before each phase). Update the Status column when answered and add a line to an `IMPLEMENTATION-LOG.md` (created when C1 starts).

Every decision below was debated against alternatives and checked against the code or a source. "Would change my mind" says what evidence would reverse it.

---

## 1. Decisions

### Architecture

**D-01 Principle: capture what would otherwise be lost; project what is already kept.**
Options: (a) event-source everything; (b) copy every audit row into a timeline; (c) capture only lossy facts and project durable ones. Chosen **(c)**. Why: finance, assets, staff promotions already keep durable rows; duplicating them adds drift risk. Would change my mind: a source table that is routinely edited in place and cannot be projected faithfully.

**D-02 A curated, generic, append-only event table (`history_events`) written in the same transaction as the change.**
Options: (a) pure projection from audit; (b) curated write-time events; (c) full event sourcing. Chosen **(b)**. Why: `AuditLog` is entity-centric with indexes `[entityType, entityId]`, `[actorUid]`; a student's story spans entities keyed by their own ids; projecting would need heavy joins and would inherit audit's gaps (H-04, H-11). (c) would rewrite the whole system. Would change my mind: if emission slows transactions beyond the budget (C1-00/C3-02 measure this) the fallback is the catch-up projector pattern already used for finance.

**D-03 Finance reaches the timeline by an idempotent catch-up projector over `FinancialTransaction`; finance write paths are not modified.**
Options: modify finance services to emit events; project. Chosen **project**. Why: finance hardening is just finished (P1-P8), P9 repair is pending, and the register already carries `occurredAt/recordedAt`, `partyType/partyId`, `reversalOfId`. Touching it adds risk for no new information. Would change my mind: a finance fact that exists only in `FinancialAuditLog` and not the register.

**D-04 Drop `EventOutbox`.**
Options: keep as in the audit; drop. Chosen **drop**. Why: single Postgres, same-transaction insert is already atomic. An outbox helps external delivery (Algolia/notifications), which is a separate reliability carry-over, not a history problem. Would change my mind: a requirement to push events to an external system.

**D-05 Drop `StudentEventLink`; use `correlationId`, `causationId`, `supersedesEventId` columns.** A link table is a graph database in disguise; three columns cover the real cases (one promotion run, one correction). Would change my mind: many-to-many causation that columns cannot express.

**D-06 Drop `StudentLifecycleEvent` and `StudentPeriodSnapshot`.** Lifecycle is covered by enrollment episodes plus events; period snapshots are covered by sealed `TermResultRevision`, `AttendanceCorrection` as-at and the as-at statement. Would change my mind: a report that needs a full-student snapshot at a past date and cannot be assembled from those.

**D-07 Enrollment episodes with exit details on the episode; one-open-per-student enforced by a partial unique index now, overlap exclusion constraint after backfill is clean.**
Options: (a) derive class history forever; (b) episodes; (c) bitemporal student row. Chosen **(b)**. Why: class path is derivable *today* from several sources, but each is partial and none holds start/end dates or exit notes; episodes make it a fact with duration (Fowler: temporal properties for facts with duration). Database: `btree_gist` is available on Neon (versions 1.6-1.8), so `EXCLUDE USING gist (student_id WITH =, daterange(start_date, end_date, '[)') WITH &&)` works; PostgreSQL 18's `WITHOUT OVERLAPS` is unnecessary. The constraint waits for backfill because legacy data may overlap. Would change my mind: backfill shows most students lack usable evidence (then episodes start fresh from go-live and old history is a documented gap).

**D-08 Seal at publication: `TermResultRevision` is created automatically at release; no new "term close" ritual.**
Options: (a) version `TermResult` on every compute; (b) seal at release; (c) require a manual term-close. Chosen **(b)**. Why: unreleased compute churn is not a fact anyone relied on; a manual ritual would be skipped. Identical content is a no-op through `contentHash`. Would change my mind: a school needs to prove a *draft* mark set that was shown to teachers.

**D-09 Time model: `occurredAt`/`recordedAt` everywhere; effective ranges only where facts have duration (enrollment, support needs, terms).**
Why: full bitemporal modelling of every attribute is the classic over-build; Fowler's guidance is to know which dimension you have and leave the other to the audit log. Would change my mind: a legal need to answer "what did we believe on date X about attribute Y" for arbitrary attributes.

**D-10 No global hash chain for student data; no change to the finance chain.**
Why: the finance chain is serialised by a school-wide advisory lock and cannot coexist with redaction/erasure of children's data. Tamper-evidence here = append-only + unique `eventKey` + HINV rules. Would change my mind: a regulator or auditor requiring cryptographic proof for student records.

### Data and privacy

**D-11 Every history row is redactable; retention is a setting; v1 ships a dry-run retention report only.**
Why: the Malawi Data Protection Act 2024 (read for this plan; not legal advice) treats under-18s as children needing guardian consent, requires minimisation, accuracy, storage limitation with a public-interest archiving allowance, a 14-day rectification window and an erasure right, and sets **no fixed retention period**, so a hard-coded number would be invented. Would change my mind: legal advice fixing a period or restricting academic-record retention.

**D-12 `AcademicTerm` table instead of constants and mutable "current" settings.** Today attendance summaries use hard-coded term month/day constants (`ACADEMIC_TERMS`) and settings only hold the current term. Seeded from settings; constants remain as fallback.

**D-13 One generic `AcademicPolicyRevision` (grading scale; promotion rules and CA configuration only if stored as settings) with hash dedupe.** Why: `GradingScale` is one mutable row per examType+grade; an edit re-grades every historical report. A generic table keeps one pattern. Would change my mind: policies prove to be too structurally different (then separate tables).

**D-14 Document registry with `inputHash` dedupe; stop regenerate-on-every-click; never overwrite R2 keys.** Today the student "mine" route regenerates every request and old PDFs are orphaned. Pointers (`reportCardKey`, `transcriptKey`) stay for compatibility.

**D-15 No persisted risk-score history; human-reviewed `FollowUp` instead.** R5 deliberately removed `Student.riskLevel`; welfare is never a risk input. Persisting scores would reintroduce labelling children. Attendance-concern follow-ups are **staff-initiated**. Would change my mind: the owner explicitly asks for risk trends and accepts the labelling policy change.

**D-16 Assignment resubmission revisions deferred.** Marks are session marks and never feed exam results (P3), so the loss is low value. Revisit on request.

**D-17 Reuse existing permission keys; staff-only timeline in v1; `RESTRICTED` sensitivity with view-audit for welfare.** No new keys means no role-matrix migration. Would change my mind: a role needs timeline access that none of the existing keys express.

**D-18 Integrity (HINV-xx) runs in its own `guardCron` route, not in the 13-task daily cron.** The daily route has a 60 s ceiling and is crowded. Scheduler availability is checked in V-02; the finance projector also runs per student on read so the story never depends on it.

**D-19 `DataQualityFinding` table (same idea as `PostingException`).** Backfill ambiguities and integrity violations need a place to live that a human can acknowledge.

**D-20 Backfill never invents events and never touches finance.** Evidence ranking: `PromotionRun.log`/`AnnualResult` > `TermResult.classId` > attendance first/last date per class > audit `student.edit` for exact dates > class year only (`ESTIMATED`). No evidence → finding, not a guess. P9 owns finance repair.

**D-21 Atomic audit only for history-bearing writes.** The audit service already accepts a `tx`; moving *those* writes inside the transaction (student update/status, promotion, release) is cheap. Rewriting `logAsync` or the whole audit layer is not needed: it has three callers (generic activity middleware, pending-action rejection/cancel, signature service). The pending-action entries move to sync `log`. Would change my mind: more `logAsync` callers appear.

**D-22 Generic spine now, student-first emitters; staff/user/asset adapters in C6.** Why: the owner asked for assets, data and users, but the verified losses are overwhelmingly on the student side. Assets and staff promotions already keep episodes; the remaining gaps (user role changes unaudited, asset condition/location overwritten, staff fields overwritten) are small and fit the same table. The user-role audit gap is fixed early (C1-06) because it is a security hygiene gap, not only a history one.

**D-23 Writes always on, reads flagged.** Additive writes are safe; the flag guards the user-visible switch (report cards and transcripts from revisions, the Journey tab), so rollback needs no migration.

**D-24 `logAsync` Redis loss window is downgraded from P0 to P2.** Only three non-critical callers use it. Would change my mind: a history-bearing path starts using `logAsync`.

**D-25 No new `subjectType/subjectId` columns on `AuditLog`.** Options: add nullable columns and backfill; leave `AuditLog` alone. Chosen **leave**. Why: `StudentEvent` is the per-student index; touching the hottest audit table adds migration and backfill risk for a second index that nobody would query once the spine exists. Would change my mind: C6 reconcile shows audit-only facts that the spine cannot cover.

**D-26 Stable event keys, not timestamps, define idempotency.** `eventKey = <sourceType>:<sourceId>:<eventType>[:version]`; makes projector overlap, retries and re-runs harmless.

**D-27 Follow-ups limited to five triggers.** `DOCUMENTS_STALE`, `EXIT_CLEARANCE`, `ATTENDANCE_CONCERN` (staff-initiated), `SUPPORT_REVIEW` (staff), `OTHER`. Guardian re-verify already exists as `GuardianLink.reverifyRequired`. Prevents drift into a task manager.

**D-28 UI ↔ backend parity.** Every backend capability has a reachable screen or ops surface and every screen control names its endpoint; each task ships both halves, the permission check and a test touching both (Part 6). Options: (a) backend first, UI later; (b) parity per task. Chosen **(b)** at the owner's instruction. Consequence: Journey v0 ships in C1, and headless jobs are visible and triggerable on one admin page (Settings → Data history). Would change my mind: nothing; this is an owner rule.

---

## 2. Open questions for the owner

Each has a **default**; unanswered questions proceed on the default, which is written to be safe to reverse.

| ID | Question | Default if unanswered | Status |
|---|---|---|---|
| OQ-01 | Is the production database still demo/seed data that may be reset, or does it now hold real school history? | Treat as **real** for design (backfill jobs are dry-run only); if it is demo, C2-06 and C3-06 are skipped and episodes simply start at go-live. | Open |
| OQ-02 | First-release scope: student-first generic spine with staff/user/asset adapters later (C6), all domains at once, or student only? | **Student-first generic spine; adapters in C6.** | Open |
| OQ-03 | Retention stance: results, enrollment and transcripts kept for life; routine records (attendance corrections, follow-ups, welfare reviews) eligible N years after exit. What is N, if any? | **No automatic deletion in v1.** Dry-run report only; N stays unset. | Open |
| OQ-04 | Who may see the Journey? | Staff only, per existing domain permissions (Part 4 §2). Guardian/student views later. | Open |
| OQ-05 | Does the school want its lawyer to confirm the Data Protection Act 2024 approach (redaction scope, archiving of academic records, parental-consent handling) before C6-04? | **Yes, before C6-04.** The plan is not legal advice. | Open |
| OQ-06 | May results be reopened after release? | **Yes, with a mandatory reason**; a revision is created on re-release and documents are marked stale. | Open |
| OQ-07 | Attendance corrections: is a reason required? | Required when the corrected day is **before today**; optional for same-day fixes. | Open |
| OQ-08 | Who may read `exitNote`? | Holders of `student.viewWelfare` only. | Open |
| OQ-09 | Do C1/C2 land inside the current Hills phase (declared logic changes) or after it ends? | **After** the active Hills phase unless you say otherwise (avoids allowlist churn). | Open |
| OQ-10 | Keep superseded PDFs forever? | **Yes** (cheap in R2; supports the "then and now" view). | Open |
| OQ-11 | Term dates: who maintains `AcademicTerm`? | Admin in Settings; seeded from current settings and constants. | Open |
| OQ-12 | Where does the admin "Data history" page live? | A new section in the existing Settings page, admin-only (not a new top-level nav item, not under Monitoring which is developer-oriented). | Open |

---

## 3. Re-verify checks (V-xx)

Run (read-only) before the named phase; any failure means the plan text must be corrected **before** coding.

| ID | Before | Check |
|---|---|---|
| V-01 | every phase | `main` HEAD still `973ae20` or later; list commits since and re-read touched services. |
| V-02 | C3 | Which scheduler runs frequent jobs? `vercel.json` has one daily cron (`/api/cron/daily-tasks`, `0 4 * * *`); the planning notes assumed a GitHub Actions scheduler but no `.github` directory exists in the shallow clone. Confirm, and re-check Vercel Hobby cron limits. |
| V-03 | C3 | Grep all writers of `Student.classId` and `status` (`studentService`, `promotionService`, any import/seed/admin scripts) and list them in the C3 task. |
| V-04 | C1 | `AuditLog` entity indexes unchanged; `auditService.log` still accepts `tx`; `logAsync` callers still exactly three. |
| V-05 | C4 | Exact permission key for basic student read (`student.view`) and class-teacher row scoping in `studentService`/routes. |
| V-06 | C2 | `releaseTermEndResults`, `unlockMarks`, `computeTermResults` signatures and the `ExamStatus` states (`RESULTS_APPROVED`, `RESULTS_RELEASED`). |
| V-07 | C2 | All readers of `reportCardKey`/`transcriptKey` (UI, parent portal, student "mine" route) so pointers stay valid. |
| V-08 | C1 | Where promotion rules and CA configuration are stored (settings vs code). Decides if `PROMOTION_RULES`/`CA_CONFIG` are in v1. |
| V-09 | C1 | All readers of `StudentSupportNeed` (to add the `endedAt IS NULL` filter) and any cascade/deletion paths. |
| V-10 | C4 | `FinancialTransactionType` values for scholarships/waivers; extend the whitelist only if they exist as distinct types. |
| V-11 | C3 | `ExitReason` enum and `exitReason/exitDate/exitNote` writers (`changeStatus`) still as documented (`TRANSFERRED_OUT, DROPPED_OUT, DISMISSED, DECEASED, WITHDRAWN, OTHER`). |
| V-12 | C1 | Root script names for typecheck/lint/test/hills (`apps/web/package.json` has `typecheck`, `lint`, `test:unit`, `test:integration`, `hills:logic-diff`, `hills:test`); correct the PowerShell block in Part 5 §5 if the root differs. |
| V-13 | C1 | Prisma version (6.19.x) interactive transaction defaults (maxWait 2 s, timeout 5 s) and any custom values in the client setup; `createMany` with `skipDuplicates` support for the target connector. |
| V-14 | C2 | R2 key conventions in `docs/storage` so new, never-overwritten keys follow them. |
| V-15 | C3 | Latest migration is still `20270111000000_period_close_guards` or later; new migrations sort after it. |
| V-16 | every phase | Parity grep: each new route/service/job has a client caller or registration; each new control names its API (Part 6 §6). |
| V-17 | C1 | Router mount conventions and the settings-section switch in `app/(auth)/settings/page.tsx`, so Part 6's logical routes get correct paths. |
| V-18 | C1 | Where the risk list and the student-page tab structure live, before placing "Create follow-up" and the Journey tab. |

---

## 4. Corrections to the pasted audit (C-xx)

| ID | Audit statement | Correction |
|---|---|---|
| C-01 | Audit writes are unreliable because of Redis async | Only three non-critical callers use it; the real issue is audit written *after* the transaction on history-bearing paths. |
| C-02 | Student fee statements cannot be as-at | Ledger statements already are; only the student-level statement needs an `asAt` parameter. |
| C-03 | Risk history should be persisted | Deliberately removed by design (R5); replaced by follow-ups. |
| C-04 | Need event outbox and event-link tables | Not needed in a single-Postgres system. |
| C-05 | Exit data is lost on readmission | Partly: reason/date are in the `student.archive` audit; only `exitNote` is truly lost. |

## 5. Sources used in the research

- Martin Fowler, *Temporal Patterns* (additive-only change, actual vs record time, "know which you have in your model and which you leave to the audit log"): https://martinfowler.com/eaaDev/timeNarrative.html
- Malawi Data Protection Act, 2024 (child definition s.2/s.17, consent s.17(2), minimisation s.10, accuracy s.11, storage limitation s.12, rectification s.21, erasure s.22): copy at cdh-malawi.com (PDF). Summarised in this plan; not legal advice.
- Neon documentation, supported PostgreSQL extensions (`btree_gist` v1.6-1.8): https://neon.com/docs/extensions/pg-extensions
- PostgreSQL documentation, exclusion constraints and range types: https://www.postgresql.org/docs/current/rangetypes.html#RANGETYPES-CONSTRAINT
- Prisma documentation, transactions (interactive transaction defaults: `maxWait` 2000 ms, `timeout` 5000 ms): https://www.prisma.io/docs/orm/prisma-client/queries/transactions
- Repository documents: `docs/finance-hardening/*` (conventions and carry-over rules), `docs/hills/RULEBOOK.md`, `tools/hills/logic-allowlist.json`.
