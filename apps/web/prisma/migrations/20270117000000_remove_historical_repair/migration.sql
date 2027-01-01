-- Remove the historical repair and accrual cutover. Their app code is gone; they existed only to fix the demo data
-- that predated the finance rules.
--
-- THIS DELETES DATA: every stored repair scan, repair batch, repair item and review item is dropped. Journal entries
-- and money records a batch wrote are kept, as are the enum values HISTORICAL_REPAIR and ACCRUAL_CUTOVER.
--
-- The four guard functions go back to their definitions from before migration 20270114010000, which added a
-- repair-only exception to each.

BEGIN;

CREATE OR REPLACE FUNCTION expense_budget_allocations_no_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'expense_budget_allocations rows are never changed or deleted' USING ERRCODE = '55000';
END $$;

CREATE OR REPLACE FUNCTION finance_staff_loan_repayment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  outstanding NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'LOAN_REPAYMENT_KEPT: loan repayments are never deleted. Reverse the repayment instead.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."source" <> 'SETTLEMENT' THEN
      SELECT "balance" INTO outstanding FROM "staff_loans" WHERE "id" = NEW."loanId";
      IF outstanding IS NULL OR NEW."amount" > outstanding THEN
        RAISE EXCEPTION 'LOAN_REPAYMENT_TOO_LARGE: a repayment of % is more than the % still owed on loan %',
          NEW."amount", COALESCE(outstanding, 0), NEW."loanId";
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: only a first reversal may change a row.
  IF OLD."reversedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'LOAN_REPAYMENT_REVERSED: repayment % was already reversed', OLD."id";
  END IF;
  IF NEW."loanId" <> OLD."loanId" OR NEW."amount" <> OLD."amount" OR NEW."principalPortion" <> OLD."principalPortion"
     OR NEW."interestPortion" <> OLD."interestPortion" OR NEW."source" <> OLD."source"
     OR NEW."payslipId" IS DISTINCT FROM OLD."payslipId" OR NEW."balanceAfter" <> OLD."balanceAfter"
     OR NEW."financialTransactionId" IS DISTINCT FROM OLD."financialTransactionId" THEN
    RAISE EXCEPTION 'LOAN_REPAYMENT_FIXED: what repayment % recorded cannot be changed', OLD."id";
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION payments_freeze_money() RETURNS trigger AS $fn$
BEGIN
  IF OLD."paymentNumber" IS NOT NULL AND (
       NEW."amount"             IS DISTINCT FROM OLD."amount"
    OR NEW."invoiceId"          IS DISTINCT FROM OLD."invoiceId"
    OR NEW."method"             IS DISTINCT FROM OLD."method"
    OR NEW."financialAccountId" IS DISTINCT FROM OLD."financialAccountId"
    OR NEW."paidAt"             IS DISTINCT FROM OLD."paidAt"
    OR NEW."paymentNumber"      IS DISTINCT FROM OLD."paymentNumber"
    OR NEW."creditAmount"       IS DISTINCT FROM OLD."creditAmount"
  ) THEN
    RAISE EXCEPTION 'The money fields of payment % cannot be changed; reverse the payment instead.', OLD."paymentNumber"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "journal_entries_guard"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_scope  text;
  v_number integer;
  v_lines  bigint;
  v_debit  numeric;
  v_credit numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'LEDGER_IMMUTABLE: journal entry % is % and cannot be deleted; reverse it instead', OLD."id", OLD."status"
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' OR NEW."isPosted" OR NEW."reversedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'LEDGER_IMMUTABLE: journal entry % must be inserted as a draft and then posted', NEW."id"
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."reversalOfId" IS NOT NULL AND NEW."entryKind" = 'NORMAL' THEN
      NEW."entryKind" := 'REVERSAL';
    END IF;
    IF NEW."entryNumber" <> '' THEN
      RAISE EXCEPTION 'LEDGER_IMMUTABLE: journal entry numbers are assigned by the database; % was supplied', NEW."entryNumber"
        USING ERRCODE = 'restrict_violation';
    END IF;
    v_scope := to_char((NEW."entryDate" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Blantyre', 'YYYY');
    INSERT INTO "sequence_counters" AS c ("key", "scope", "nextValue") VALUES ('JE', v_scope, 2)
    ON CONFLICT ("key", "scope") DO UPDATE SET "nextValue" = c."nextValue" + 1
    RETURNING c."nextValue" - 1 INTO v_number;
    NEW."entryNumber" := 'JE-' || v_scope || '-' || lpad(v_number::text, GREATEST(6, length(v_number::text)), '0');
    RETURN NEW;
  END IF;

  -- UPDATE. First, writers that predate "status" (the previous application version) change only the old flags.
  IF NEW."status" = OLD."status" THEN
    IF OLD."status" = 'DRAFT' AND NEW."isPosted" AND NOT OLD."isPosted" THEN
      NEW."status" := 'POSTED';
    ELSIF OLD."status" = 'POSTED' AND OLD."reversedAt" IS NULL AND NEW."reversedAt" IS NOT NULL THEN
      NEW."status" := 'REVERSED';
    END IF;
  END IF;

  IF NEW."entryNumber" IS DISTINCT FROM OLD."entryNumber" THEN
    RAISE EXCEPTION 'LEDGER_IMMUTABLE: the number of journal entry % cannot be changed', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF OLD."status" = 'DRAFT' THEN
    IF NEW."status" = 'REVERSED' OR NEW."reversedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'LEDGER_IMMUTABLE: journal entry % is a draft and cannot be reversed', OLD."id"
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."status" = 'POSTED' THEN
      -- TRG-03. This row is locked here, and line writers update it (below), so the lines cannot change under us.
      SELECT count(*), COALESCE(sum("debit"), 0), COALESCE(sum("credit"), 0)
        INTO v_lines, v_debit, v_credit
        FROM "journal_lines" WHERE "journalEntryId" = OLD."id";
      IF v_lines < 2 THEN
        RAISE EXCEPTION 'LEDGER_TOO_FEW_LINES: journal entry % has % line(s); at least 2 are needed to post', OLD."id", v_lines
          USING ERRCODE = 'check_violation';
      END IF;
      IF v_debit <> v_credit THEN
        RAISE EXCEPTION 'LEDGER_UNBALANCED: journal entry % cannot be posted: debits % <> credits %', OLD."id", v_debit, v_credit
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- OLD is POSTED or REVERSED.
  IF to_jsonb(NEW) = to_jsonb(OLD) THEN
    RETURN NEW;
  END IF;
  IF OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED' AND NEW."reversedAt" IS NOT NULL
     AND (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUid', 'reversalReason'])
       = (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUid', 'reversalReason'])
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'LEDGER_IMMUTABLE: journal entry % is % and cannot be changed; only a one-time reversal is allowed', OLD."id", OLD."status"
    USING ERRCODE = 'restrict_violation';
END;
$fn$;

ALTER TABLE "expense_budget_allocations" DROP CONSTRAINT IF EXISTS "expense_budget_allocations_repairBatchId_fkey";
ALTER TABLE "expense_budget_allocations" DROP COLUMN IF EXISTS "repairBatchId";

DROP TABLE IF EXISTS "repair_items";
DROP TABLE IF EXISTS "repair_review_items";
DROP TABLE IF EXISTS "repair_batches";
DROP TABLE IF EXISTS "repair_scan_reports";

DROP FUNCTION IF EXISTS repair_items_guard();
DROP FUNCTION IF EXISTS repair_review_items_keep();
DROP FUNCTION IF EXISTS repair_batches_guard();
DROP FUNCTION IF EXISTS repair_scan_reports_guard();

COMMIT;
