-- [CHANGE TYPE]: NEW MIGRATION. Finance Hardening Plan P7-03 (SM-17, SoD-09, UQ-27; A1-§10F, A2-MC-01).
-- What it adds: the enum ReconciliationStatus, the table reconciliations (one sign-off per statement), a guard on its state,
-- and the lock: once a reconciliation is LOCKED the statement behind it can no longer change (lines, matches, bookings, removal).
-- It also changes three functions made by 20270110030000 (statement lines and imports) so they respect the lock.
-- What the previous application version does: it never reads or writes any of this. Nothing existing is changed in a way it
-- could notice, because no reconciliation exists until P7-03 is switched on.
-- Safe to run twice.
BEGIN;

DO $$ BEGIN
  CREATE TYPE "ReconciliationStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'APPROVED', 'LOCKED', 'REJECTED', 'CANCELLED', 'REOPENED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "reconciliations" (
  "id"                       TEXT NOT NULL,
  "reconciliationNumber"     TEXT NOT NULL,
  "statementImportId"        TEXT NOT NULL,
  "financialAccountId"       TEXT NOT NULL,
  "periodEnd"                DATE NOT NULL,
  "statementClosingBalance"  DECIMAL(14,2) NOT NULL,
  "ledgerBalance"            DECIMAL(14,2) NOT NULL,
  "outstandingReceipts"      DECIMAL(14,2) NOT NULL,
  "outstandingPayments"      DECIMAL(14,2) NOT NULL,
  "adjustedDifference"       DECIMAL(14,2) NOT NULL,
  "differenceReason"         TEXT,
  "differenceTransactionId"  TEXT,
  "summary"                  JSONB NOT NULL,
  "status"                   "ReconciliationStatus" NOT NULL DEFAULT 'IN_REVIEW',
  "preparedByUid"            TEXT NOT NULL,
  "preparedAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedByUid"            TEXT,
  "reviewedAt"               TIMESTAMP(3),
  "reviewNote"               TEXT,
  "lockedAt"                 TIMESTAMP(3),
  "closedByUid"              TEXT,
  "closedAt"                 TIMESTAMP(3),
  "closedReason"             TEXT,
  "version"                  INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "reconciliations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "reconciliations_reconciliationNumber_key" ON "reconciliations" ("reconciliationNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "reconciliations_differenceTransactionId_key" ON "reconciliations" ("differenceTransactionId");
CREATE INDEX IF NOT EXISTS "reconciliations_financialAccountId_periodEnd_idx" ON "reconciliations" ("financialAccountId", "periodEnd");
CREATE INDEX IF NOT EXISTS "reconciliations_status_idx" ON "reconciliations" ("status");
-- UQ-27: one live sign-off per account and period end, and one per statement. A rejected, withdrawn or reopened one frees both.
CREATE UNIQUE INDEX IF NOT EXISTS "reconciliations_account_period_key" ON "reconciliations" ("financialAccountId", "periodEnd")
  WHERE "status" NOT IN ('REJECTED', 'CANCELLED', 'REOPENED');
CREATE UNIQUE INDEX IF NOT EXISTS "reconciliations_import_key" ON "reconciliations" ("statementImportId")
  WHERE "status" NOT IN ('REJECTED', 'CANCELLED', 'REOPENED');

DO $$ BEGIN
  ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_statementImportId_fkey"
    FOREIGN KEY ("statementImportId") REFERENCES "statement_imports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_financialAccountId_fkey"
    FOREIGN KEY ("financialAccountId") REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_differenceTransactionId_fkey"
    FOREIGN KEY ("differenceTransactionId") REFERENCES "financial_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- SoD-09: the person who prepared it never approves it.
DO $$ BEGIN
  ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_sod09_check"
    CHECK ("reviewedByUid" IS NULL OR "reviewedByUid" <> "preparedByUid");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- A locked one says who approved it and when; a closed one (rejected, withdrawn, reopened) says who and why.
DO $$ BEGIN
  ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_locked_check"
    CHECK ("status" NOT IN ('APPROVED', 'LOCKED') OR ("reviewedByUid" IS NOT NULL AND "reviewedAt" IS NOT NULL AND "lockedAt" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_closed_check"
    CHECK ("status" NOT IN ('REJECTED', 'CANCELLED', 'REOPENED')
           OR ("closedByUid" IS NOT NULL AND "closedAt" IS NOT NULL AND length(btrim(coalesce("closedReason", ''))) >= 3));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- PR-30: a difference is only ever written off with a stated reason.
DO $$ BEGIN
  ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_difference_check"
    CHECK ("adjustedDifference" = 0 OR length(btrim(coalesce("differenceReason", ''))) >= 3);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The sign-off keeps what it was sent with; only its decision fields move, along the allowed steps.
CREATE OR REPLACE FUNCTION reconciliations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'RECONCILIATION_KEPT: reconciliations are never deleted';
  END IF;
  IF NEW."reconciliationNumber" IS DISTINCT FROM OLD."reconciliationNumber" OR NEW."statementImportId" IS DISTINCT FROM OLD."statementImportId"
     OR NEW."financialAccountId" IS DISTINCT FROM OLD."financialAccountId" OR NEW."periodEnd" IS DISTINCT FROM OLD."periodEnd"
     OR NEW."statementClosingBalance" IS DISTINCT FROM OLD."statementClosingBalance" OR NEW."ledgerBalance" IS DISTINCT FROM OLD."ledgerBalance"
     OR NEW."outstandingReceipts" IS DISTINCT FROM OLD."outstandingReceipts" OR NEW."outstandingPayments" IS DISTINCT FROM OLD."outstandingPayments"
     OR NEW."adjustedDifference" IS DISTINCT FROM OLD."adjustedDifference" OR NEW."differenceReason" IS DISTINCT FROM OLD."differenceReason"
     OR NEW."summary" IS DISTINCT FROM OLD."summary" OR NEW."preparedByUid" IS DISTINCT FROM OLD."preparedByUid"
     OR NEW."preparedAt" IS DISTINCT FROM OLD."preparedAt" THEN
    RAISE EXCEPTION 'RECONCILIATION_FIXED: what a reconciliation was sent with cannot be changed';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status" = 'IN_REVIEW' AND NEW."status" IN ('LOCKED', 'REJECTED', 'CANCELLED'))
         OR (OLD."status" = 'LOCKED' AND NEW."status" = 'REOPENED')) THEN
      RAISE EXCEPTION 'RECONCILIATION_STEP: a % reconciliation cannot become %', OLD."status", NEW."status";
    END IF;
  ELSIF OLD."status" IN ('LOCKED', 'REJECTED', 'CANCELLED', 'REOPENED') THEN
    RAISE EXCEPTION 'RECONCILIATION_FIXED: a % reconciliation cannot be changed', OLD."status";
  END IF;
  IF OLD."differenceTransactionId" IS NOT NULL AND NEW."differenceTransactionId" IS DISTINCT FROM OLD."differenceTransactionId" THEN
    RAISE EXCEPTION 'RECONCILIATION_FIXED: the entry that wrote off the difference cannot be changed';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "reconciliations_guard_trg" ON "reconciliations";
CREATE TRIGGER "reconciliations_guard_trg" BEFORE UPDATE OR DELETE ON "reconciliations"
  FOR EACH ROW EXECUTE FUNCTION reconciliations_guard();

-- ─── THE LOCK ────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION statement_is_locked(import_id TEXT) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "reconciliations" r WHERE r."statementImportId" = import_id AND r."status" = 'LOCKED')
$$;

-- Lines: no change of state, and no new part of a divided line, once the statement is locked.
CREATE OR REPLACE FUNCTION statement_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'STATEMENT_KEPT: statement lines are never deleted; remove the import instead';
  END IF;
  IF statement_is_locked(OLD."importId") THEN
    RAISE EXCEPTION 'STATEMENT_LOCKED: this statement is signed off and locked; reopen the reconciliation first';
  END IF;
  IF NEW."importId" IS DISTINCT FROM OLD."importId" OR NEW."financialAccountId" IS DISTINCT FROM OLD."financialAccountId"
     OR NEW."lineNumber" IS DISTINCT FROM OLD."lineNumber" OR NEW."parentLineId" IS DISTINCT FROM OLD."parentLineId"
     OR NEW."lineDate" IS DISTINCT FROM OLD."lineDate" OR NEW."description" IS DISTINCT FROM OLD."description"
     OR NEW."reference" IS DISTINCT FROM OLD."reference" OR NEW."referenceNormalized" IS DISTINCT FROM OLD."referenceNormalized"
     OR NEW."debit" IS DISTINCT FROM OLD."debit" OR NEW."credit" IS DISTINCT FROM OLD."credit"
     OR NEW."runningBalance" IS DISTINCT FROM OLD."runningBalance" OR NEW."lineHash" IS DISTINCT FROM OLD."lineHash" THEN
    RAISE EXCEPTION 'STATEMENT_FIXED: what a statement line says cannot be changed';
  END IF;
  IF OLD."isSplit" AND NOT NEW."isSplit" THEN
    RAISE EXCEPTION 'STATEMENT_FIXED: a divided line stays divided';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION statement_lines_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF statement_is_locked(NEW."importId") THEN
    RAISE EXCEPTION 'STATEMENT_LOCKED: this statement is signed off and locked; reopen the reconciliation first';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "statement_lines_insert_guard_trg" ON "statement_lines";
CREATE TRIGGER "statement_lines_insert_guard_trg" BEFORE INSERT ON "statement_lines"
  FOR EACH ROW EXECUTE FUNCTION statement_lines_insert_guard();

-- Imports: a locked statement is not removed.
CREATE OR REPLACE FUNCTION statement_imports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'STATEMENT_KEPT: imports are never deleted';
  END IF;
  IF OLD."status" = 'REMOVED' THEN
    RAISE EXCEPTION 'STATEMENT_FIXED: a removed import stays removed';
  END IF;
  IF NEW."status" = 'REMOVED' AND statement_is_locked(OLD."id") THEN
    RAISE EXCEPTION 'STATEMENT_LOCKED: this statement is signed off and locked; reopen the reconciliation first';
  END IF;
  IF NEW."financialAccountId" IS DISTINCT FROM OLD."financialAccountId" OR NEW."periodStart" IS DISTINCT FROM OLD."periodStart"
     OR NEW."periodEnd" IS DISTINCT FROM OLD."periodEnd" OR NEW."openingBalance" IS DISTINCT FROM OLD."openingBalance"
     OR NEW."closingBalance" IS DISTINCT FROM OLD."closingBalance" OR NEW."fileHash" IS DISTINCT FROM OLD."fileHash"
     OR NEW."sourceFileKey" IS DISTINCT FROM OLD."sourceFileKey" THEN
    RAISE EXCEPTION 'STATEMENT_FIXED: an imported statement cannot be changed';
  END IF;
  RETURN NEW;
END $$;

-- Matches: none added or taken away on a locked statement.
CREATE OR REPLACE FUNCTION reconciliation_matches_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  line_id TEXT := CASE WHEN TG_OP = 'DELETE' THEN OLD."statementLineId" ELSE NEW."statementLineId" END;
BEGIN
  IF statement_is_locked((SELECT sl."importId" FROM "statement_lines" sl WHERE sl."id" = line_id)) THEN
    RAISE EXCEPTION 'STATEMENT_LOCKED: this statement is signed off and locked; reopen the reconciliation first';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

DROP TRIGGER IF EXISTS "reconciliation_matches_lock_trg" ON "reconciliation_matches";
CREATE TRIGGER "reconciliation_matches_lock_trg" BEFORE INSERT OR UPDATE OR DELETE ON "reconciliation_matches"
  FOR EACH ROW EXECUTE FUNCTION reconciliation_matches_lock_guard();

-- Bookings made from a line: none booked or undone on a locked statement. (A written-off difference has no line.)
CREATE OR REPLACE FUNCTION reconciliation_adjustments_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  line_id TEXT := CASE WHEN TG_OP = 'INSERT' THEN NEW."statementLineId" ELSE OLD."statementLineId" END;
BEGIN
  IF line_id IS NOT NULL AND statement_is_locked((SELECT sl."importId" FROM "statement_lines" sl WHERE sl."id" = line_id)) THEN
    RAISE EXCEPTION 'STATEMENT_LOCKED: this statement is signed off and locked; reopen the reconciliation first';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

DROP TRIGGER IF EXISTS "reconciliation_adjustments_lock_trg" ON "reconciliation_adjustments";
CREATE TRIGGER "reconciliation_adjustments_lock_trg" BEFORE INSERT OR UPDATE ON "reconciliation_adjustments"
  FOR EACH ROW EXECUTE FUNCTION reconciliation_adjustments_lock_guard();

-- A recorded movement that a signed-off statement counts on is not reversed behind its back: reopen the reconciliation first.
CREATE OR REPLACE FUNCTION financial_transactions_signoff_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  held TEXT;
BEGIN
  SELECT r."reconciliationNumber" INTO held
  FROM "reconciliation_matches" rm
  JOIN "statement_lines" sl ON sl."id" = rm."statementLineId"
  JOIN "reconciliations" r ON r."statementImportId" = sl."importId" AND r."status" = 'LOCKED'
  WHERE rm."financialTransactionId" = OLD."id"
  LIMIT 1;
  IF held IS NOT NULL THEN
    RAISE EXCEPTION 'STATEMENT_LOCKED: this movement is counted in the signed-off reconciliation %; reopen it before reversing the movement', held;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "financial_transactions_signoff_trg" ON "financial_transactions";
CREATE TRIGGER "financial_transactions_signoff_trg" BEFORE UPDATE OF "status" ON "financial_transactions"
  FOR EACH ROW WHEN (NEW."status" = 'REVERSED' AND OLD."status" IS DISTINCT FROM 'REVERSED')
  EXECUTE FUNCTION financial_transactions_signoff_guard();

COMMIT;
