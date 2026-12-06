-- Finance Hardening Plan P2-05 (D-19; plan migration M05): monthly financial periods.
--
--   financial_periods         one row per calendar month: its first and last day, the fiscal year it belongs to and
--                             whether it is OPEN, SOFT_CLOSED or CLOSED (SM-19).
--   account_period_balances   the balances of each ledger account for a closed period. Created now; filled by the
--                             period close (P8-03).
--   journal_entries.periodId  already existed (always empty); it now points at financial_periods.
--
-- Rules the database holds, whatever the application does:
--   - A period is exactly one calendar month, there is one per month, so periods cannot overlap. Its dates and fiscal
--     year never change.
--   - A period that is not OPEN cannot be deleted.
--   - TRG-04: an entry cannot be posted when its date (the Africa/Blantyre calendar day) falls in a CLOSED period, nor
--     carry a period that does not cover that day. Marking an older entry REVERSED is not a posting and stays allowed:
--     the reversal itself is a new entry with its own date.
--
-- EXPAND ONLY: one enum, two tables, one foreign key on a column that is empty, two functions and two triggers.
-- With no period rows (the state right after this migration) posting works exactly as before, for the old application
-- and the new one. Nothing is closed by this migration or by the application of this phase (close arrives in P8-03).
-- Safe to run twice. One transaction: it applies completely or not at all. Needs 20261126130000 (journal model).

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FinancialPeriodStatus') THEN
    CREATE TYPE "FinancialPeriodStatus" AS ENUM ('OPEN', 'SOFT_CLOSED', 'CLOSED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "financial_periods" (
  "id"             TEXT                    NOT NULL,
  "startDate"      DATE                    NOT NULL,
  "endDate"        DATE                    NOT NULL,
  "fiscalYear"     INTEGER                 NOT NULL,
  "status"         "FinancialPeriodStatus" NOT NULL DEFAULT 'OPEN',
  "closedByUid"    TEXT,
  "closedAt"       TIMESTAMP(3),
  "reopenedByUid"  TEXT,
  "reopenedAt"     TIMESTAMP(3),
  "reopenReason"   TEXT,
  "closeChecklist" JSONB,
  "createdByUid"   TEXT                    NOT NULL,
  "createdAt"      TIMESTAMP(3)            NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3)            NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "financial_periods_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_periods_one_month" CHECK (
    EXTRACT(DAY FROM "startDate") = 1
    AND "endDate" = ("startDate" + INTERVAL '1 month' - INTERVAL '1 day')::date),
  -- The fiscal year is named after the calendar year it STARTS in.
  CONSTRAINT "financial_periods_fiscal_year" CHECK (
    "fiscalYear" BETWEEN EXTRACT(YEAR FROM "startDate")::int - 1 AND EXTRACT(YEAR FROM "startDate")::int),
  CONSTRAINT "financial_periods_closed_says_who" CHECK (
    "status" <> 'CLOSED' OR ("closedByUid" IS NOT NULL AND "closedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "financial_periods_startDate_key" ON "financial_periods" ("startDate");
CREATE INDEX IF NOT EXISTS "financial_periods_fiscalYear_idx" ON "financial_periods" ("fiscalYear");

CREATE TABLE IF NOT EXISTS "account_period_balances" (
  "id"             TEXT          NOT NULL,
  "accountId"      TEXT          NOT NULL,
  "periodId"       TEXT          NOT NULL,
  "openingBalance" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "debits"         DECIMAL(14,2) NOT NULL DEFAULT 0,
  "credits"        DECIMAL(14,2) NOT NULL DEFAULT 0,
  "closingBalance" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "createdAt"      TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "account_period_balances_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "account_period_balances_accountId_fkey" FOREIGN KEY ("accountId")
    REFERENCES "chart_of_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "account_period_balances_periodId_fkey" FOREIGN KEY ("periodId")
    REFERENCES "financial_periods" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "account_period_balances_accountId_periodId_key" ON "account_period_balances" ("accountId", "periodId");
CREATE INDEX IF NOT EXISTS "account_period_balances_periodId_idx" ON "account_period_balances" ("periodId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'journal_entries_periodId_fkey') THEN
    ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_periodId_fkey"
      FOREIGN KEY ("periodId") REFERENCES "financial_periods" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- ── A period's month is fixed ────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION finance_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'OPEN' THEN
      RAISE EXCEPTION 'PERIOD_CLOSED: period % is % and cannot be deleted', OLD."startDate", OLD."status";
    END IF;
    RETURN OLD;
  END IF;
  IF NEW."startDate" IS DISTINCT FROM OLD."startDate"
     OR NEW."endDate" IS DISTINCT FROM OLD."endDate"
     OR NEW."fiscalYear" IS DISTINCT FROM OLD."fiscalYear" THEN
    RAISE EXCEPTION 'PERIOD_FIXED: the dates and fiscal year of period % cannot be changed', OLD."startDate";
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "financial_periods_guard_trg" ON "financial_periods";
CREATE TRIGGER "financial_periods_guard_trg" BEFORE UPDATE OR DELETE ON "financial_periods"
  FOR EACH ROW EXECUTE FUNCTION finance_period_guard();

-- ── TRG-04: no posting into a closed period ──────────────────────────────────────────────────────
-- The trigger name sorts after "journal_entries_guard_trg", so the immutability rules (P1-05) answer first.

CREATE OR REPLACE FUNCTION finance_journal_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  entry_day date := ((NEW."entryDate" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Blantyre')::date;
  period    record;
BEGIN
  -- FOR SHARE: closing the period waits for this posting to finish, and a posting that waited sees the close.
  SELECT "id", "status" INTO period FROM "financial_periods"
   WHERE "startDate" <= entry_day AND "endDate" >= entry_day
     FOR SHARE;
  IF period."status" = 'CLOSED' THEN
    RAISE EXCEPTION 'PERIOD_CLOSED: journal entry % is dated % and that financial period is closed', NEW."id", entry_day;
  END IF;
  IF NEW."periodId" IS NOT NULL AND NEW."periodId" IS DISTINCT FROM period."id" THEN
    RAISE EXCEPTION 'PERIOD_MISMATCH: journal entry % is dated % but carries another period', NEW."id", entry_day;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "journal_entries_period_trg" ON "journal_entries";
CREATE TRIGGER "journal_entries_period_trg" BEFORE UPDATE ON "journal_entries"
  FOR EACH ROW WHEN (OLD."status" = 'DRAFT' AND NEW."status" = 'POSTED')
  EXECUTE FUNCTION finance_journal_period_guard();

COMMIT;
