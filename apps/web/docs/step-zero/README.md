# Step zero: Implementation Plan

> **For agentic workers:** use superpowers:executing-plans or superpowers:subagent-driven-development, one task at a time.

**Goal:** Give every plan its own files to write in, so all plans can start together and merge without conflicts.

**Architecture:** Two merges. 0A adds registries, stubs, slots and migration markers. 0B moves existing code into
single-owner files and switches callers to the contracts. **No new feature and no change in behaviour**, except the fixes
in Task A1 and A2.

**Spec:** [parallel-delivery/README.md](../parallel-delivery/README.md), [OWNERSHIP.md](../parallel-delivery/OWNERSHIP.md), [CONTRACTS.md](../parallel-delivery/CONTRACTS.md)

**Size:** this is more than a page of signatures. 0B moves code that two or more plans would otherwise both edit, and it
touches many files. It is one reviewer's job done once, in place of repeated conflict resolution in eight branches.

## Global constraints

- One branch at a time: `step-zero/a`, merge, then `step-zero/b`, merge. No other branch is open except HR-0 Task 9.
- Moves are moves: do not improve code while moving it. Record faults you see in the owning plan's `00-PARALLEL.md`.
- All migrations are named `202701…` and only add or relax. Nothing is dropped or renamed.
- After each task: `pnpm typecheck`, unit tests and integration tests show no failure that was not in the A1 record.

## Review focus

- A moved route that loses its guard or rate limit: every moved handler keeps the same middleware, in the same order.
- A fragment that drops a role grant: the joined permission table must equal today's table.
- A notification sent inside a rolled-back transaction: `events.flush()` runs only after commit.
- A stub that offers an action it cannot do: every `ready=false` action has no button and no menu entry.
- A null reaching a PDF or SMS field after B10: screens and documents omit the line and never print "null".

## 0A: registries, stubs, migration markers

### A1: Test baseline
**Files:** `apps/web/src/server/__integration__/{corrections,goLive}.itest.ts`; create `apps/web/docs/parallel-delivery/test-baseline.md`.
- [ ] Run unit and integration suites. Record each failing test with its cause. The last log shows 21 unit and 25 integration failures.
- [ ] Fix the two files that hard-code fiscal year `2026/2027` periods, which are refused from 1 January 2027: derive the year from the current date.
- [ ] Fix what is cheap and clearly a test fault. Name an owning plan for every failure left.
- [ ] Commit.

### A2: Quality gate and CI
**Files:** the files the gate reports; create `.github/workflows/ci.yml`, `.gitattributes`.
- [ ] Run `pnpm --filter web hills:ratchets`, `hills:test`, `hills:contrast`. Fix the findings (the earlier audit named a status pill in `BudgetTab`, abbreviations and em dashes).
- [ ] Add `* text=auto eol=lf` and commit one normalisation on its own.
- [ ] CI runs typecheck, lint, unit tests and the hills gate on every pull request. Commit.

### A3: Registry fragments
**Files:** the registries listed in OWNERSHIP.md.
**Produces:** one fragment file per plan per registry, and an index that joins them. Public exports keep their names.
- [ ] Write the test first: `joined registry equals the snapshot taken before the split` for permissions, role grants, navigation, page access, settings keys, audit severity, daily jobs.
- [ ] Split. Each entry goes to the owner of its route or screen. Each plan owns its own `Permission` union and grants.
- [ ] Add one rule test: a permission name declared in two fragments fails. Commit.

### A4: Schema markers and empty routers
**Files:** `apps/web/prisma/schema.prisma`, `apps/web/src/lib/api-app.ts`, new route files.
- [ ] Append one block per plan: `// ===== <CODE> models =====`, with an unchanged line between blocks.
- [ ] Inside `Student`, `StaffProfile` and `Class`, add `// ===== rel:<CODE> =====` lines for relation fields.
- [ ] For every new route file named in any plan's API document, create an empty router and mount it with the auth the plan states. A test asserts each answers 404 to an unknown path.
- [ ] Commit. `prisma validate` passes.

### A5: Contract stubs, hooks and slots
**Files:** as listed in CONTRACTS.md.
- [ ] Create every contract with its "Before" body and its exact signature.
- [ ] One test per stub: it keeps today's result, or reports `ready: false`.
- [ ] Create each slot component (`export function X() { return null }`) and mount it on its host screen.
- [ ] Commit.

### A6: Shared screen pieces, first version
**Files:** `packages/shared/utils/format.ts`, `apps/web/src/components/shared/{QueryState,EmptyState,FormField,ReasonDialog,ConfirmDialog}.tsx`.
- [ ] `formatMoney(value, 'ledger' | 'summary')` writes `MWK` and wraps today's `formatMWK`; `formatDate`, `formatDateTime`, `plural`.
- [ ] Move `QueryState` and keep a re-export. Add `EmptyState` and `FormField`. Extend the existing `ReasonDialog`; give `ConfirmDialog` a `confirmLabel`.
- [ ] Tests: `formatMoney(18450000,'ledger') === 'MWK 18,450,000.00'`; `formatMoney(18450000,'summary') === 'MWK 18,450,000'`. Commit. PH owns these files afterwards.

## 0B: moves and switches

Each task: move, keep exports, run the existing tests unchanged, commit.

| Task | Change | Resulting owners |
|---|---|---|
| B1 | Split `routes/public.ts` into `public/{site,contact,newsletter,careers,placement-stats,maneb}.ts` | PH, COM, COM, HR, AH, EXM |
| B2 | Split `routes/calendar.ts` into an aggregator and one source file each for leave, holidays and exams | COM, HR, HR, EXM |
| B3 | Split `algoliaService` into core, `students/risk`, `staff`, `announcements`; `routes/algoliaAdmin.ts` calls these builders | IMP, AH, HR, COM |
| B4 | Move notification-preference routes out of `routes/settings.ts` and `routes/users.ts` | COM |
| B5 | Move HR and operations functions out of `analyticsService` and `reportService` into `analytics/{hrAnalytics,operationsAnalytics}`; move exam analytics functions out of `examService` into `analytics/examAnalytics` | HR, AIH, AH |
| B6 | Move `resolveScope` to `services/reportingScope.ts`; extract `attendanceMarkCore`; export `findTimetableClash`; extract `classCore` | AH, S0 |
| B7 | Add `packages/shared/utils/schoolTime.ts`; move `todayInMalawi` there and re-export it | all |
| B8 | Move every notification producer to `eventOutbox()`, naming events as communications `02-design` section 6 lists them, with the ids and dates a handler needs; add `cls` to every `sendEmail` call (`SECURITY` for resets and invitations, `PUBLIC` for contact, `PERSONAL` otherwise) | COM |
| B9 | Move every reader of term dates to `getTermWindow` | AH |
| B10 | Use `identityLines` in every PDF, email and print header | PH |
| B11 | Replace staff-status filters with the constants, following the "Status rule" table in HR-1 Task 10: headcount `EMPLOYED_STATUSES`; recipients, signatories, pickers and teacher assignment `REACHABLE_STATUSES`; cash-count witness stays `ACTIVE` | HR |

### B12: Relax columns that two plans need empty
**Files:** `schema.prisma`; `migrations/20270123000000_s0_optional_fields`; every file the compiler then reports.
This task also does HR-1 Task 10's guards in files HR does not own (its file list), so HR-1 changes only its own files.
**Produces:** nullable `StaffProfile.uid`, `.email`, `.role` (needed by HR-1) and nullable `Student.dateOfBirth`, `.district`,
`.guardianName`, `.guardianPhone`, `.guardianRelation` (needed by IMP-2.4).
- [ ] Write tests first: profile PDF, transcript, duplicate check, lifecycle, clearance and parent view each render or run for a student with all five fields null; staff lists and pickers skip a profile with no `uid`; a no-login staff member is indexed in search without error; an asset or library screen shows a no-login holder's name.
- [ ] Apply the migration and fix every type error with a guard. Change no input validation: the screens still require these fields.
- [ ] Commit. IMP-2.4 later adds the database check constraint and relaxes the inputs.

## Done when

- [ ] Both merges are on `main` and production migrations applied.
- [ ] A walk through each role's dashboard shows no visible change.
- [ ] For each file in OWNERSHIP.md that two earlier plans edited, only one owner now needs it. Record exceptions before plans start.
