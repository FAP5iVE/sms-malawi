-- Finance Hardening Plan P4-08 (A1-EV-B, OP-16/17; X-43; PR-14, PR-15; INV-18; SM-14; SoD-08; plan migration M11): asset advances v2.
--
-- An advance is money paid to a supplier ahead of delivery. Version 1 only tracked it (no ledger entry, no proof, no itemised closing).
--   asset_advances gains .... financialAccountId, method, paymentReference (the payment account it left from), evidenceId (proof of payment),
--                             supplierId (a real supplier instead of free text), purchaseOrderId (what the cap is measured against),
--                             financialTransactionId (the register entry that booked it: Dr Advances / Cr payment account, PR-14),
--                             expendedTotal / returnedTotal / writtenOffTotal (what the reconciliations have accounted for), version.
--                             INV-18: expended + returned + written off never exceed the amount, and a RECONCILED or WRITTEN_OFF advance is
--                             fully accounted for. Advances closed in version 1 are backfilled (RECONCILED as spent, WRITTEN_OFF as written off).
--   status ................. PARTIALLY_RECONCILED is added (SM-14). New enum value only; nothing is renamed.
--   asset_advance_reconciliations  one itemised step: spent (optionally against an approved expense), returned (to which payment account), written
--                             off (High Rank, with a reason), who did it, the register entry that booked it. Never changed or deleted.
--   AssetRequest -> AssetAdvance .. the foreign key changes from CASCADE to RESTRICT (an advance is never deleted with its request).
--   FinancialSourceType ..... ASSET_ADVANCE is added so the register can name the source.
--
-- EXPAND, with one constraint swap (CASCADE to RESTRICT). Nothing is dropped. Safe to run twice. One transaction.

BEGIN;

ALTER TYPE "AssetAdvanceStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_RECONCILED';
ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'ASSET_ADVANCE';

ALTER TABLE "asset_advances"
  ADD COLUMN IF NOT EXISTS "financialAccountId"     TEXT,
  ADD COLUMN IF NOT EXISTS "method"                 "PaymentMethod",
  ADD COLUMN IF NOT EXISTS "paymentReference"       TEXT,
  ADD COLUMN IF NOT EXISTS "referenceNormalized"    TEXT,
  ADD COLUMN IF NOT EXISTS "evidenceId"             TEXT,
  ADD COLUMN IF NOT EXISTS "supplierId"             TEXT,
  ADD COLUMN IF NOT EXISTS "purchaseOrderId"        TEXT,
  ADD COLUMN IF NOT EXISTS "financialTransactionId" TEXT,
  ADD COLUMN IF NOT EXISTS "expendedTotal"          DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "returnedTotal"          DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "writtenOffTotal"        DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "version"                INTEGER       NOT NULL DEFAULT 0;

-- Backfill: advances closed in version 1 are accounted for in full (as the closing they had). Only rows still at the defaults.
UPDATE "asset_advances" SET "expendedTotal" = "amount"
 WHERE "status" = 'RECONCILED' AND "expendedTotal" = 0 AND "returnedTotal" = 0 AND "writtenOffTotal" = 0;
UPDATE "asset_advances" SET "writtenOffTotal" = "amount"
 WHERE "status" = 'WRITTEN_OFF' AND "expendedTotal" = 0 AND "returnedTotal" = 0 AND "writtenOffTotal" = 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_advances_accounted' AND conrelid = to_regclass('"asset_advances"')) THEN
    ALTER TABLE "asset_advances" ADD CONSTRAINT "asset_advances_accounted"
      CHECK ("expendedTotal" >= 0 AND "returnedTotal" >= 0 AND "writtenOffTotal" >= 0
         AND "expendedTotal" + "returnedTotal" + "writtenOffTotal" <= "amount");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_advances_closed_is_accounted' AND conrelid = to_regclass('"asset_advances"')) THEN
    ALTER TABLE "asset_advances" ADD CONSTRAINT "asset_advances_closed_is_accounted"
      CHECK ("status"::text NOT IN ('RECONCILED', 'WRITTEN_OFF')
          OR "expendedTotal" + "returnedTotal" + "writtenOffTotal" = "amount");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_advances_financialAccountId_fkey' AND conrelid = to_regclass('"asset_advances"')) THEN
    ALTER TABLE "asset_advances" ADD CONSTRAINT "asset_advances_financialAccountId_fkey"
      FOREIGN KEY ("financialAccountId") REFERENCES "financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_advances_evidenceId_fkey' AND conrelid = to_regclass('"asset_advances"')) THEN
    ALTER TABLE "asset_advances" ADD CONSTRAINT "asset_advances_evidenceId_fkey"
      FOREIGN KEY ("evidenceId") REFERENCES "financial_evidence" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_advances_supplierId_fkey' AND conrelid = to_regclass('"asset_advances"')) THEN
    ALTER TABLE "asset_advances" ADD CONSTRAINT "asset_advances_supplierId_fkey"
      FOREIGN KEY ("supplierId") REFERENCES "suppliers" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_advances_purchaseOrderId_fkey' AND conrelid = to_regclass('"asset_advances"')) THEN
    ALTER TABLE "asset_advances" ADD CONSTRAINT "asset_advances_purchaseOrderId_fkey"
      FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_advances_financialTransactionId_fkey' AND conrelid = to_regclass('"asset_advances"')) THEN
    ALTER TABLE "asset_advances" ADD CONSTRAINT "asset_advances_financialTransactionId_fkey"
      FOREIGN KEY ("financialTransactionId") REFERENCES "financial_transactions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  -- CASCADE -> RESTRICT: an advance outlives any attempt to delete its request.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'asset_advances_assetRequestId_fkey' AND conrelid = to_regclass('"asset_advances"') AND confdeltype = 'c'
  ) THEN
    ALTER TABLE "asset_advances" DROP CONSTRAINT "asset_advances_assetRequestId_fkey";
    ALTER TABLE "asset_advances" ADD CONSTRAINT "asset_advances_assetRequestId_fkey"
      FOREIGN KEY ("assetRequestId") REFERENCES "asset_requests" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "asset_advances_supplierId_idx" ON "asset_advances" ("supplierId");
-- A payment reference is used once per payment account (a transfer slip is not advanced twice), among advances that were not closed as written off.
CREATE UNIQUE INDEX IF NOT EXISTS "asset_advances_reference_key"
  ON "asset_advances" ("financialAccountId", "referenceNormalized")
  WHERE "financialAccountId" IS NOT NULL AND "referenceNormalized" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "asset_advance_reconciliations" (
  "id"                     TEXT          NOT NULL,
  "advanceId"              TEXT          NOT NULL,
  "actualExpenditure"      DECIMAL(12,2) NOT NULL DEFAULT 0,
  "returnedAmount"         DECIMAL(12,2) NOT NULL DEFAULT 0,
  "returnAccountId"        TEXT,
  "returnReference"        TEXT,
  "writtenOffAmount"       DECIMAL(12,2) NOT NULL DEFAULT 0,
  "writeOffReason"         TEXT,
  "expenseId"              TEXT,
  "notes"                  TEXT,
  "preparedByUid"          TEXT          NOT NULL,
  "approvedByUid"          TEXT,
  "evidenceId"             TEXT,
  "financialTransactionId" TEXT,
  "createdAt"              TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "asset_advance_reconciliations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "asset_advance_reconciliations_amounts" CHECK (
    "actualExpenditure" >= 0 AND "returnedAmount" >= 0 AND "writtenOffAmount" >= 0
    AND "actualExpenditure" + "returnedAmount" + "writtenOffAmount" > 0),
  CONSTRAINT "asset_advance_reconciliations_writeoff_reason" CHECK ("writtenOffAmount" = 0 OR NULLIF(btrim(COALESCE("writeOffReason", '')), '') IS NOT NULL),
  CONSTRAINT "asset_advance_reconciliations_return_account" CHECK ("returnedAmount" = 0 OR "returnAccountId" IS NOT NULL),
  -- A write-off is its own step, decided by High Rank (named here); it carries no spending or return.
  CONSTRAINT "asset_advance_reconciliations_writeoff_approver" CHECK ("writtenOffAmount" = 0 OR "approvedByUid" IS NOT NULL),
  CONSTRAINT "asset_advance_reconciliations_writeoff_alone" CHECK ("writtenOffAmount" = 0 OR ("actualExpenditure" = 0 AND "returnedAmount" = 0)),
  CONSTRAINT "asset_advance_reconciliations_advanceId_fkey" FOREIGN KEY ("advanceId") REFERENCES "asset_advances" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "asset_advance_reconciliations_returnAccountId_fkey" FOREIGN KEY ("returnAccountId") REFERENCES "financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "asset_advance_reconciliations_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "expenses" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "asset_advance_reconciliations_evidenceId_fkey" FOREIGN KEY ("evidenceId") REFERENCES "financial_evidence" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "asset_advance_reconciliations_financialTransactionId_fkey" FOREIGN KEY ("financialTransactionId") REFERENCES "financial_transactions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "asset_advance_reconciliations_advanceId_idx" ON "asset_advance_reconciliations" ("advanceId");

CREATE OR REPLACE FUNCTION asset_advance_reconciliations_no_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'asset_advance_reconciliations rows are never changed or deleted' USING ERRCODE = '55000';
END $$;
DROP TRIGGER IF EXISTS "asset_advance_reconciliations_no_change_trg" ON "asset_advance_reconciliations";
CREATE TRIGGER "asset_advance_reconciliations_no_change_trg"
  BEFORE UPDATE OR DELETE ON "asset_advance_reconciliations"
  FOR EACH ROW EXECUTE FUNCTION asset_advance_reconciliations_no_change();

COMMIT;
