# Data model and migrations

## Before the first migration

The owner resets the database (`prisma migrate reset` against the Neon database, then re-seed the finance registry). `build` runs `tools/migrate-deploy.mjs`, so these migrations apply on deploy. They add required columns and remove old ones and assume the asset, stock and procurement tables are empty. Do not add `TRUNCATE` to a migration: cascades would reach finance tables that are protected by triggers.

This lane's block is `202707…` (`docs/parallel-delivery/README.md`); `main` is at `20270114010000` and `feat/student-360` at `20270119000000`. Check `ls prisma/migrations` before naming.

## Migration list

| Order | Folder | Task | Contents |
|---|---|---|---|
| 1 | `20270701000000_aih_foundation` | AIH-0 | `Department.headStaffId`, `ResourceEvent`, append-only trigger function |
| 2 | `20270702000000_aih_stock_ledger` | AIH-1 | Locations, categories, items, vouchers, ledger columns, balances, lots |
| 3 | `20270703000000_aih_assets_custody` | AIH-2 | Asset and assignment changes |
| 4 | `20270704000000_aih_procurement` | AIH-4 | Catalogue links, receipt fields |
| 5 | `20270705000000_aih_requisitions` | AIH-3 | Request lines and states |
| 6 | `20270706000000_aih_stocktake` | AIH-5 | Stocktake rebuild |
| 7 | `20270707000000_aih_maintenance` | AIH-6 | Work orders and schedules |
| 8 | `20270708000000_aih_disposal` | AIH-7 | Disposal cases |
| 9 | `20270709000000_aih_student_issue` | AIH-9 | Student as holder |

If AIH-4 lands before AIH-3 the numbering above already allows it.

## 1. Foundation

```prisma
// Department gains: headStaffId String?  (relation to StaffProfile)

model ResourceEvent {
  id         String   @id @default(cuid())
  subject    String   // ASSET | STOCK_ITEM
  subjectId  String
  type       String   // constants in packages/shared/constants/resourceEvents.ts
  occurredAt DateTime // when it happened
  recordedAt DateTime @default(now()) // when it was entered
  actorUid   String
  summary    String   // finished plain-English sentence, names already resolved
  sourceType String?  // VOUCHER | GOODS_RECEIPT | ASSIGNMENT | STOCKTAKE | WORK_ORDER | DISPOSAL | REQUEST
  sourceId   String?
  before     Json?
  after      Json?
  @@index([subject, subjectId, occurredAt])
  @@map("resource_events")
}
```

Trigger `reject_update_delete()` is created here and attached to `resource_events`, and in later migrations to `inventory_transactions`.

## 2. Stock ledger

```prisma
enum StockLocationType { STORE IN_USE SUPPLIER CONSUMED LOSS ADJUSTMENT OPENING }
enum TrackingClass     { CONSUMABLE DURABLE }
enum StockVoucherType  { RECEIPT ISSUE TRANSFER RETURN ADJUSTMENT WRITE_OFF OPENING }

model StockLocation {
  id       String            @id @default(cuid())
  type     StockLocationType
  roomId   String?
  name     String
  isActive Boolean           @default(true)
  room     Room?             @relation(fields: [roomId], references: [id])
  @@unique([roomId, type])
  @@map("stock_locations")
}
// SQL: CHECK ((type IN ('STORE','IN_USE')) = ("roomId" IS NOT NULL))
// SQL: CREATE UNIQUE INDEX stock_locations_virtual ON stock_locations(type) WHERE "roomId" IS NULL;
// SQL: INSERT the five virtual locations.

model ItemCategory {
  id             String        @id @default(cuid())
  code           String        @unique
  name           String        @unique
  trackingClass  TrackingClass
  requiresExpiry Boolean       @default(false)
  isActive       Boolean       @default(true)
  items          InventoryItem[]
  @@map("item_categories")
}

// InventoryItem: replace `category String?` with
//   categoryId          String   (required)
//   trackingClass       TrackingClass
//   purchaseUnit        String?
//   unitsPerPurchaseUnit Decimal? @db.Decimal(12,2)
//   minimumLevel        Decimal? @db.Decimal(12,2)   // safety stock
//   maximumLevel        Decimal? @db.Decimal(12,2)   // overstocking
//   leadTimeDays        Int?
// keep itemCode (server assigned), name, description, unitOfMeasure, reorderLevel, reorderQuantity, isActive
// SQL: CREATE UNIQUE INDEX inventory_items_name_unit ON inventory_items(lower(trim(name)), lower("unitOfMeasure"));

model StockLot {
  id        String    @id @default(cuid())
  itemId    String
  lotCode   String
  expiresOn DateTime? @db.Date
  @@unique([itemId, lotCode])
  @@map("stock_lots")
}

model StockVoucher {
  id             String           @id @default(cuid())
  number         String           @unique   // SRV-, SIV-, STN-, SRT-, ADJ-, WO-, OPN-
  type           StockVoucherType
  occurredOn     DateTime         @db.Date
  reason         String?
  requestId      String?          // AssetRequest
  goodsReceiptId String?          @unique
  createdByUid   String
  approvedByUid  String?
  receivedByUid  String?          // person who acknowledged, or confirmed a receipt
  receivedAt     DateTime?
  createdAt      DateTime         @default(now())
  lines          InventoryTransaction[]
  @@map("stock_vouchers")
}

// InventoryTransaction: DROP sourceRoomId, destinationRoomId, referenceType, referenceId. ADD
//   voucherId             String   (required)
//   fromLocationId        String   (required)
//   toLocationId          String   (required)
//   lotId                 String?
//   requestLineId         String?
//   stocktakeLineId       String?  @unique
//   reversesTransactionId String?  @unique
// SQL: CHECK (quantity > 0); CHECK ("fromLocationId" <> "toLocationId");
// SQL: trigger reject_update_delete.

model StockBalance {
  id         String  @id @default(cuid())
  itemId     String
  locationId String
  lotId      String?
  quantity   Decimal @db.Decimal(12, 2)
  updatedAt  DateTime @updatedAt
  @@index([locationId])
  @@map("stock_balances")
}
// SQL: CHECK (quantity >= 0);
// SQL: CREATE UNIQUE INDEX stock_balances_nolot ON stock_balances("itemId","locationId") WHERE "lotId" IS NULL;
// SQL: CREATE UNIQUE INDEX stock_balances_lot ON stock_balances("itemId","locationId","lotId") WHERE "lotId" IS NOT NULL;
```

Write the partial indexes, checks and triggers by hand in the migration SQL (`--create-only`, then edit). Prisma cannot express them.

## 3. Assets and custody

```prisma
enum AssetStatus { IN_STORE ASSIGNED UNDER_MAINTENANCE MISSING AWAITING_DISPOSAL DISPOSED }
enum AssetAssigneeType { STAFF DEPARTMENT ROOM }   // STUDENT added in AIH-9
```

`Asset`
- DROP `quantity`, `location`, `supplier` (free text), `barcodeValue`, `qrCodeValue`, `sourceType` if unused after receiving is rebuilt.
- `assetTag` required, unique, server assigned. `classification` required. `roomId` required (where it physically is, a store room counts).
- `acquisitionCost` is documented as the cost of this one unit.
- ADD `supplierId String?`, `version Int @default(0)` (optimistic check for edits), `manufacturer`, `model`.
- SQL: unique `(category, lower("serialNumber")) WHERE "serialNumber" IS NOT NULL`.

`AssetAssignment`
- DROP `departmentOrRoom`, `quantity`.
- ADD `expectedReturnOn DateTime?`, `acknowledgedAt DateTime?`, `acknowledgedByUid String?`, `returnedToRoomId String?`, `returnedByUid String?`, `purpose String?`.
- SQL: exactly one target matching `assignedToType`.
- SQL: `CREATE UNIQUE INDEX asset_assignments_one_active ON asset_assignments("assetId") WHERE status = 'ACTIVE';`

Also delete `LegacyMapping` and `AssetSourceType` if nothing else reads them.

`AssetAttachment(id, assetId, fileId, kind PHOTO|RECEIPT|WARRANTY|REPORT, caption, uploadedByUid, createdAt)`; `Asset.photoKey` is removed in favour of it.

## 4. Procurement

- `PurchaseRequisitionLine` and `PurchaseOrderLine`: ADD `inventoryItemId String?`. SQL: required when `classification = 'INVENTORY'`.
- `GoodsReceiptLine`: ADD `destinationRoomId String` (required when accepted > 0), `rejectionReason String?`, `lotCode String?`, `expiresOn DateTime?`; make `condition` use `AssetCondition`.
- SQL checks: `quantityAccepted >= 0`, `quantityRejected >= 0`, `quantityReceived = quantityAccepted + quantityRejected`, unique `(goodsReceiptId, purchaseOrderLineId)`, and on the order line `quantityReceived + quantityCancelled <= quantityOrdered`.
- `GoodsReceipt`: it is final when created. Remove the separate completion status and endpoint unless Finance reads it (check `supplierInvoiceService` first).
- `Supplier.bankDetails`: confirm with Finance that `SupplierPaymentDetail` replaced it, then drop.

## 5. Store requisitions

```prisma
enum AssetRequestStatus { DRAFT SUBMITTED DEPARTMENT_APPROVED APPROVED PART_ISSUED ISSUED REJECTED CANCELLED }

model AssetRequestLine {
  id             String   @id @default(cuid())
  requestId      String
  inventoryItemId String?
  assetCategory  AssetCategory?   // when asking for equipment
  description    String
  quantity       Decimal  @db.Decimal(12,2)
  quantityIssued Decimal  @default(0) @db.Decimal(12,2)
  note           String?
  @@map("asset_request_lines")
}
```

`AssetRequest`: DROP `category`, `quantity`, `department` (string), `fulfilledAssetId`. `departmentId` required. ADD `number` (SRQ-), `neededBy`, `headReviewedByUid`, `headReviewedAt`. Checks: line quantity > 0, `quantityIssued <= quantity`, exactly one of item or category. Advances keep their foreign key.

## 6. Stocktake

```prisma
enum StocktakeStatus { DRAFT COUNTING REVIEW AWAITING_APPROVAL CLOSED CANCELLED }
enum CountState      { PENDING COUNTED RECOUNT NOT_COUNTED }
enum VarianceStatus  { OPEN EXPLAINED APPROVED REJECTED }
```

- `Stocktake`: `scopeType` (`SCHOOL`, `BUILDING`, `DEPARTMENT`, `ROOM`) and `scopeId`; `blind Boolean @default(true)`; `dueOn`; `approvedByUid`, `approvedAt`; counters in `StocktakeCounter(stocktakeId, uid)`.
- `StocktakeLine`: `locationId` (required), `inventoryItemId` or `assetId` (exactly one), `counted Decimal?`, `expected Decimal?` (set when counted), `state CountState`, `condition`, `foundUnexpected Boolean`, `countedByUid`, `countedAt`, `recountOfId?`, `notCountedReason?`.
- SQL: unique `(stocktakeId, locationId, inventoryItemId)` where item not null; unique `(stocktakeId, assetId)` where asset not null. This also makes double Start harmless.
- `InventoryVariance`: ADD `kind` (`SHORTAGE`, `SURPLUS`, `MISSING_ASSET`, `FOUND_ELSEWHERE`, `CONDITION`), `explanation`, `outcome` (`LOSS`, `GAIN`, `TRANSFER`, `RECOUNT`, `RECORD_ERROR`, `MAINTENANCE`), `voucherId?`, `decidedByUid`.

## 7. Maintenance

```prisma
enum WorkOrderStatus { REPORTED APPROVED IN_PROGRESS AWAITING_CHECK CLOSED CANCELLED }
enum WorkOrderKind   { CORRECTIVE PREVENTIVE INSPECTION }
```

`MaintenanceWorkOrder(number, assetId?, roomId?, kind, priority, faultDescription, reportedByUid, approvedByUid, assigneeStaffId?, supplierId?, estimatedCost, actualCost, expenseId?, outOfServiceFrom, returnedToServiceAt, outcome, conditionAfter)`, one of asset or room required (rooms cover building faults). `MaintenanceSchedule(assetId, title, everyDays, nextDueOn, isActive)`. Parts used are stock issues carrying `workOrderId` (add the column to `StockVoucher`). Partial unique index: one open preventive order per schedule.

## 8. Disposal

`DisposalCase(number DSP-, status DRAFT|SUBMITTED|APPROVED|DISPOSED|REJECTED|CANCELLED, openedByUid, approvedByUid, approvedAt)`, `DisposalLine(caseId, assetId? | (itemId, locationId, quantity), reason, method SALE|DONATION|DESTRUCTION|TRADE_IN|OTHER, proceeds?, evidenceAttachmentId?)`. Unique: an asset appears on one open case.

## 9. Student issue

Add `STUDENT` to `AssetAssigneeType` and `studentId` to `AssetAssignment`. Stock issued to a student is an `ISSUE` voucher with `studentId` and `returnable Boolean`.
