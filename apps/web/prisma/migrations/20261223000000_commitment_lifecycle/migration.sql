-- Finance Hardening Plan P4-04 (A1-F7, OP-11; X-29; UQ-11, UQ-12; INV-05; plan migration M08, fourth part): commitment lifecycle.
--
-- A budget commitment is money promised to a requisition (RESERVED) and then to a purchase order (COMMITTED), and is used up as
-- expenses are approved against that order (consumption) or given back (release).
--   budget_commitments.consumedAmount ... how much of the commitment expenses have used.
--   budget_commitments.releasedAmount ... how much was given back, with releaseReason, releasedByUid and releasedAt.
--                                        What a commitment still holds is amount - consumedAmount - releasedAmount (its "remaining").
--   status CONSUMED ..................... only when nothing remains (a check).
--   budget_consumptions ................. one row per expense that used part of a commitment. Written once; never changed or deleted.
--   UQ-11 ............................... one active (RESERVED or COMMITTED) commitment per requisition.
--   UQ-12 ............................... one active commitment per purchase order.
--                                        If the data already breaks either rule the unique INDEX is not built (a NOTICE says so) and the
--                                        service refuses new duplicates; nothing is changed or merged here.
--
-- BACKFILL: commitments already CONSUMED get consumedAmount = amount (and one consumption row when the expense is known), so the
-- remaining of every old commitment is what it was. RELEASED and CANCELLED commitments get releasedAmount = amount.
--
-- EXPAND ONLY. Nothing is dropped; the status values stay as they are. Safe to run twice. One transaction.

BEGIN;

ALTER TABLE "budget_commitments"
  ADD COLUMN IF NOT EXISTS "consumedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "releasedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "releaseReason"  TEXT,
  ADD COLUMN IF NOT EXISTS "releasedByUid"  TEXT,
  ADD COLUMN IF NOT EXISTS "releasedAt"     TIMESTAMP(3);

-- Backfill only rows still at the defaults, so a second run changes nothing.
UPDATE "budget_commitments"
   SET "consumedAmount" = "amount"
 WHERE "status" = 'CONSUMED' AND "consumedAmount" = 0 AND "releasedAmount" = 0;
UPDATE "budget_commitments"
   SET "releasedAmount" = "amount", "releasedAt" = COALESCE("releasedAt", "updatedAt")
 WHERE "status" IN ('RELEASED', 'CANCELLED') AND "consumedAmount" = 0 AND "releasedAmount" = 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_commitments_amounts' AND conrelid = to_regclass('"budget_commitments"')) THEN
    ALTER TABLE "budget_commitments" ADD CONSTRAINT "budget_commitments_amounts"
      CHECK ("amount" >= 0 AND "consumedAmount" >= 0 AND "releasedAmount" >= 0 AND "consumedAmount" + "releasedAmount" <= "amount");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_commitments_consumed_is_empty' AND conrelid = to_regclass('"budget_commitments"')) THEN
    ALTER TABLE "budget_commitments" ADD CONSTRAINT "budget_commitments_consumed_is_empty"
      CHECK ("status" <> 'CONSUMED' OR "consumedAmount" + "releasedAmount" = "amount");
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "budget_consumptions" (
  "id"           TEXT          NOT NULL,
  "commitmentId" TEXT          NOT NULL,
  "expenseId"    TEXT          NOT NULL,
  "amount"       DECIMAL(12,2) NOT NULL,
  "createdByUid" TEXT          NOT NULL,
  "createdAt"    TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "budget_consumptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "budget_consumptions_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "budget_consumptions_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "budget_commitments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "budget_consumptions_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "expenses" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "budget_consumptions_commitmentId_expenseId_key" ON "budget_consumptions" ("commitmentId", "expenseId");
CREATE INDEX IF NOT EXISTS "budget_consumptions_expenseId_idx" ON "budget_consumptions" ("expenseId");

CREATE OR REPLACE FUNCTION budget_consumptions_no_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'budget_consumptions rows are never changed or deleted' USING ERRCODE = '55000';
END $$;

DROP TRIGGER IF EXISTS "budget_consumptions_no_change_trg" ON "budget_consumptions";
CREATE TRIGGER "budget_consumptions_no_change_trg"
  BEFORE UPDATE OR DELETE ON "budget_consumptions"
  FOR EACH ROW EXECUTE FUNCTION budget_consumptions_no_change();

-- UQ-11 and UQ-12: one active commitment per requisition, and per purchase order.
DO $$
DECLARE
  dup_requisitions integer;
  dup_orders integer;
BEGIN
  SELECT count(*) INTO dup_requisitions FROM (
    SELECT 1 FROM "budget_commitments"
     WHERE "status" IN ('RESERVED', 'COMMITTED') AND "purchaseRequisitionId" IS NOT NULL
     GROUP BY "purchaseRequisitionId" HAVING count(*) > 1
  ) d;
  SELECT count(*) INTO dup_orders FROM (
    SELECT 1 FROM "budget_commitments"
     WHERE "status" IN ('RESERVED', 'COMMITTED') AND "purchaseOrderId" IS NOT NULL
     GROUP BY "purchaseOrderId" HAVING count(*) > 1
  ) d;

  IF dup_requisitions > 0 THEN
    RAISE NOTICE 'budget_commitments: % requisition(s) already have more than one active commitment; unique index "budget_commitments_requisition_active_key" NOT created.', dup_requisitions;
  ELSIF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'budget_commitments_requisition_active_key') THEN
    CREATE UNIQUE INDEX "budget_commitments_requisition_active_key" ON "budget_commitments" ("purchaseRequisitionId")
      WHERE "status" IN ('RESERVED', 'COMMITTED') AND "purchaseRequisitionId" IS NOT NULL;
  END IF;

  IF dup_orders > 0 THEN
    RAISE NOTICE 'budget_commitments: % purchase order(s) already have more than one active commitment; unique index "budget_commitments_order_active_key" NOT created.', dup_orders;
  ELSIF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'budget_commitments_order_active_key') THEN
    CREATE UNIQUE INDEX "budget_commitments_order_active_key" ON "budget_commitments" ("purchaseOrderId")
      WHERE "status" IN ('RESERVED', 'COMMITTED') AND "purchaseOrderId" IS NOT NULL;
  END IF;
END $$;

COMMIT;
