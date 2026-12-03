-- Finance Hardening Plan P2-03 (D-03, D-06; plan migration M04, second part): the payment-accounts registry.
--
-- The school's real bank, mobile-money, cash and clearing accounts as data, so adding one needs no deployment.
--   financial_accounts           one row per account: who it is, how money moves through it, the ledger account that
--                                holds its balance (one-to-one, UQ-20), and where it is in its life (DRAFT, ACTIVE,
--                                INACTIVE, ARCHIVED; SM-18). An account number is kept ENCRYPTED, with its last four
--                                digits for display and a keyed fingerprint to spot duplicates (UQ-21).
--   financial_providers          suggestions for the provider field (a person may type another name).
--   financial_account_revisions  every creation and change, append-only: who, when, what, why.
--
-- Rules the database holds, whatever the application does:
--   - accountCode (FA-001, FA-002, …) is given on insert from the counter, and never changes. So does the category.
--   - A ledger account is an ASSET account that takes postings (TRG-09), and can be moved to another ledger account
--     only while it has no journal lines (TRG-10).
--   - Two accounts cannot share a ledger account (UQ-20) or, unless one is archived, a number (UQ-21).
--   - A live account has been approved, and not by the person who created it. A bank or wallet account that is not a draft has its number.
--   - An account is never deleted (TRG-08). A revision is never changed or deleted.
-- The ledger balance is the ledger account's balance: there is no balance column here.
--
-- EXPAND ONLY: three enums for the new tables, three tables, indexes, functions and triggers. Nothing existing is
-- changed. The previous version of the application does not know these tables and keeps working. Safe to run twice.
-- One transaction: it applies completely or not at all. Needs migrations M03 (20261202090000) and M04 (20261202100000).

BEGIN;

-- ── 1. Enums ───────────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FinancialAccountCategory') THEN
    CREATE TYPE "FinancialAccountCategory" AS ENUM ('BANK', 'MOBILE_MONEY', 'CASH', 'CLEARING');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FinancialAccountStatus') THEN
    CREATE TYPE "FinancialAccountStatus" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FinancialAccountUse') THEN
    CREATE TYPE "FinancialAccountUse" AS ENUM (
      'RECEIVE_STUDENT_PAYMENTS', 'RECEIVE_FINES', 'RECEIVE_SPONSOR_FUNDS', 'PAY_EXPENSES', 'PAY_SUPPLIERS',
      'PAY_PAYROLL', 'PAY_STATUTORY', 'DISBURSE_LOANS', 'TRANSFERS', 'REFUNDS');
  END IF;
END $$;

-- ── 2. Providers (suggestions only) ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "financial_providers" (
  "id"          TEXT                       NOT NULL,
  "name"        TEXT                       NOT NULL,
  "category"    "FinancialAccountCategory" NOT NULL,
  "isActive"    BOOLEAN                    NOT NULL DEFAULT true,
  "isSuggested" BOOLEAN                    NOT NULL DEFAULT true,
  "createdAt"   TIMESTAMP(3)               NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3)               NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "financial_providers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_providers_name_not_blank" CHECK (btrim("name") <> '')
);
CREATE UNIQUE INDEX IF NOT EXISTS "financial_providers_name_category_key" ON "financial_providers" ("name", "category");

-- ── 3. Accounts ──────────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "financial_accounts" (
  "id"                  TEXT                       NOT NULL,
  "accountCode"         TEXT                       NOT NULL DEFAULT '',
  "category"            "FinancialAccountCategory" NOT NULL,
  "displayName"         TEXT                       NOT NULL,
  "providerName"        TEXT,
  "providerId"          TEXT,
  "registeredName"      TEXT,
  "accountNumberEnc"    TEXT,
  "accountNumberLast4"  TEXT,
  "accountFingerprint"  TEXT,
  "branch"              TEXT,
  "custodianStaffId"    TEXT,
  "location"            TEXT,
  "currency"            TEXT                       NOT NULL DEFAULT 'MWK',
  "purpose"             TEXT,
  "description"         TEXT,
  "supportedMethods"    "PaymentMethod"[]          NOT NULL DEFAULT ARRAY[]::"PaymentMethod"[],
  "allowedUses"         "FinancialAccountUse"[]    NOT NULL DEFAULT ARRAY[]::"FinancialAccountUse"[],
  "ledgerAccountId"     TEXT                       NOT NULL,
  "settlementAccountId" TEXT,
  "settlementDelayDays" INTEGER,
  "expectedFeeRule"     JSONB,
  "requiresReconciliation" BOOLEAN                 NOT NULL DEFAULT true,
  "status"              "FinancialAccountStatus"   NOT NULL DEFAULT 'DRAFT',
  "openingBalanceDate"  TIMESTAMP(3),
  "openingEntryId"      TEXT,
  "createdByUid"        TEXT                       NOT NULL,
  "submittedByUid"      TEXT,
  "submittedAt"         TIMESTAMP(3),
  "approvedByUid"       TEXT,
  "approvedAt"          TIMESTAMP(3),
  "deactivatedByUid"    TEXT,
  "deactivatedAt"       TIMESTAMP(3),
  "deactivationReason"  TEXT,
  "archivedByUid"       TEXT,
  "archivedAt"          TIMESTAMP(3),
  -- A change to a sensitive detail of a live account waits here for approval (number, ledger link, methods, uses).
  "pendingChange"       JSONB,
  "pendingChangeByUid"  TEXT,
  "pendingChangeAt"     TIMESTAMP(3),
  "pendingChangeReason" TEXT,
  "version"             INTEGER                    NOT NULL DEFAULT 1,
  "createdAt"           TIMESTAMP(3)               NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3)               NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "financial_accounts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_accounts_providerId_fkey" FOREIGN KEY ("providerId")
    REFERENCES "financial_providers"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "financial_accounts_ledgerAccountId_fkey" FOREIGN KEY ("ledgerAccountId")
    REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "financial_accounts_settlementAccountId_fkey" FOREIGN KEY ("settlementAccountId")
    REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "financial_accounts_custodianStaffId_fkey" FOREIGN KEY ("custodianStaffId")
    REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "financial_accounts_code_format" CHECK ("accountCode" = '' OR "accountCode" ~ '^FA-[0-9]{3,}$'),
  CONSTRAINT "financial_accounts_name_not_blank" CHECK (btrim("displayName") <> ''),
  CONSTRAINT "financial_accounts_currency_format" CHECK ("currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "financial_accounts_settlement_not_self" CHECK ("settlementAccountId" IS NULL OR "settlementAccountId" <> "id"),
  CONSTRAINT "financial_accounts_settlement_delay" CHECK ("settlementDelayDays" IS NULL OR "settlementDelayDays" BETWEEN 0 AND 60),
  CONSTRAINT "financial_accounts_version_positive" CHECK ("version" >= 1),
  -- Only a bank or wallet has a number; when it has one, all three parts are there.
  CONSTRAINT "financial_accounts_number_parts" CHECK (
    ("accountNumberEnc" IS NULL AND "accountNumberLast4" IS NULL AND "accountFingerprint" IS NULL)
    OR ("accountNumberEnc" IS NOT NULL AND "accountNumberLast4" IS NOT NULL AND "accountFingerprint" IS NOT NULL)),
  CONSTRAINT "financial_accounts_number_by_category" CHECK (
    "accountNumberEnc" IS NULL OR "category" IN ('BANK', 'MOBILE_MONEY')),
  -- Past draft, a bank or wallet account has its number.
  CONSTRAINT "financial_accounts_number_required" CHECK (
    "status" = 'DRAFT' OR "category" IN ('CASH', 'CLEARING') OR "accountNumberEnc" IS NOT NULL),
  -- A live account (active or inactive) has been approved, by someone other than the person who made it. A draft that was
  -- never approved can still be archived (discarded), so ARCHIVED is not asked for an approver.
  CONSTRAINT "financial_accounts_approved" CHECK (
    "status" IN ('DRAFT', 'ARCHIVED') OR ("approvedByUid" IS NOT NULL AND "approvedAt" IS NOT NULL)),
  CONSTRAINT "financial_accounts_approver_not_creator" CHECK ("approvedByUid" IS NULL OR "approvedByUid" <> "createdByUid"),
  CONSTRAINT "financial_accounts_inactive_has_reason" CHECK (
    "status" <> 'INACTIVE' OR ("deactivatedAt" IS NOT NULL AND "deactivatedByUid" IS NOT NULL)),
  CONSTRAINT "financial_accounts_archived_has_time" CHECK (
    "status" <> 'ARCHIVED' OR ("archivedAt" IS NOT NULL AND "archivedByUid" IS NOT NULL)),
  CONSTRAINT "financial_accounts_pending_change_parts" CHECK (
    ("pendingChange" IS NULL AND "pendingChangeByUid" IS NULL AND "pendingChangeAt" IS NULL)
    OR ("pendingChange" IS NOT NULL AND "pendingChangeByUid" IS NOT NULL AND "pendingChangeAt" IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS "financial_accounts_accountCode_key" ON "financial_accounts" ("accountCode");
-- UQ-20: one ledger account per payment account, so each balance is exact.
CREATE UNIQUE INDEX IF NOT EXISTS "financial_accounts_ledgerAccountId_key" ON "financial_accounts" ("ledgerAccountId");
-- UQ-21: one live account per number (an archived account may share it).
CREATE UNIQUE INDEX IF NOT EXISTS "financial_accounts_fingerprint_live"
  ON "financial_accounts" ("accountFingerprint") WHERE "status" <> 'ARCHIVED' AND "accountFingerprint" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "financial_accounts_category_status_idx" ON "financial_accounts" ("category", "status");
CREATE INDEX IF NOT EXISTS "financial_accounts_status_idx" ON "financial_accounts" ("status");
CREATE INDEX IF NOT EXISTS "financial_accounts_settlementAccountId_idx" ON "financial_accounts" ("settlementAccountId");

-- ── 4. Revisions (append-only) ────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "financial_account_revisions" (
  "id"            TEXT         NOT NULL,
  "accountId"     TEXT         NOT NULL,
  "version"       INTEGER      NOT NULL,
  "action"        TEXT         NOT NULL,
  "changedFields" JSONB        NOT NULL DEFAULT '{}'::jsonb,
  "changedByUid"  TEXT         NOT NULL,
  "reason"        TEXT,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "financial_account_revisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_account_revisions_accountId_fkey" FOREIGN KEY ("accountId")
    REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "financial_account_revisions_version_positive" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS "financial_account_revisions_account_version_key"
  ON "financial_account_revisions" ("accountId", "version");

-- ── 5. Guards ─────────────────────────────────────────────────────────────────────────────────────

-- The code comes from the counter on insert, in the same transaction, so a rollback gives the number back.
CREATE OR REPLACE FUNCTION financial_accounts_before_insert() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_next INTEGER;
BEGIN
  IF NEW."accountCode" IS NULL OR NEW."accountCode" = '' THEN
    INSERT INTO "sequence_counters" AS c ("key", "scope", "nextValue") VALUES ('FA', 'ALL', 2)
    ON CONFLICT ("key", "scope") DO UPDATE SET "nextValue" = c."nextValue" + 1
    RETURNING c."nextValue" - 1 INTO v_next;
    NEW."accountCode" := 'FA-' || lpad(v_next::text, GREATEST(3, length(v_next::text)), '0');
  END IF;
  RETURN NEW;
END
$fn$;

-- TRG-09 / TRG-10 and the fixed fields. Runs on insert and on every update.
CREATE OR REPLACE FUNCTION financial_accounts_guard() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_type     TEXT;
  v_postable BOOLEAN;
  v_code     TEXT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."accountCode" <> OLD."accountCode" OR NEW."category" <> OLD."category" THEN
      RAISE EXCEPTION 'FINANCIAL_ACCOUNT_FIXED: the code and category of a payment account cannot be changed'
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD."status" = 'ARCHIVED' AND (to_jsonb(NEW) - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'updatedAt') THEN
      RAISE EXCEPTION 'FINANCIAL_ACCOUNT_ARCHIVED: an archived payment account is read-only'
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' OR NEW."ledgerAccountId" <> OLD."ledgerAccountId" THEN
    SELECT "type"::text, "isPostable", "code" INTO v_type, v_postable, v_code
      FROM "chart_of_accounts" WHERE "id" = NEW."ledgerAccountId";
    IF v_type IS DISTINCT FROM 'ASSET' OR v_postable IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'FINANCIAL_ACCOUNT_LEDGER: ledger account % must be an asset account that takes postings', v_code
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW."ledgerAccountId" <> OLD."ledgerAccountId" THEN
    IF EXISTS (SELECT 1 FROM "journal_lines" WHERE "accountId" = OLD."ledgerAccountId") THEN
      RAISE EXCEPTION 'FINANCIAL_ACCOUNT_LEDGER_IN_USE: the ledger account already has postings; use a reclassification entry instead'
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

-- TRG-08: financial tables are never deleted from.
CREATE OR REPLACE FUNCTION financial_accounts_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'FINANCIAL_ACCOUNT_KEPT: payment accounts and their history are kept for the record and cannot be deleted'
    USING ERRCODE = 'restrict_violation';
END
$fn$;

CREATE OR REPLACE FUNCTION financial_account_revisions_append_only() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'FINANCIAL_ACCOUNT_HISTORY: revisions are append-only'
    USING ERRCODE = 'restrict_violation';
END
$fn$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_financial_accounts_before_insert') THEN
    CREATE TRIGGER trg_financial_accounts_before_insert
      BEFORE INSERT ON "financial_accounts"
      FOR EACH ROW EXECUTE FUNCTION financial_accounts_before_insert();
  END IF;
  -- Named so it runs after the insert trigger above (triggers fire in name order).
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_financial_accounts_guard') THEN
    CREATE TRIGGER trg_financial_accounts_guard
      BEFORE INSERT OR UPDATE ON "financial_accounts"
      FOR EACH ROW EXECUTE FUNCTION financial_accounts_guard();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_financial_accounts_no_delete') THEN
    CREATE TRIGGER trg_financial_accounts_no_delete
      BEFORE DELETE ON "financial_accounts"
      FOR EACH ROW EXECUTE FUNCTION financial_accounts_no_delete();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_financial_account_revisions_append_only') THEN
    CREATE TRIGGER trg_financial_account_revisions_append_only
      BEFORE UPDATE OR DELETE ON "financial_account_revisions"
      FOR EACH ROW EXECUTE FUNCTION financial_account_revisions_append_only();
  END IF;
END $$;

-- ── 6. Suggested providers ────────────────────────────────────────────────────────────────────────
-- Suggestions only: a person may type any other name, and these can be switched off.

INSERT INTO "financial_providers" ("id", "name", "category")
SELECT 'fprov_' || replace(gen_random_uuid()::text, '-', ''), v.name, v.category::"FinancialAccountCategory"
FROM (VALUES
  ('National Bank of Malawi', 'BANK'),
  ('Standard Bank', 'BANK'),
  ('FDH Bank', 'BANK'),
  ('NBS Bank', 'BANK'),
  ('First Capital Bank', 'BANK'),
  ('Ecobank', 'BANK'),
  ('CDH Investment Bank', 'BANK'),
  ('Airtel Money', 'MOBILE_MONEY'),
  ('TNM Mpamba', 'MOBILE_MONEY')
) AS v(name, category)
WHERE NOT EXISTS (
  SELECT 1 FROM "financial_providers" p WHERE p."name" = v.name AND p."category" = v.category::"FinancialAccountCategory");

COMMIT;
