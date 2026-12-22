# Part 5: Roadmap, tasks, testing and owner checklist

[CHANGE TYPE]: MODIFY (Revision 3, 22 Dec 2026: phases C1..C6 of Revision 2 are replaced by **HC-0..HC-4 plus integration tasks INT-1..8**, designed to run **in parallel** with Student 360's SIS-0..7; see Part 7). **Plan only.** Nothing is built. Sizes are relative (S ≈ one focused session, M ≈ two to three, L ≈ four or more), including tests; planning estimates, not commitments.

---

## 1. Two lanes, one go-live

```
 Lane S (Student 360, already started):  SIS-0 ─ SIS-1 ─ SIS-2 ─┬─ SIS-3 ─ SIS-4 ─ SIS-5 ─ SIS-6 ─ SIS-7
                                                                │
 Lane H (this plan):   HC-0 ─ HC-1 (1.1-1.6) ─ HC-2 (2.1-2.4) ─ HC-3 (3.1-3.4) ─ HC-4        (no waiting on lane S)
                                                                │
 Joined by (second finisher executes): INT-1 timeline · INT-2 identity seam · INT-3 data checks · INT-4 tab mounts
                                       INT-5 placements · INT-6 retention · INT-7 support-need filter · INT-8 acceptance
```

- **Parallelism is real:** no HC task requires a Student 360 task, and no Student 360 task requires an HC task (checked table by table and function by function in Part 7 §5). The few shared functions are split by region and protected by a seam test.
- **Go-live gate** = *what is lost forever if it is not captured before the first real record?* For HC that is **HC-0 to HC-3 and INT-2** (the identity seam must be live). Student 360 applies the same logic to its ledger (SIS D-02: strict from the first record), so the combined gate is: **SIS-0..SIS-2 (its call) + HC-0..HC-3 + INT-2**. HC-4, INT-1, 3-8 can follow go-live; the data they display is already being captured.

## 2. Ground rules (inherited from the repo and the owner)

1. **One task at a time per session; no parallel agents inside a session.** Parallelism here means two separate sessions working on two lanes, never two tasks in one session.
2. Only the owner pushes to `main`. Merging to `main` runs `tools/migrate-deploy.mjs` on production: **no production migration or deploy is authorised by this plan**; each migration PR is reviewed on its own.
3. Nothing destructive unless the owner's message asks and names the target.
4. Never print or commit `.env` or `service-account.json`; never commit `AGENTS.md`/`CLAUDE.md` created by `next dev`.
5. Prisma engine download is blocked in the agent workspace: Prisma client and database work is verified by the owner on Windows PowerShell; the agent supplies copy-ready commands.
6. **Gates (HD-18):** ordinary feature work, not Hills. No allowlist entries; record `hills:inventory:check` and `hills:ratchets` before and after each task; `hills:test` and `hills:contrast` must pass.
7. Finance is read-only for this feature. P9 repair owns finance corrections. The eight finance integration tests that create students directly are untouched.
8. **Parity (HD-20):** each task ships API + UI + permission + test together; the PR carries its row from `06-ui-backend-parity.md`.
9. **Lane discipline (Part 7 §4):** only HC-owned files and the marked regions; `// HC-SEAM:<id>` lines on every edit inside a Student 360 region; `history/seams.test.ts` and `history/noCrossImports.test.ts` green before every merge.
10. **Delivery format (owner preference):** delta zip of only changed/new files, README and MANIFEST, complete setup steps.

## 3. Phase map

| Phase | Theme | Closes | Size | Needs from Student 360 |
|---|---|---|---|---|
| **HC-0** | Scaffolding, contracts, seam tests | (enables the rest) | S | none |
| **HC-1** | Capture foundations: terms, attendance, grading policy, identity, support needs, atomic audit | H-04, H-11, H-14, HX-01, HX-02, HX-09, H-03 (part) | L | none (HC-1.4 shares one function, §4) |
| **HC-2** | Results and documents that stay true | H-07, H-08, H-09, H-10, HX-05, HX-06 | L | none (reads publication only through the existing code) |
| **HC-3** | Staff, user and asset change history | HX-03, HX-07, HX-08 | M | none |
| **--- GO-LIVE GATE (with INT-2 and SIS-0..2) ---** | | | | |
| **HC-4** | As-at student statement | H-13 | S-M | none (class line optional) |
| **INT-1..8** | Joining the lanes | H-01, H-16 (HC part), retention, checks | S each | the Student 360 task each names |

Audit findings closed by Student 360 instead (not repeated here): H-05, H-17 (SIS-2 ledger and lifecycle), H-01/H-16 story and tabs (SIS-6), H-18 (SIS-5 cases), H-02 and H-06 dropped (Part 1).

## 4. Tasks

### HC-0: Scaffolding (S, no behaviour change)
| Task | Description | Acceptance |
|---|---|---|
| HC-0.1 | Create `services/history/` with `contracts.ts` (types for `TimelineEvent`, `IntegrityCheck`, `RetentionContribution`), `ports.ts` (`PlacementReader` + default implementation), empty `timelineSources.ts`, `integrityChecks.ts`, `retention.ts` | Type-checks; default port returns `TermResult.classId` for a seeded term and `null` when nothing is known |
| HC-0.2 | Tests `history/seams.test.ts`, `history/noCrossImports.test.ts`, `history/supportNeedReaders.test.ts` (initially green because there are no seams yet and `activeSupportNeedWhere` has no callers) | Tests run in `test:unit`; each fails when a seeded violation file is added |
| HC-0.3 | `IMPLEMENTATION-LOG.md` in this folder; HV-checks recorded as the first entry; schema block markers in `schema.prisma` | Log exists; markers present |

### HC-1: Capture foundations (each item visible in the product)
| Task | Description | Size | Acceptance |
|---|---|---|---|
| HC-1.1 | `AcademicTerm`; `GET/PUT /settings/academic-terms`; "Terms" table in `AcademicPolicySettings`; `getAttendanceSummaryForTerm` reads it (`HC-SEAM:att-range`) with constant fallback | M | Editing a term in the UI changes the attendance summary range; a year with no rows falls back; overlapping terms are rejected |
| HC-1.2 | `Attendance.updatedAt` + `AttendanceCorrection`; upsert-loop hook (`HC-SEAM:att-upsert`); 422 `REASON_REQUIRED`; attendance page "Edited" marker, reason dialog, per-day popover | M | Flip A→P on a past day requires a reason and writes one correction shown in the popover; same-day flip needs none; first marking and no-op re-save write none; original marker recoverable |
| HC-1.3 | `AcademicPolicyRevision`; hook `updateGradeScale`/`resetToDefaults` (first audit entries); reason field and "Policy history" drawer in `ExamGradingSettings` | M | Identical re-save creates no revision; a change creates one revision plus one audit row, visible in the drawer |
| HC-1.4 | `StudentIdentityRevision`; `identityHistory.captureInTx`; wrap in `studentService.update` (`HC-SEAM:identity`); `IdentityEditHistory` in `StudentIdentity` | M | Every editable identity field appears in a diff; NRB number never stored; a status-only/class-only edit writes none; injected audit failure rolls the update back |
| HC-1.5 | Support-need end (`endedAt/endedReason/endedByUid`); `endSupportNeed` + route replacing DELETE; `activeSupportNeedWhere` applied to existing readers; `WelfareCard` "End this need" and "Past needs" | M | Ending keeps the row; active lists exclude it; past list shows it; no welfare text in audit |
| HC-1.6 | `pendingActionService` rejection/cancel audit via synchronous `log` | S | Entries remain visible in the Approvals page as before; no `logAsync` caller remains on a history-bearing path |

### HC-2: Results and documents that stay true
| Task | Description | Size | Acceptance |
|---|---|---|---|
| HC-2.1 | `TermResultRevision`; `sealClassResults` in `releaseTermEndResults` (self-repairing); write `releasedAt`, `currentRevisionId`; `unlockMarks` atomic with required reason; `computeTermResults` released-class guard; `ResultsReleaseWorkflow` "Sealed as version N" and Reopen dialog | L | Release creates v1 for every student; re-pressing Release changes nothing; reopen without a reason is rejected; revised content creates v2 with the reopen reason; manual recompute of a released class is 409 |
| HC-2.4 | `reportCardFromRevision` and `transcriptFromRevisions`; early dispatch seams (`HC-SEAM:reportcard`, `HC-SEAM:transcript`); MANEB class from the placement port; "Provisional" label for unreleased | L | A term released in 2026 renders identically in 2027 after the class teacher, scale and the student's class change; transcript includes MANEB rows and outcomes; a released term with no revision returns 409 |
| HC-2.3 | `StudentDocument` + `documentService.issue` (dedupe by `inputHash`, supersede, new R2 key each time); `GET …/documents`; `ReportCardGenerator`/transcript action return the existing copy and offer Re-issue when outdated; "mine" routes serve the stored copy (`HC-SEAM:doc-serve`); pointers kept | L | Two generate clicks with identical inputs return one document; changed inputs supersede and the old PDF stays downloadable; transcript dedupes despite having no year/term |
| HC-2.2 | Version list + compare endpoints; `ResultVersionHistory` mounted in `StudentResultsView` (`HC-SEAM:ui-versions`) | S-M | Two revisions → compare shows the changed subject, class and scale used |
Recommended order inside HC-2: **2.1 → 2.4 → 2.3 → 2.2** (documents need the revision ids; versions UI is independent after 2.1).

### HC-3: Staff, user and asset history
| Task | Description | Size | Acceptance |
|---|---|---|---|
| HC-3.1 | `auditService.queryByEntityPage`; `entityHistoryService` with per-subject whitelists; `EntityHistoryList` component | M | Keyset paging stable under concurrent inserts; a seeded audit row with a pay field never appears in the projection |
| HC-3.2 | `userManagementService` audit rows (create, role, claims, disable/enable) with before/after; `user-management` History tab | M | A role change and a suspension appear in History; provider failure writes no row |
| HC-3.3 | `hrService` before/after for HR fields; `hr/[id]` History tab | M | One edit → one entry with before/after of those fields only; salary/bank/national-ID absent |
| HC-3.4 | `assetService` before/after for condition, status, location; asset detail History tab | S-M | Custody episodes untouched; changes listed |

### HC-4: As-at statement
| Task | Description | Size | Acceptance |
|---|---|---|---|
| HC-4.1 | Statement builder `asAt`; route param; date picker in the fee/statement view | M | Statement at a past date equals the ledger-derived balance at that date for seeded data; "Other adjustments" untouched; class line hidden when unknown |

### INT: joining the lanes (executed by the second finisher; each is S)
| Task | Ready when (Student 360 side) | Acceptance (detail in Part 7 §7) |
|---|---|---|
| INT-1 | SIS-6.1 merged | Five HC sources and chapter 9 appear in the Story tab with correct permissions |
| INT-2 | SIS-2.5 merged (verify seam; part of the **go-live gate**) | Identity edit writes one revision + one audit row; status change writes none |
| INT-3 | SIS-0.1 merged | IC-15..18 on the Data checks page |
| INT-4 | SIS-6.2/6.3/6.4 and the Overview merged | HC components render inside the tabs under the tab's permission |
| INT-5 | SIS-2.2 merged | Report card class comes from the ledger when it differs |
| INT-6 | SIS-7.1 merged | HC rows in the retention report and runbook |
| INT-7 | SIS-6.4 merged | Support-need grep test green; Care tab shows active and ended needs separately |
| INT-8 | all of the above | "One student story" test (Part 7 §9) passes |

## 5. Rollout and rollback

- **No flags, no dark launch.** There is no earlier behaviour to protect and no data to compare. Report cards and transcripts read sealed revisions from the first release.
- **Each migration PR stands alone**, replays on an empty database, and is order-independent of Student 360's migrations.
- **Before go-live** rollback = revert the PR and reset the database. **After go-live** forward-fix only, with the normal additive migration discipline restored.

## 6. Testing strategy

| Layer | What | Where |
|---|---|---|
| Pure unit | canonical JSON + `contentHash`; Blantyre same-day rule; `scopeKey`/`inputHash` building; whitelist projection; as-at filtering; timeline source shape (copy of the SIS §9 type) | `vitest --project unit` |
| Service integration | each hook is atomic (inject a failure after the business write and assert both roll back): attendance correction, identity revision, policy revision, seal, unlock, support-need end, user/staff/asset audit; seal self-repair; document dedupe incl. transcript | `vitest --project integration` (owner runs against the test database) |
| Constraint tests | unique `(termResultId, contentHash)`, unique document key, terms unique per year/term | integration |
| Replay | `prisma migrate reset` on a throwaway local database reaches the last migration | owner (PowerShell, below) |
| Permission matrix | each role × each endpoint and tab; no HC response contains welfare text, NRB values or pay fields | integration |
| Finance non-interference | no finance file in the diff; the eight finance integration tests pass unmodified | integration |
| Regression golden | report card for a term released before a class/scale/teacher change renders the same after | integration |
| UI | `hills:test`, `hills:contrast`, before/after of inventory/ratchets, 360 px walkthrough | owner |
| Parity | per task: UI action → API call → stored row → UI shows it; V-grep that no new route/service/control is orphaned | agent + owner |
| **Lane tests** | seam, no-cross-import, support-need readers, timeline-source contract, integrity checks (Part 7 §9) | unit |
| **Cross-lane** | "One student story" (INT-8) | integration, owner |

Pre-merge commands per task (PowerShell, from the repo root; each delta README repeats them with the exact task ids; HV-17 confirms the script names against `apps/web/package.json`):

```powershell
pnpm install --frozen-lockfile
pnpm --filter web exec prisma validate
pnpm --filter web typecheck
pnpm --filter web lint
pnpm --filter web test:unit
pnpm --filter web test:integration
pnpm --filter web hills:test
pnpm --filter web hills:contrast
```

Replay check for a migration PR, **local/throwaway database only, never a shared or production database** (this wipes the database it points at):

```powershell
# confirm DATABASE_URL points at your LOCAL throwaway database first
pnpm --filter web exec prisma migrate reset --force --skip-seed
pnpm --filter web exec prisma migrate status
```

## 7. Acceptance for the feature as a whole

1. A report card or transcript for any released term is reproducible from stored revisions and cannot change because a class, teacher or grading scale changed later.
2. Regenerating a document with unchanged inputs returns the same stored document; changed inputs supersede, and the old PDF stays reachable.
3. An attendance flip, a grading-scale edit, a role change, a staff HR change, an asset condition change, a support-need end and an identity edit each leave a durable, attributable record that a person can see in the product.
4. With both lanes merged and the INT tasks done, the Story tab shows those moments under the right chapters, respects the role matrix, and the Data checks page reports IC-15..18.
5. No finance table or finance write path was modified; the existing finance tests pass untouched.
6. No automatic deletion anywhere; HC tables follow Student 360's retention rules.
7. Either lane can be reverted without breaking the other (Part 7 §8).

## 8. Owner checklist

**Before HC starts**
1. Run the database reset (you said you are doing it); confirm the database is empty and `prisma migrate status` is clean.
2. Paste the **handoff note** (Part 7 §10) into the Student 360 session.
3. Decide who executes the INT tasks (default: the session that finishes second).

**Before go-live (after HC-3 and INT-2)**
4. Enter the academic terms for the current year (Settings → Academic policy → Terms).
5. Compliance review with counsel (consent for children's data, rectification/erasure handling, archiving): shared with Student 360's retention work; a school policy step, not a build gate.
6. Smoke test: mark and correct attendance, edit a phone number, release results, reopen with a reason and re-release, issue a report card twice, change a grading scale, change a user's role, edit a staff job title, change an asset's condition: each should appear on its screen as described in Part 4.
