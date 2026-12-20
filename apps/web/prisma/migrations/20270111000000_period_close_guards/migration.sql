-- Finance Hardening Plan P8-03 (A2-MC-09; T-13; SM-19): what the database holds once a period is closed.
--
--   1. A CLOSED period cannot go back to OPEN or SOFT_CLOSED by a plain update: the update must also say who reopened
--      it, when and why (reopenedAt, reopenedByUid, reopenReason all newly set). The application does this in the
--      same statement; a direct SQL change without a reason is refused.
--   2. A period cannot be marked CLOSED while the reopen columns are half filled, and a reopen record always says who
--      and why (CHECK).
--   3. account_period_balances (the snapshot written at close) cannot be inserted, changed or deleted while its
--      period is CLOSED. The close writes the snapshot while the period is still being closed, then marks it CLOSED;
--      a reopen marks it OPEN first, then removes the snapshot.
--
-- Posting into a CLOSED period is already refused by TRG-04 (migration 20261204000000) and changes to posted records
-- by the immutability triggers (P1-05). Together these make T-13: after a close, direct SQL cannot alter history either.
--
-- EXPAND ONLY: one CHECK (NOT VALID, so existing rows are not scanned against it; none can break it, nothing has been
-- reopened yet), two functions replaced or created, two triggers. Safe to run twice. One transaction.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_periods_reopen_says_why') THEN
    ALTER TABLE "financial_periods" ADD CONSTRAINT "financial_periods_reopen_says_why" CHECK (
      "reopenedAt" IS NULL OR ("reopenedByUid" IS NOT NULL AND "reopenReason" IS NOT NULL AND length(btrim("reopenReason")) > 0)
    ) NOT VALID;
  END IF;
END $$;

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
  -- P8-03: a closed period is reopened with a reason, by a named person, at a time: all three newly recorded.
  IF OLD."status" = 'CLOSED' AND NEW."status" <> 'CLOSED' THEN
    IF NEW."reopenedAt" IS NOT DISTINCT FROM OLD."reopenedAt"
       OR NEW."reopenedByUid" IS NULL
       OR NEW."reopenReason" IS NULL OR length(btrim(NEW."reopenReason")) = 0 THEN
      RAISE EXCEPTION 'PERIOD_CLOSED: period % is closed; reopening it needs who, when and why', OLD."startDate";
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- The trigger already exists (migration 20261204000000) and calls the function above; nothing to recreate.

CREATE OR REPLACE FUNCTION finance_period_balance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_period text := CASE WHEN TG_OP = 'INSERT' THEN NEW."periodId" ELSE OLD."periodId" END;
  period_status "FinancialPeriodStatus";
BEGIN
  SELECT "status" INTO period_status FROM "financial_periods" WHERE "id" = target_period;
  IF period_status = 'CLOSED' THEN
    RAISE EXCEPTION 'PERIOD_CLOSED: the balances of closed period % cannot be changed', target_period;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "account_period_balances_guard_trg" ON "account_period_balances";
CREATE TRIGGER "account_period_balances_guard_trg" BEFORE INSERT OR UPDATE OR DELETE ON "account_period_balances"
  FOR EACH ROW EXECUTE FUNCTION finance_period_balance_guard();

COMMIT;
