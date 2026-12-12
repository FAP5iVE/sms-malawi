-- Finance Hardening Plan P3-08 (D-16, X-24, SM-21, INV-25, PR-10; Part 3 §8.8; Part 4 §4.3-4.4):
-- scholarships get an approval step and a funder; sponsors, what they owe for the awards they fund, and what they pay.
--
-- EXPAND, BACKFILL, THEN ENFORCE WHERE THE DATA ALLOWS. Nothing is dropped or renamed.
--   * scholarships: new columns. Every award that exists today stays in force: its approval status defaults to APPROVED
--     and its funding to SCHOOL, so the previous version of the application, which knows neither column, behaves as before.
--     The application sets DRAFT on awards it creates itself when finance.v2.receivables is on.
--   * UQ-15 (one active award per student and year), the FK from scholarships to students, and the FK from invoices to
--     scholarships are created only if the data already satisfies them; otherwise a NOTICE says what to repair first.
--     CHK-13 (a percentage is at most 100) is added NOT VALID and validated only when no row breaks it.
--   * New tables: sponsors, sponsor_charges, sponsor_payments, sponsor_payment_allocations.
-- Safe to run twice. One transaction.

BEGIN;

DO $$ BEGIN
  CREATE TYPE "ScholarshipFunding" AS ENUM ('SCHOOL', 'SPONSOR');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ScholarshipApproval" AS ENUM ('DRAFT', 'PENDING', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SponsorChargeStatus" AS ENUM ('OPEN', 'PARTIAL', 'PAID', 'VOID');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ─── sponsors ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "sponsors" (
  "id"            TEXT NOT NULL,
  "name"          TEXT NOT NULL,
  "type"          "SponsorType" NOT NULL DEFAULT 'OTHER',
  "contactName"   TEXT,
  "contactPhone"  TEXT,
  "contactEmail"  TEXT,
  "notes"         TEXT,
  "isActive"      BOOLEAN NOT NULL DEFAULT true,
  "createdByUid"  TEXT,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "version"       INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "sponsors_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sponsors_name_chk" CHECK (length(btrim("name")) > 0)
);
-- One sponsor per name, ignoring case and spacing.
CREATE UNIQUE INDEX IF NOT EXISTS "sponsors_name_norm_key" ON "sponsors" (lower(btrim("name")));

-- ─── scholarships: expand ────────────────────────────────────────────────────

ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "fundingType"    "ScholarshipFunding" NOT NULL DEFAULT 'SCHOOL';
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "sponsorId"      TEXT;
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "approvalStatus" "ScholarshipApproval" NOT NULL DEFAULT 'APPROVED';
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "createdByUid"   TEXT;
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "submittedAt"    TIMESTAMP(3);
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "approvedByUid"  TEXT;
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "approvedAt"     TIMESTAMP(3);
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "rejectedByUid"  TEXT;
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "rejectedAt"     TIMESTAMP(3);
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "decisionNotes"  TEXT;
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "endsAt"         TIMESTAMP(3);
ALTER TABLE "scholarships" ADD COLUMN IF NOT EXISTS "version"        INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "scholarships_sponsorId_idx" ON "scholarships" ("sponsorId");
CREATE INDEX IF NOT EXISTS "scholarships_approvalStatus_idx" ON "scholarships" ("approvalStatus");

DO $$ BEGIN
  ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_sponsorId_fkey" FOREIGN KEY ("sponsorId")
    REFERENCES "sponsors" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A sponsor-funded award names its sponsor. SCHOOL-funded awards may not carry one.
DO $$ BEGIN
  ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_funding_chk" CHECK (
    ("fundingType" = 'SPONSOR' AND "sponsorId" IS NOT NULL) OR ("fundingType" = 'SCHOOL' AND "sponsorId" IS NULL)
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- SoD-01: the person who prepared an award never approves or rejects it. Awards that predate this have no creator.
DO $$ BEGIN
  ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_sod_chk" CHECK (
    ("createdByUid" IS NULL OR "approvedByUid" IS NULL OR "approvedByUid" <> "createdByUid")
    AND ("createdByUid" IS NULL OR "rejectedByUid" IS NULL OR "rejectedByUid" <> "createdByUid")
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A rejected award is not in force.
DO $$ BEGIN
  ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_rejected_inactive_chk" CHECK (
    "approvalStatus" <> 'REJECTED' OR "isActive" = false
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CHK-13: a percentage award is at most 100.
DO $$ BEGIN
  ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_percentage_chk" CHECK (
    "discountType" <> 'PERCENTAGE' OR ("value" > 0 AND "value" <= 100)
  ) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "scholarships" WHERE "discountType" = 'PERCENTAGE' AND ("value" <= 0 OR "value" > 100)) THEN
    RAISE NOTICE 'P3-08: % percentage award(s) are above 100 or not positive; scholarships_percentage_chk stays NOT VALID until they are corrected (it already applies to new and changed rows).',
      (SELECT count(*) FROM "scholarships" WHERE "discountType" = 'PERCENTAGE' AND ("value" <= 0 OR "value" > 100));
  ELSE
    ALTER TABLE "scholarships" VALIDATE CONSTRAINT "scholarships_percentage_chk";
  END IF;
END $$;

-- UQ-15 (D-16): one active award per student and academic year, only when no student already has two.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM "scholarships" WHERE "isActive" GROUP BY "studentId", "academicYear" HAVING count(*) > 1
  ) THEN
    RAISE NOTICE 'P3-08: some students have more than one active award in a year; UQ-15 (scholarships_one_active_key) was NOT created. Deactivate the extra awards, then run this migration again.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "scholarships_one_active_key" ON "scholarships" ("studentId", "academicYear") WHERE "isActive";
  END IF;
END $$;

-- Scholarship.studentId becomes a real relation (Restrict) when no award points at a missing student.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "scholarships" s WHERE NOT EXISTS (SELECT 1 FROM "students" st WHERE st."id" = s."studentId")) THEN
    RAISE NOTICE 'P3-08: some awards point at a student that does not exist; scholarships_studentId_fkey was NOT created.';
  ELSE
    BEGIN
      ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_studentId_fkey" FOREIGN KEY ("studentId")
        REFERENCES "students" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL; END;
  END IF;
END $$;

-- Invoice.scholarshipId becomes a real relation (Restrict). Added NOT VALID so old rows are not rescanned under a lock;
-- validated here only when there is no orphan.
DO $$ BEGIN
  BEGIN
    ALTER TABLE "invoices" ADD CONSTRAINT "invoices_scholarshipId_fkey" FOREIGN KEY ("scholarshipId")
      REFERENCES "scholarships" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
  EXCEPTION WHEN duplicate_object THEN NULL; END;
  IF EXISTS (SELECT 1 FROM "invoices" i WHERE i."scholarshipId" IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM "scholarships" s WHERE s."id" = i."scholarshipId")) THEN
    RAISE NOTICE 'P3-08: some invoices name an award that does not exist; invoices_scholarshipId_fkey stays NOT VALID until they are repaired.';
  ELSE
    ALTER TABLE "invoices" VALIDATE CONSTRAINT "invoices_scholarshipId_fkey";
  END IF;
END $$;

-- ─── sponsor_charges: what a sponsor owes for one invoice (INV-25) ───────────

CREATE TABLE IF NOT EXISTS "sponsor_charges" (
  "id"             TEXT NOT NULL,
  "sponsorId"      TEXT NOT NULL,
  "scholarshipId"  TEXT NOT NULL,
  "invoiceId"      TEXT NOT NULL,
  "studentId"      TEXT NOT NULL,
  "amount"         DECIMAL(12,2) NOT NULL,
  "paidAmount"     DECIMAL(12,2) NOT NULL DEFAULT 0,
  "status"         "SponsorChargeStatus" NOT NULL DEFAULT 'OPEN',
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "voidedAt"       TIMESTAMP(3),
  "version"        INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "sponsor_charges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sponsor_charges_amount_chk" CHECK ("amount" > 0),
  CONSTRAINT "sponsor_charges_paid_chk" CHECK ("paidAmount" >= 0 AND "paidAmount" <= "amount"),
  CONSTRAINT "sponsor_charges_status_chk" CHECK (
    ("status" = 'OPEN' AND "paidAmount" = 0)
    OR ("status" = 'PARTIAL' AND "paidAmount" > 0 AND "paidAmount" < "amount")
    OR ("status" = 'PAID' AND "paidAmount" = "amount")
    OR ("status" = 'VOID' AND "paidAmount" = 0)
  )
);
-- One charge per invoice: an invoice has one award.
CREATE UNIQUE INDEX IF NOT EXISTS "sponsor_charges_invoiceId_key" ON "sponsor_charges" ("invoiceId");
CREATE INDEX IF NOT EXISTS "sponsor_charges_sponsorId_status_idx" ON "sponsor_charges" ("sponsorId", "status");
CREATE INDEX IF NOT EXISTS "sponsor_charges_scholarshipId_idx" ON "sponsor_charges" ("scholarshipId");
CREATE INDEX IF NOT EXISTS "sponsor_charges_studentId_idx" ON "sponsor_charges" ("studentId");

DO $$ BEGIN
  ALTER TABLE "sponsor_charges" ADD CONSTRAINT "sponsor_charges_sponsorId_fkey" FOREIGN KEY ("sponsorId")
    REFERENCES "sponsors" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "sponsor_charges" ADD CONSTRAINT "sponsor_charges_scholarshipId_fkey" FOREIGN KEY ("scholarshipId")
    REFERENCES "scholarships" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "sponsor_charges" ADD CONSTRAINT "sponsor_charges_invoiceId_fkey" FOREIGN KEY ("invoiceId")
    REFERENCES "invoices" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "sponsor_charges" ADD CONSTRAINT "sponsor_charges_studentId_fkey" FOREIGN KEY ("studentId")
    REFERENCES "students" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ─── sponsor_payments: money a sponsor sent (PR-10) ──────────────────────────

CREATE TABLE IF NOT EXISTS "sponsor_payments" (
  "id"                  TEXT NOT NULL,
  "paymentNumber"       TEXT NOT NULL,
  "sponsorId"           TEXT NOT NULL,
  "amount"              DECIMAL(12,2) NOT NULL,
  "allocatedAmount"     DECIMAL(12,2) NOT NULL DEFAULT 0,
  "method"              "PaymentMethod" NOT NULL,
  "financialAccountId"  TEXT NOT NULL,
  "reference"           TEXT,
  "paidAt"              TIMESTAMP(3) NOT NULL,
  "receivedByUid"       TEXT NOT NULL,
  "notes"               TEXT,
  "transactionId"       TEXT,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sponsor_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sponsor_payments_amount_chk" CHECK ("amount" > 0),
  CONSTRAINT "sponsor_payments_alloc_chk" CHECK ("allocatedAmount" >= 0 AND "allocatedAmount" <= "amount"),
  CONSTRAINT "sponsor_payments_reference_chk" CHECK ("method" = 'CASH' OR ("reference" IS NOT NULL AND length(btrim("reference")) > 0))
);
CREATE UNIQUE INDEX IF NOT EXISTS "sponsor_payments_paymentNumber_key" ON "sponsor_payments" ("paymentNumber");
CREATE INDEX IF NOT EXISTS "sponsor_payments_sponsorId_idx" ON "sponsor_payments" ("sponsorId");
CREATE INDEX IF NOT EXISTS "sponsor_payments_financialAccountId_idx" ON "sponsor_payments" ("financialAccountId");
-- A bank or mobile-money reference pays once per account (same rule as student payments, UQ-08).
CREATE UNIQUE INDEX IF NOT EXISTS "sponsor_payments_reference_key"
  ON "sponsor_payments" ("financialAccountId", upper(btrim("reference"))) WHERE "reference" IS NOT NULL;

DO $$ BEGIN
  ALTER TABLE "sponsor_payments" ADD CONSTRAINT "sponsor_payments_sponsorId_fkey" FOREIGN KEY ("sponsorId")
    REFERENCES "sponsors" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "sponsor_payments" ADD CONSTRAINT "sponsor_payments_financialAccountId_fkey" FOREIGN KEY ("financialAccountId")
    REFERENCES "financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ─── sponsor_payment_allocations: which charges a payment settled ────────────

CREATE TABLE IF NOT EXISTS "sponsor_payment_allocations" (
  "id"         TEXT NOT NULL,
  "paymentId"  TEXT NOT NULL,
  "chargeId"   TEXT NOT NULL,
  "amount"     DECIMAL(12,2) NOT NULL,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sponsor_payment_allocations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sponsor_payment_allocations_amount_chk" CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "sponsor_payment_allocations_pair_key" ON "sponsor_payment_allocations" ("paymentId", "chargeId");
CREATE INDEX IF NOT EXISTS "sponsor_payment_allocations_chargeId_idx" ON "sponsor_payment_allocations" ("chargeId");

DO $$ BEGIN
  ALTER TABLE "sponsor_payment_allocations" ADD CONSTRAINT "sponsor_payment_allocations_paymentId_fkey" FOREIGN KEY ("paymentId")
    REFERENCES "sponsor_payments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "sponsor_payment_allocations" ADD CONSTRAINT "sponsor_payment_allocations_chargeId_fkey" FOREIGN KEY ("chargeId")
    REFERENCES "sponsor_charges" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- TRG-08 for the sponsor money tables: charges, payments and allocations are history once written.
CREATE OR REPLACE FUNCTION sponsor_money_forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows cannot be deleted', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sponsor_charges_no_delete ON "sponsor_charges";
CREATE TRIGGER sponsor_charges_no_delete BEFORE DELETE ON "sponsor_charges"
  FOR EACH ROW EXECUTE FUNCTION sponsor_money_forbid_delete();
DROP TRIGGER IF EXISTS sponsor_payments_no_delete ON "sponsor_payments";
CREATE TRIGGER sponsor_payments_no_delete BEFORE DELETE ON "sponsor_payments"
  FOR EACH ROW EXECUTE FUNCTION sponsor_money_forbid_delete();
DROP TRIGGER IF EXISTS sponsor_payment_allocations_no_delete ON "sponsor_payment_allocations";
CREATE TRIGGER sponsor_payment_allocations_no_delete BEFORE DELETE ON "sponsor_payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION sponsor_money_forbid_delete();

COMMIT;
