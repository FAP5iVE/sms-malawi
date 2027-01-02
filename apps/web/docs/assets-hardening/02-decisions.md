# Decisions

Each entry: the choice, what was rejected, and why. Change a decision here before changing code.

## D-01 Harden, with a clean break on the stock and custody model

Keep the services' shape, the finance engine, approvals, locations and storage. Replace the quantity model, stocktake, custody and most screens.

- Rejected: full rewrite. The finance integration and approval wiring would be rebuilt for no gain.
- Rejected: patching each defect in place. The float sums, optional rooms and check-then-write pattern are the design, so patches would leave the same class of bug.

## D-02 Two kinds of thing, and only one of them has a quantity

| Kind | Stored as | Examples |
|---|---|---|
| Individual asset | One `Asset` row per physical thing, tagged | Laptop, projector, vehicle, generator, any capitalised item |
| Stock item | `InventoryItem` with a tracking class | `CONSUMABLE`: paper, chalk, toner. `DURABLE`: desks, chairs, beds, pots |

`Asset.quantity` is removed. A room holds 40 chairs because the ledger says so.

- Rejected: keep bulk assets and add partial assignments. That creates a second quantity engine with its own concurrency, stocktake and transfer rules.
- Rejected: one asset row for every chair. Counting 1,000 rows by hand does not happen in a school.
- Why it fits Finance: `FixedAssetRecord` is one per `Asset`, and goods receipt already creates one asset per unit. Capitalised things are therefore always individual, and no partial disposal of a lot is needed.
- Rule: a `DURABLE` stock item is never capitalised. If policy says a purchase must be capitalised, the line is `FIXED_ASSET` and units are registered one by one (batch registration makes this quick).

## D-03 Every movement goes from one location to another

New `StockLocation` with a type. `fromLocationId` and `toLocationId` are required.

| Type | Physical | Balance kept | Valued |
|---|---|---|---|
| `STORE` | yes, a room | yes | yes |
| `IN_USE` | yes, a room | yes | no, expensed when it left the store |
| `SUPPLIER`, `CONSUMED`, `LOSS`, `ADJUSTMENT`, `OPENING` | no | no | no |

So chalk goes `STORE -> CONSUMED`; chairs go `STORE -> IN_USE(Form 1A)` and stay countable. Inventory value is what sits in `STORE` locations.

- Rejected: keep optional `sourceRoomId` / `destinationRoomId` and validate in code. Optional columns are why totals and rooms disagree.

## D-04 A balance table, protected by the database

`StockBalance(itemId, locationId, lotId)` is updated in the same transaction as the movement, with `CHECK (quantity >= 0)`. The ledger remains the record; a nightly job compares the two.

Locking: take `SELECT ... FOR UPDATE` on each item row (the lock `inventoryValuationService.lockItem` already takes), in ascending item id order, then read balances.

- Rejected: sum the ledger inside a serializable transaction. Correct but slow as history grows, needs retry handling everywhere, and leaves the list query expensive.
- Rejected: balance table without a ledger lock. Two writers could both read before either writes.

## D-05 The ledger is append-only

No update or delete of movements (database trigger). A mistake is fixed by a reversal movement that points at the original (`reversesTransactionId`, unique). The model keeps the name `InventoryTransaction` so valuation links survive.

## D-06 Stock moves only through numbered vouchers

`StockVoucher` with types receipt, issue, transfer, return, adjustment, write-off, opening. Numbers come from `sequenceNumbers`. One voucher holds many lines and prints as one document. This gives the serial-numbered trail auditors look for.

## D-07 Stocktake records what was seen, not a copy of the system

- Lines start empty (`counted = null`, state `PENDING`).
- The expected figure is read when the count is saved, so stock may keep moving in places not yet counted.
- Blind count is on by default: counters do not receive expected figures from the API at all.
- Completion is refused while lines are pending, unless each is marked not counted with a reason. Not counted never becomes a shortage.
- A variance is closed only by the movement or asset change that accounts for it, in the same transaction.

- Rejected: freeze all movement during a count. A school cannot stop issuing chalk for a week.
- Rejected: snapshot at start and compare at the end. Issues made between the two become false variances.

## D-08 Asset status and condition are separate, and status is a state machine

Status: `IN_STORE`, `ASSIGNED`, `UNDER_MAINTENANCE`, `MISSING`, `AWAITING_DISPOSAL`, `DISPOSED`. Condition: `NEW`, `GOOD`, `FAIR`, `POOR`, `DAMAGED`.

A partial unique index allows one active assignment per asset, so double allocation is impossible even if code is wrong. Allowed transitions live in one table in `04`.

## D-09 Domain history is a new table, written in the transaction

`ResourceEvent` records what happened to an asset or item, when it happened, when it was entered, who did it and the source record. It drives the history screens and is what makes a change and its record atomic. `auditService` stays as it is for security audit.

- Rejected: read history back from audit logs. Audit writes are not in the transaction and can be lost.
- This replaces task HC-3.4 for assets. See `07`.

## D-10 One disposal path

Disposal case -> head approval -> disposal action -> finance disposal if capitalised -> custody closed. `POST /assets/:id/dispose` is deleted. Stock write-off and asset disposal share the screen and the approval rules.

## D-11 The finance office keeps the store (owner decision)

The `finance` role keeps receive, issue, transfer, register and purchasing permissions. No new role, no duty table, no change to the authorisation core.

One office doing both buying and storing is a fraud risk. The compensating controls are:

- `finance` loses approval of adjustments, stocktake variances and disposals. `high_rank` approves them.
- No one approves their own adjustment, count, request or disposal.
- A receipt entered by the person who created the order needs a second staff member to confirm the goods arrived. It is recorded at once and shown as unconfirmed until then.
- Room custodians count their own rooms when named as counters.
- Unconfirmed receipts and write-offs appear on the head's overview.

- Rejected: blocking the orderer from receiving. A one-person finance office could not take delivery.

## D-12 Grow `AssetRequest` into the store requisition

Add lines, department approval and fulfilment. Its link to cash advances and the existing approval adapter stay. The screen calls it "Store requisition". Purchase requisition remains a separate thing for buying.

- Rejected: a new `StoreRequisition` model beside it, which would leave two ways to ask for a chair.

## D-13 Procurement gets its own page (default for Q5)

`/procurement` renders the existing workspace with its own page access. `/finances?tab=procurement` redirects there.

- Rejected: admit `academic` to `/finances`. It widens a money page to fix a navigation problem.

## D-14 Purchase lines point at the catalogue

An inventory line requires `inventoryItemId`. Creating a new item is a visible step with a category and unit. `AUTO-` codes are deleted.

## D-15 Identity is assigned by the server

Asset tags `AST-000123` and item codes `STK-000123` from `sequenceNumbers`, never typed. Labels carry a QR of the tag's URL. Manufacturer serial numbers are optional, unique per category when present.

## D-16 What is deliberately left out

Manufacturing, bin and shelf levels, multiple stock units of measure (one base unit plus one purchase pack), stock reservations before requisitions are live, predictive anything, offline sync, and textbooks (Library owns them). Lot and expiry columns are created in AIH-1 and switched on per category in AIH-6, so no second ledger migration is needed.
