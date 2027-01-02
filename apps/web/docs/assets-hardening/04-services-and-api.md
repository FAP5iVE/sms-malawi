# Services, invariants and API

## Invariants (each one gets an integration test)

| Id | Always true |
|---|---|
| I-01 | No `STORE` or `IN_USE` balance is below zero |
| I-02 | For every item and location, balance = movements in minus movements out |
| I-03 | Ledger rows are never changed or deleted |
| I-04 | One asset has at most one active holder |
| I-05 | A `DISPOSED` asset accepts no change at all. `MISSING`, `UNDER_MAINTENANCE` and `AWAITING_DISPOSAL` assets cannot be assigned |
| I-06 | A capitalised asset is disposed only together with its finance disposal |
| I-07 | Accepted receipts never exceed the ordered quantity, under concurrency and repeated lines |
| I-08 | A repeated request with the same idempotency key has one effect |
| I-09 | A closed stocktake has no open variance and no pending line |
| I-10 | Nobody approves what they requested, counted or recorded, and nobody confirms delivery of their own order |
| I-11 | Every state change has its `ResourceEvent`, in the same transaction |
| I-12 | Value in the valuation ledger equals the priced quantity in `STORE` locations, or appears on the unvalued list |

## Shared rules for commands

- Run through `runFinancialTransaction` (`server/lib/financialUnitOfWork.ts`) so lock, checks, writes, events, valuation and the idempotency key commit together. If its name or error type reads oddly for stock, extract a neutral `runUnitOfWork` and keep the finance export as a wrapper.
- Every command route carries `idempotent()`/the key header the helper expects. The client creates one key per form open and reuses it on retry.
- Errors are typed: `VALIDATION_ERROR` 400, `NOT_FOUND` 404, `FORBIDDEN` 403, `SEGREGATION_VIOLATION` 403, `STATE_CONFLICT` 409, `INSUFFICIENT_STOCK` 409 with `{itemName, locationName, available, requested}`, `VERSION_CONFLICT` 409. Messages are plain sentences with names, never ids. Routes use `sendError`.
- Quantities use `Prisma.Decimal` or the finance money helpers. No `Number()` arithmetic.
- Notifications are sent after commit.

## Services (under `server/services/resources/`)

### `stockLedgerService` (new, the only writer of ledger and balances)

`postVoucher(tx, {type, lines, meta, actor}) -> voucher`

1. Validate the type's allowed location pairs (table below). Reject inactive items and locations.
2. Lock the item rows in ascending id order.
3. For each physical source, lock and read the balance; fail with `INSUFFICIENT_STOCK` if short. Lines for the same item and place are summed first.
4. Insert voucher and movements, update balances.
5. Call valuation (table below), write events.

`reverseVoucher(tx, voucherId, reason, actor)`: posts the opposite movements, once per line, refused if the stock is no longer there.

| Voucher | From | To | `transactionType` | Valuation |
|---|---|---|---|---|
| Receipt | SUPPLIER | STORE | RECEIPT | `valueReceipt`; no price means unvalued list |
| Opening | OPENING | STORE or IN_USE | OPENING_BALANCE | opening valuation for STORE only |
| Issue, consumable | STORE | CONSUMED | ISSUE | `valueOutflow` to expense |
| Issue, durable | STORE | IN_USE | ISSUE | `valueOutflow` to expense; keep unit cost for returns |
| Return | IN_USE | STORE | RETURN | inflow at the unit cost it left at |
| Transfer | STORE | STORE, or IN_USE to IN_USE | TRANSFER | none |
| Adjustment up | ADJUSTMENT | STORE or IN_USE | ADJUSTMENT | inflow at current average for STORE |
| Adjustment down, write-off | STORE or IN_USE | LOSS | LOSS or DAMAGE | `valueOutflow` to loss, STORE only |

The return and adjustment-up valuation rules need the accountant's agreement (`07`).

### `stockCommandService`
`receiveDirect` (donations and cash purchases, requires source and unit cost or an explicit "no value" reason), `issueDirect`, `transfer`, `returnToStore`, `requestAdjustment` and `approveAdjustment` (two people), `importOpeningStock` (exceljs template, validate everything, then all or nothing).

### `catalogueService`
Categories and items. Server assigns codes. Duplicate name and unit is refused and the existing item is offered. An item with stock cannot be deactivated; unit and tracking class are frozen after the first movement.

### `stockQueryService`
One grouped query over `stock_balances` for lists (no per-item query). Item profile, ledger with cursor pagination and running balance, balance as at a date, low stock, over maximum, expiring, reorder suggestion = average daily issue x lead time + minimum level, less on-order.

### `assetService` (rebuilt)

| From | Allowed to | By |
|---|---|---|
| IN_STORE | ASSIGNED, UNDER_MAINTENANCE, MISSING, AWAITING_DISPOSAL | assign, work order, report or stocktake, disposal case |
| ASSIGNED | IN_STORE, UNDER_MAINTENANCE, MISSING, AWAITING_DISPOSAL | return, work order, report, disposal case |
| UNDER_MAINTENANCE | IN_STORE, ASSIGNED, AWAITING_DISPOSAL | work order close, disposal case |
| MISSING | IN_STORE, DISPOSED | found, write-off case |
| AWAITING_DISPOSAL | IN_STORE, DISPOSED | case rejected, disposal |
| DISPOSED | none | |

One function `transition(tx, asset, to, cause)` enforces this. Commands: `register`, `registerBatch(count, common fields)`, `updateDetails` (with `version`), `transferLocation`, `assign`, `acknowledge`, `returnAsset` (condition and receiving room required), `changeCondition`, `reportMissing`, `markFound`, `attach`, `getProfile`.

Assign sets `roomId` when the target is a room. An assignee must be an active staff member.

### `storeRequestService`
`createDraft`, `submit`, `headDecide`, `storeDecide`, `issue` (partial allowed; posts a voucher and or assigns assets), `acknowledge`, `cancel`, `toPurchaseRequisition` (prefills a draft from the unfilled lines).

### `procurementService` (changes only)
- Requisition and order lines take `inventoryItemId`. Requisition create accepts many lines and limits department choice to the requester's own unless they hold `procurement.viewAllRequisitions`.
- `createGoodsReceipt`: lock the order row, aggregate lines by order line, check against outstanding inside the transaction, require a destination room for accepted quantity, whole numbers for fixed assets, post a receipt voucher for inventory lines, register tagged assets for fixed asset lines, write events. Delete the `AUTO-` path.
- `cancelPurchaseOrder`: lock and claim; refuse once anything has been received (use close with variance).
- Reject and return also block self-review.

### `stocktakeService` (rebuilt)
`create(scope)`, `resolveScope(scope) -> locations` (the only place scope is interpreted), `start` (claim `DRAFT -> COUNTING`, create lines from non-zero balances and non-disposed assets in scope), `countSheet` (no expected values when blind), `saveCount` (reads expected at that moment), `addUnexpected`, `scan(tag)`, `markNotCounted`, `submit`, `requestRecount`, `explain`, `decide`, `approve` (posts every voucher and asset change in one transaction), `cancel`, `certificate`.

A line recounted must be counted by a different person when two counters exist. The approver is not a counter and not the person who created the count.

### `maintenanceService`, `disposalService`, `resourceReportService`, `custodyService`
- `custodyService.openObligations(person)` returns assets and returnable issues not yet returned. It is the only thing HR and Student 360 call.
- `disposalService.complete` calls `fixedAssetService` disposal and closes custody in one transaction.

## Permissions

New: `inventory.approveAdjustment`, `stores.fulfil`, `stocktake.count`, `stocktake.manage`, `stocktake.approve`, `maintenance.report`, `maintenance.manage`, `disposal.propose`, `disposal.approve`, `resources.viewReports`. Remove `inventory.performStocktake` and `inventory.resolveVariance`.

| Permission group | finance | high_rank | department head | any staff |
|---|---|---|---|---|
| Ask for items, see own, acknowledge, confirm delivery, report a fault | yes | yes | yes | yes |
| Department approval of requests | | yes | own department | |
| Receive, issue, transfer, register, assign | yes | | | |
| Count | yes | yes | own rooms | when named as counter |
| Start and manage stocktakes | yes | yes | | |
| Approve adjustments, stocktakes, disposals | | yes | | |
| Propose disposals | yes | yes | | |
| Purchase orders, suppliers | yes | | | |
| Maintenance manage | yes | yes | | |
| View values and valuation reports | yes | yes | | |

Segregation rules added to `selfReview.SOD_RULES`: `adjustment.requester_approver`, `stocktake.counter_approver`, `request.requester_approver`, `disposal.proposer_approver`, `receipt.orderer_confirmer`. The last one does not block the receipt: when the receiver created the order, the receipt is `awaitingConfirmation` until a different staff member confirms delivery (`POST /procurement/goods-receipts/:id/confirm`).

The authorisation core does not change: these are ordinary role permissions. "Department head" and "custodian" are record checks inside the service.

## Routes

Every route: `verifyAuth`, `requirePermission`, zod validation, rate limit (`bulk-mutation` for imports and batch), idempotency on commands, lists paginated. Each is added to `test/security/accessPolicy.ts`.

| Router | Routes |
|---|---|
| `/inventory` | `GET/POST categories`, `PATCH categories/:id`, `GET/POST items`, `GET/PATCH items/:id`, `GET items/:id/ledger`, `GET items/:id/balances?asAt=`, `GET locations`, `POST receipts`, `POST issues`, `POST transfers`, `POST returns`, `POST adjustments`, `POST adjustments/:id/approve`, `POST adjustments/:id/reject`, `POST vouchers/:id/reverse`, `GET vouchers`, `GET vouchers/:id`, `GET vouchers/:id/pdf` (no import routes: bulk upload is data import's) |
| `/assets` | `GET /` (filters, paging), `POST /`, `POST batch`, `GET tags/:tag`, `GET :id`, `PATCH :id`, `GET :id/history`, `POST :id/transfer`, `POST :id/assign`, `POST assignments/:id/acknowledge`, `POST assignments/:id/return`, `POST :id/condition`, `POST :id/missing`, `POST :id/found`, `POST :id/attachments`, `DELETE :id/attachments/:attId`, `POST labels` (PDF), `GET mine`, `GET rooms/:roomId`, `GET custody/:staffId` |
| `/assets/requests` | `GET /`, `POST /`, `GET :id`, `PATCH :id`, `POST :id/submit`, `head-decision`, `store-decision`, `issue`, `acknowledge`, `cancel`, `purchase-draft`; existing advance routes unchanged |
| `/stocktakes` | `GET/POST /`, `GET :id`, `POST :id/start`, `GET :id/sheet`, `PUT :id/lines/:lineId`, `POST :id/unexpected`, `POST :id/scan`, `POST :id/lines/:lineId/not-counted`, `POST :id/submit`, `POST :id/recounts`, `POST :id/variances/:vid/explain`, `.../decide`, `POST :id/approve`, `POST :id/cancel`, `GET :id/report.pdf` |
| `/maintenance` | `GET/POST orders`, `GET orders/:id`, `approve`, `start`, `complete`, `check`, `cancel`; `GET/POST schedules`, `PATCH schedules/:id` |
| `/disposals` | `GET/POST /`, `GET :id`, `lines`, `submit`, `approve`, `reject`, `dispose` |
| `/resources` | `GET overview`, `GET reports/:key`, `GET reports/:key/export?format=xlsx|pdf` |
| `/locations` | keep departments, buildings, rooms; add `headStaffId`; **delete** the six `mappings` routes |
| `/procurement` | existing 38 routes stay; add `PATCH suppliers/:id`, `GET purchase-orders/:id/pdf`; remove `goods-receipts/:id/complete` if unused; add `POST goods-receipts/:id/confirm` |

Deleted: `POST /assets/:id/dispose`, `GET /assets/stats` (moves to overview), `GET /assets/requests/by-department`, `POST /inventory/transactions/adjust` in its old form, `GET /inventory/transactions`.

## Jobs (added to `cron/daily-tasks`, each wrapped in `runJobOnce`)

Low and over stock; expiring lots; overdue returns; unacknowledged issues after 7 days; warranty within 90 days; preventive orders due; stocktakes past due date; balance-to-ledger check and custody check that raise an alert and never auto-correct.

## Approvals hub

Keep `asset_request` and `requisition`, `purchase_order`; add `stock_adjustment`, `stocktake`, `maintenance_order`, `disposal`. Each gets an adapter in `assetProcurementAdapters.ts`, `blockSelfReview: true`, and a deep link that opens the record (`/assets?tab=requests&id=`, `/procurement?ptab=requisitions&id=`). Fix the two wrong links today (AIH-0).

## Files and search

New prefixes in `lib/storage.ts`: `asset_photo`, `resource_doc` (private bucket, read by finance and head). Algolia asset records are written from one post-commit hook used by every command, including receiving; remove `quantity` and `location` from the index shape and `algoliaAdmin`.
