# IMP: running this plan in parallel

**This file wins** over any other file in this folder. Read [parallel-delivery](../parallel-delivery/README.md),
[OWNERSHIP](../parallel-delivery/OWNERSHIP.md), [CONTRACTS](../parallel-delivery/CONTRACTS.md) and
[step zero](../step-zero/README.md) first.

- **Start:** when step zero is on `main`. Wait for no other plan.
- **Migration block:** `202708…` with `_imp_`.
- **Older text:** "gate G0", "after <another plan's task>", "lane" and "register" notes in the task files are history.
  Student 360 and Historical Continuity are on `main`. Where a task needs another plan's work, use the contract.

## You provide
The import engine and screens, `createStudentRecord`, `MarksImportButtons`, `ParentFees`, `ParentLoans`, book copies.

## You use (an importer shows only when its writer reports `ready`)
`employmentService.createStaff`, `accountService.grantLogin`, `resolveSubject`, marks save (`MARKS_MERGE_SAFE`),
`importedResultService`, `manebResultService.saveUnverifiedBatch`, `attendanceMarkCore`, `classCore`, `findTimetableClash`,
`stockOpeningService`, `assetRegisterService`, lending rules, `enrollmentService`, `sendWithAllowance`, `eventOutbox`.

## Changes to the task files
| Task | Change |
|---|---|
| IMP-0.0 | Done by step zero |
| IMP-0.1 | Already moved to HR-0 T2 |
| IMP-0.3 | Library exports only; the MANEB panel moved to EXM |
| IMP-0.4 | Moved to EXM |
| IMP-2.4 | Columns are nullable and readers guarded (step zero B12). You add the check constraint, relax inputs, and build your own screen to fill missing details. Do not edit SIS student forms |
| IMP-2.7 | `sendWithAllowance({ cls: 'SECURITY', ceiling: 60 })` |
| IMP-3.1 | Put the buttons in the `MarksImportButtons` slot |
| IMP-4.2 | Brought-forward invoices: `paid` between 0 and `total`, balance = total − paid, one live invoice per student and term, no double booking with the accrual cutover. You may change only term-0 handling in the four FIN services; analytics term charts are AH's: record a request |
| IMP-5.1d | Library, parent and student loan views are yours. The "Damaged" dashboard figure goes under "After all plans merge" |
| IMP-5.1 | Call `computeDueDate`, `assertCanBorrow`, `capFine`; do not write your own rules |

## Join tests
One per importer that depends on another plan's writer.

## After all plans merge
Enable each importer whose writer is ready and run its join test. Add "Damaged" to the analytics library dashboard with AH's owner.

## Requests to other plans
