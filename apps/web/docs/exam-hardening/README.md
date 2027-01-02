# Exams Hub hardening

> **Read [00-PARALLEL.md](00-PARALLEL.md) first.** It overrides anything below about start order, other plans and shared files.

For `apps/web/docs/exam-hardening/`. Written 26 December 2026 against `main` at `54d48b0`; **revised 30 December** to stay in step with the other plans (`main` is now `8727a5d`). No application code was changed.

**Read `docs/parallel-delivery/README.md` first:** who owns which file, migration date blocks, and what must land before what.

| File | Read it for |
|---|---|
| `01-audit-and-research.md` | Findings, proof, the GPT report check, sources |
| `02-decisions-and-design.md` | Choices and why, lifecycle, data model, migrations, questions |
| `03-screens-api-services.md` | Every screen, route and service affected, and who owns what |
| `04-tasks.md` | Working rules and tasks by phase |
| `repro/examAudit.repro.test.ts` | Seven tests that show the defects today |

## Order

| Step | Contains | Depends on | Date that matters |
|---|---|---|---|
| EX-01 | Full marks roster, first | Step zero | before Term 2 exams, March 2027 |
| Phase 0 | Urgent fixes | Step zero | before March 2027 |
| Phase 1 | Subjects, electives, rosters, marks page, workflow, grading rules (EX-20) | Phase 0 | |
| Phase 2 | Computation, publish, amendments, documents | Phase 1, HC-2 merged | before Term 3 results, July 2027 |
| Phase 3 | MANEB verification and correction | Phase 1; file upload comes from data import IMP-1.x and IMP-3.4 | before August 2027 |
| Phase 4 | Promotion | Phases 2 and 3 | before August 2027 |
| Phases 5 and 6 | Screens, analytics, proof | the above | |

## To run the reproductions

Copy the file to `apps/web/src/server/services/__tests__/`, then from `apps/web`:

`npx vitest run --project unit src/server/services/__tests__/examAudit.repro.test.ts`

They assert the current wrong behaviour, so they pass today and must be turned round as each fix lands.

The test setup needs `@testing-library/jest-dom`; it is already declared.

## What this plan owns for the others

| Thing | Who uses it |
|---|---|
| The exam roster and mark outcomes (`ExamMark`) | analytics completion figures (AH-3.1), data import exam-marks |
| All `/exams/*` routes, including their access scope | analytics (which supplies `reportingScope`, AH-2.1) |
| Publication (`termPublication`), including imported past results | data import IMP-6.3, parent portal, analytics |
| Saving grading scales (EX-20) | settings hardening's Assessment screen |
| MANEB verification and correction | data import MANEB importer |
