-- Finance Hardening Plan P3-03 (A1-F4, A1-F6; D-02, D-04; Part 3 §8.3, UQ-07, UQ-08, CHK-05, TRG-07):
-- payments that know which real account received them, carry a number and a reference that cannot be used twice,
-- and keep what was applied to each fee apart from what was left over.
--
--   payments              paymentNumber (PMT-YYYY-000000), financialAccountId, creditAmount, referenceNormalized,
--                         referenceNamespace, methodDetails, payerName, status (RECORDED / REVERSED),
--                         verificationStatus, recordedAt (when it was keyed; paidAt stays the business date),
--                         reversedAt/By/Reason, reversalApprovedByUid, idempotencyKey
--   payment_allocations   appliedAmount (what reduced the fee), excessAmount (what did not); `amount` keeps the legacy
--                         meaning (what the cashier asked for). Both are NULL on rows from before this migration.
--   UQ-07                 one payment number each
--   UQ-08                 one (referenceNamespace, referenceNormalized) per payment that is not reversed
--   CHK-05                applied and excess are never negative
--   TRG-07                amount, invoice, method, receiving account and paid-on date of a numbered payment never change
--                         after it is written (a mistake is reversed, never edited)
--   payment_allocations -> payments is RESTRICT instead of CASCADE
--
-- EXPAND ONLY: nullable or defaulted columns, new enums, constraints and a trigger that bind only rows the new
-- version of the application writes (paymentNumber IS NOT NULL). The previous version keeps working: it never sets the
-- new columns. Payments from before keep paymentNumber NULL and are numbered, if ever, in the P9 cutover.
-- Safe to run twice. One transaction.

BEGIN;

DO $$ BEGIN
  CREATE TYPE "PaymentStatus" AS ENUM ('RECORDED', 'REVERSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "PaymentVerificationStatus" AS ENUM ('UNVERIFIED', 'MATCHED', 'DISPUTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "payments"
  ADD COLUMN IF NOT EXISTS "paymentNumber"         TEXT,
  ADD COLUMN IF NOT EXISTS "financialAccountId"    TEXT,
  ADD COLUMN IF NOT EXISTS "creditAmount"          DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "referenceNormalized"   TEXT,
  ADD COLUMN IF NOT EXISTS "referenceNamespace"    TEXT,
  ADD COLUMN IF NOT EXISTS "methodDetails"         JSONB,
  ADD COLUMN IF NOT EXISTS "payerName"             TEXT,
  ADD COLUMN IF NOT EXISTS "status"                "PaymentStatus" NOT NULL DEFAULT 'RECORDED',
  ADD COLUMN IF NOT EXISTS "verificationStatus"    "PaymentVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN IF NOT EXISTS "recordedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "reversedAt"            TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reversedByUid"         TEXT,
  ADD COLUMN IF NOT EXISTS "reversalReason"        TEXT,
  ADD COLUMN IF NOT EXISTS "reversalApprovedByUid" TEXT,
  ADD COLUMN IF NOT EXISTS "idempotencyKey"        TEXT;

ALTER TABLE "payment_allocations"
  ADD COLUMN IF NOT EXISTS "appliedAmount" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "excessAmount"  DECIMAL(12,2);

-- UQ-07
CREATE UNIQUE INDEX IF NOT EXISTS "payments_paymentNumber_key"
  ON "payments" ("paymentNumber") WHERE "paymentNumber" IS NOT NULL;

-- UQ-08: a bank, mobile-money or POS reference identifies one real payment. A reversed payment frees its reference.
CREATE UNIQUE INDEX IF NOT EXISTS "payments_reference_key"
  ON "payments" ("referenceNamespace", "referenceNormalized")
  WHERE "referenceNormalized" IS NOT NULL AND "status" <> 'REVERSED';

CREATE INDEX IF NOT EXISTS "payments_financialAccountId_paidAt_idx" ON "payments" ("financialAccountId", "paidAt");
CREATE INDEX IF NOT EXISTS "payments_status_idx" ON "payments" ("status");
CREATE UNIQUE INDEX IF NOT EXISTS "payments_idempotencyKey_key"
  ON "payments" ("idempotencyKey") WHERE "idempotencyKey" IS NOT NULL;

DO $$ BEGIN
  ALTER TABLE "payments"
    ADD CONSTRAINT "payments_financialAccountId_fkey" FOREIGN KEY ("financialAccountId")
    REFERENCES "financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A numbered payment is a positive amount, and its credit is part of that amount.
DO $$ BEGIN
  ALTER TABLE "payments"
    ADD CONSTRAINT "payments_v2_amounts_chk" CHECK (
      "paymentNumber" IS NULL OR ("amount" > 0 AND "creditAmount" >= 0 AND "creditAmount" <= "amount")
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CHK-05
DO $$ BEGIN
  ALTER TABLE "payment_allocations"
    ADD CONSTRAINT "payment_allocations_applied_chk" CHECK (
      ("appliedAmount" IS NULL OR "appliedAmount" >= 0) AND ("excessAmount" IS NULL OR "excessAmount" >= 0)
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- payment_allocations -> payments: an allocation is never deleted with its payment.
ALTER TABLE "payment_allocations" DROP CONSTRAINT IF EXISTS "payment_allocations_paymentId_fkey";
ALTER TABLE "payment_allocations"
  ADD CONSTRAINT "payment_allocations_paymentId_fkey" FOREIGN KEY ("paymentId")
  REFERENCES "payments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- TRG-07
CREATE OR REPLACE FUNCTION payments_freeze_money() RETURNS trigger AS $fn$
BEGIN
  IF OLD."paymentNumber" IS NOT NULL AND (
       NEW."amount"             IS DISTINCT FROM OLD."amount"
    OR NEW."invoiceId"          IS DISTINCT FROM OLD."invoiceId"
    OR NEW."method"             IS DISTINCT FROM OLD."method"
    OR NEW."financialAccountId" IS DISTINCT FROM OLD."financialAccountId"
    OR NEW."paidAt"             IS DISTINCT FROM OLD."paidAt"
    OR NEW."paymentNumber"      IS DISTINCT FROM OLD."paymentNumber"
    OR NEW."creditAmount"       IS DISTINCT FROM OLD."creditAmount"
  ) THEN
    RAISE EXCEPTION 'The money fields of payment % cannot be changed; reverse the payment instead.', OLD."paymentNumber"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "payments_freeze_money_trg" ON "payments";
CREATE TRIGGER "payments_freeze_money_trg"
  BEFORE UPDATE ON "payments"
  FOR EACH ROW EXECUTE FUNCTION payments_freeze_money();

COMMIT;
