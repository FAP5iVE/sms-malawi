-- Finance Hardening Plan P3-04 (A1-F4; X-18, X-19; Part 3 §8.5, CHK-07; PR-04):
-- student credit as a liability that is claimed, never overwritten, and the record of where each part of it went.
--
--   student_credits         paymentId (a real key to the payment that made the credit; the old sourcePaymentId text stays),
--                           status OPEN / EXHAUSTED / REFUNDED / REVERSED, refundedAmount, version
--   CHK-07                  0 <= amount <= originalAmount (added NOT VALID; validated now if the data already obeys it)
--   credit_applications     one row per use of one credit on one invoice
--   credit_application_lines  how that use was spread over the invoice's fees
--
-- EXPAND ONLY: new nullable or defaulted columns and two new tables. The previous version of the application keeps working:
-- it never reads them. `paymentId` is filled from `sourcePaymentId` where that text is the id of a payment that exists.
-- Safe to run twice. One transaction.

BEGIN;

DO $$ BEGIN
  CREATE TYPE "StudentCreditStatus" AS ENUM ('OPEN', 'EXHAUSTED', 'REFUNDED', 'REVERSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "student_credits"
  ADD COLUMN IF NOT EXISTS "paymentId"      TEXT,
  ADD COLUMN IF NOT EXISTS "status"         "StudentCreditStatus" NOT NULL DEFAULT 'OPEN',
  ADD COLUMN IF NOT EXISTS "refundedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "version"        INTEGER NOT NULL DEFAULT 0;

UPDATE "student_credits" c
   SET "paymentId" = p."id"
  FROM "payments" p
 WHERE c."paymentId" IS NULL AND c."sourcePaymentId" = p."id";

UPDATE "student_credits" SET "status" = 'EXHAUSTED' WHERE "amount" = 0 AND "status" = 'OPEN';

DO $$ BEGIN
  ALTER TABLE "student_credits"
    ADD CONSTRAINT "student_credits_paymentId_fkey" FOREIGN KEY ("paymentId")
    REFERENCES "payments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "student_credits_paymentId_idx" ON "student_credits" ("paymentId");
CREATE INDEX IF NOT EXISTS "student_credits_studentId_status_idx" ON "student_credits" ("studentId", "status");

-- CHK-07. NOT VALID binds every new and changed row at once; VALIDATE then checks the old ones if they allow it.
DO $$ BEGIN
  ALTER TABLE "student_credits"
    ADD CONSTRAINT "student_credits_amount_chk" CHECK ("amount" >= 0 AND "amount" <= "originalAmount") NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "student_credits" VALIDATE CONSTRAINT "student_credits_amount_chk";
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'student_credits_amount_chk left NOT VALID: some credits already have amount outside 0..originalAmount (P9 repair).';
END $$;

CREATE TABLE IF NOT EXISTS "credit_applications" (
  "id"            TEXT NOT NULL,
  "creditId"      TEXT NOT NULL,
  "invoiceId"     TEXT NOT NULL,
  "amount"        DECIMAL(12,2) NOT NULL,
  "appliedByUid"  TEXT,
  "appliedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reversedAt"    TIMESTAMP(3),
  "reversedByUid" TEXT,
  CONSTRAINT "credit_applications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "credit_applications_amount_chk" CHECK ("amount" > 0)
);

CREATE TABLE IF NOT EXISTS "credit_application_lines" (
  "id"                  TEXT NOT NULL,
  "creditApplicationId" TEXT NOT NULL,
  "lineItemId"          TEXT NOT NULL,
  "amount"              DECIMAL(12,2) NOT NULL,
  CONSTRAINT "credit_application_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "credit_application_lines_amount_chk" CHECK ("amount" > 0)
);

CREATE INDEX IF NOT EXISTS "credit_applications_creditId_idx"  ON "credit_applications" ("creditId");
CREATE INDEX IF NOT EXISTS "credit_applications_invoiceId_idx" ON "credit_applications" ("invoiceId");
CREATE INDEX IF NOT EXISTS "credit_application_lines_creditApplicationId_idx" ON "credit_application_lines" ("creditApplicationId");
CREATE INDEX IF NOT EXISTS "credit_application_lines_lineItemId_idx" ON "credit_application_lines" ("lineItemId");

DO $$ BEGIN
  ALTER TABLE "credit_applications"
    ADD CONSTRAINT "credit_applications_creditId_fkey" FOREIGN KEY ("creditId")
    REFERENCES "student_credits" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "credit_applications"
    ADD CONSTRAINT "credit_applications_invoiceId_fkey" FOREIGN KEY ("invoiceId")
    REFERENCES "invoices" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "credit_application_lines"
    ADD CONSTRAINT "credit_application_lines_creditApplicationId_fkey" FOREIGN KEY ("creditApplicationId")
    REFERENCES "credit_applications" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "credit_application_lines"
    ADD CONSTRAINT "credit_application_lines_lineItemId_fkey" FOREIGN KEY ("lineItemId")
    REFERENCES "invoice_line_items" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMIT;
