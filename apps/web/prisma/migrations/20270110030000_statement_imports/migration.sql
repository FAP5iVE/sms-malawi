-- Finance Hardening Plan P7-02 (M12, part 2; Part 3 §13, UQ-25, UQ-26, SM-20; Part 4 §11.2 and §11.3; A1-§10F, A2-MC-01).
--
-- Bank and mobile-money statements, their lines, the matches between a line and the money events the system already
-- holds, and the adjustments (bank charge, unidentified receipt) booked from a line.
--
--   tables    statement_imports, statement_lines, reconciliation_matches, reconciliation_adjustments
--   column    financial_accounts.statementMapping  (which statement column is which, saved per account)
--   enums     StatementImportStatus, StatementFormat, StatementLineStatus, ReconciliationMatchMethod,
--             ReconciliationAdjustmentKind
--   UQ-25     one live import per (account, file)
--   UQ-26     one line per (import, line hash)
--   triggers  what a statement said is never changed or deleted; an adjustment is only ever reversed, once
--
-- WHAT THE PREVIOUS VERSION OF THE APPLICATION DOES AGAINST THIS SCHEMA
--   Nothing changes for it. It never reads or writes these tables or the new column.
--
-- EXPAND ONLY. Safe to run twice. One transaction. Needs "financial_accounts", "financial_transactions" and the enum
-- value added by 20270110020000.

BEGIN;

DO $$ BEGIN
  CREATE TYPE "StatementImportStatus" AS ENUM ('IMPORTED', 'REMOVED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "StatementFormat" AS ENUM ('CSV', 'XLSX');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "StatementLineStatus" AS ENUM ('UNMATCHED', 'SUGGESTED', 'MATCHED', 'EXCLUDED', 'ADJUSTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "ReconciliationMatchMethod" AS ENUM ('AUTO', 'MANUAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "ReconciliationAdjustmentKind" AS ENUM ('BANK_CHARGE', 'UNIDENTIFIED_RECEIPT', 'DIFFERENCE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "financial_accounts" ADD COLUMN IF NOT EXISTS "statementMapping" JSONB;

CREATE TABLE IF NOT EXISTS "statement_imports" (
  "id"                 TEXT NOT NULL,
  "financialAccountId" TEXT NOT NULL,
  "periodStart"        DATE NOT NULL,
  "periodEnd"          DATE NOT NULL,
  "openingBalance"     DECIMAL(14,2) NOT NULL,
  "closingBalance"     DECIMAL(14,2) NOT NULL,
  "sourceFileKey"      TEXT NOT NULL,
  "fileName"           TEXT NOT NULL,
  "fileHash"           TEXT NOT NULL,
  "format"             "StatementFormat" NOT NULL,
  "lineCount"          INTEGER NOT NULL DEFAULT 0,
  "status"             "StatementImportStatus" NOT NULL DEFAULT 'IMPORTED',
  "importedByUid"      TEXT NOT NULL,
  "importedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "removedByUid"       TEXT,
  "removedAt"          TIMESTAMP(3),
  "removedReason"      TEXT,
  CONSTRAINT "statement_imports_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "statement_lines" (
  "id"                  TEXT NOT NULL,
  "importId"            TEXT NOT NULL,
  "financialAccountId"  TEXT NOT NULL,
  "lineNumber"          INTEGER NOT NULL,
  "parentLineId"        TEXT,
  "lineDate"            DATE NOT NULL,
  "description"         TEXT NOT NULL DEFAULT '',
  "reference"           TEXT,
  "referenceNormalized" TEXT,
  "debit"               DECIMAL(14,2) NOT NULL DEFAULT 0,
  "credit"              DECIMAL(14,2) NOT NULL DEFAULT 0,
  "runningBalance"      DECIMAL(14,2),
  "lineHash"            TEXT NOT NULL,
  "matchStatus"         "StatementLineStatus" NOT NULL DEFAULT 'UNMATCHED',
  "isSplit"             BOOLEAN NOT NULL DEFAULT false,
  "excludeReason"       TEXT,
  "excludedByUid"       TEXT,
  "excludedAt"          TIMESTAMP(3),
  "version"             INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "statement_lines_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "reconciliation_matches" (
  "id"                     TEXT NOT NULL,
  "statementLineId"        TEXT NOT NULL,
  "financialTransactionId" TEXT NOT NULL,
  "financialAccountId"     TEXT NOT NULL,
  "amount"                 DECIMAL(14,2) NOT NULL,
  "method"                 "ReconciliationMatchMethod" NOT NULL,
  "matchedByUid"           TEXT NOT NULL,
  "matchedAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "reconciliation_matches_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "reconciliation_adjustments" (
  "id"                     TEXT NOT NULL,
  "kind"                   "ReconciliationAdjustmentKind" NOT NULL,
  "financialAccountId"     TEXT NOT NULL,
  "statementLineId"        TEXT,
  "amount"                 DECIMAL(14,2) NOT NULL,
  "adjustmentDate"         DATE NOT NULL,
  "reason"                 TEXT NOT NULL,
  "financialTransactionId" TEXT NOT NULL,
  "createdByUid"           TEXT NOT NULL,
  "createdAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reversedByUid"          TEXT,
  "reversedAt"             TIMESTAMP(3),
  "reversalReason"         TEXT,
  "reversalTransactionId"  TEXT,
  CONSTRAINT "reconciliation_adjustments_pkey" PRIMARY KEY ("id")
);

-- UQ-25: the same file twice for one account. A removed import frees its file, so a wrong column choice can be redone.
-- Index and constraint names follow the ones Prisma would give, so a schema comparison stays quiet.
CREATE UNIQUE INDEX IF NOT EXISTS "statement_imports_account_file_key"
  ON "statement_imports" ("financialAccountId", "fileHash") WHERE "status" = 'IMPORTED';
CREATE INDEX IF NOT EXISTS "statement_imports_financialAccountId_periodEnd_idx" ON "statement_imports" ("financialAccountId", "periodEnd");

-- UQ-26
CREATE UNIQUE INDEX IF NOT EXISTS "statement_lines_importId_lineHash_key" ON "statement_lines" ("importId", "lineHash");
CREATE INDEX IF NOT EXISTS "statement_lines_financialAccountId_matchStatus_idx" ON "statement_lines" ("financialAccountId", "matchStatus");
CREATE INDEX IF NOT EXISTS "statement_lines_importId_lineNumber_idx" ON "statement_lines" ("importId", "lineNumber");
CREATE INDEX IF NOT EXISTS "statement_lines_parentLineId_idx" ON "statement_lines" ("parentLineId");

CREATE UNIQUE INDEX IF NOT EXISTS "reconciliation_matches_line_transaction_key"
  ON "reconciliation_matches" ("statementLineId", "financialTransactionId");
CREATE INDEX IF NOT EXISTS "reconciliation_matches_account_transaction_idx"
  ON "reconciliation_matches" ("financialAccountId", "financialTransactionId");

CREATE UNIQUE INDEX IF NOT EXISTS "reconciliation_adjustments_financialTransactionId_key"
  ON "reconciliation_adjustments" ("financialTransactionId");
CREATE UNIQUE INDEX IF NOT EXISTS "reconciliation_adjustments_reversalTransactionId_key"
  ON "reconciliation_adjustments" ("reversalTransactionId");
CREATE UNIQUE INDEX IF NOT EXISTS "reconciliation_adjustments_live_line_key"
  ON "reconciliation_adjustments" ("statementLineId") WHERE "reversedAt" IS NULL AND "statementLineId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "reconciliation_adjustments_account_date_idx" ON "reconciliation_adjustments" ("financialAccountId", "adjustmentDate");

DO $$
DECLARE
  item record;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('statement_imports', 'statement_imports_financialAccountId_fkey',
     'FOREIGN KEY ("financialAccountId") REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    ('statement_imports', 'statement_imports_period_check', 'CHECK ("periodStart" <= "periodEnd")'),
    ('statement_imports', 'statement_imports_removed_check',
     'CHECK (("status" = ''REMOVED'') = ("removedByUid" IS NOT NULL AND "removedAt" IS NOT NULL AND "removedReason" IS NOT NULL))'),
    ('statement_lines', 'statement_lines_importId_fkey',
     'FOREIGN KEY ("importId") REFERENCES "statement_imports"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    ('statement_lines', 'statement_lines_financialAccountId_fkey',
     'FOREIGN KEY ("financialAccountId") REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    ('statement_lines', 'statement_lines_parentLineId_fkey',
     'FOREIGN KEY ("parentLineId") REFERENCES "statement_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    -- A line is money in (credit) or money out (debit), never both and never nothing.
    ('statement_lines', 'statement_lines_one_side_check',
     'CHECK ("debit" >= 0 AND "credit" >= 0 AND ("debit" > 0) <> ("credit" > 0))'),
    ('statement_lines', 'statement_lines_excluded_check',
     'CHECK ("matchStatus" <> ''EXCLUDED'' OR ("excludeReason" IS NOT NULL AND "excludedByUid" IS NOT NULL))'),
    ('reconciliation_matches', 'reconciliation_matches_statementLineId_fkey',
     'FOREIGN KEY ("statementLineId") REFERENCES "statement_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    ('reconciliation_matches', 'reconciliation_matches_financialTransactionId_fkey',
     'FOREIGN KEY ("financialTransactionId") REFERENCES "financial_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    ('reconciliation_matches', 'reconciliation_matches_financialAccountId_fkey',
     'FOREIGN KEY ("financialAccountId") REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    ('reconciliation_matches', 'reconciliation_matches_amount_check', 'CHECK ("amount" > 0)'),
    ('reconciliation_adjustments', 'reconciliation_adjustments_financialAccountId_fkey',
     'FOREIGN KEY ("financialAccountId") REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    ('reconciliation_adjustments', 'reconciliation_adjustments_statementLineId_fkey',
     'FOREIGN KEY ("statementLineId") REFERENCES "statement_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    ('reconciliation_adjustments', 'reconciliation_adjustments_financialTransactionId_fkey',
     'FOREIGN KEY ("financialTransactionId") REFERENCES "financial_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    ('reconciliation_adjustments', 'reconciliation_adjustments_reversalTransactionId_fkey',
     'FOREIGN KEY ("reversalTransactionId") REFERENCES "financial_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE'),
    ('reconciliation_adjustments', 'reconciliation_adjustments_amount_check', 'CHECK ("amount" > 0)'),
    ('reconciliation_adjustments', 'reconciliation_adjustments_line_check',
     'CHECK ("kind" = ''DIFFERENCE'' OR "statementLineId" IS NOT NULL)'),
    ('reconciliation_adjustments', 'reconciliation_adjustments_reversed_check',
     'CHECK (("reversedAt" IS NULL AND "reversedByUid" IS NULL AND "reversalReason" IS NULL AND "reversalTransactionId" IS NULL)
          OR ("reversedAt" IS NOT NULL AND "reversedByUid" IS NOT NULL AND "reversalReason" IS NOT NULL AND "reversalTransactionId" IS NOT NULL))')
  ) AS t(tbl, name, body)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace
      WHERE c.conname = item.name AND r.relname = item.tbl AND n.nspname = current_schema()
    ) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s', item.tbl, item.name, item.body);
    END IF;
  END LOOP;
END $$;

-- What the statement said is evidence: only the matching state of a line may change, and no line or import goes.
CREATE OR REPLACE FUNCTION statement_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'STATEMENT_KEPT: statement lines are never deleted; remove the import instead';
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

CREATE OR REPLACE FUNCTION statement_imports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'STATEMENT_KEPT: imports are never deleted';
  END IF;
  IF OLD."status" = 'REMOVED' THEN
    RAISE EXCEPTION 'STATEMENT_FIXED: a removed import stays removed';
  END IF;
  IF NEW."financialAccountId" IS DISTINCT FROM OLD."financialAccountId" OR NEW."periodStart" IS DISTINCT FROM OLD."periodStart"
     OR NEW."periodEnd" IS DISTINCT FROM OLD."periodEnd" OR NEW."openingBalance" IS DISTINCT FROM OLD."openingBalance"
     OR NEW."closingBalance" IS DISTINCT FROM OLD."closingBalance" OR NEW."fileHash" IS DISTINCT FROM OLD."fileHash"
     OR NEW."sourceFileKey" IS DISTINCT FROM OLD."sourceFileKey" THEN
    RAISE EXCEPTION 'STATEMENT_FIXED: an imported statement cannot be changed';
  END IF;
  RETURN NEW;
END $$;

-- An adjustment posted money, so it stays on record; the one change allowed is being reversed, once.
CREATE OR REPLACE FUNCTION reconciliation_adjustments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ADJUSTMENT_KEPT: adjustments are never deleted; reverse them instead';
  END IF;
  IF OLD."reversedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'ADJUSTMENT_FIXED: a reversed adjustment cannot be changed';
  END IF;
  IF NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."financialAccountId" IS DISTINCT FROM OLD."financialAccountId"
     OR NEW."statementLineId" IS DISTINCT FROM OLD."statementLineId" OR NEW."amount" IS DISTINCT FROM OLD."amount"
     OR NEW."adjustmentDate" IS DISTINCT FROM OLD."adjustmentDate"
     OR NEW."financialTransactionId" IS DISTINCT FROM OLD."financialTransactionId" THEN
    RAISE EXCEPTION 'ADJUSTMENT_FIXED: what was booked cannot be changed';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "statement_lines_guard_trg" ON "statement_lines";
CREATE TRIGGER "statement_lines_guard_trg" BEFORE UPDATE OR DELETE ON "statement_lines"
  FOR EACH ROW EXECUTE FUNCTION statement_lines_guard();
DROP TRIGGER IF EXISTS "statement_imports_guard_trg" ON "statement_imports";
CREATE TRIGGER "statement_imports_guard_trg" BEFORE UPDATE OR DELETE ON "statement_imports"
  FOR EACH ROW EXECUTE FUNCTION statement_imports_guard();
DROP TRIGGER IF EXISTS "reconciliation_adjustments_guard_trg" ON "reconciliation_adjustments";
CREATE TRIGGER "reconciliation_adjustments_guard_trg" BEFORE UPDATE OR DELETE ON "reconciliation_adjustments"
  FOR EACH ROW EXECUTE FUNCTION reconciliation_adjustments_guard();

COMMIT;
