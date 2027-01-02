# AIH: running this plan in parallel

**This file wins** over any other file in this folder. Read [parallel-delivery](../parallel-delivery/README.md),
[OWNERSHIP](../parallel-delivery/OWNERSHIP.md), [CONTRACTS](../parallel-delivery/CONTRACTS.md) and
[step zero](../step-zero/README.md) first.

- **Start:** when step zero is on `main`. Wait for no other plan.
- **Migration block:** `202707…` with `_aih_`.
- **Older text:** "gate G0", "after <another plan's task>", "lane" and "register" notes in the task files are history.
  Student 360 and Historical Continuity are on `main`. Where a task needs another plan's work, use the contract.

## You provide
`custodyService.openObligations`, clearance obligation provider, `stockOpeningService` and `assetRegisterService` (`ready=true`),
items-held slots on student and staff profiles, the `SupplierPaymentDetails` mount on the supplier screen.

## You use
`eventOutbox` (never send directly), `EMPLOYED_STATUSES`, `identityLines`, the shared screen pieces.

## Changes to the task files
| Task | Change |
|---|---|
| AIH-0.1 | The shared test baseline is step zero. Still turn your `evidence/repro.spec.ts` into tests |
| AIH-4.3 | Procurement gets its own page; remove its one entry from `finances/page.tsx` and nothing else there. `SupplierInvoicesTab` three-way match is FIN's file: record a request |
| AIH-8 | `analytics/operationsAnalytics`, asset register logic and `OperationsPanels` are yours now (moved out of analytics by step zero), with their error states |
| AIH-9 | Clearance through `clearanceObligations`; HR exit calls `openObligations`. Do not edit SIS or HR services |
| AIH-3.1 | `Department.headStaffId` is your column; the departments screen is HR's: record a request for the picker |

## Notes
Keep HC-3.4's asset history endpoint and tab, fed by your events. Import writes opening stock through your services; IMP
must not import `inventoryService`, which you delete. From Historical Continuity: assets created by procurement have no
"Added to the register" history line; add it.

Keep the supplier payment-details endpoints in `routes/procurement.ts` (list, add, approve, retire): FIN builds the screen on them and you mount `SupplierPaymentDetails` on the supplier screen.

## Join tests
Exit refused while items are held (HR); import creates items and opening stock (IMP).

## After all plans merge
Remove any compatibility reads of the old asset and stock columns.

## Requests to other plans

**Proof files** end in `.txt` so that the app build does not compile them. Drop the `.txt` when you copy one into a test folder.
