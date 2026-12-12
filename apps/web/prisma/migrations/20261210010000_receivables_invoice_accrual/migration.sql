-- Finance Hardening Plan P3-01 / P3-02 (A1-F5, A2-F5; X-19, X-21, X-23; Part 3 §8.1, §8.2, UQ-10, CHK-02..04):
-- invoices that post as receivables, and lines that carry what the ledger needs to recognise their revenue.
--
--   invoices              recognitionDate, recognitionStatus (NOT_POSTED = an invoice raised before the accrual
--                         posting existed), creditApplied, voidedAt/By/Reason, version
--   invoice_line_items    kind (FEE / LATE_PENALTY / ADJUSTMENT), feeCategory, revenueMappingKey (a snapshot of the
--                         account key the fee posts to), grossAmount, discountShare, sponsorFundedShare,
--                         recognisedAmount, recognitionDate, version
--   constraints           CHK-02/03 on invoices and CHK-04 on lines, written so that they bind only rows the new
--                         version of the application writes (recognitionStatus <> 'NOT_POSTED', grossAmount IS NOT NULL).
--                         Rows from before cannot be changed by this migration and are not rewritten by it; they are
--                         brought under the rules in the P9 cutover.
--                         line -> invoice is RESTRICT instead of CASCADE (an invoice with lines is never deleted).
--                         UQ-10 one FEE line per fee on an invoice, created only if no invoice already breaks it.
--
-- EXPAND ONLY: nullable or defaulted columns, new enums, constraints that cannot fail on existing rows. The previous
-- version of the application keeps working (it never sets the new columns; NOT_POSTED and FEE are the defaults).
-- Safe to run twice. One transaction. Needs 20261210000000_receivables_enum_values (VOID is used by the application,
-- not by this file).

BEGIN;

DO $$ BEGIN
  CREATE TYPE "RecognitionStatus" AS ENUM ('NOT_POSTED', 'POSTED', 'DEFERRED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "InvoiceLineKind" AS ENUM ('FEE', 'LATE_PENALTY', 'ADJUSTMENT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "invoices"
  ADD COLUMN IF NOT EXISTS "recognitionDate"   TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "recognitionStatus" "RecognitionStatus" NOT NULL DEFAULT 'NOT_POSTED',
  ADD COLUMN IF NOT EXISTS "creditApplied"     DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "voidedAt"          TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "voidedByUid"       TEXT,
  ADD COLUMN IF NOT EXISTS "voidReason"        TEXT,
  ADD COLUMN IF NOT EXISTS "version"           INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "invoice_line_items"
  ADD COLUMN IF NOT EXISTS "kind"               "InvoiceLineKind" NOT NULL DEFAULT 'FEE',
  ADD COLUMN IF NOT EXISTS "feeCategory"        "FeeCategory",
  ADD COLUMN IF NOT EXISTS "revenueMappingKey"  TEXT,
  ADD COLUMN IF NOT EXISTS "grossAmount"        DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "discountShare"      DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "sponsorFundedShare" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "recognisedAmount"   DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "recognitionDate"    TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "version"            INTEGER NOT NULL DEFAULT 0;

-- The recognition job reads "lines not yet fully recognised whose date has come".
CREATE INDEX IF NOT EXISTS "invoice_line_items_recognitionDate_idx"
  ON "invoice_line_items" ("recognitionDate") WHERE "grossAmount" IS NOT NULL;

-- CHK-02 / CHK-03: an invoice posted by the new version adds up. A voided invoice keeps its billed total and has a balance of 0.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_amounts_chk') THEN
    ALTER TABLE "invoices" ADD CONSTRAINT "invoices_amounts_chk" CHECK (
      "recognitionStatus" = 'NOT_POSTED'
      OR "status" = 'VOID'
      OR ("paidAmount" >= 0 AND "paidAmount" <= "totalAmount" AND "balance" = "totalAmount" - "paidAmount")
    );
  END IF;
END $$;

-- CHK-04: a line written by the new version adds up. A credit note is a line with a negative amount: it is never paid
-- and its balance is its amount. A line is recognised up to amount + sponsorFundedShare (what the school earns from it).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoice_line_items_amounts_chk') THEN
    ALTER TABLE "invoice_line_items" ADD CONSTRAINT "invoice_line_items_amounts_chk" CHECK (
      "grossAmount" IS NULL
      OR (
        ( "amount" >= 0 AND "paidAmount" >= 0 AND "paidAmount" <= "amount" AND "balance" = "amount" - "paidAmount" )
        OR ( "amount" < 0 AND "paidAmount" = 0 AND "balance" = "amount" )
      )
    );
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoice_line_items_recognised_chk') THEN
    ALTER TABLE "invoice_line_items" ADD CONSTRAINT "invoice_line_items_recognised_chk" CHECK (
      "grossAmount" IS NULL
      OR (
        ( ("amount" + "sponsorFundedShare") >= 0 AND "recognisedAmount" >= 0 AND "recognisedAmount" <= ("amount" + "sponsorFundedShare") )
        OR ( ("amount" + "sponsorFundedShare") < 0 AND "recognisedAmount" <= 0 AND "recognisedAmount" >= ("amount" + "sponsorFundedShare") )
      )
    );
  END IF;
END $$;

-- The line belongs to its invoice for good: deleting an invoice that has lines is refused (it used to cascade).
ALTER TABLE "invoice_line_items" DROP CONSTRAINT IF EXISTS "invoice_line_items_invoiceId_fkey";
ALTER TABLE "invoice_line_items"
  ADD CONSTRAINT "invoice_line_items_invoiceId_fkey"
  FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The fee a line came from. NOT VALID: lines from before are not checked, every new or changed line is.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoice_line_items_feeStructureId_fkey') THEN
    ALTER TABLE "invoice_line_items"
      ADD CONSTRAINT "invoice_line_items_feeStructureId_fkey"
      FOREIGN KEY ("feeStructureId") REFERENCES "fee_structures"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
  END IF;
END $$;

-- UQ-10: one FEE line per fee on an invoice. If an invoice from before already has the same fee twice, the index is
-- not created (it would fail) and a notice says so; the application checks the same rule before it inserts.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM "invoice_line_items"
     WHERE "kind" = 'FEE' AND "feeStructureId" IS NOT NULL
     GROUP BY "invoiceId", "feeStructureId" HAVING count(*) > 1
  ) THEN
    RAISE NOTICE 'UQ-10 not created: some invoice already has the same fee on two lines. Resolve them (P9), then run this migration again.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "invoice_line_items_invoice_fee_key"
      ON "invoice_line_items" ("invoiceId", "feeStructureId")
      WHERE "kind" = 'FEE' AND "feeStructureId" IS NOT NULL;
  END IF;
END $$;

COMMIT;
