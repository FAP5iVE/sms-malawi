-- Finance Hardening Plan P4-01 (A1-F6, A2-F4; X-28, X-31, X-33; plan migration M08, first part): budget hardening.
--
-- An approved expense is charged to the exact budget line(s) it names, not to whichever line happens to match.
--   budgets.approvalStatus ...  DRAFT, SUBMITTED, APPROVED, REJECTED (SM-22). Every budget that exists today is APPROVED, and the
--                               column DEFAULT stays 'APPROVED' so the previous version of the application, which knows nothing
--                               about approval, keeps creating usable budgets. The new code writes DRAFT explicitly when
--                               finance.v2.expenses is on.
--   UQ-14 ....................  one live budget line per (year, term or whole year, department, category). A rejected line does not
--                               count. The department is compared trimmed and lower-case (it is free text).
--                               If the data already holds duplicates the unique INDEX is not created (a NOTICE says so); the TRIGGER
--                               below holds the rule for every new or changed line either way, and the old duplicates are left for
--                               the P9 repair. Nothing is deleted or merged here.
--   expenses.budgetId ........  the budget line the person who recorded the expense intends it for (optional).
--   expense_budget_allocations  UQ-31: which budget line carries how much of an approved expense. Written once, at approval, in the
--                               same transaction that moves budgets.spent; never changed or deleted. budgets.spent stays as a cache of
--                               the sum of these rows (INV-05).
--
-- BACKFILL: an already approved expense whose year, category and term (or whole year) match exactly one APPROVED budget line gets
-- an allocation for its full amount. Expenses that matched none or several are not guessed at; the integrity check lists them.
-- budgets.spent is never changed.
--
-- EXPAND ONLY: one enum, new columns with defaults, one table, indexes, functions and triggers. Nothing is dropped. The previous
-- version of the application ignores the new columns and the new table. Safe to run twice. One transaction.

BEGIN;

-- ── 1. Enum ────────────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type
     WHERE typname = 'BudgetApprovalStatus' AND typnamespace = to_regnamespace(current_schema())
  ) THEN
    CREATE TYPE "BudgetApprovalStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED');
  END IF;
END $$;

-- ── 2. Budget approval fields ─────────────────────────────────────────────────────────────────────

ALTER TABLE "budgets"
  ADD COLUMN IF NOT EXISTS "approvalStatus"  "BudgetApprovalStatus" NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN IF NOT EXISTS "submittedByUid"  TEXT,
  ADD COLUMN IF NOT EXISTS "submittedAt"     TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "approvedByUid"   TEXT,
  ADD COLUMN IF NOT EXISTS "approvedAt"      TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "decisionReason"  TEXT,
  ADD COLUMN IF NOT EXISTS "version"         INTEGER NOT NULL DEFAULT 0;

-- SoD-01: whoever raised a budget cannot be the one who approved it. (Budgets approved before this migration carry no approver.)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'budgets_approver_not_creator' AND conrelid = to_regclass('"budgets"')
  ) THEN
    ALTER TABLE "budgets" ADD CONSTRAINT "budgets_approver_not_creator"
      CHECK ("approvedByUid" IS NULL OR "approvedByUid" <> "createdByUid");
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'budgets_amounts_non_negative' AND conrelid = to_regclass('"budgets"')
  ) THEN
    ALTER TABLE "budgets" ADD CONSTRAINT "budgets_amounts_non_negative"
      CHECK ("allocated" >= 0 AND "spent" >= 0) NOT VALID;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "budgets_approvalStatus_idx" ON "budgets" ("approvalStatus");

-- ── 3. UQ-14: one live budget line per year, term, department and category ─────────────────────────

DO $$
DECLARE
  dup_groups integer;
BEGIN
  SELECT count(*) INTO dup_groups FROM (
    SELECT 1 FROM "budgets"
     WHERE "approvalStatus" <> 'REJECTED'
     GROUP BY "academicYear", COALESCE("term", 0), lower(btrim("department")), "category"
    HAVING count(*) > 1
  ) d;

  IF dup_groups > 0 THEN
    RAISE NOTICE 'budgets: % group(s) of duplicate budget lines already exist; the unique index "budgets_line_key" was NOT created. '
                 'The trigger "budgets_no_duplicate_line_trg" refuses new duplicates. List the old ones with: '
                 'SELECT "academicYear", "term", lower(btrim("department")), "category", count(*) FROM "budgets" '
                 'WHERE "approvalStatus" <> ''REJECTED'' GROUP BY 1,2,3,4 HAVING count(*) > 1;', dup_groups;
  ELSIF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'budgets_line_key'
  ) THEN
    CREATE UNIQUE INDEX "budgets_line_key" ON "budgets"
      ("academicYear", (COALESCE("term", 0)), (lower(btrim("department"))), "category")
      WHERE "approvalStatus" <> 'REJECTED';
  END IF;
END $$;

-- The trigger holds the rule for new and changed lines whether or not the index could be built, and gives a message
-- the application can show. The advisory lock makes two sessions adding the same line take turns.
CREATE OR REPLACE FUNCTION budgets_no_duplicate_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."approvalStatus" = 'REJECTED' THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'budgets:' || NEW."academicYear" || ':' || COALESCE(NEW."term"::text, '-') || ':'
      || lower(btrim(NEW."department")) || ':' || NEW."category"::text, 0));
  IF EXISTS (
    SELECT 1 FROM "budgets" b
     WHERE b."id" <> NEW."id"
       AND b."approvalStatus" <> 'REJECTED'
       AND b."academicYear" = NEW."academicYear"
       AND COALESCE(b."term", 0) = COALESCE(NEW."term", 0)
       AND lower(btrim(b."department")) = lower(btrim(NEW."department"))
       AND b."category" = NEW."category"
  ) THEN
    RAISE EXCEPTION 'budgets_line_key: a budget line for % / term % / % / % already exists',
      NEW."academicYear", COALESCE(NEW."term"::text, 'whole year'), NEW."department", NEW."category"
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "budgets_no_duplicate_line_trg" ON "budgets";
CREATE TRIGGER "budgets_no_duplicate_line_trg"
  BEFORE INSERT OR UPDATE OF "academicYear", "term", "department", "category", "approvalStatus" ON "budgets"
  FOR EACH ROW EXECUTE FUNCTION budgets_no_duplicate_line();

-- ── 4. The budget line an expense is meant for ──────────────────────────────────────────────────────

ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "budgetId" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'expenses_budgetId_fkey' AND conrelid = to_regclass('"expenses"')
  ) THEN
    ALTER TABLE "expenses" ADD CONSTRAINT "expenses_budgetId_fkey"
      FOREIGN KEY ("budgetId") REFERENCES "budgets" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "expenses_budgetId_idx" ON "expenses" ("budgetId");

-- ── 5. Allocations (UQ-31) ──────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "expense_budget_allocations" (
  "id"           TEXT          NOT NULL,
  "expenseId"    TEXT          NOT NULL,
  "budgetId"     TEXT          NOT NULL,
  "amount"       DECIMAL(12,2) NOT NULL,
  "createdByUid" TEXT          NOT NULL,
  "createdAt"    TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "expense_budget_allocations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "expense_budget_allocations_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "expense_budget_allocations_expenseId_fkey"
    FOREIGN KEY ("expenseId") REFERENCES "expenses" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "expense_budget_allocations_budgetId_fkey"
    FOREIGN KEY ("budgetId") REFERENCES "budgets" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "expense_budget_allocations_expenseId_budgetId_key"
  ON "expense_budget_allocations" ("expenseId", "budgetId");
CREATE INDEX IF NOT EXISTS "expense_budget_allocations_budgetId_idx" ON "expense_budget_allocations" ("budgetId");

-- An allocation belongs to an APPROVED expense and an APPROVED budget line, and the lines of one expense never add up to more
-- than the expense (a service check makes them add up to exactly the expense). Written once; never changed or deleted (TRG-08).
CREATE OR REPLACE FUNCTION expense_budget_allocations_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  exp_status  "ExpenseStatus";
  exp_amount  numeric;
  bud_status  "BudgetApprovalStatus";
  already     numeric;
BEGIN
  SELECT e."status", e."amount" INTO exp_status, exp_amount FROM "expenses" e WHERE e."id" = NEW."expenseId";
  IF exp_status IS DISTINCT FROM 'APPROVED' THEN
    RAISE EXCEPTION 'expense_budget_allocations: expense % is not approved', NEW."expenseId" USING ERRCODE = '23514';
  END IF;
  SELECT b."approvalStatus" INTO bud_status FROM "budgets" b WHERE b."id" = NEW."budgetId";
  IF bud_status IS DISTINCT FROM 'APPROVED' THEN
    RAISE EXCEPTION 'expense_budget_allocations: budget % is not approved', NEW."budgetId" USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(sum(a."amount"), 0) INTO already FROM "expense_budget_allocations" a WHERE a."expenseId" = NEW."expenseId";
  IF already + NEW."amount" > exp_amount THEN
    RAISE EXCEPTION 'expense_budget_allocations: allocations (% + %) would exceed the expense amount %',
      already, NEW."amount", exp_amount USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION expense_budget_allocations_no_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'expense_budget_allocations rows are never changed or deleted' USING ERRCODE = '55000';
END $$;

DROP TRIGGER IF EXISTS "expense_budget_allocations_insert_guard_trg" ON "expense_budget_allocations";
CREATE TRIGGER "expense_budget_allocations_insert_guard_trg"
  BEFORE INSERT ON "expense_budget_allocations"
  FOR EACH ROW EXECUTE FUNCTION expense_budget_allocations_insert_guard();

DROP TRIGGER IF EXISTS "expense_budget_allocations_no_change_trg" ON "expense_budget_allocations";
CREATE TRIGGER "expense_budget_allocations_no_change_trg"
  BEFORE UPDATE OR DELETE ON "expense_budget_allocations"
  FOR EACH ROW EXECUTE FUNCTION expense_budget_allocations_no_change();

-- ── 6. Backfill: only what is unambiguous ───────────────────────────────────────────────────────────
-- Runs after the guards exist. Skips an expense that already has any allocation, so a second run adds nothing.

INSERT INTO "expense_budget_allocations" ("id", "expenseId", "budgetId", "amount", "createdByUid")
SELECT 'ebabf_' || e."id", e."id", m."budgetId", e."amount", COALESCE(e."approvedByUid", 'system:p4-01-backfill')
  FROM "expenses" e
  JOIN LATERAL (
    SELECT min(b."id") AS "budgetId", count(*) AS n
      FROM "budgets" b
     WHERE b."approvalStatus" = 'APPROVED'
       AND b."academicYear" = e."academicYear"
       AND b."category" = e."category"
       AND (b."term" = e."term" OR b."term" IS NULL)
  ) m ON m.n = 1
 WHERE e."status" = 'APPROVED'
   AND e."amount" > 0
   AND NOT EXISTS (SELECT 1 FROM "expense_budget_allocations" a WHERE a."expenseId" = e."id")
ON CONFLICT DO NOTHING;

COMMIT;
