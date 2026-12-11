-- Finance Hardening Plan P3 follow-up (I-140, Part 4 §4.2): the refund of a reversed payment.
--
-- A reversal request may say "and return the money to the payer": how it will be paid back (method) and from which
-- payment account. When the reversal is approved the system opens an APPROVED refund (source PAYMENT_REVERSAL) that a
-- third person then pays. Only one such refund can exist per payment.
--
-- EXPAND ONLY: two nullable columns, one CHECK, one FK, one partial unique index. Safe to run twice. One transaction.

BEGIN;

ALTER TABLE "payment_reversal_requests" ADD COLUMN IF NOT EXISTS "refundMethod"    "PaymentMethod";
ALTER TABLE "payment_reversal_requests" ADD COLUMN IF NOT EXISTS "refundAccountId" TEXT;

-- Both or neither: a refund needs to say how and from where.
DO $$ BEGIN
  ALTER TABLE "payment_reversal_requests" ADD CONSTRAINT "payment_reversal_requests_refund_chk"
    CHECK (("refundMethod" IS NULL) = ("refundAccountId" IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "payment_reversal_requests" ADD CONSTRAINT "payment_reversal_requests_refundAccountId_fkey"
    FOREIGN KEY ("refundAccountId") REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- One refund of a reversed payment, ever. (A refund of credit has no payment.)
CREATE UNIQUE INDEX IF NOT EXISTS "refunds_reversal_payment_key"
  ON "refunds" ("paymentId") WHERE "source" = 'PAYMENT_REVERSAL';

COMMIT;
