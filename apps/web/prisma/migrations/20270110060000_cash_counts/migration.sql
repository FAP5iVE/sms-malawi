-- [CHANGE TYPE]: NEW MIGRATION. Finance Hardening Plan P7-04 (Part 3 §13 CashCount; Part 4 §11.5; A2-MC-02).
-- What it adds: the enum CashCountStatus and the table cash_counts (what was in a cash box, against what the books said it
-- should hold), with its checks and a guard on its state.
-- What the previous application version does: it never reads or writes any of this. No existing row is touched.
-- Safe to run twice.
BEGIN;

DO $$ BEGIN
  CREATE TYPE "CashCountStatus" AS ENUM ('BALANCED', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "cash_counts" (
  "id"                    TEXT NOT NULL,
  "countNumber"           TEXT NOT NULL,
  "financialAccountId"    TEXT NOT NULL,
  "countDate"             DATE NOT NULL,
  "countedAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "countedAmount"         DECIMAL(14,2) NOT NULL,
  "ledgerBalance"         DECIMAL(14,2) NOT NULL,
  "variance"              DECIMAL(14,2) NOT NULL,
  "varianceReason"        TEXT,
  "status"                "CashCountStatus" NOT NULL,
  "countedByUid"          TEXT NOT NULL,
  "witnessUid"            TEXT NOT NULL,
  "approvedByUid"         TEXT,
  "approvedAt"            TIMESTAMP(3),
  "approvalNote"          TEXT,
  "varianceTransactionId" TEXT,
  "closedByUid"           TEXT,
  "closedAt"              TIMESTAMP(3),
  "closedReason"          TEXT,
  "version"               INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "cash_counts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "cash_counts_countNumber_key" ON "cash_counts" ("countNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "cash_counts_varianceTransactionId_key" ON "cash_counts" ("varianceTransactionId");
CREATE INDEX IF NOT EXISTS "cash_counts_financialAccountId_countedAt_idx" ON "cash_counts" ("financialAccountId", "countedAt");
CREATE INDEX IF NOT EXISTS "cash_counts_status_idx" ON "cash_counts" ("status");
-- One variance waiting for a decision per cash box. A second count waits until the first is decided or withdrawn.
CREATE UNIQUE INDEX IF NOT EXISTS "cash_counts_account_in_review_key" ON "cash_counts" ("financialAccountId") WHERE "status" = 'IN_REVIEW';

DO $$ BEGIN
  ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_financialAccountId_fkey"
    FOREIGN KEY ("financialAccountId") REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_varianceTransactionId_fkey"
    FOREIGN KEY ("varianceTransactionId") REFERENCES "financial_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_amount_check" CHECK ("countedAmount" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_variance_check" CHECK ("variance" = "countedAmount" - "ledgerBalance");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- A count that agrees needs no decision; one that does not agree needs a reason.
DO $$ BEGIN
  ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_balanced_check"
    CHECK (("status" = 'BALANCED') = ("variance" = 0));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_reason_check"
    CHECK ("variance" = 0 OR length(btrim(coalesce("varianceReason", ''))) >= 3);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- The witness is a second person, and whoever approves the variance is neither of the two.
DO $$ BEGIN
  ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_witness_check" CHECK ("witnessUid" <> "countedByUid");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_approver_check"
    CHECK ("approvedByUid" IS NULL OR ("approvedByUid" <> "countedByUid" AND "approvedByUid" <> "witnessUid"));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_approved_check"
    CHECK ("status" <> 'APPROVED' OR ("approvedByUid" IS NOT NULL AND "approvedAt" IS NOT NULL AND "varianceTransactionId" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_closed_check"
    CHECK ("status" NOT IN ('REJECTED', 'CANCELLED')
           OR ("closedByUid" IS NOT NULL AND "closedAt" IS NOT NULL AND length(btrim(coalesce("closedReason", ''))) >= 3));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A count is evidence: what was counted is never edited or deleted, and only one waiting for a decision moves, once.
CREATE OR REPLACE FUNCTION cash_counts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CASH_COUNT_KEPT: cash counts are never deleted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" NOT IN ('BALANCED', 'IN_REVIEW') THEN
      RAISE EXCEPTION 'CASH_COUNT_STEP: a cash count cannot start as %', NEW."status";
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."countNumber" IS DISTINCT FROM OLD."countNumber" OR NEW."financialAccountId" IS DISTINCT FROM OLD."financialAccountId"
     OR NEW."countDate" IS DISTINCT FROM OLD."countDate" OR NEW."countedAt" IS DISTINCT FROM OLD."countedAt"
     OR NEW."countedAmount" IS DISTINCT FROM OLD."countedAmount" OR NEW."ledgerBalance" IS DISTINCT FROM OLD."ledgerBalance"
     OR NEW."variance" IS DISTINCT FROM OLD."variance" OR NEW."varianceReason" IS DISTINCT FROM OLD."varianceReason"
     OR NEW."countedByUid" IS DISTINCT FROM OLD."countedByUid" OR NEW."witnessUid" IS DISTINCT FROM OLD."witnessUid" THEN
    RAISE EXCEPTION 'CASH_COUNT_FIXED: what was counted cannot be changed';
  END IF;
  IF OLD."status" <> 'IN_REVIEW' THEN
    RAISE EXCEPTION 'CASH_COUNT_FIXED: a % cash count cannot be changed', OLD."status";
  END IF;
  IF NEW."status" NOT IN ('IN_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'CASH_COUNT_STEP: a % cash count cannot become %', OLD."status", NEW."status";
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "cash_counts_guard_trg" ON "cash_counts";
CREATE TRIGGER "cash_counts_guard_trg" BEFORE INSERT OR UPDATE OR DELETE ON "cash_counts"
  FOR EACH ROW EXECUTE FUNCTION cash_counts_guard();

COMMIT;
