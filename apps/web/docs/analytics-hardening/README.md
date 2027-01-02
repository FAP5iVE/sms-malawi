# Analytics and reporting hardening

> **Read [00-PARALLEL.md](00-PARALLEL.md) first.** It overrides anything below about start order, other plans and shared files.

Plan for making Reports, dashboards and the services behind them correct enough to run a school on.
Written 26 December 2026 against `main` at `54d48b0`. **Revised 30 December 2026** to stay in step with the other plans (checked against `main` at `8727a5d` and `feat/student-360`). Plan only: no application code is changed by this folder.

**Read `docs/parallel-delivery/README.md` first.** It holds the shared rules: who owns which file, the migration date blocks and what must land before what.

| File | What is in it |
|---|---|
| [01-report-verification.md](01-report-verification.md) | Every finding and recommendation from the external (GPT) audit, checked against the code |
| [02-audit.md](02-audit.md) | Our own audit: strengths, defects the report missed, outside research |
| [03-decisions.md](03-decisions.md) | Owner decisions, engineering decisions with the options weighed, open questions |
| [04-data-and-services.md](04-data-and-services.md) | Migrations, shared services, the figure contract, permissions |
| [05-api-routes.md](05-api-routes.md) | Every analytics route and what happens to it (generated from the router source) |
| [06-screens.md](06-screens.md) | Every report, dashboard and analytics widget and what happens to it |
| [07-tasks.md](07-tasks.md) | Ordered tasks with files, steps and acceptance checks |
| [08-testing-and-release.md](08-testing-and-release.md) | Tests to write and the release gate |

## Read first

1. `03-decisions.md`
2. The phase you are about to build in `07-tasks.md`
3. `docs/hills/RULEBOOK.md` for any screen change
4. `docs/historical-continuity/07-parallel-delivery-contract.md` before touching attendance, students or `schema.prisma`

## Rules for whoever builds this

- One task at a time. One commit per task, message starting with the task id (for example `AH-1.2`).
- Branch per phase from current `main`: `analytics-hardening/ah-<phase>`. Only the owner merges to `main`.
- Reuse existing files. A new file is listed in the task that creates it; anything else needs a reason in the log.
- No deploy, no Neon branch change, no feature-flag change without the owner asking.
- The seed data is disposable. Do not write backfills or compatibility shims for it.
- Append to the log at the bottom of this file when a task is finished: what changed, what was checked, what is left.

## Who owns what

| Subject | Owner | What this plan may do |
|---|---|---|
| Enrolment ledger, lifecycle, student timeline, cases, Data checks page | Student 360 (`docs/student-360`), SIS-0 to SIS-5 built on `feat/student-360` | Call its services; contribute checks; never create a second copy |
| Term calendar table, result revisions, attendance corrections, grading policy history, as-at statement | Historical Continuity (`docs/historical-continuity`), HC-0 to HC-1.6 built on the same branch | Read; **AH-1.1 builds the one term function on its `AcademicTerm` table** |
| Exam roster and mark outcomes, `/exams/*` routes, publication, promotion | Exam hardening (`docs/exam-hardening`) | Read the roster for completion figures; no candidate table of our own |
| Calendar model and screens, including "no school" days | Communications (`docs/communications-hardening`) | Read `isNonSchoolDay` |
| Ledger, statements, ageing, payment accounts, finance flags | Finance (`docs/finance-hardening`) | Read; apply the same exclusions finance applies; no posting changes |
| Staff records and HR figures' definitions, one working calendar (HR-0 T10) | HR (`docs/hr-staff-360`) | HR-10 adds HR figures through our structure after AH-5; use its calendar for school days |
| Wording and format standards, `schoolTime.ts`, `format.ts`, `QueryState` | Production hardening (`docs/production-hardening`) | Use them; apply the standards to every screen this plan rebuilds |
| Theme and interface rules | Hills (`docs/hills`) | Follow |
| Figure definitions, thresholds, `reportingScope`, report screens, dashboards figures, the results-by-teacher view | **This plan** | Build |

## Phases

| Phase | Outcome | Depends on |
|---|---|---|
| AH-1 | Wrong numbers and broken reports fixed (no schema change) | Step zero |
| AH-2 | Teachers see only their classes; one definition of "needs attention" | AH-1.1 |
| AH-3 | Past terms stop changing when pupils move (schema) | AH-1.1; AH-3.1 also needs exam hardening EX-12; AH-3.3 school days are complete only after communications task 3.1 |
| AH-4 | One reporting API with a described figure contract | AH-1 to AH-3 |
| AH-5 | Reports page and dashboards rebuilt on that contract | AH-4 |
| AH-6 | Exports, privacy and speed | AH-4 |
| AH-7 | Release gate | all |

`AH-2.1` (`reportingScope`) is needed early by exam hardening EX-07: build it in the first round.

## Log

| Date | Task | Result |
|---|---|---|
| 2026-12-26 | Planning | Audit and plan written. No application code changed. Tests not run (no dependencies in the planning environment). |
| 2026-12-30 | Cross-plan sync | `ExamCandidate` dropped (exam roster used instead); `placementPort` and the calendar column moved to their owners; term dates now read HC's `AcademicTerm`; attendance floor uses one setting; money is MWK (owner's rule of 28 December); PH P0-3, P0-4 and ACC-3.2 folded in. Plan text only. |
