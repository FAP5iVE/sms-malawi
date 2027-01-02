# Task directions

Paths are under `apps/web/src` unless stated. `svc` = `server/services`. "Done when" lists tests that must pass in addition to the rules in the README. Invariant ids (I-xx) are in `04`; finding ids (6.x, Nxx) in `01`.

## AIH-0 Foundation

**0.1 Test base.** Turn `evidence/repro.spec.ts` into `server/__integration__/resources*.itest.ts` using the existing harness, one `it` per finding, asserting the correct behaviour (they fail now; keep them `it.fails` until their task, then flip). Fix the failing assertions in `fixedAssetsAndStock.itest.ts` with the Finance lane. Done when: `test:integration` runs on a Neon branch and its output is in the log.

**0.2 Urgent access fixes** (small, no schema, can ship first).
- N13, N14: add `/procurement` to `packages/shared/constants/pageAccess.ts` and `config/navigation.ts`; new `app/(auth)/procurement/page.tsx` rendering `ProcurementWorkspace`; remove the leaf from `finances/page.tsx` and redirect `?tab=procurement`; update report deep links that use `ptab`; fix `href` in `packages/shared/constants/approvals.ts`.
- N17: confirm and required reason on advance write-off, in the screen and in the schema.
- N24: delete the page description.
- Guard the dangerous paths until their rebuild: disposal refuses an asset with a `FixedAssetRecord`; write-off resolution claims the variance inside the transaction.
Done when: an academic user can create a requisition; each approval link opens the right list; the double write-off test passes.

**0.3 Schema and permissions.** Migration 1. New permissions and matrix in `packages/shared/types/permissions.ts`; move adjustment, variance and disposal approval from `finance` to `high_rank`; `SOD_RULES`. `resourceEventService.record(tx, ...)`. Update `accessPolicy.ts` and permission tests. Done when: matrix tests cover every new permission for every role, and `finance` is refused every approval.

## AIH-1 Stock engine and catalogue

**1.1 Schema.** Migration 2. Create `StockLocation` rows lazily from rooms through one helper.

**1.2 Ledger.** `svc/resources/stockLedgerService.ts`, `catalogueService`, `stockQueryService`. Delete `inventoryBalance.ts` and `inventoryService.ts`; move every caller: `stocktakeService`, `procurementService`, `inventoryValuationService` (its reconciliation query at the `sourceRoomId` select), `analytics/operationsAnalytics.ts`, seeds, tests.
Done when: I-01, I-02, I-03, I-08 pass, including 50 concurrent mixed movements on one item and a randomised test of 500 operations ending with ledger = balances.

**1.3 Commands, valuation, API.** `stockCommandService`, rewritten `server/routes/inventory.ts`, shared zod schemas replacing `assetsInventoryProcurement.ts` stock parts. Wire the table in `04`. Adjustment approval and its approvals adapter. Voucher PDF. `importOpeningStock` command (the bulk upload is data import IMP-5.6; no upload here).
Done when: I-10 for adjustments, I-12 with finance flags on and off; manual receipt with no price appears on the unvalued list.

**1.4 Screens.** Stock list, item record, receive, issue, transfer, return, adjust, opening, vouchers, setup categories. `hooks/useStock.ts` replaces the inventory half of `useAssetsInventory.ts`.
Done when: component tests for the line editor (cannot exceed available, merges duplicate lines, reuses the idempotency key on retry); axe check; 360 px screenshots in the log.

## AIH-2 Asset register and custody

**2.1 Schema and service.** Migration 3, transition table, rebuilt `assetService`, delete `mappingService.ts` and mapping routes, hooks and UI.
Done when: I-04, I-05 pass; reproductions A1, A2, A3a, X1 flipped.

**2.2 API.** Rewrite asset routes; `packages/shared/schemas/assets.ts`; custody acknowledgement; keep HC-3.4's audit entries and merge its History tab with `ResourceEvent` into one history; `custodyService` with `openObligations(staffId or studentId)` (HR's exit clearance calls it); Algolia post-commit hook; attachments.
- Staff may have no login once HR-1 merges: key custody and room custodians by `staffId` (rooms use `custodianUid` today), and let an authorised user record an acknowledgement on a no-login holder's behalf.

**2.3 Screens.** Split `assets/page.tsx` into the routes in `05`; register, record, forms, rooms, My items.

**2.4 Labels and scanning.** `svc/resources/labelPdf.ts` using `@zxing/library` to draw QR modules into jsPDF; `components/resources/Scanner.tsx` on `@zxing/browser` with manual tag entry as fallback.
Done when: a printed label scanned on a phone opens the record; a signed-out scan goes to sign-in and back.

## AIH-4 Procurement and receiving

**4.1** Migration 4. Catalogue link and multi-line requisition; delete `AUTO-` creation.
**4.2** Receiving rebuild, cancel fix and second-person delivery confirmation. Done when: I-07; the orderer cannot confirm their own delivery; reproductions P1 to P5 and N10 flipped; two concurrent receive/cancel never both succeed.
**4.3** Screens and order PDF, supplier edit. Coordinate `SupplierInvoicesTab` three-way match with Finance: match quantities must read accepted quantities.

## AIH-3 Store requisitions

**3.1** Migration 5, `storeRequestService`, routes, department head field, approvals adapter. Every staff role gets "ask for items".
**3.2** Issue and acknowledgement, My items confirmations, shortfall to purchase requisition, advances kept working (`assetAdvanceService` and its itest).
Done when: request to acknowledged issue passes end to end with partial fulfilment; requester cannot approve; head cannot approve outside their department; two concurrent issues cannot exceed the approved quantity.

## AIH-5 Stocktake

**5.1** Migration 6, rebuilt service and routes, delete old.
**5.2** Count screen with local retry, review, approval, certificate, progress by location.
Done when: I-09; T1 to T5 flipped; blind sheet response contains no expected value (assert on the JSON); issuing during a count gives no false variance; approval that fails on one variance posts nothing.

## AIH-6 Maintenance, lots and expiry

**6.1** Migration 7, service, routes, screens, preventive job. Parts are issue vouchers; repair cost links to a Finance expense, never a second expense record.
**6.2** Switch on lots for categories with `requiresExpiry`: capture on receipt, first-expiry-first-out suggestion, expired lots cannot be issued, expiry report.
Done when: every N5/N6 path is covered; closing an order returns the asset to the right status.

## AIH-7 Disposal

Migration 8, `disposalService`, screens, disposal record PDF, finance seam (`07`). Stock write-off above the school's threshold goes through a case; below it, adjustment approval is enough.
Done when: I-06; custody is closed by finance disposal (N8); the opener cannot approve.

## AIH-8 Reports, alerts, registers

One query function per report, used by screen, Excel and PDF. As-at reports are computed from the ledger and events.

| Key | Report |
|---|---|
| asset-register | Master, by department, by room |
| custody | By person; overdue; unacknowledged |
| stock-balance | By location, as at a date |
| stock-ledger / stock-card | Movements for an item |
| consumption | By department, item, month |
| reorder | Low stock with suggested quantity |
| stock-expiry | Expiring and expired |
| goods-received | Receipts against orders |
| stocktake | Results, variances, certificate; termly and annual |
| condition-maintenance | Condition, repairs, cost per asset, downtime |
| disposals-writeoffs | Register with approvals |
| reconciliation | Register vs fixed assets; stock vs valuation |
| classroom-adequacy | Seats and desks per enrolled student by room. Only when class-to-room mapping exists; otherwise do not build it |

Update `analytics/assetRegisterLogic.ts`, `operationsAnalytics.ts`, `OperationsPanels.tsx` and report definitions so one definition of each figure exists. Jobs from `04`. Alerts through communications (`enqueue`), which applies per-user preferences. Change `operationsAnalytics` and `OperationsPanels` after analytics AH-4 has moved them.
Done when: each report's totals are asserted against a fixture whose answers were worked out by hand.

## AIH-9 HR, Student 360, student issue

- Staff: "Items held" appears on the staff record and in the exit clearance, both built by the HR plan (HR-5), which calls `custodyService.openObligations`. Nothing to add to `terminateStaff` here. The head-approved override for items not returned is this task's.
- Student 360: expose `custodyService.openObligations` and add it to `studentClearanceService` (built by SIS-4; this task makes the call).
- Migration 9, issue to students and classes, return, charge for loss through Finance's existing charge path (no new billing).
Done when: a leaver with an unreturned laptop cannot be silently closed.

## AIH-10 Release gate

Run `08` in full, a permission sweep of every route for every role, a load test (5,000 assets, 2,000 items, 200,000 movements: list and report p95 under 2 s), a restore test, and a walkthrough with a storekeeper, head and bursar on their own phones. Remove dead permissions, types, hooks and components. Write the one-page user guide per role.
