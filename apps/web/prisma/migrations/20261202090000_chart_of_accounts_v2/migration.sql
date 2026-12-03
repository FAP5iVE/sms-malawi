-- Finance Hardening Plan P2-01 (D-13; plan migration M03): chart of accounts v2.
--
-- What this adds to "chart_of_accounts":
--   isSystem          the account is wired into the posting rules; it cannot be renamed, retyped or deactivated by hand.
--   isPostable        false for a heading that only groups other accounts; a journal line cannot use it (TRG-06).
--   parentId          the heading an account sits under (optional, one level of nesting is enough for the screens).
--   statementSection  where the account is reported (current asset, operating revenue, contra revenue, ...).
--   deactivatedAt     when the account was switched off; history stays, new postings are refused by the application.
-- It then adds the accounts the plan needs that the school's chart does not have yet. Existing accounts keep their
-- name, type, group and balance: the insert skips any code that exists, and the backfill only fills empty columns.
--
-- EXPAND ONLY: five nullable-or-defaulted columns, one enum, one self-reference, two indexes, one trigger. No column is
-- dropped or retyped. The previous version of the application keeps working against this schema: it does not know the
-- new columns, and every existing row is postable and active exactly as before.
-- Safe to run twice: every statement checks first. One transaction: it applies completely or not at all.
-- The accounts below must match packages/shared/constants/chartOfAccounts.ts (chartOfAccountsSeed.test.ts checks).

BEGIN;

-- ── 1. Statement section enum ─────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'StatementSection') THEN
    CREATE TYPE "StatementSection" AS ENUM (
      'CURRENT_ASSET', 'NON_CURRENT_ASSET', 'CURRENT_LIABILITY', 'NON_CURRENT_LIABILITY', 'EQUITY',
      'OPERATING_REVENUE', 'OTHER_REVENUE', 'CONTRA_REVENUE', 'OPERATING_EXPENSE', 'OTHER_EXPENSE');
  END IF;
END $$;

-- ── 2. Columns ───────────────────────────────────────────────────────────────────────────────

ALTER TABLE "chart_of_accounts" ADD COLUMN IF NOT EXISTS "isSystem"         BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "chart_of_accounts" ADD COLUMN IF NOT EXISTS "isPostable"       BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "chart_of_accounts" ADD COLUMN IF NOT EXISTS "parentId"         TEXT;
ALTER TABLE "chart_of_accounts" ADD COLUMN IF NOT EXISTS "statementSection" "StatementSection";
ALTER TABLE "chart_of_accounts" ADD COLUMN IF NOT EXISTS "deactivatedAt"    TIMESTAMP(3);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chart_of_accounts_parentId_fkey') THEN
    ALTER TABLE "chart_of_accounts"
      ADD CONSTRAINT "chart_of_accounts_parentId_fkey"
      FOREIGN KEY ("parentId") REFERENCES "chart_of_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chart_of_accounts_not_own_parent') THEN
    ALTER TABLE "chart_of_accounts"
      ADD CONSTRAINT "chart_of_accounts_not_own_parent" CHECK ("parentId" IS NULL OR "parentId" <> "id");
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "chart_of_accounts_parentId_idx" ON "chart_of_accounts" ("parentId");
CREATE INDEX IF NOT EXISTS "chart_of_accounts_statementSection_idx" ON "chart_of_accounts" ("statementSection");

-- ── 3. New accounts (never overwrites an existing code) ─────────────────────────────────────────

INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "category", "statementSection", "isSystem", "balance", "isActive", "createdAt", "updatedAt")
SELECT 'coa_' || replace(gen_random_uuid()::text, '-', ''), v.code, v.name, v.type::"AccountType", v.category,
       v.section::"StatementSection", v.is_system, 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES
  ('1000', 'Cash / Bank', 'ASSET', 'Current Assets', 'CURRENT_ASSET', true),
  ('1100', 'Accounts Receivable', 'ASSET', 'Current Assets', 'CURRENT_ASSET', true),
  ('1200', 'Library Inventory', 'ASSET', 'Non-Current Assets', 'NON_CURRENT_ASSET', false),
  ('2000', 'Accounts Payable', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('2100', 'Salaries Payable', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('3000', 'Retained Surplus', 'EQUITY', 'Equity', 'EQUITY', true),
  ('4000', 'Tuition Fee Revenue', 'REVENUE', 'Operating Revenue', 'OPERATING_REVENUE', true),
  ('4100', 'Boarding Fee Revenue', 'REVENUE', 'Operating Revenue', 'OPERATING_REVENUE', true),
  ('4200', 'Exam Fee Revenue', 'REVENUE', 'Operating Revenue', 'OPERATING_REVENUE', true),
  ('4300', 'Library Fine Revenue', 'REVENUE', 'Other Revenue', 'OTHER_REVENUE', true),
  ('5000', 'Staff Salaries Expense', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5100', 'Utilities Expense', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5200', 'Maintenance Expense', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5300', 'Procurement Expense', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5900', 'Miscellaneous Expense', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('1110', 'Receivable — Library Fines', 'ASSET', 'Current Assets', 'CURRENT_ASSET', true),
  ('1120', 'Receivable — Sponsors', 'ASSET', 'Current Assets', 'CURRENT_ASSET', true),
  ('1150', 'Staff Loans Receivable', 'ASSET', 'Current Assets', 'CURRENT_ASSET', true),
  ('1160', 'Advances & Prepayments', 'ASSET', 'Current Assets', 'CURRENT_ASSET', true),
  ('1390', 'Transfers In Transit', 'ASSET', 'Current Assets', 'CURRENT_ASSET', true),
  ('2110', 'PAYE Payable', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('2120', 'Pension Payable — Employee', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('2121', 'Pension Payable — Employer', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('2130', 'Other Statutory Payables — Employer', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('2200', 'Student Credit Liability', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('2210', 'Deferred Fee Income', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('2250', 'Refunds Payable', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('2300', 'Sponsor Funds Received in Advance', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('2900', 'Suspense — Unidentified Receipts', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('3100', 'Opening Balance Equity', 'EQUITY', 'Equity', 'EQUITY', true),
  ('3200', 'Accrual Transition Adjustment', 'EQUITY', 'Equity', 'EQUITY', true),
  ('4310', 'Late Payment Penalty Revenue', 'REVENUE', 'Other Revenue', 'OTHER_REVENUE', true),
  ('4350', 'Staff Loan Interest Income', 'REVENUE', 'Other Revenue', 'OTHER_REVENUE', true),
  ('4400', 'Transport Fee Revenue', 'REVENUE', 'Operating Revenue', 'OPERATING_REVENUE', true),
  ('4500', 'Uniform Fee Revenue', 'REVENUE', 'Operating Revenue', 'OPERATING_REVENUE', true),
  ('4600', 'Levy Revenue', 'REVENUE', 'Operating Revenue', 'OPERATING_REVENUE', true),
  ('4700', 'Activity Fee Revenue', 'REVENUE', 'Operating Revenue', 'OPERATING_REVENUE', true),
  ('4800', 'Other Fee Revenue', 'REVENUE', 'Operating Revenue', 'OPERATING_REVENUE', true),
  ('4900', 'Scholarships & Discounts Allowed', 'REVENUE', 'Contra Revenue', 'CONTRA_REVENUE', true),
  ('4910', 'Library Fine Waivers', 'REVENUE', 'Contra Revenue', 'CONTRA_REVENUE', true),
  ('5010', 'Employer Pension Contribution', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5020', 'Other Employer Statutory Costs', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5400', 'Bank & Mobile-Money Charges', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5910', 'Bad Debts & Write-offs', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5920', 'Asset Advance Write-offs', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5990', 'Reconciliation Differences', 'EXPENSE', 'Other Expense', 'OTHER_EXPENSE', true)
) AS v(code, name, type, category, section, is_system)
WHERE NOT EXISTS (SELECT 1 FROM "chart_of_accounts" c WHERE c."code" = v.code);

-- ── 4. Backfill the new columns on rows that already existed ────────────────────────────────────

-- Wired accounts: flag them. (Only ever sets true on the listed codes.)
UPDATE "chart_of_accounts" c
SET "isSystem" = true
FROM (VALUES
  ('1000'),('1100'),('2000'),('2100'),('3000'),('4000'),('4100'),('4200'),('4300'),
  ('5000'),('5100'),('5200'),('5300'),('5900')
) AS s(code)
WHERE c."code" = s.code AND c."isSystem" = false;

-- Statement section: the listed accounts take the section above; any other row is derived from type and group.
UPDATE "chart_of_accounts" c
SET "statementSection" = CASE
  WHEN c."type" = 'ASSET'     AND c."category" ILIKE 'non-current%' THEN 'NON_CURRENT_ASSET'
  WHEN c."type" = 'ASSET'     THEN 'CURRENT_ASSET'
  WHEN c."type" = 'LIABILITY' AND c."category" ILIKE 'non-current%' THEN 'NON_CURRENT_LIABILITY'
  WHEN c."type" = 'LIABILITY' THEN 'CURRENT_LIABILITY'
  WHEN c."type" = 'EQUITY'    THEN 'EQUITY'
  WHEN c."type" = 'REVENUE'   AND c."category" ILIKE 'contra%' THEN 'CONTRA_REVENUE'
  WHEN c."type" = 'REVENUE'   AND c."category" ILIKE 'other%'  THEN 'OTHER_REVENUE'
  WHEN c."type" = 'REVENUE'   THEN 'OPERATING_REVENUE'
  WHEN c."type" = 'EXPENSE'   AND c."category" ILIKE 'other%'  THEN 'OTHER_EXPENSE'
  ELSE 'OPERATING_EXPENSE' END::"StatementSection"
WHERE c."statementSection" IS NULL;

-- Accounts already switched off: record when (the moment of this migration is the best that is known).
UPDATE "chart_of_accounts" SET "deactivatedAt" = CURRENT_TIMESTAMP WHERE "isActive" = false AND "deactivatedAt" IS NULL;

-- A switched-off account has a switch-off time. Added after the backfill above, so rows that were already off pass.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chart_of_accounts_deactivated_consistent') THEN
    ALTER TABLE "chart_of_accounts"
      ADD CONSTRAINT "chart_of_accounts_deactivated_consistent" CHECK ("isActive" OR "deactivatedAt" IS NOT NULL);
  END IF;
END $$;

-- ── 5. TRG-06: a heading cannot take a journal line ──────────────────────────────────────────────
-- Only the "not postable" test lives in the database. "Not active" is checked by the application, because an
-- account may be switched off while old drafts that name it still exist.

CREATE OR REPLACE FUNCTION chart_of_accounts_line_postable() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_postable BOOLEAN;
  v_code     TEXT;
BEGIN
  SELECT "isPostable", "code" INTO v_postable, v_code FROM "chart_of_accounts" WHERE "id" = NEW."accountId";
  IF v_postable IS NOT NULL AND NOT v_postable THEN
    RAISE EXCEPTION 'LEDGER_ACCOUNT_NOT_POSTABLE: account % is a heading and cannot take postings', v_code
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$fn$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_journal_lines_account_postable') THEN
    CREATE TRIGGER trg_journal_lines_account_postable
      BEFORE INSERT OR UPDATE OF "accountId" ON "journal_lines"
      FOR EACH ROW EXECUTE FUNCTION chart_of_accounts_line_postable();
  END IF;
END $$;

COMMIT;
