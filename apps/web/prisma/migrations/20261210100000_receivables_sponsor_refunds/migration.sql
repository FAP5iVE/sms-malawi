-- Finance Hardening Plan P3 follow-up (I-153, PR-05 for sponsors, SoD-03): giving a sponsor's unallocated advance back.
--
-- A sponsor payment can be larger than what its charges needed; the rest is held as "Sponsor funds in advance" (2300). This
-- lets Finance return that rest: request, approve (never the requester), pay (never the approver). Approval takes the money
-- out of the advance in one conditional update (`sponsor_payments.refundedAmount`), so it cannot also be allocated to a
-- charge. The same people rules as student refunds, also as CHECK constraints.
--
-- EXPAND ONLY: one new column with a default, one new table (reuses the existing RefundStatus enum). Existing rows are untouched.
-- Safe to run twice. One transaction.

BEGIN;

-- How much of the payment has been (or is being) given back. The advance still held is amount - allocated - refunded.
ALTER TABLE "sponsor_payments" ADD COLUMN IF NOT EXISTS "refundedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;
DO $$ BEGIN
  ALTER TABLE "sponsor_payments" ADD CONSTRAINT "sponsor_payments_refunded_chk"
    CHECK ("refundedAmount" >= 0 AND "allocatedAmount" + "refundedAmount" <= "amount");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "sponsor_refunds" (
  "id"                    TEXT NOT NULL,
  "refundNumber"          TEXT NOT NULL,
  "sponsorId"             TEXT NOT NULL,
  "sponsorPaymentId"      TEXT NOT NULL,
  "amount"                DECIMAL(12,2) NOT NULL,
  "method"                "PaymentMethod" NOT NULL,
  "financialAccountId"    TEXT NOT NULL,
  "reference"             TEXT,
  "reason"                TEXT NOT NULL,
  "status"                "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
  "requestedByUid"        TEXT NOT NULL,
  "requestedAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedByUid"         TEXT,
  "approvedAt"            TIMESTAMP(3),
  "paidByUid"             TEXT,
  "paidAt"                TIMESTAMP(3),
  "decidedByUid"          TEXT,
  "decidedAt"             TIMESTAMP(3),
  "decisionNotes"         TEXT,
  "approvalTransactionId" TEXT,
  "paymentTransactionId"  TEXT,
  "version"               INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "sponsor_refunds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sponsor_refunds_amount_chk" CHECK ("amount" > 0),
  CONSTRAINT "sponsor_refunds_reason_chk" CHECK (length(btrim("reason")) > 0),
  CONSTRAINT "sponsor_refunds_sod_approve_chk" CHECK ("approvedByUid" IS NULL OR "approvedByUid" <> "requestedByUid"),
  CONSTRAINT "sponsor_refunds_sod_pay_chk" CHECK ("paidByUid" IS NULL OR "approvedByUid" IS NULL OR "paidByUid" <> "approvedByUid"),
  CONSTRAINT "sponsor_refunds_decided_sod_chk" CHECK ("decidedByUid" IS NULL OR "status" = 'CANCELLED' OR "decidedByUid" <> "requestedByUid"),
  CONSTRAINT "sponsor_refunds_paid_chk" CHECK (
    "status" <> 'PAID' OR ("approvedByUid" IS NOT NULL AND "paidByUid" IS NOT NULL AND "paidAt" IS NOT NULL)
  ),
  CONSTRAINT "sponsor_refunds_approved_chk" CHECK (
    "status" NOT IN ('APPROVED', 'PAID') OR ("approvedByUid" IS NOT NULL AND "approvedAt" IS NOT NULL)
  ),
  -- Money leaves by CASH without a reference; anything else needs the bank, mobile money or cheque reference once paid.
  CONSTRAINT "sponsor_refunds_reference_chk" CHECK (
    "status" <> 'PAID' OR "method" = 'CASH' OR ("reference" IS NOT NULL AND length(btrim("reference")) > 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "sponsor_refunds_refundNumber_key" ON "sponsor_refunds" ("refundNumber");
CREATE INDEX IF NOT EXISTS "sponsor_refunds_sponsorId_idx" ON "sponsor_refunds" ("sponsorId");
CREATE INDEX IF NOT EXISTS "sponsor_refunds_sponsorPaymentId_idx" ON "sponsor_refunds" ("sponsorPaymentId");
CREATE INDEX IF NOT EXISTS "sponsor_refunds_status_idx" ON "sponsor_refunds" ("status");
CREATE INDEX IF NOT EXISTS "sponsor_refunds_financialAccountId_idx" ON "sponsor_refunds" ("financialAccountId");

DO $$ BEGIN
  ALTER TABLE "sponsor_refunds" ADD CONSTRAINT "sponsor_refunds_sponsorId_fkey" FOREIGN KEY ("sponsorId")
    REFERENCES "sponsors" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "sponsor_refunds" ADD CONSTRAINT "sponsor_refunds_sponsorPaymentId_fkey" FOREIGN KEY ("sponsorPaymentId")
    REFERENCES "sponsor_payments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "sponsor_refunds" ADD CONSTRAINT "sponsor_refunds_financialAccountId_fkey" FOREIGN KEY ("financialAccountId")
    REFERENCES "financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- TRG-08 (no deletes): a sponsor refund is history once asked for.
CREATE OR REPLACE FUNCTION sponsor_refunds_forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'sponsor refunds cannot be deleted (%)', OLD."refundNumber" USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sponsor_refunds_no_delete ON "sponsor_refunds";
CREATE TRIGGER sponsor_refunds_no_delete BEFORE DELETE ON "sponsor_refunds"
  FOR EACH ROW EXECUTE FUNCTION sponsor_refunds_forbid_delete();

COMMIT;
