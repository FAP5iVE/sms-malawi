-- Finance Hardening Plan P3-09 (A1-§10C, A1-GL-06, INV-23; Part 3 §8.7, Part 4 §2.7):
-- instalments are reconciled to the money that pays them.
--
-- EXPAND, BACKFILL, THEN ENFORCE. Nothing is dropped or renamed.
--   * installments.paidAmount (default 0). The status PARTIAL was added in 20261210000000. Instalments already marked PAID
--     get paidAmount = amount, so the new CHECKs hold for them.
--   * installment_allocations: which payment (or credit application) paid how much of which instalment. A reversal marks the
--     row reversed; it never deletes it (trigger TRG-08 style).
--   * CHECKs: 0 <= paidAmount <= amount (CHK-14), status agrees with paidAmount (CHK-15, NOT VALID then validated if clean),
--     an allocation has exactly one source and a positive amount.
-- A plan is not reposted to the ledger: it divides a receivable that already exists (A1-GL-05).
-- Safe to run twice. One transaction.

BEGIN;

ALTER TABLE "installments" ADD COLUMN IF NOT EXISTS "paidAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- Backfill: an instalment that says PAID was paid in full.
UPDATE "installments" SET "paidAmount" = "amount" WHERE "status" = 'PAID' AND "paidAmount" = 0;

DO $$ BEGIN
  ALTER TABLE "installments" ADD CONSTRAINT "installments_paid_range_chk"
    CHECK ("amount" > 0 AND "paidAmount" >= 0 AND "paidAmount" <= "amount") NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "installments" WHERE NOT ("amount" > 0 AND "paidAmount" >= 0 AND "paidAmount" <= "amount")) THEN
    ALTER TABLE "installments" VALIDATE CONSTRAINT "installments_paid_range_chk";
  ELSE
    RAISE NOTICE 'installments_paid_range_chk left NOT VALID: some instalments have an amount of 0 or less, or a paid amount outside 0..amount. Repair them (P9), then validate.';
  END IF;
END $$;

-- PAID means paid in full, PARTIAL means some but not all; PENDING and OVERDUE may have some money on them (an overdue
-- instalment that was part paid stays OVERDUE until the rest arrives).
DO $$ BEGIN
  ALTER TABLE "installments" ADD CONSTRAINT "installments_status_paid_chk" CHECK (
    ("status" = 'PAID' AND "paidAmount" = "amount")
    OR ("status" = 'PARTIAL' AND "paidAmount" > 0 AND "paidAmount" < "amount")
    OR ("status" IN ('PENDING', 'OVERDUE') AND "paidAmount" < "amount")
  ) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "installments" WHERE NOT (
    ("status" = 'PAID' AND "paidAmount" = "amount")
    OR ("status" = 'PARTIAL' AND "paidAmount" > 0 AND "paidAmount" < "amount")
    OR ("status" IN ('PENDING', 'OVERDUE') AND "paidAmount" < "amount")
  )) THEN
    ALTER TABLE "installments" VALIDATE CONSTRAINT "installments_status_paid_chk";
  ELSE
    RAISE NOTICE 'installments_status_paid_chk left NOT VALID: some instalments have a status that disagrees with their paid amount. Repair them (P9), then validate.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "installment_allocations" (
  "id"                  TEXT NOT NULL,
  "installmentId"       TEXT NOT NULL,
  "paymentId"           TEXT,
  "creditApplicationId" TEXT,
  "amount"              DECIMAL(12,2) NOT NULL,
  "allocatedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reversedAt"          TIMESTAMP(3),
  CONSTRAINT "installment_allocations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "installment_allocations_amount_chk" CHECK ("amount" > 0),
  CONSTRAINT "installment_allocations_one_source_chk" CHECK (("paymentId" IS NOT NULL) <> ("creditApplicationId" IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS "installment_allocations_payment_key"
  ON "installment_allocations" ("installmentId", "paymentId") WHERE "paymentId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "installment_allocations_credit_key"
  ON "installment_allocations" ("installmentId", "creditApplicationId") WHERE "creditApplicationId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "installment_allocations_paymentId_idx" ON "installment_allocations" ("paymentId");
CREATE INDEX IF NOT EXISTS "installment_allocations_creditApplicationId_idx" ON "installment_allocations" ("creditApplicationId");

DO $$ BEGIN
  ALTER TABLE "installment_allocations" ADD CONSTRAINT "installment_allocations_installmentId_fkey" FOREIGN KEY ("installmentId")
    REFERENCES "installments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "installment_allocations" ADD CONSTRAINT "installment_allocations_paymentId_fkey" FOREIGN KEY ("paymentId")
    REFERENCES "payments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "installment_allocations" ADD CONSTRAINT "installment_allocations_creditApplicationId_fkey" FOREIGN KEY ("creditApplicationId")
    REFERENCES "credit_applications" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- An allocation is history once written: a reversal sets reversedAt, nothing is deleted.
CREATE OR REPLACE FUNCTION installment_allocations_forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'installment_allocations rows cannot be deleted' USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS installment_allocations_no_delete ON "installment_allocations";
CREATE TRIGGER installment_allocations_no_delete BEFORE DELETE ON "installment_allocations"
  FOR EACH ROW EXECUTE FUNCTION installment_allocations_forbid_delete();

COMMIT;
