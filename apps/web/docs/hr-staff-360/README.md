# HR and Staff 360: hardening plan

> **Read [00-PARALLEL.md](00-PARALLEL.md) first.** It overrides anything below about start order, other plans and shared files.

Written 26 and 27 December 2026 against `main` at `54d48b0`; **revised 30 December 2026** to stay in step with the other plans (checked against `main` at `485b606`, `feat/student-360` and `hc/3-change-history`). Documentation only: nothing here has been built.

**Read `docs/parallel-delivery/README.md` first:** who owns which file, migration date blocks, and what must land before what.

## Read in this order

| File | What it settles |
|---|---|
| `01-decisions.md` | Owner decisions, design decisions with what was weighed, non-goals, what still needs a person to confirm |
| `02-data-model.md` | Every table, column, constraint and migration |
| `03-rules.md` | Error codes and every business rule with its numbers |
| `04-permissions-and-api.md` | Who may do what, every endpoint and its service function |
| `05-screens.md` | Every screen, new and changed |
| `06-coverage.md` | Every existing file that touches staff data, and every audit finding, mapped to a phase |
| `plans/HR-0` to `HR-10` | The work, task by task |

If a plan and a spec disagree, the spec wins; say so and stop.

## Phases

| Phase | Delivers | Needs | Migration |
|---|---|---|---|
| HR-0 | Safety fixes on today's tables: role grants, own-record block, leave under simultaneous use, leaver access, tax bands, holidays | step zero (task 9, tax bands, needs nothing) | none |
| HR-1 | Permanent staff record with contracts and assignments, optional login, new staff screens | HR-0; HC-3 (on `main`, was with G0); production hardening F-2 to F-4 | yes |
| HR-2 | Staff documents, one teacher rule | HR-1 | yes |
| HR-3 | Leave ledger, policies, half days, certificates | HR-2 | yes |
| HR-4 | Two-person pay changes, payroll pays only the employed | HR-3 | yes |
| HR-5 | Scheduled exit, access cut-off, rehire | HR-4 | yes |
| HR-6 | Staff register and lesson cover | HR-5 | yes |
| HR-7 | Appraisals, promotions, transfers | HR-4 | yes |
| HR-8 | Discipline and grievance | HR-5 | yes |
| HR-9 | Recruitment, public careers page, joining checklist | HR-5 | yes |
| HR-10 | Alerts, reports, retention, release proof | all | yes |

Build in number order. HR-7, HR-8 and HR-9 do not depend on each other, but they share registries (permissions, audit actions, route mounts), so build them one at a time.

**HR-0 Task 9 (tax bands) ships first, alone.** The rest of HR-0 starts after step zero.

## Before you merge a migration

**Merging to `main` runs `tools/migrate-deploy.mjs` against production.** From HR-1 on, the migrations drop columns and tables and add required columns without filling old rows. That follows U-08 (the data is disposable), and it means:

1. Confirm the target database holds nothing you need.
2. Reset it before the HR-1 merge. A database that still has staff rows will fail the migration part-way.
3. If real staff records have been entered by then, stop: the plan needs a backfill step that it does not have.

**These migrations, like exam hardening's, must all be on `main` before any real data is entered or imported.**

## Seed and script files

`scripts/` is ignored by git, so the seed scripts and the security-document generator exist only on the owner's machine. They could not be read or updated here.

- After HR-1, `pnpm --filter web seed:*` will not match the new model. Update the seeds or leave them unused.
- `pnpm --filter web docs:security` only works where that script exists. Where a plan says to run it, the owner runs it.

## Rules for every task

- **One task at a time, one agent.** Test first, watch it fail, make it pass, commit.
- **Do not push to `main`.** Work on a branch per phase (`hr/0-safety`, `hr/1-employment`, ...).
- **No new packages.**
- **Permissions** are checked with `requirePermission`, never a role list. A screen never offers what the server refuses.
- **Own record:** nobody approves, pays, reviews, disciplines, exits or promotes themselves. The super user is not an exception.
- **Money** uses `lib/decimal` and the existing finance controls (`runFinancialTransaction`, `recordFinancial`, claim-then-write). Days of leave are decimals, never floats.
- **Dates** that are calendar days are `@db.Date` and compared as `YYYY-MM-DD` in Malawi time.
- **Concurrency:** every write that reads then decides takes `lockStaff` or claims the row, and has a test that runs it at the same time as itself.
- **Errors:** `HrError` with a code from `03-rules.md`. No database text reaches the browser.
- **Audit:** every change writes an entry in the same transaction. No pay, bank, national ID, health or case text in it.
- **Screens** follow `docs/hills/RULEBOOK.md`: status as coloured text with a dot (no pills), sentence case, paging with `ListPager`, 44px targets on phones, loading, empty and error states. No cards inside cards. No stored codes such as `FIXED_TERM` on screen.
- **A task is done** when its own tests and the tests of the files it changed pass, and a screen it changed was opened at 390px and 1280px.
- **Phase gate.** A phase often changes the database in its first task and moves the code that reads it in later ones, so the branch may not typecheck in between. Before the branch is merged, all of these pass: `typecheck`, `lint`, `test`, `test:integration`, `build`, `hills:ratchets`, `hills:contrast`; `hills:inventory` is regenerated if handlers changed. Nothing is merged before that. Because `main` migrates the production database, a phase is merged whole or not at all.

## Running the checks

```bash
pnpm --filter web typecheck
pnpm --filter web lint
pnpm --filter web test
TEST_DATABASE_URL=postgresql://... pnpm --filter web test:integration
pnpm --filter web hills:ratchets
pnpm --filter web hills:contrast
```

If the executor cannot run Prisma (the engine download is blocked in some agent workspaces), it gives the owner the exact PowerShell commands and does not report the task as verified.

## Living beside the other plans

| Plan | Rule |
|---|---|
| Historical Continuity (`docs/historical-continuity`) | Its parallel delivery contract wins. HC owns staff audit reading and the staff History tab; HR adds fields to HC's whitelist and builds no second reader. HC-3 is built and mounts staff history at `/hr/:id/history`: HR-1 moves that mount to `/hr/staff/:id/history`. HR uses `server/services/hr/**`, which HC never touches. HC adds no permission keys; HR does. |
| Student 360 (`docs/student-360`) | No shared tables. Shared registries (`schema.prisma`, `ACTION_SEVERITY`, permissions, route mounts) each get an HR block headed `// ===== HR: staff 360 =====`, appended at the end. |
| Finance Hardening (`docs/finance-hardening`) | Implemented; its controls stay. HR-0 Task 9 and HR-4 touch payroll inputs only: every existing finance test must still pass. Approval, lock, disbursement and posting do not change. |
| Hills theme (`docs/hills`) | Looks only, and it freezes server folders for theme work. HR is ordinary non-Hills work: no allowlist entries. New screens obey the rulebook. |
| Guardian portal | A staff member who is also a parent has a separate parent account. HR never changes a parent account. |
| Production hardening | Owns `schoolTime.ts`, `format.ts`, `QueryState`, `EmptyState`, `FormField`, `ReasonDialog` (F-2 to F-4). HR uses them and keeps only its enum labels. HR applies the wording standards to its own screens. |
| Settings hardening | Owns the settings shell and registry. HR's panels (departments, leave policies, holidays, attendance) live inside it; every new key names its reader. Staff self-service of HR details is **My HR**; `/settings/profile` holds account matters and links there. Address columns are added in HR-1. |
| Communications | The only sender. Every HR notice or email goes through `enqueue`; HR never calls push or email directly. |
| Data import | Loads staff through `employmentService.createStaff` (record first, no login) and gives logins through `accountService`. It no longer uses placeholder account IDs. |
| Assets | `custodyService.openObligations` feeds the exit clearance. A department's head approves asset requests only; HR does not use it for leave or appraisal (U-07). |
| Analytics | Owns the reports page, panels and dashboard layout. HR-10 adds its figures through analytics' structure, after AH-5. |
| Privacy notice | Production hardening P0-6 adds the staff and applicant wording. |

Migration folders use this plan's block, `202710…` with `_hr_` (`20271001000000_hr_employment_backbone` for HR-1, `…02…` for HR-2 and so on).

## Before go-live

The items in `01-decisions.md` section 6 were decided on 30 December 2026. This plan is research and engineering, not legal advice.
