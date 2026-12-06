-- Finance Hardening Plan P2-06 (A2-§5 opening balances; Part 3 §7.3; PR-28): requests for opening balances.
--
--   opening_balances   one row per request: the account, the balance as at a date (negative = overdrawn), who prepared
--                      it, who decided it, and, once approved, the journal entry and register row it posted. The
--                      evidence (statement or cash count) is in financial_evidence, ownerType 'OpeningBalance'.
--
-- Rules the database holds, whatever the application does:
--   - An account has at most one request that is waiting or approved. A rejected request leaves room for another.
--   - An approved request has its journal entry and register row, and was not approved by the person who prepared it.
--   - What was asked (account, date, amount, preparer) never changes. A decided request never changes. None is deleted.
--   - financial_accounts."openingEntryId" names a real journal entry, at most one account per entry, and once it is set
--     neither it nor "openingBalanceDate" changes.
--
-- EXPAND ONLY: one enum, one table, indexes, functions and triggers; on financial_accounts a unique index, a foreign key
-- and a trigger on a column nothing has ever written. The previous version of the application keeps working. Safe to run
-- twice. One transaction: it applies completely or not at all. Needs migration 20261202110000.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'OpeningBalanceStatus') THEN
    CREATE TYPE "OpeningBalanceStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "opening_balances" (
  "id"                     TEXT                   NOT NULL,
  "financialAccountId"     TEXT                   NOT NULL,
  "asOfDate"               DATE                   NOT NULL,
  "amount"                 DECIMAL(14,2)          NOT NULL,
  "note"                   TEXT,
  "status"                 "OpeningBalanceStatus" NOT NULL DEFAULT 'PENDING',
  "preparedByUid"          TEXT                   NOT NULL,
  "preparedAt"             TIMESTAMP(3)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedByUid"           TEXT,
  "decidedAt"              TIMESTAMP(3),
  "decisionNote"           TEXT,
  "journalEntryId"         TEXT,
  "financialTransactionId" TEXT,
  CONSTRAINT "opening_balances_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "opening_balances_account_fkey" FOREIGN KEY ("financialAccountId")
    REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "opening_balances_journal_fkey" FOREIGN KEY ("journalEntryId")
    REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "opening_balances_transaction_fkey" FOREIGN KEY ("financialTransactionId")
    REFERENCES "financial_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "opening_balances_amount_not_zero" CHECK ("amount" <> 0),
  CONSTRAINT "opening_balances_decided_says_who" CHECK (
    ("status" = 'PENDING') = ("decidedByUid" IS NULL) AND ("status" = 'PENDING') = ("decidedAt" IS NULL)),
  CONSTRAINT "opening_balances_approved_is_posted" CHECK (
    ("status" = 'APPROVED') = ("journalEntryId" IS NOT NULL) AND ("status" = 'APPROVED') = ("financialTransactionId" IS NOT NULL)),
  CONSTRAINT "opening_balances_not_own_approval" CHECK ("status" <> 'APPROVED' OR "decidedByUid" <> "preparedByUid")
);
CREATE UNIQUE INDEX IF NOT EXISTS "opening_balances_one_live_per_account"
  ON "opening_balances" ("financialAccountId") WHERE "status" IN ('PENDING', 'APPROVED');
CREATE INDEX IF NOT EXISTS "opening_balances_financialAccountId_idx" ON "opening_balances" ("financialAccountId");
CREATE INDEX IF NOT EXISTS "opening_balances_status_idx" ON "opening_balances" ("status");
CREATE UNIQUE INDEX IF NOT EXISTS "opening_balances_journalEntryId_key" ON "opening_balances" ("journalEntryId");
CREATE UNIQUE INDEX IF NOT EXISTS "opening_balances_financialTransactionId_key" ON "opening_balances" ("financialTransactionId");

CREATE OR REPLACE FUNCTION finance_opening_balance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'OPENING_BALANCE_KEPT: an opening balance request is never deleted';
  END IF;
  IF OLD."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'OPENING_BALANCE_DECIDED: request % is % and cannot be changed', OLD."id", OLD."status";
  END IF;
  IF NEW."financialAccountId" <> OLD."financialAccountId" OR NEW."asOfDate" <> OLD."asOfDate"
     OR NEW."amount" <> OLD."amount" OR NEW."preparedByUid" <> OLD."preparedByUid" THEN
    RAISE EXCEPTION 'OPENING_BALANCE_FIXED: what request % asks for cannot be changed', OLD."id";
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "opening_balances_guard_trg" ON "opening_balances";
CREATE TRIGGER "opening_balances_guard_trg" BEFORE UPDATE OR DELETE ON "opening_balances"
  FOR EACH ROW EXECUTE FUNCTION finance_opening_balance_guard();

-- ── The account's own pointer ────────────────────────────────────────────────────────────────────

CREATE UNIQUE INDEX IF NOT EXISTS "financial_accounts_openingEntryId_key" ON "financial_accounts" ("openingEntryId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_accounts_openingEntryId_fkey') THEN
    ALTER TABLE "financial_accounts" ADD CONSTRAINT "financial_accounts_openingEntryId_fkey"
      FOREIGN KEY ("openingEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION finance_account_opening_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."openingEntryId" IS DISTINCT FROM OLD."openingEntryId"
     OR NEW."openingBalanceDate" IS DISTINCT FROM OLD."openingBalanceDate" THEN
    RAISE EXCEPTION 'OPENING_BALANCE_FIXED: account % already has its opening balance', OLD."accountCode";
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "financial_accounts_opening_guard_trg" ON "financial_accounts";
CREATE TRIGGER "financial_accounts_opening_guard_trg" BEFORE UPDATE ON "financial_accounts"
  FOR EACH ROW WHEN (OLD."openingEntryId" IS NOT NULL) EXECUTE FUNCTION finance_account_opening_guard();

COMMIT;
