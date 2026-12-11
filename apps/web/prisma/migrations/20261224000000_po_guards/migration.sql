-- Finance Hardening Plan P4-05 (A1-§10B, OP-12; X-34; UQ-13; D-15, OQ-10; plan migration M08, fifth part): purchase order guards.
--
--   purchase_orders.purchaseRequisitionId ... is already NOT NULL in this database (the plan expected it to be nullable and to need a
--                                             backfill from quotation, RFQ and requisition). Nothing to backfill; the column is not changed.
--   UQ-13 ................................... one purchase order per requisition that is not CANCELLED (the owner's answer to OQ-10: one PO per
--                                             requisition, enforced). A partial unique index. If two live orders already share a requisition
--                                             the index is NOT built (a NOTICE says so, with how to list them) and the service refuses a second
--                                             live order either way; nothing is changed or merged here.
--   total = subtotal + tax .................. a check on purchase orders, added only if every existing order already satisfies it (an older
--                                             order whose total was worked out with floating point could not be updated otherwise).
--
-- EXPAND ONLY. Nothing is dropped. Safe to run twice. One transaction.

BEGIN;

DO $$
DECLARE
  dup_requisitions integer;
  bad_totals integer;
BEGIN
  SELECT count(*) INTO dup_requisitions FROM (
    SELECT 1 FROM "purchase_orders" WHERE "status" <> 'CANCELLED' GROUP BY "purchaseRequisitionId" HAVING count(*) > 1
  ) d;

  IF dup_requisitions > 0 THEN
    RAISE NOTICE 'purchase_orders: % requisition(s) already have more than one live purchase order; unique index "purchase_orders_requisition_active_key" NOT created. '
                 'List them with: SELECT "purchaseRequisitionId", count(*) FROM "purchase_orders" WHERE "status" <> ''CANCELLED'' GROUP BY 1 HAVING count(*) > 1;', dup_requisitions;
  ELSIF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'purchase_orders_requisition_active_key') THEN
    CREATE UNIQUE INDEX "purchase_orders_requisition_active_key" ON "purchase_orders" ("purchaseRequisitionId") WHERE "status" <> 'CANCELLED';
  END IF;

  SELECT count(*) INTO bad_totals FROM "purchase_orders" WHERE "total" <> "subtotal" + "tax" OR "total" < 0 OR "subtotal" < 0 OR "tax" < 0;
  IF bad_totals > 0 THEN
    RAISE NOTICE 'purchase_orders: % order(s) have a total that is not subtotal + tax, or a negative amount; the check "purchase_orders_totals" was NOT added.', bad_totals;
  ELSIF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_orders_totals' AND conrelid = to_regclass('"purchase_orders"')) THEN
    ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_totals"
      CHECK ("total" = "subtotal" + "tax" AND "total" >= 0 AND "subtotal" >= 0 AND "tax" >= 0);
  END IF;
END $$;

COMMIT;
