-- Finance Hardening Plan P3-10 (X-25, A1-F5; Part 3 §2, Part 4 §3.4):
-- receipts get their own sequential number, a snapshot of the account they were received into, and a reversed version.
--
-- EXPAND ONLY. Nothing is dropped, renamed or backfilled.
--   * payments.receiptNumber   RCT-YYYY-000000, given when a payment is recorded under the new rules. Payments from before
--                              keep the number printed on their receipt (prefix-and-id) and are not renumbered: a receipt
--                              already in a parent's hands must not change its number.
--   * payments.receiptAccountName / receiptAccountLast4   what the receipt prints for the account (a later rename or a
--                              replaced account never changes an old receipt). Never the full number.
--   * payments.reversedReceiptKey   the stamped copy drawn for a reversed payment. receiptKey (the original) is left alone.
-- Safe to run twice. One transaction.

BEGIN;

ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "receiptNumber"       TEXT;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "receiptAccountName"  TEXT;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "receiptAccountLast4" TEXT;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "reversedReceiptKey"  TEXT;

-- UQ-31: a receipt number belongs to one payment.
CREATE UNIQUE INDEX IF NOT EXISTS "payments_receiptNumber_key" ON "payments" ("receiptNumber") WHERE "receiptNumber" IS NOT NULL;

DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_receipt_number_chk"
    CHECK ("receiptNumber" IS NULL OR "receiptNumber" ~ '^RCT-[0-9]{4}-[0-9]{6,}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Only the last four digits are ever stored on a receipt.
DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_receipt_last4_chk"
    CHECK ("receiptAccountLast4" IS NULL OR "receiptAccountLast4" ~ '^[0-9A-Za-z]{1,4}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMIT;
