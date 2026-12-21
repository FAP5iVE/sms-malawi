# Part 5: Roadmap, phases, testing and owner checklist

[CHANGE TYPE]: NEW FILE. Plan only. Nothing here has been built. Phase letters are **C1..C6** ("Continuity") so they cannot be confused with finance P-phases or audit H-findings. Task ids are `Cn-nn`.

Sizes are relative (S ≈ one focused session, M ≈ two to three, L ≈ four or more) and include tests. They are planning estimates, not commitments.

---

## 1. Ground rules for every phase (inherited from the repo)

1. One phase at a time; one task at a time; no parallel agents.
2. Only the owner pushes to `main`. Merging to `main` runs `tools/migrate-deploy.mjs` on production: **no production migration or deploy is authorised by this plan**; each migration PR is reviewed on its own.
3. Nothing destructive unless the owner's message asks and names the target. The owner said database content is demo/seed data that may be reset (OQ-01 checks whether that is still true for production).
4. Never print or commit `.env` or `service-account.json`. Never commit `AGENTS.md`/`CLAUDE.md` created by `next dev`.
5. Prisma engine download is blocked in the agent workspace: Prisma client and database work are verified by the owner on Windows PowerShell; the agent supplies copy-ready commands.
6. Hills gate: every phase that touches `src/server/**`, `src/lib/**`, `src/app/api/**` or `prisma/**` declares its logic changes in `tools/hills/logic-allowlist.json` (or lands outside an active Hills phase). `pnpm hills:logic-diff` must exit 0.
7. Finance is read-only for this feature. P9 repair owns finance corrections; OQ-14/OQ-15 stay gated.
8. **Parity (D-28):** each task ships API + UI + permission + test together; the PR carries its row from `06-ui-backend-parity.md` §3.
9. Delivery format (owner preference): a delta zip of only the changed/new files, with a README and a MANIFEST and complete setup steps.

## 2. Phase map

| Phase | Theme | Closes | Size | Depends on |
|---|---|---|---|---|
| **C1** | Stop the loss (with Journey v0) | H-04, H-11, H-14, X-01, X-02, X-03, X-09, H-03 (partly), first view of H-01/H-16 | L | none |
| **C2** | Results and documents that stay true | H-07, H-08, H-09, H-10, X-05, X-06 | L | C1 |
| **C3** | Enrollment and lifecycle | H-05, H-17, X-04 | L | C1 (spine), C2 optional |
| **C4** | Journey complete: finance projection, filters, then-and-now | H-01, H-16 | M | C1, C3 (chapters), C2 (documents) |
| **C5** | Follow-ups and as-at | H-13, H-18 | M | C3, C4 |
| **C6** | Adapters, integrity, retention, backfill | X-07, X-08, H-03 (rest), retention | M-L | C4 |

Why this order: C1 and C2 stop **ongoing** loss and are visible to parents (report cards). C3 is the most invasive refactor (~10 writers) so it comes after the cheap wins. C1 already shows events (Journey v0) so nothing is write-only; C4 completes the story once C2/C3 emit richer events. C5/C6 add convenience and hardening.

## 3. Tasks

**Parity rule (Part 6, D-28):** every task below ships its API *and* its UI slice *and* the permission check *and* a test that touches both. The exact route, screen, permission key and test per task are in the matrix in `06-ui-backend-parity.md` §3 (same task ids); a task whose matrix row has an empty cell is not done. Acceptance below is the behaviour, not the whole parity checklist.

### C1: Stop the loss (each item visible in the product)
| Task | Description | Size | Acceptance |
|---|---|---|---|
| C1-00 | Spine: `history_events` table + `emitStudentEvent` helper (+ `buildEventKey`, array-form builder). | M | Unit tests for key building and idempotent insert; helper works with `tx` and array form. |
| C1-01 | `AcademicTerm` table seeded from settings; Settings → Academic policy "Terms" table; `getAttendanceSummaryForTerm` reads it with constant fallback. | M | Editing a term in the UI changes the attendance summary range; missing row falls back. |
| C1-02 | `Attendance.updatedAt` + `AttendanceCorrection`; `markAttendance` hook; attendance page "Edited" marker, reason dialog and history popover. | M | Flip A→P writes one correction visible in the popover and Journey; first marking and no-op write none; original marker recoverable. |
| C1-03 | `AcademicPolicyRevision`; hook `updateGradeScale`/`resetToDefaults` (first audit entries); reason field and "Policy history" drawer in `ExamGradingSettings`. | M | Identical re-save creates no revision; a change creates one revision plus one audit row, visible in the drawer. |
| C1-04 | `StudentIdentityRevision`; widen `update()` before-state; audit inside the transaction; `StudentForm` reason field; `StudentIdentity` "Edit history". | M | Every editable identity field appears in a diff; NRB number never stored; failed audit rolls the update back. |
| C1-05 | Support-need end (`endedAt/endedReason/endedByUid`); `WelfareCard` "End this need" and "Past needs"; RESTRICTED events. | M | Ending keeps the row; active list excludes it; no welfare content in audit/event. |
| C1-06 | Audit atomicity for history-bearing writes; pending-action rejection/cancel to sync `log`; user role/claims/disable audit rows; user-management "History" via `AuditLogViewer`. | M | `user.role_changed`/`user.suspended` rows exist and show in the UI; audit and change commit or roll back together. |
| C1-07 | **Journey v0**: `GET /students/:id/journey` (keyset, domain permission filter) + flat list on the student page with "Load older" and domain chips. | M | Events from C1-02..05 appear; a role without a domain sees none of it; empty state for a new student. |

### C2: Results and documents that stay true
| Task | Description | Size | Acceptance |
|---|---|---|---|
| C2-01 | `TermResultRevision` + seal in `releaseTermEndResults`; write `releasedAt`, `currentRevisionId`; release UI states "sealed as version N". | L | Release creates rev 1; identical re-release is a no-op; changed content creates rev N+1 with reason. |
| C2-02 | Reopen: `unlockMarks` requires reason, emits `results.reopened`, marks documents STALE; Reopen dialog in `ResultsReleaseWorkflow`. | S | Reopen after release leaves all revisions intact; reason required. |
| C2-03 | Version history + compare endpoints; "Version history" and compare drawer in `StudentResultsView`. | S-M | Two revisions → compare shows the changed subject, class, scale used. |
| C2-04 | `StudentDocument` registry + `documentService.issue` (dedupe by `inputHash`, supersede, new R2 key each time); Journey Documents table; `ReportCardGenerator` returns the existing copy and offers Re-issue only when stale. | L | Two generate clicks with the same inputs return one document; a changed input supersedes and the old PDF stays downloadable. |
| C2-05 | Report card and transcript built from sealed revisions (class, form, teacher, scale, attendance, issue date, MANEB, annual outcomes); "mine" route and parent portal serve the CURRENT stored file; flags. | L | A term released in 2026 renders identically in 2027 after the class teacher, scale and the student's class change; transcript includes MANEB rows. |
| C2-06 | `sealLegacyReleasedTerms` dry-run + apply with **Data history → Jobs** card (only if OQ-01 says real data exists). | M | Dry run shows counts by confidence; apply is idempotent. |
| C2-07 | **Data history** settings section shell: Health card skeleton and the read-flag switches. | S | Toggling a flag switches reader behaviour; every action audited. |

### C3: Enrollment and lifecycle
| Task | Description | Size | Acceptance |
|---|---|---|---|
| C3-01/02 | `StudentEnrollment` + migration SQL (partial unique index, CHECK) and `enrollmentService` (admit, move, promote, repeat, exit, graduate, readmit) with events + audit in-transaction; Journey **chapters**; Move class / Exit / Readmit dialogs. | L | Two open episodes for one student rejected by the DB; per-operation unit + integration tests; promotion of 60 students stays inside the existing timeout. |
| C3-03 | Rewire the ~10 writers of `Student.classId/status`. | L | Grep test finds no direct writers; existing student/promotion tests green. |
| C3-04 | Per-student `outcome.recorded` events + audit rows in `commitPromotion`; `PromotionEngine` post-commit outcome list with "View journey" links. | S-M | Every promoted/repeated student has one event and one audit row per run, visible from the list. |
| C3-05 | Class roster as at: endpoint + date picker on the class page. | S | A past date shows the roster as then. |
| C3-06 | HINV-01/02, `DataQualityFinding`, **Data history → Findings** list with acknowledge/resolve, "Run checks now", dashboard attention badge. | M | Seeded mismatch produces a finding; fixing it auto-resolves; badge appears and clears. |
| C3-07 | `backfillEnrollments` dry-run + report + approve/apply UI (only if OQ-01 says real data exists); `EXCLUDE` constraint migration after a clean report. | M-L | Report has counts by confidence and the list of unresolved students; the constraint migration succeeds only with zero overlaps. |

### C4: Journey complete
| Task | Description | Size | Acceptance |
|---|---|---|---|
| C4-01 | `financeProjector` (whitelist, watermark on `postedAt`, per-student read-time catch-up) + Data history "Projection status" and "Run now". | M | Running twice yields the same events; a reversal links to its original; test asserts finance row counts and hashes unchanged; status shows lag. |
| C4-02 | Filters (domains, date range, chapter) with removable chips, counts and "Clear all". | S-M | Each control changes the request (spy test); paging stable under concurrent inserts. |
| C4-03 | "What changed" then-and-now disclosure on revised results and superseded documents. | S | Opens the compare view from C2-03. |
| C4-04 | "Reconstructed from records" marker and "Details removed on request" placeholder. | S | Backfilled rows show the marker; redacted rows show the placeholder. |
| C4-05 | View audit for RESTRICTED reads, surfaced in `AuditLogViewer` for admins. | S | Welfare-role read produces one listed audit row. |
| C4-06 | Performance check and index review. | S | Measured p95 under 300 ms for a seeded student with 500 events; `EXPLAIN` shows the index. Hills checks pass (Part 4 §3). |

### C5: Follow-ups and as-at
| Task | Description | Size | Acceptance |
|---|---|---|---|
| C5-01 | `FollowUp` + endpoints + Journey section + dashboard card + `Follow-ups` list page + close dialog + attention badge + risk-list "Create follow-up". | M-L | Create from the risk list, see it in My follow-ups, close with an outcome; no automatic creation from risk scoring. |
| C5-02 | Automatic triggers: `unlockMarks` → `DOCUMENTS_STALE`; exit → `EXIT_CLEARANCE`. | S | Reopen results creates a follow-up linking to the stale document; exit creates a clearance follow-up. |
| C5-03 | As-at student statement (`asAt`, optional "known by" time) + fee-view date picker + Journey "As at" header. | M | Statement at a past date equals the ledger-derived balance at that date for seeded data; "Other adjustments" row untouched. |

### C6: Adapters, integrity, retention
| Task | Description | Size | Acceptance |
|---|---|---|---|
| C6-01 | Staff and user adapters on the spine + `hr/[id]` and user-management "History". | M | A staff role change yields one event with before/after of those HR fields only, shown in History. |
| C6-02 | Asset adapter (condition/status/location) + asset detail "History" tab. | M | Custody episodes untouched; changes listed. |
| C6-03 | HINV-03..07 and the dedicated route `app/api/cron/history-integrity` (`guardCron`); findings list reused. | M | Each rule has a seeded-violation test; route rejects requests without the cron secret. |
| C6-04 | `historyRedactionService` + Data history "Redact student history" (type-to-confirm). | M | Redaction nulls payload, sets `redactedAt`, writes one audit row, leaves finance/results/enrollment dates intact; Journey shows placeholders. |
| C6-05 | `retentionReport()` + Data history "Retention report" table and CSV (dry-run only). | S | Counts match seeded data; no deletions possible from the UI. |
| C6-06 | Optional library/inventory read-only projections (only if the owner wants them in the story). | S-M | Same projector properties as finance. |

## 4. Rollout and rollback

- **Writes are always on** from the phase that adds them (additive tables). **Reads are flagged** with `settingsService` keys (Part 3 §16). Turning a flag off returns the previous behaviour with no migration.
- **Dark launch in C2:** build revisions and documents for a few weeks of real use with flags off, compare report card output from revision vs live for the **current** term (they must match when nothing changed), then flip the flag.
- **C3 cutover:** deploy `enrollmentService` and rewiring with HINV-01 reporting only; fix findings; then add the `EXCLUDE` constraint.
- **Rollback:** flags off; the additive tables remain and are ignored. Legacy columns (`Student.classId/status`, `reportCardKey`, `transcriptKey`) were never replaced, so they still hold the current truth.

## 5. Testing strategy

| Layer | What | Where |
|---|---|---|
| Pure unit | canonical JSON + `contentHash`; `buildEventKey`; as-at filtering; statement builder with `asAt`; backfill evidence ranking | `vitest --project unit` |
| Service integration | each hook is atomic (inject a failure after the business write and assert both roll back); idempotent re-run of projector/seal/backfill; promotion batch within timeout | `vitest --project integration` (owner runs against the test database) |
| Constraint tests | partial unique index, CHECK, `EXCLUDE` overlap rejection, redaction keeps shape | integration |
| Permission matrix | each role × each domain on the timeline API | integration |
| Finance non-interference | row counts and `FinancialAuditLog` hashes unchanged by projector runs | integration |
| UI | Hills checks (`pnpm hills:test`, `hills:contrast`, `hills:ratchets`), manual phone-width walkthrough | owner |
| Parity | per task: UI action → API call → stored row → UI shows it (component test with mocked API + service integration test using the same route); V-16 grep that no new route/service/control is orphaned | agent + owner |
| Regression guard | report card for a term released before a class/scale/teacher change renders the same after the change | integration (golden) |

Pre-merge commands the owner runs per phase (PowerShell, from the repo root; each phase's delta README repeats them with the exact task ids):

```powershell
pnpm install --frozen-lockfile
pnpm --filter web exec prisma validate
pnpm --filter web typecheck
pnpm --filter web lint
pnpm --filter web test:unit
pnpm --filter web test:integration
pnpm --filter web hills:logic-diff
pnpm --filter web hills:test
```

(V-12 confirms that the `--filter web` spellings match the root scripts before the first phase ships; the script names above are taken from `apps/web/package.json`.)

## 6. Acceptance for the feature as a whole

1. A report card or transcript for any released term is byte-for-byte reproducible from stored revisions and cannot change because a class, teacher or grading scale changed later.
2. Regenerating a document with unchanged inputs returns the same stored document; changed inputs supersede, and the old PDF is still reachable.
3. For every student, the class path is a gap-free, non-overlapping list of enrollment episodes, and the nightly integrity run reports zero open findings after backfill.
4. An attendance flip, a grading-scale edit, a role change, a support-need end and an identity edit each leave a durable, attributable record.
5. The Journey tab shows the student's story in chapters, respects the permission matrix, and answers within the performance budget.
6. No finance table or finance write path was modified (diff-checked).
7. A redaction request can be satisfied without breaking any report, and retention is reportable.

## 7. Risks

| Risk | Mitigation |
|---|---|
| C3 refactor misses a `classId` writer | Grep test + nightly HINV-01; ship reporting-only first. |
| Event insert in a transaction slows promotion | Batch `createMany`; chunk per class; measured acceptance test. |
| Backfill fabricates history | Evidence ranking, confidence labels, "no evidence → finding, not guess", owner-approved report before apply. |
| Scope creep into a workflow engine | Five follow-up triggers, no templates, no automation from risk. |
| Privacy exposure via timeline | Domain filter, RESTRICTED view-audit, params minimised, redaction tooling, staff-only v1. |
| Scheduler unavailable | Read-time projection; integrity route also runnable from an admin button. |
| Hills gate blocks logic changes | Declared in allowlist or scheduled outside Hills phases (checklist line). |

## 8. Owner checklist before C1 starts

1. Answer OQ-01 (is production data real?), OQ-02, OQ-03, OQ-05 in `DECISIONS.md` (defaults are written so you can reply "approve defaults").
2. Confirm which scheduler triggers frequent jobs (V-02).
3. Decide whether C1/C2 land inside or outside the current Hills phase (OQ-09).
4. Take a Neon branch/snapshot before the first migration reaches any shared database (standard practice; this plan does not run migrations itself).
