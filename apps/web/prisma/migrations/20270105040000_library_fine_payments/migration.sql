-- Finance Hardening Plan P6-02 (M10; Part 3 §11, UQ-29, TRG-08; Part 4 §9.3; D-07, A1-F10).
--
-- One row per payment of a library fine, taken at the Finance counter. A fine can have several rows (a part payment,
-- when library.fines.allowPartialPayment is on) and a row can be reversed once. The fine's amountPaid and status are
-- the sum of the rows that are not reversed (the application keeps them in step inside one transaction).
--
--   table       library_fine_payments, numbered LFP-<year>-<n>
--   enums       LibraryFinePaymentStatus (RECORDED, REVERSED), LibraryFinePaymentSource (COUNTER, PAYROLL_DEDUCTION)
--   UQ-29       a provider reference is used once per namespace, until the payment that used it is reversed
--   rules       amount > 0; a reference is required unless the method is CASH; a reversed row says who and when
--   triggers    TRG-08 no delete; the money fields of a row never change after it is written
--
-- payslipId has no foreign key on purpose: the payroll deduction (P5-08) is not built, and it will add the
-- relation when it exists. Until then source is always COUNTER.
--
-- WHAT THE PREVIOUS VERSION OF THE APPLICATION DOES AGAINST THIS SCHEMA
--   Nothing changes for it. It never reads or writes this table. It still marks a fine PAID through the old route,
--   without a payment row; that route is closed (410) once finance.v2.fines is on.
--
-- EXPAND ONLY. Safe to run twice. One transaction. Needs "library_fines" and "financial_accounts", the PaymentMethod
-- enum, "sequence_counters" and the enum value added by 20270105030000.

BEGIN;

DO $$ BEGIN
  CREATE TYPE "LibraryFinePaymentStatus" AS ENUM ('RECORDED', 'REVERSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "LibraryFinePaymentSource" AS ENUM ('COUNTER', 'PAYROLL_DEDUCTION');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "library_fine_payments" (
  "id"                    text PRIMARY KEY,
  "paymentNumber"         text NOT NULL,
  "fineId"                text NOT NULL,
  "amount"                decimal(10,2) NOT NULL,
  "method"                "PaymentMethod" NOT NULL,
  "financialAccountId"    text NOT NULL,
  "reference"             text,
  "referenceNormalized"   text,
  "referenceNamespace"    text,
  "paidAt"                timestamp(3) NOT NULL,
  "receivedByUid"         text NOT NULL,
  "source"                "LibraryFinePaymentSource" NOT NULL DEFAULT 'COUNTER',
  "payslipId"             text,
  "evidenceKey"           text,
  "receiptKey"            text,
  "status"                "LibraryFinePaymentStatus" NOT NULL DEFAULT 'RECORDED',
  "financialTransactionId" text,
  "idempotencyKey"        text,
  "reversalRequestedByUid" text,
  "reversalRequestedAt"   timestamp(3),
  "reversalReason"        text,
  "reversedByUid"         text,
  "reversedAt"            timestamp(3),
  "reversalTransactionId" text,
  "createdAt"             timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "library_fine_payments_paymentNumber_key" ON "library_fine_payments" ("paymentNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "library_fine_payments_idempotencyKey_key" ON "library_fine_payments" ("idempotencyKey");
CREATE INDEX IF NOT EXISTS "library_fine_payments_fineId_idx" ON "library_fine_payments" ("fineId");
CREATE INDEX IF NOT EXISTS "library_fine_payments_financialAccountId_idx" ON "library_fine_payments" ("financialAccountId");
CREATE INDEX IF NOT EXISTS "library_fine_payments_paidAt_idx" ON "library_fine_payments" ("paidAt");

-- UQ-29: the same provider reference cannot be taken twice, across every fine, until the payment is reversed.
CREATE UNIQUE INDEX IF NOT EXISTS "library_fine_payments_reference_key"
  ON "library_fine_payments" ("referenceNamespace", "referenceNormalized")
  WHERE "status" <> 'REVERSED' AND "referenceNormalized" IS NOT NULL;

DO $$ BEGIN
  ALTER TABLE "library_fine_payments"
    ADD CONSTRAINT "library_fine_payments_fineId_fkey" FOREIGN KEY ("fineId") REFERENCES "library_fines" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "library_fine_payments"
    ADD CONSTRAINT "library_fine_payments_financialAccountId_fkey" FOREIGN KEY ("financialAccountId") REFERENCES "financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "library_fine_payments"
    ADD CONSTRAINT "library_fine_payments_amount_check" CHECK ("amount" > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "library_fine_payments"
    ADD CONSTRAINT "library_fine_payments_reference_check"
    CHECK ("method" = 'CASH' OR ("reference" IS NOT NULL AND "referenceNormalized" IS NOT NULL AND "referenceNamespace" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "library_fine_payments"
    ADD CONSTRAINT "library_fine_payments_reversed_check"
    CHECK (("status" = 'REVERSED') = ("reversedAt" IS NOT NULL AND "reversedByUid" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The money fields of a payment never change once it is written, and a payment is never deleted (TRG-08).
-- Only the reversal, the receipt pointer and the register link may be written afterwards.
CREATE OR REPLACE FUNCTION library_fine_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'library_fine_payments rows are never deleted (TRG-08)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."paymentNumber"       IS DISTINCT FROM OLD."paymentNumber"
     OR NEW."fineId"           IS DISTINCT FROM OLD."fineId"
     OR NEW."amount"           IS DISTINCT FROM OLD."amount"
     OR NEW."method"           IS DISTINCT FROM OLD."method"
     OR NEW."financialAccountId" IS DISTINCT FROM OLD."financialAccountId"
     OR NEW."reference"        IS DISTINCT FROM OLD."reference"
     OR NEW."referenceNormalized" IS DISTINCT FROM OLD."referenceNormalized"
     OR NEW."referenceNamespace"  IS DISTINCT FROM OLD."referenceNamespace"
     OR NEW."paidAt"           IS DISTINCT FROM OLD."paidAt"
     OR NEW."receivedByUid"    IS DISTINCT FROM OLD."receivedByUid"
     OR NEW."source"           IS DISTINCT FROM OLD."source" THEN
    RAISE EXCEPTION 'The money fields of a library fine payment cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" = 'REVERSED' AND NEW."status" <> 'REVERSED' THEN
    RAISE EXCEPTION 'A reversed library fine payment cannot be brought back' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "library_fine_payments_guard_trg" ON "library_fine_payments";
CREATE TRIGGER "library_fine_payments_guard_trg"
  BEFORE UPDATE OR DELETE ON "library_fine_payments"
  FOR EACH ROW EXECUTE FUNCTION library_fine_payments_guard();

COMMIT;
