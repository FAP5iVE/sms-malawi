# AH: running this plan in parallel

**This file wins** over any other file in this folder. Read [parallel-delivery](../parallel-delivery/README.md),
[OWNERSHIP](../parallel-delivery/OWNERSHIP.md), [CONTRACTS](../parallel-delivery/CONTRACTS.md) and
[step zero](../step-zero/README.md) first.

- **Start:** when step zero is on `main`. Wait for no other plan.
- **Migration block:** `202706…` with `_ar_`.
- **Older text:** "gate G0", "after <another plan's task>", "lane" and "register" notes in the task files are history.
  Student 360 and Historical Continuity are on `main`. Where a task needs another plan's work, use the contract.

## You provide
`getTermWindow` (AH-1.1), `resolveScope`, assignment recipients through `onAssignmentPosted` and `onPlacementChanged`.

## You use
`membersOfClass`, `getWorkingCalendar`, `getNonSchoolDays`, `getExamCompletion`, `publishedResults`, `EMPLOYED_STATUSES`,
`enrollmentService.classForPeriod` (on `main`), the shared screen pieces.

## Changes to the task files
| Task | Change |
|---|---|
| Gate G0 | Done |
| AH-1.1 | Change the body of `getTermWindow` only; every reader already calls it. ACC deletes the old setting keys |
| AH-1.5 | Departures: read HR's fields; do not add staff columns |
| AH-1.7 | `HrPanels` moved to HR-10, `OperationsPanels` to AIH-8 |
| AH-3.1 | Moved to EXM: call `getExamCompletion` |
| AH-3.2 | Write recipients through the hooks; do not edit `assignmentService` or `enrollmentService` |
| AH-3.3 | The calendar "no lessons" field is COM's; read it through `getNonSchoolDays` |
| AH-4.1 | Skip the `hr` and `operations` domains (HR and AIH own those routes and files) |
| AH-4 | Deleting the `useClassAnalytics` hook is yours; EXM deletes only its route |
| AH-5.4 | Dashboard slots belong to their owners; lay them out, do not edit them |
| AH-6.2 | `routes/public/placement-stats.ts`; `PUBLIC_MIN_GROUP = 10` |
| AH-2.3 | The teacher view moved here from production hardening (its Part 6 guide) |

## Join tests
Completion matches the exam roster; attendance rate excludes non-school days; reports match operations figures.

## After all plans merge
Check each figure has one definition across your reports, HR panels and operations panels.

## Requests to other plans
