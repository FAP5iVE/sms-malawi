# Data import: audit and implementation plan

> **Read [00-PARALLEL.md](00-PARALLEL.md) first.** It overrides anything below about start order, other plans and shared files.

Target folder in the repo: `apps/web/docs/data-import/`. Branch: `feat/data-import`.
Checked against `main` of FAP5iVE/sms-malawi, late December 2026; **revised 30 December** to stay in step with the other plans (`main` `8727a5d`). Assumption from the owner: no real data exists, the seed is disposable.

**Read `docs/parallel-delivery/README.md` first:** who owns which file, migration date blocks, and what must land before what.

| File | What it holds |
|---|---|
| 00-audit.md | GPT report checked claim by claim, my own findings, strengths |
| 01-decisions.md | Choices made, what was rejected, what you still need to answer |
| 02-architecture.md | Flow, tables, migrations, upload safety, limits |
| 03-api-services.md | Every endpoint, service and existing file that changes |
| 04-screens.md | Every screen, component, state and line of copy |
| 05-importers.md | Each importer: columns, checks, write path, undo |
| 06-tasks.md | Ordered task directions with acceptance checks |
| 07-testing-and-parallel-work.md | Tests, release gate, fit with the other plans |
| 08-book-copies.md | Per-copy library records and loans |

## Confirmed by the owner
Student fees move as balances at a cutover date. Former students may have blank date of birth and guardian details. Library tracks each copy.

## Do these first
`IMP-0.2` (upload can exhaust memory) is a fault in the app as it is now and depends on nothing else here. The role fault (HR can create an admin) is fixed by the HR plan's HR-0 T2.

## Rules for whoever implements (person or agent)
1. Read the file you change before changing it. This plan names files and functions; line numbers drift.
2. The repo is the authority. The `school-erp-*` skill files describe Auth.js, multi-tenancy and other things this repo does not have. Do not follow them where they differ.
3. One write path: an importer calls the same service rule as the screen. Never a second copy of a business rule.
4. No new paid service and no new npm dependency without the owner's yes.
5. No placeholder screens, `TODO` handlers, mock data or disabled buttons for later. A task ships whole or stays on its branch.
6. UI follows `docs/hills/RULEBOOK.md`.
7. Each task ends with tests run and their real output recorded in `IMPLEMENTATION-LOG.md`, including what could not be run.
