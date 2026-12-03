-- Finance Hardening Plan P2-02 (D-13; plan migration M04): the posting map.
--
-- A posting rule names a KEY ("where tuition fee revenue goes"), not an account code. This table says which ledger
-- account each key points to. Finance proposes a change, High Rank approves it (never the person who proposed it), and
-- the new account is used for postings from then on; entries already posted are never touched.
--
--   status   ACTIVE      the account the key points to now (exactly one per key)
--            PENDING     a proposed change waiting for approval (at most one per key)
--            REJECTED    a proposal that was turned down
--            SUPERSEDED  a mapping that was replaced by an approved one (kept, so the history is complete)
--
-- Also adds "fee_structures"."revenueMappingKey": a fee item may name the revenue key it posts to. Empty means
-- "the key for its category". Nothing reads it before P3.
--
-- The rows inserted here point every key at the account the application used before, so behaviour is unchanged. They
-- must match packages/shared/constants/chartOfAccounts.ts (chartOfAccountsSeed.test.ts checks). A key whose account
-- does not exist in this database is skipped, and the application then refuses the posting with a clear message
-- instead of guessing (only while "Accounts registry" is on; while it is off, the old codes are used as before).
--
-- EXPAND ONLY: one enum, one table, indexes, checks, one trigger, one nullable column. Nothing is dropped or retyped.
-- The previous version of the application does not know this table and keeps working. Safe to run twice.
-- One transaction: it applies completely or not at all. Needs migration M03 (20261202090000) first.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AccountMappingStatus') THEN
    CREATE TYPE "AccountMappingStatus" AS ENUM ('ACTIVE', 'PENDING', 'REJECTED', 'SUPERSEDED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "account_mappings" (
  "id"             TEXT                   NOT NULL,
  "key"            TEXT                   NOT NULL,
  "accountId"      TEXT                   NOT NULL,
  "status"         "AccountMappingStatus" NOT NULL,
  "proposedByUid"  TEXT                   NOT NULL,
  "proposedAt"     TIMESTAMP(3)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "proposalReason" TEXT,
  "decidedByUid"   TEXT,
  "decidedAt"      TIMESTAMP(3),
  "decisionNote"   TEXT,
  "effectiveFrom"  TIMESTAMP(3),
  "createdAt"      TIMESTAMP(3)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "account_mappings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "account_mappings_accountId_fkey" FOREIGN KEY ("accountId")
    REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "account_mappings_key_format" CHECK ("key" ~ '^[A-Z][A-Z_]*(\.[A-Z][A-Z_]*)+$'),
  -- A proposal has not been decided; everything else has, by someone.
  CONSTRAINT "account_mappings_decided_consistent" CHECK (
    ("status" = 'PENDING' AND "decidedAt" IS NULL AND "decidedByUid" IS NULL)
    OR ("status" <> 'PENDING' AND "decidedAt" IS NOT NULL AND "decidedByUid" IS NOT NULL))
);

-- UQ-22: one live mapping per key, and one proposal waiting per key.
CREATE UNIQUE INDEX IF NOT EXISTS "account_mappings_one_active_per_key"
  ON "account_mappings" ("key") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS "account_mappings_one_pending_per_key"
  ON "account_mappings" ("key") WHERE "status" = 'PENDING';
CREATE INDEX IF NOT EXISTS "account_mappings_key_status_idx" ON "account_mappings" ("key", "status");
CREATE INDEX IF NOT EXISTS "account_mappings_accountId_idx" ON "account_mappings" ("accountId");

-- History is never rewritten: a row cannot be deleted, and its key and account cannot change. Only the decision
-- (status and its fields) is filled in later, and a decided row never goes back to waiting.
CREATE OR REPLACE FUNCTION account_mappings_guard() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'MAPPING_HISTORY: account mappings are kept for the record and cannot be deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."key" <> OLD."key" OR NEW."accountId" <> OLD."accountId" THEN
    RAISE EXCEPTION 'MAPPING_HISTORY: the key and account of a mapping cannot be changed; propose a new mapping'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" <> 'PENDING' AND NEW."status" = 'PENDING' THEN
    RAISE EXCEPTION 'MAPPING_HISTORY: a decided mapping cannot go back to waiting'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$fn$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_account_mappings_guard') THEN
    CREATE TRIGGER trg_account_mappings_guard
      BEFORE UPDATE OR DELETE ON "account_mappings"
      FOR EACH ROW EXECUTE FUNCTION account_mappings_guard();
  END IF;
END $$;

-- ── Initial mappings: every key to the account the application used before ──────────────────────

INSERT INTO "account_mappings" ("id", "key", "accountId", "status", "proposedByUid", "proposalReason", "decidedByUid", "decidedAt")
SELECT 'map_' || replace(gen_random_uuid()::text, '-', ''), m.key, c."id", 'ACTIVE'::"AccountMappingStatus",
       'system', 'Initial mapping: the account this posting always used', 'system', CURRENT_TIMESTAMP
FROM (VALUES
  ('REVENUE.FEE.TUITION', '4000'),
  ('REVENUE.FEE.BOARDING', '4100'),
  ('REVENUE.FEE.EXAM', '4200'),
  ('REVENUE.FEE.TRANSPORT', '4400'),
  ('REVENUE.FEE.UNIFORM', '4500'),
  ('REVENUE.FEE.LEVY', '4600'),
  ('REVENUE.FEE.ACTIVITY', '4700'),
  ('REVENUE.FEE.OTHER', '4800'),
  ('REVENUE.PENALTY', '4310'),
  ('REVENUE.LIBRARY_FINE', '4300'),
  ('REVENUE.LOAN_INTEREST', '4350'),
  ('CONTRA.SCHOLARSHIP', '4900'),
  ('CONTRA.FINE_WAIVER', '4910'),
  ('AR.STUDENT', '1100'),
  ('AR.FINE', '1110'),
  ('AR.SPONSOR', '1120'),
  ('ASSET.LOAN_RECEIVABLE', '1150'),
  ('ASSET.ADVANCES', '1160'),
  ('ASSET.IN_TRANSIT', '1390'),
  ('ASSET.LEGACY_CASH', '1000'),
  ('LIAB.AP', '2000'),
  ('LIAB.SALARIES', '2100'),
  ('LIAB.PAYE', '2110'),
  ('LIAB.PENSION_EE', '2120'),
  ('LIAB.PENSION_ER', '2121'),
  ('LIAB.STATUTORY_OTHER', '2130'),
  ('LIAB.STUDENT_CREDIT', '2200'),
  ('LIAB.DEFERRED_INCOME', '2210'),
  ('LIAB.REFUNDS_PAYABLE', '2250'),
  ('LIAB.SPONSOR_ADVANCE', '2300'),
  ('LIAB.SUSPENSE', '2900'),
  ('EQUITY.OPENING', '3100'),
  ('EQUITY.TRANSITION', '3200'),
  ('EQUITY.RETAINED', '3000'),
  ('EXPENSE.PAYROLL', '5000'),
  ('EXPENSE.EMPLOYER_PENSION', '5010'),
  ('EXPENSE.EMPLOYER_OTHER', '5020'),
  ('EXPENSE.BANK_CHARGES', '5400'),
  ('EXPENSE.BAD_DEBT', '5910'),
  ('EXPENSE.ADVANCE_WRITEOFF', '5920'),
  ('EXPENSE.RECON_DIFF', '5990'),
  ('EXPENSE.CATEGORY.UTILITIES', '5100'),
  ('EXPENSE.CATEGORY.MAINTENANCE', '5200'),
  ('EXPENSE.CATEGORY.PROCUREMENT', '5300'),
  ('EXPENSE.CATEGORY.LIBRARY', '5900'),
  ('EXPENSE.CATEGORY.TRANSPORT', '5900'),
  ('EXPENSE.CATEGORY.MISCELLANEOUS', '5900')
) AS m(key, code)
JOIN "chart_of_accounts" c ON c."code" = m.code
WHERE NOT EXISTS (SELECT 1 FROM "account_mappings" x WHERE x."key" = m.key AND x."status" = 'ACTIVE');

-- ── Fee items can name the revenue key they post to ──────────────────────────────────────────────

ALTER TABLE "fee_structures" ADD COLUMN IF NOT EXISTS "revenueMappingKey" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_structures_revenueMappingKey_format') THEN
    ALTER TABLE "fee_structures"
      ADD CONSTRAINT "fee_structures_revenueMappingKey_format"
      CHECK ("revenueMappingKey" IS NULL OR "revenueMappingKey" ~ '^REVENUE\.[A-Z_.]+$');
  END IF;
END $$;

COMMIT;
