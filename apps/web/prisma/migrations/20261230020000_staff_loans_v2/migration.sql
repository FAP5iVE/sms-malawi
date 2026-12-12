-- Finance Hardening Plan P5-06 and P5-07 (A1-F12, OP-18, EV-C; X-35 to X-38; UQ-17; INV-11): staff loans with their
-- own disbursement and repayment records.
--
--   staff_loans                   + interestAmount (backfilled), settledAt, version.
--   staff_loan_disbursements      one row per loan: how, from which payment account, with what reference.
--   staff_loan_repayments         one row per repayment, from payroll (at lock), by hand, as a settlement carried over
--                                 from before this migration, or as a write-off: the split into principal and
--                                 interest, the balance after, and (if reversed) when and why.
--   payslips                      + loanRepaymentId, the repayment a payslip made.
--
-- Rules the database holds, whatever the application does:
--   - UQ-17: a payslip makes at most one live repayment on a loan (reversed ones do not count).
--   - A repayment is never larger than the loan's balance when it is inserted (payroll, manual and write-off rows),
--     and principal + interest = amount.
--   - A repayment never changes after it is written, except that it can be reversed once. None is deleted (TRG-08).
--   - A manual repayment names its payment account, a reference and its register row.
--
-- BACKFILL: "interestAmount" of each existing loan = totalRepaid + balance - amount (never below zero), the interest
-- that was added when the loan was requested. A loan that has money repaid but no repayment rows gets ONE row,
-- source SETTLEMENT, for the whole repaid amount, so that INV-11 holds from the start. Run twice, it changes nothing.
--
-- EXPAND ONLY. The previous version of the application keeps working: it still repays by changing "balance" and
-- "totalRepaid" on the loan, without writing repayment rows; INV-11 will then list those loans until the new version
-- is in use. Safe to run twice. One transaction. Needs migrations 20261230000000 and 20261230010000.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'StaffLoanRepaymentSource') THEN
    CREATE TYPE "StaffLoanRepaymentSource" AS ENUM ('PAYROLL', 'MANUAL', 'SETTLEMENT', 'WRITE_OFF');
  END IF;
END $$;

-- ── staff_loans ────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "staff_loans"
  ADD COLUMN IF NOT EXISTS "interestAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "settledAt"      TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "version"        INTEGER       NOT NULL DEFAULT 0;

UPDATE "staff_loans"
SET "interestAmount" = GREATEST("totalRepaid" + "balance" - "amount", 0)
WHERE "interestAmount" = 0 AND "status" NOT IN ('PENDING', 'REJECTED');

UPDATE "staff_loans" SET "settledAt" = "updatedAt" WHERE "status" = 'SETTLED' AND "settledAt" IS NULL;

-- ── staff_loan_disbursements ───────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "staff_loan_disbursements" (
  "id"                     TEXT            NOT NULL,
  "loanId"                 TEXT            NOT NULL,
  "amount"                 DECIMAL(12,2)   NOT NULL,
  "method"                 "PaymentMethod" NOT NULL,
  "financialAccountId"     TEXT            NOT NULL,
  "reference"              TEXT            NOT NULL,
  "paidAt"                 TIMESTAMP(3)    NOT NULL,
  "paidByUid"              TEXT            NOT NULL,
  "financialTransactionId" TEXT            NOT NULL,
  "createdAt"              TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "staff_loan_disbursements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "staff_loan_disbursements_loan_fkey" FOREIGN KEY ("loanId")
    REFERENCES "staff_loans"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "staff_loan_disbursements_account_fkey" FOREIGN KEY ("financialAccountId")
    REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "staff_loan_disbursements_transaction_fkey" FOREIGN KEY ("financialTransactionId")
    REFERENCES "financial_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "staff_loan_disbursements_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "staff_loan_disbursements_reference_not_blank" CHECK (length(btrim("reference")) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "staff_loan_disbursements_loanId_key" ON "staff_loan_disbursements" ("loanId");
CREATE UNIQUE INDEX IF NOT EXISTS "staff_loan_disbursements_financialTransactionId_key" ON "staff_loan_disbursements" ("financialTransactionId");
CREATE INDEX IF NOT EXISTS "staff_loan_disbursements_financialAccountId_idx" ON "staff_loan_disbursements" ("financialAccountId");

-- ── staff_loan_repayments ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "staff_loan_repayments" (
  "id"                     TEXT                       NOT NULL,
  "loanId"                 TEXT                       NOT NULL,
  "amount"                 DECIMAL(12,2)              NOT NULL,
  "principalPortion"       DECIMAL(12,2)              NOT NULL,
  "interestPortion"        DECIMAL(12,2)              NOT NULL,
  "source"                 "StaffLoanRepaymentSource" NOT NULL,
  "payslipId"              TEXT,
  "payrollRunId"           TEXT,
  "financialAccountId"     TEXT,
  "method"                 "PaymentMethod",
  "reference"              TEXT,
  "recordedByUid"          TEXT                       NOT NULL,
  "repaidAt"               TIMESTAMP(3)               NOT NULL,
  "balanceAfter"           DECIMAL(12,2)              NOT NULL,
  "financialTransactionId" TEXT,
  "reversedAt"             TIMESTAMP(3),
  "reversedByUid"          TEXT,
  "reversalReason"         TEXT,
  "createdAt"              TIMESTAMP(3)               NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "staff_loan_repayments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "staff_loan_repayments_loan_fkey" FOREIGN KEY ("loanId")
    REFERENCES "staff_loans"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "staff_loan_repayments_payslip_fkey" FOREIGN KEY ("payslipId")
    REFERENCES "payslips"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "staff_loan_repayments_run_fkey" FOREIGN KEY ("payrollRunId")
    REFERENCES "payroll_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "staff_loan_repayments_account_fkey" FOREIGN KEY ("financialAccountId")
    REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "staff_loan_repayments_transaction_fkey" FOREIGN KEY ("financialTransactionId")
    REFERENCES "financial_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "staff_loan_repayments_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "staff_loan_repayments_portions" CHECK (
    "principalPortion" >= 0 AND "interestPortion" >= 0 AND "principalPortion" + "interestPortion" = "amount"),
  CONSTRAINT "staff_loan_repayments_balance_after" CHECK ("balanceAfter" >= 0),
  CONSTRAINT "staff_loan_repayments_payroll_has_payslip" CHECK (
    "source" <> 'PAYROLL' OR ("payslipId" IS NOT NULL AND "payrollRunId" IS NOT NULL)),
  CONSTRAINT "staff_loan_repayments_manual_has_money_trail" CHECK (
    "source" <> 'MANUAL' OR ("financialAccountId" IS NOT NULL AND "reference" IS NOT NULL
                             AND length(btrim("reference")) > 0 AND "financialTransactionId" IS NOT NULL)),
  CONSTRAINT "staff_loan_repayments_reversal_complete" CHECK (
    ("reversedAt" IS NULL) = ("reversedByUid" IS NULL) AND ("reversedAt" IS NULL) = ("reversalReason" IS NULL))
);
-- UQ-17.
CREATE UNIQUE INDEX IF NOT EXISTS "staff_loan_repayments_one_per_payslip_key"
  ON "staff_loan_repayments" ("loanId", "payslipId") WHERE "payslipId" IS NOT NULL AND "reversedAt" IS NULL;
CREATE INDEX IF NOT EXISTS "staff_loan_repayments_loanId_idx" ON "staff_loan_repayments" ("loanId");
CREATE INDEX IF NOT EXISTS "staff_loan_repayments_payslipId_idx" ON "staff_loan_repayments" ("payslipId");
CREATE INDEX IF NOT EXISTS "staff_loan_repayments_payrollRunId_idx" ON "staff_loan_repayments" ("payrollRunId");

-- The money repaid before this migration, as one row per loan (see BACKFILL above).
INSERT INTO "staff_loan_repayments"
  ("id", "loanId", "amount", "principalPortion", "interestPortion", "source", "recordedByUid", "repaidAt", "balanceAfter")
SELECT
  'slr_mig_' || l."id", l."id", l."totalRepaid",
  l."totalRepaid" - ROUND(l."totalRepaid" * l."interestAmount" / NULLIF(l."amount" + l."interestAmount", 0), 2),
  ROUND(l."totalRepaid" * l."interestAmount" / NULLIF(l."amount" + l."interestAmount", 0), 2),
  'SETTLEMENT', 'system:migration', l."updatedAt", l."balance"
FROM "staff_loans" l
WHERE l."totalRepaid" > 0
  AND l."amount" + l."interestAmount" > 0
  AND NOT EXISTS (SELECT 1 FROM "staff_loan_repayments" r WHERE r."loanId" = l."id");

-- The guard comes after the backfill: the carried-over rows hold a loan's balance as it already is.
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

DROP TRIGGER IF EXISTS "staff_loan_repayments_guard_trg" ON "staff_loan_repayments";
CREATE TRIGGER "staff_loan_repayments_guard_trg" BEFORE INSERT OR UPDATE OR DELETE ON "staff_loan_repayments"
  FOR EACH ROW EXECUTE FUNCTION finance_staff_loan_repayment_guard();

-- ── payslips.loanRepaymentId ───────────────────────────────────────────────────────────────────────
ALTER TABLE "payslips" ADD COLUMN IF NOT EXISTS "loanRepaymentId" TEXT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payslips_loanRepaymentId_fkey') THEN
    ALTER TABLE "payslips" ADD CONSTRAINT "payslips_loanRepaymentId_fkey"
      FOREIGN KEY ("loanRepaymentId") REFERENCES "staff_loan_repayments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "payslips_loanRepaymentId_idx" ON "payslips" ("loanRepaymentId");

-- ── TRG-08 for loans ───────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION finance_p5_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FINANCIAL_ROW_KEPT: rows of % are kept for the record and cannot be deleted. Void or cancel instead.', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['staff_loans', 'staff_loan_disbursements'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = t || '_no_delete_trg') THEN
      EXECUTE format(
        'CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION finance_p5_no_delete()',
        t || '_no_delete_trg', t);
    END IF;
  END LOOP;
END $$;

COMMIT;
