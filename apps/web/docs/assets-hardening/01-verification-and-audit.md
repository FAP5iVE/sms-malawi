# Verification and independent audit

Baseline `54d48b0`. Audited 26 Dec 2026.

## Method

- Read the services, routes, schemas, models, screens, hooks, permissions, approval adapters and neighbouring plans.
- Applied all 90 migrations to an empty Postgres 16. All applied cleanly.
- Called the real service functions against that database (`evidence/repro.spec.ts`). Prisma ran with the `pg` adapter because native engines could not be downloaded. Redis and Algolia were stubbed.
- Ran the two asset and stock integration suites already in the repo with a patched harness.

Not done: no browser session, no deployed environment, no production data, no load test.

"Reproduced" means a test showed the defect. "Read" means it follows from the code.

## Part A. The GPT audit, claim by claim

| GPT ref | Claim | Verdict | Evidence or correction |
|---|---|---|---|
| 6.1 | Stock issue can overdraw under concurrency | **Confirmed, reproduced** | Two issues of 7 from 10 both accepted. Balance -4. Two transfers of 8 left the source at -6 |
| 6.2 | Departmental stocktake counts school-wide stock | **Confirmed, reproduced; narrower** | Expected 100 where the department held 30. Only reachable through the API: the screen offers room stocktakes only, so department counts are also a missing feature |
| 6.3 | Bulk asset expects quantity 1 | **Confirmed, reproduced** | 40 chairs, expected 1 |
| 6.4 | Uncounted treated as zero | **Confirmed, reproduced** | Completed an untouched stocktake: every line became a shortage. The screen pre-fills 0 and has no confirm |
| 6.5 | Variances do not reconcile | **Confirmed; worse** | Surplus marked resolved with no stock change. Two write-off requests both accepted: two loss rows, stock 30 where 40 were counted, room balance still 50 |
| 6.6 | Room balances can disagree with total | **Confirmed, reproduced** | Total 80, rooms add to 100 |
| 6.7 | Procurement creates duplicate items | **Confirmed, reproduced** | Two orders of "A4 paper" made two catalogue rows |
| 6.8 | Receipt concurrency and duplicate lines | **Confirmed, reproduced** | Ordered 10: two concurrent receipts recorded 20; one receipt repeating the line recorded 30 |
| 6.9 | Allocation ignores quantity | **Confirmed, reproduced** | 500 of 5 accepted. Also two concurrent allocations of one laptop both accepted |
| 6.10 | Allocation does not move the asset | **Confirmed, reproduced** | `asset.roomId` unchanged after allocation to another room |
| 6.11 | Identity fields not populated | **Confirmed, reproduced** | Received assets have no tag, room or department |
| 6.12 | Operational disposal bypasses finance | **Confirmed, reproduced** | Custody status `DISPOSED`, finance register `ACTIVE` |
| 6.13 | Manual receipts bypass valuation | **Confirmed, read** | `receiveStock` and adjust-increase never call the valuation service |
| 6.14 | N+1 on item list | **Confirmed, reproduced** | 10 items on the list, 10 movement queries |
| 6.15 | Audit writes not atomic | **Confirmed, read** | `auditService.log` has no transaction argument |
| 7.2 | Raw Room ID input | **Confirmed; wider** | Also in stocktake creation. Count lines are labelled `Asset <database id>` and `Item <database id>`. The stocktake list shows the room id. The requisition table shows the department id |
| 4, 5 | Components exist; ledger, finance base, approval hub are strengths | **Confirmed** | See strengths below |
| 15 | Finance stock integration test written, not run | **Confirmed; it also does not pass** | With the harness patched, assertions fail on codes the code never throws (test expects `SEGREGATION_OF_DUTIES` and `STATE_CONFLICT`, code gives `SEGREGATION_VIOLATION` and `VALIDATION_ERROR`) and on date-dependent periods. Some failures may come from the patched harness. Re-run on a Neon branch before relying on either result |
| 9 | Several capabilities "not established" | **Confirmed absent** | No scanning, maintenance orders, requisition of stock, lots, reservations, imports or labels exist |
| 2, 21, 25 | Scores out of 10 and priority percentages | **Rejected** | No method behind them. Do not track them |
| 7.1 | Return button sends empty data, so no condition is captured | **Confirmed, read** | |
| 17, 20 | Dashboard mock figures, "Resources Hub" | **Rejected as specification** | Figures are invented. "Hub" is banned by the UI rulebook |
| 14.3, 11 | Blind count, Asset 360 | **Kept, renamed** | Screens are called by plain names in `05` |

## Part B. Defects and gaps the GPT audit missed

### Correctness

| # | Finding | Proof |
|---|---|---|
| N1 | A double submit of "write off" destroys extra stock and posts finance twice, because the status check is outside the transaction and nothing is unique per variance | Reproduced |
| N2 | Pressing Start twice snapshots every line twice | Reproduced |
| N3 | Disposed assets are included in stocktakes | Reproduced |
| N4 | A room stocktake without a term crashes with a Prisma validation error (API only, the screen requires a term) | Reproduced |
| N5 | Lost and under-repair assets can be allocated | Reproduced |
| N6 | There is no way to finish a repair. The only route out of `UNDER_REPAIR` is to allocate the asset and return it | Read |
| N7 | Return on a disposed asset sets it back to `IN_STORE` | Reproduced |
| N8 | Finance disposal leaves the custody assignment `ACTIVE` | Read (`fixedAssetService` never touches assignments) |
| N9 | A `CLOSED_WITH_VARIANCE` purchase order can still be cancelled. Cancel also has no lock against a receipt in progress | Reproduced, read |
| N10 | Receiving 2.5 units of a fixed asset line creates 2 assets and records 2.5 received | Reproduced |
| N11 | Inactive items accept receipts | Reproduced |
| N12 | Quantities are summed as JavaScript floats although stored as `Decimal(12,2)` | Read (`inventoryBalance.ts`) |

### Access and control

| # | Finding |
|---|---|
| N13 | **Academic staff cannot reach the requisition screen.** They hold `procurement.createRequisition` and the Finances page builds a Procurement tab for them, but `/finances` does not admit the `academic` role |
| N14 | Approval items for requisitions and purchase orders link to `/assets`; those screens are under `/finances` |
| N15 | **One role does everything.** `finance` can register, receive, issue, count, write off, request, order and receive goods. The finance office keeps the store by the owner's decision, so the control is per transaction: the same person must not be able to do both ends of one |
| N16 | Only `academic` can request equipment (`assets.requestItem`). HR, library, exam and junior staff cannot |
| N17 | Writing off a cash advance is one click with no confirm and no reason |
| N18 | Nothing records that the person received what was issued or allocated to them |
| N19 | Terminating a staff member does not check assets they hold |
| N20 | The `admin` role can only view. Intended or not, confirm with the owner |

### Product and UI

| # | Finding |
|---|---|
| N21 | The requisition form takes one line only |
| N22 | Goods receipt records no condition, destination room or rejection reason. "Complete" does nothing to stock |
| N23 | Custody history shows "Staff member" instead of the person's name |
| N24 | Page description reads "Centralized tracking, monitoring, and management of the physical and digital resources." There are no digital resources here |
| N25 | Reasons are collected with `window.prompt` |
| N26 | No labels, no scan, no printable stores issue note, goods received note, stock card or room list |
| N27 | "Register valuation" adds `acquisitionCost` once per row without saying whether it is a unit cost or a total for bulk rows |
| N28 | No asset or stock notifications and no scheduled job |
| N29 | No attachment upload although `Asset.photoKey` exists |

## Legal and local context

The owner has confirmed that the product serves private schools only. The Public Procurement and Disposal of Public Assets Act 2025 governs public bodies and public assets, so it is not a requirement here. If the school receives public funds or holds government-owned assets, ask its accountant whether any duty attaches to those.

The controls in this plan rest on ordinary internal control: record goods before use, keep the person who counts apart from the person who approves, and be able to trace every item from receipt to where it is now.

## Practice taken from mature systems

- Corrections are new entries that reverse old ones; ledger rows are never edited (ERPNext immutable ledger).
- Every movement has a source and a destination, including virtual places such as supplier, consumed and loss, so nothing appears or disappears without a counterpart (Odoo double-entry inventory).

## Strengths to keep

| Strength | Why it matters |
|---|---|
| Stock is derived from a movement ledger | The right base. Extend it, do not replace it |
| `runFinancialTransaction` with idempotency keys claimed inside the transaction | Reuse for every stock command |
| `lockBudgetRow` and duplicate check on budget commitments | Correct pattern already in the codebase |
| `selfReview.ts` segregation rules | Add stores rules here instead of writing new checks |
| Finance engine: capitalisation, depreciation, FIFO and weighted average, disposal, GRNI | Integrate with it. Never build a second valuation or register |
| Central approvals hub with self-review blocking | New approval types plug in |
| Department, building, room and custodian models | Base for stock locations |
| Real-Postgres integration harness and route contract test | The release gate already has somewhere to live |
| Signed private file storage and branded PDF helpers | Photos, evidence and printed forms need no new tooling |

## Verdict

Not ready for use with real stock or assets. The defects are in the rules, not only the screens: balances can go negative, one click can destroy stock, and the finance register can disagree with custody. A rewrite is not needed. The ledger, finance engine and approvals are worth keeping. The quantity model, stocktake, custody and most screens should be rebuilt on them.
