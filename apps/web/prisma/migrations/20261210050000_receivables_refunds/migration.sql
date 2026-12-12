-- Finance Hardening Plan P3-07 (D-22, SM-15, SoD-03, PR-05, INV-04; Part 4 §4.2):
-- the refund of student credit: request, approve (the credit is claimed), pay.
--
-- EXPAND ONLY: one new table, two new enums. Nothing existing is changed; the previous version of the application never
-- reads it. Safe to run twice. One transaction.

BEGIN;

DO $$ BEGIN
  CREATE TYPE "RefundStatus" AS ENUM ('REQUESTED', 'APPROVED', 'PAID', 'REJECTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "RefundSource" AS ENUM ('CREDIT', 'PAYMENT_REVERSAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "refunds" (
  "id"                  TEXT NOT NULL,
  "refundNumber"        TEXT NOT NULL,
  "studentId"           TEXT NOT NULL,
  "source"              "RefundSource" NOT NULL DEFAULT 'CREDIT',
  "studentCreditId"     TEXT,
  "paymentId"           TEXT,
  "amount"              DECIMAL(12,2) NOT NULL,
  "method"              "PaymentMethod" NOT NULL,
  "financialAccountId"  TEXT NOT NULL,
  "reference"           TEXT,
  "reason"              TEXT NOT NULL,
  "status"              "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
  "requestedByUid"      TEXT NOT NULL,
  "requestedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedByUid"       TEXT,
  "approvedAt"          TIMESTAMP(3),
  "paidByUid"           TEXT,
  "paidAt"              TIMESTAMP(3),
  "decidedByUid"        TEXT,
  "decidedAt"           TIMESTAMP(3),
  "decisionNotes"       TEXT,
  "approvalTransactionId" TEXT,
  "paymentTransactionId"  TEXT,
  "version"             INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "refunds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "refunds_amount_chk" CHECK ("amount" > 0),
  CONSTRAINT "refunds_reason_chk" CHECK (length(btrim("reason")) > 0),
  CONSTRAINT "refunds_source_chk" CHECK (
    ("source" = 'CREDIT' AND "studentCreditId" IS NOT NULL)
    OR ("source" = 'PAYMENT_REVERSAL' AND "paymentId" IS NOT NULL)
  ),
  -- SoD-03: whoever asked never approves; whoever approved never pays.
  CONSTRAINT "refunds_sod_approve_chk" CHECK ("approvedByUid" IS NULL OR "approvedByUid" <> "requestedByUid"),
  CONSTRAINT "refunds_sod_pay_chk" CHECK ("paidByUid" IS NULL OR "approvedByUid" IS NULL OR "paidByUid" <> "approvedByUid"),
  CONSTRAINT "refunds_decided_sod_chk" CHECK ("decidedByUid" IS NULL OR "status" = 'CANCELLED' OR "decidedByUid" <> "requestedByUid"),
  CONSTRAINT "refunds_paid_chk" CHECK (
    "status" <> 'PAID' OR ("approvedByUid" IS NOT NULL AND "paidByUid" IS NOT NULL AND "paidAt" IS NOT NULL)
  ),
  CONSTRAINT "refunds_approved_chk" CHECK (
    "status" NOT IN ('APPROVED', 'PAID') OR ("approvedByUid" IS NOT NULL AND "approvedAt" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "refunds_refundNumber_key" ON "refunds" ("refundNumber");
CREATE INDEX IF NOT EXISTS "refunds_studentId_idx" ON "refunds" ("studentId");
CREATE INDEX IF NOT EXISTS "refunds_status_idx" ON "refunds" ("status");
CREATE INDEX IF NOT EXISTS "refunds_studentCreditId_idx" ON "refunds" ("studentCreditId");
CREATE INDEX IF NOT EXISTS "refunds_financialAccountId_idx" ON "refunds" ("financialAccountId");

DO $$ BEGIN
  ALTER TABLE "refunds" ADD CONSTRAINT "refunds_studentId_fkey" FOREIGN KEY ("studentId")
    REFERENCES "students" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "refunds" ADD CONSTRAINT "refunds_studentCreditId_fkey" FOREIGN KEY ("studentCreditId")
    REFERENCES "student_credits" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "refunds" ADD CONSTRAINT "refunds_paymentId_fkey" FOREIGN KEY ("paymentId")
    REFERENCES "payments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "refunds" ADD CONSTRAINT "refunds_financialAccountId_fkey" FOREIGN KEY ("financialAccountId")
    REFERENCES "financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- TRG-08 (no deletes) for refunds: a refund is history once asked for.
CREATE OR REPLACE FUNCTION refunds_forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'refunds cannot be deleted (%)', OLD."refundNumber" USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS refunds_no_delete ON "refunds";
CREATE TRIGGER refunds_no_delete BEFORE DELETE ON "refunds"
  FOR EACH ROW EXECUTE FUNCTION refunds_forbid_delete();

COMMIT;
