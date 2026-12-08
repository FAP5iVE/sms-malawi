-- Finance Hardening Plan P5-01 to P5-05 (X-36, X-39, X-40, X-41; A1-F12/F13; A2-§5, MC-07; UQ-18, UQ-19, CHK-11, TRG-08):
-- payroll runs with versions, payslips with their components, salary disbursement and statutory remittances.
--
--   payroll_runs                 + version, lock and void details, rollback count, one total per component
--                                  (backfilled from the payslips). The unique (month, year) becomes unique
--                                  (month, year, version) plus a partial unique (month, year) for runs that are not
--                                  VOIDED or FAILED (UQ-18: a voided or failed run no longer blocks its month).
--   payslips                     + staffId (backfilled), employer pension, employer other, other deduction, fine
--                                  deduction, rounding adjustment, calcVersion. UQ-19 (one payslip per staff member
--                                  per run). CHK-11 (the net-pay equation, and net pay is never negative) applies to
--                                  payslips with calcVersion 2 only, so a payslip made by the old calculation can
--                                  still be updated (for example to store its PDF key).
--   payroll_disbursements        one payment batch for a locked run: the paying account, method, reference.
--   payslip_payments             the amount for each payslip in a batch, and whether it was PAID, FAILED or RETURNED.
--                                  A payslip has at most one live (PENDING or PAID) payment, and never more than its
--                                  net pay.
--   statutory_remittances        what is due to the tax and pension bodies, created when a run is locked.
--   statutory_remittance_payments  each payment against a due row.
--   TRG-08: none of these tables (nor payroll_runs or payslips) can have a row deleted.
--
-- EXPAND ONLY: nothing is dropped except one unique index that the new pair of indexes replaces. No row is deleted.
-- The previous version of the application keeps working against this schema: it never writes the new columns (they
-- have defaults), still finds a month's run, and is refused only if it tries to delete a payroll row. Safe to run
-- twice. One transaction: it applies completely or not at all. Needs migration 20261230000000 (the VOIDED value).

BEGIN;

-- ── Enums ──────────────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayrollDisbursementStatus') THEN
    CREATE TYPE "PayrollDisbursementStatus" AS ENUM ('PENDING', 'PARTIAL', 'DISBURSED', 'FAILED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayslipPaymentStatus') THEN
    CREATE TYPE "PayslipPaymentStatus" AS ENUM ('PENDING', 'PAID', 'FAILED', 'RETURNED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'StatutoryRemittanceKind') THEN
    CREATE TYPE "StatutoryRemittanceKind" AS ENUM ('PAYE', 'PENSION_EMPLOYEE', 'PENSION_EMPLOYER', 'OTHER');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'StatutoryRemittanceStatus') THEN
    CREATE TYPE "StatutoryRemittanceStatus" AS ENUM ('DUE', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED');
  END IF;
END $$;

-- ── payroll_runs ───────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "payroll_runs"
  ADD COLUMN IF NOT EXISTS "version"               INTEGER       NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "lockedAt"              TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lockedByUid"           TEXT,
  ADD COLUMN IF NOT EXISTS "rollbackCount"         INTEGER       NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "voidedAt"              TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "voidedByUid"           TEXT,
  ADD COLUMN IF NOT EXISTS "voidReason"            TEXT,
  ADD COLUMN IF NOT EXISTS "totalPaye"             DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "totalPensionEmployee"  DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "totalPensionEmployer"  DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "totalLoanDeduction"    DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "totalOtherDeductions"  DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "totalLeaveDeduction"   DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "totalEmployerOther"    DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "totalFineDeduction"    DECIMAL(12,2) NOT NULL DEFAULT 0;

-- The component totals of runs made before this migration: the sums of their own payslips. Only runs that still have
-- every total at zero are filled, so a second run of this migration changes nothing.
UPDATE "payroll_runs" r SET
  "totalPaye"            = s."paye",
  "totalPensionEmployee" = s."pension",
  "totalLoanDeduction"   = s."loan",
  "totalLeaveDeduction"  = s."leave"
FROM (
  SELECT "payrollRunId", sum("paye") AS "paye", sum("pension") AS "pension",
         sum("loanDeduction") AS "loan", sum("leaveDeduction") AS "leave"
  FROM "payslips" GROUP BY "payrollRunId"
) s
WHERE s."payrollRunId" = r."id"
  AND r."totalPaye" = 0 AND r."totalPensionEmployee" = 0 AND r."totalLoanDeduction" = 0 AND r."totalLeaveDeduction" = 0;

-- UQ-18 (a constraint change). The old unique index goes; the two below replace it.
DROP INDEX IF EXISTS "payroll_runs_month_year_key";
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_runs_month_year_version_key" ON "payroll_runs" ("month", "year", "version");
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_runs_one_live_per_month_key"
  ON "payroll_runs" ("month", "year") WHERE "status" NOT IN ('VOIDED', 'FAILED');

-- ── payslips ───────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "payslips"
  ADD COLUMN IF NOT EXISTS "staffId"            TEXT,
  ADD COLUMN IF NOT EXISTS "employerPension"    DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "employerOther"      DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "otherDeduction"     DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "fineDeduction"      DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "roundingAdjustment" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "calcVersion"        SMALLINT      NOT NULL DEFAULT 1;

UPDATE "payslips" p SET "staffId" = s."id"
FROM "staff_profiles" s WHERE s."uid" = p."staffUid" AND p."staffId" IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payslips_staffId_fkey') THEN
    ALTER TABLE "payslips" ADD CONSTRAINT "payslips_staffId_fkey"
      FOREIGN KEY ("staffId") REFERENCES "staff_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "payslips_staffId_idx" ON "payslips" ("staffId");

-- UQ-19. It stops, changing nothing, if a run already has two payslips for one person: a person must decide which is right.
DO $$
DECLARE
  offenders TEXT;
BEGIN
  SELECT string_agg(d."payrollRunId" || '/' || d."staffUid" || ' (' || d.n || ' payslips)', ', ' ORDER BY d."payrollRunId")
    INTO offenders
  FROM (SELECT "payrollRunId", "staffUid", count(*) AS n FROM "payslips" GROUP BY 1, 2 HAVING count(*) > 1) d;
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot add UQ-19: these runs have more than one payslip for the same staff member: %', offenders;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "payslips_payrollRunId_staffUid_key" ON "payslips" ("payrollRunId", "staffUid");

-- CHK-11, for payslips made by the new calculation (calcVersion 2).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payslips_net_equation_chk') THEN
    ALTER TABLE "payslips" ADD CONSTRAINT "payslips_net_equation_chk" CHECK (
      "calcVersion" < 2 OR (
        "netSalary" = "grossSalary" - "paye" - "pension" - "loanDeduction" - "otherDeduction" - "fineDeduction"
        AND "netSalary" >= 0
        AND "paye" >= 0 AND "pension" >= 0 AND "loanDeduction" >= 0 AND "otherDeduction" >= 0 AND "fineDeduction" >= 0
        AND "employerPension" >= 0 AND "employerOther" >= 0));
  END IF;
END $$;

-- ── payroll_disbursements ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "payroll_disbursements" (
  "id"                 TEXT                        NOT NULL,
  "disbursementNumber" TEXT                        NOT NULL,
  "payrollRunId"       TEXT                        NOT NULL,
  "financialAccountId" TEXT                        NOT NULL,
  "method"             "PaymentMethod"             NOT NULL,
  "reference"          TEXT                        NOT NULL,
  "totalAmount"        DECIMAL(14,2)               NOT NULL,
  "status"             "PayrollDisbursementStatus" NOT NULL DEFAULT 'PENDING',
  "note"               TEXT,
  "createdByUid"       TEXT                        NOT NULL,
  "createdAt"          TIMESTAMP(3)                NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "confirmedByUid"     TEXT,
  "disbursedAt"        TIMESTAMP(3),
  "version"            INTEGER                     NOT NULL DEFAULT 0,
  CONSTRAINT "payroll_disbursements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payroll_disbursements_run_fkey" FOREIGN KEY ("payrollRunId")
    REFERENCES "payroll_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payroll_disbursements_account_fkey" FOREIGN KEY ("financialAccountId")
    REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payroll_disbursements_total_positive" CHECK ("totalAmount" > 0),
  CONSTRAINT "payroll_disbursements_reference_not_blank" CHECK (length(btrim("reference")) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_disbursements_disbursementNumber_key" ON "payroll_disbursements" ("disbursementNumber");
CREATE INDEX IF NOT EXISTS "payroll_disbursements_payrollRunId_idx" ON "payroll_disbursements" ("payrollRunId");
CREATE INDEX IF NOT EXISTS "payroll_disbursements_financialAccountId_idx" ON "payroll_disbursements" ("financialAccountId");

-- ── payslip_payments ───────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "payslip_payments" (
  "id"                     TEXT                   NOT NULL,
  "disbursementId"         TEXT                   NOT NULL,
  "payslipId"              TEXT                   NOT NULL,
  "amount"                 DECIMAL(12,2)          NOT NULL,
  "status"                 "PayslipPaymentStatus" NOT NULL DEFAULT 'PENDING',
  "reference"              TEXT,
  "paidAt"                 TIMESTAMP(3),
  "confirmedByUid"         TEXT,
  "financialTransactionId" TEXT,
  "createdAt"              TIMESTAMP(3)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payslip_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payslip_payments_disbursement_fkey" FOREIGN KEY ("disbursementId")
    REFERENCES "payroll_disbursements"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payslip_payments_payslip_fkey" FOREIGN KEY ("payslipId")
    REFERENCES "payslips"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payslip_payments_transaction_fkey" FOREIGN KEY ("financialTransactionId")
    REFERENCES "financial_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payslip_payments_amount_positive" CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "payslip_payments_disbursementId_payslipId_key" ON "payslip_payments" ("disbursementId", "payslipId");
-- A payslip has at most one payment that is waiting or paid. A failed or returned one frees it for another batch.
CREATE UNIQUE INDEX IF NOT EXISTS "payslip_payments_one_live_per_payslip_key"
  ON "payslip_payments" ("payslipId") WHERE "status" IN ('PENDING', 'PAID');
CREATE INDEX IF NOT EXISTS "payslip_payments_payslipId_idx" ON "payslip_payments" ("payslipId");
CREATE INDEX IF NOT EXISTS "payslip_payments_disbursementId_idx" ON "payslip_payments" ("disbursementId");

CREATE OR REPLACE FUNCTION finance_payslip_payment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  net NUMERIC;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT "netSalary" INTO net FROM "payslips" WHERE "id" = NEW."payslipId";
    IF net IS NULL OR NEW."amount" > net THEN
      RAISE EXCEPTION 'PAYSLIP_PAYMENT_TOO_LARGE: a payment of % is more than the net pay of payslip %', NEW."amount", NEW."payslipId";
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."amount" <> OLD."amount" OR NEW."payslipId" <> OLD."payslipId" OR NEW."disbursementId" <> OLD."disbursementId" THEN
    RAISE EXCEPTION 'PAYSLIP_PAYMENT_FIXED: what payment % was for cannot be changed', OLD."id";
  END IF;
  IF NEW."status" <> OLD."status"
     AND NOT (OLD."status" = 'PENDING' AND NEW."status" IN ('PAID', 'FAILED'))
     AND NOT (OLD."status" = 'PAID' AND NEW."status" = 'RETURNED') THEN
    RAISE EXCEPTION 'PAYSLIP_PAYMENT_STATE: payment % cannot go from % to %', OLD."id", OLD."status", NEW."status";
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "payslip_payments_guard_trg" ON "payslip_payments";
CREATE TRIGGER "payslip_payments_guard_trg" BEFORE INSERT OR UPDATE ON "payslip_payments"
  FOR EACH ROW EXECUTE FUNCTION finance_payslip_payment_guard();

-- ── statutory_remittances ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "statutory_remittances" (
  "id"                 TEXT                        NOT NULL,
  "remittanceNumber"   TEXT                        NOT NULL,
  "payrollRunId"       TEXT                        NOT NULL,
  "kind"               "StatutoryRemittanceKind"   NOT NULL,
  "periodMonth"        INTEGER                     NOT NULL,
  "periodYear"         INTEGER                     NOT NULL,
  "payeeName"          TEXT                        NOT NULL,
  "amountDue"          DECIMAL(14,2)               NOT NULL,
  "amountPaid"         DECIMAL(14,2)               NOT NULL DEFAULT 0,
  "dueDate"            DATE                        NOT NULL,
  "status"             "StatutoryRemittanceStatus" NOT NULL DEFAULT 'DUE',
  "financialAccountId" TEXT,
  "reference"          TEXT,
  "paidAt"             TIMESTAMP(3),
  "cancelledAt"        TIMESTAMP(3),
  "cancelReason"       TEXT,
  "createdAt"          TIMESTAMP(3)                NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "version"            INTEGER                     NOT NULL DEFAULT 0,
  CONSTRAINT "statutory_remittances_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "statutory_remittances_run_fkey" FOREIGN KEY ("payrollRunId")
    REFERENCES "payroll_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "statutory_remittances_account_fkey" FOREIGN KEY ("financialAccountId")
    REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "statutory_remittances_month_range" CHECK ("periodMonth" BETWEEN 1 AND 12),
  CONSTRAINT "statutory_remittances_amounts" CHECK ("amountDue" > 0 AND "amountPaid" >= 0 AND "amountPaid" <= "amountDue")
);
CREATE UNIQUE INDEX IF NOT EXISTS "statutory_remittances_remittanceNumber_key" ON "statutory_remittances" ("remittanceNumber");
-- One live due row per run and kind. A rolled-back run cancels its rows, so locking it again can create new ones.
CREATE UNIQUE INDEX IF NOT EXISTS "statutory_remittances_one_live_per_run_kind_key"
  ON "statutory_remittances" ("payrollRunId", "kind") WHERE "status" <> 'CANCELLED';
CREATE INDEX IF NOT EXISTS "statutory_remittances_status_dueDate_idx" ON "statutory_remittances" ("status", "dueDate");
CREATE INDEX IF NOT EXISTS "statutory_remittances_payrollRunId_idx" ON "statutory_remittances" ("payrollRunId");

-- ── statutory_remittance_payments ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "statutory_remittance_payments" (
  "id"                     TEXT            NOT NULL,
  "remittanceId"           TEXT            NOT NULL,
  "amount"                 DECIMAL(14,2)   NOT NULL,
  "financialAccountId"     TEXT            NOT NULL,
  "method"                 "PaymentMethod" NOT NULL,
  "reference"              TEXT            NOT NULL,
  "paidAt"                 TIMESTAMP(3)    NOT NULL,
  "paidByUid"              TEXT            NOT NULL,
  "financialTransactionId" TEXT            NOT NULL,
  "createdAt"              TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "statutory_remittance_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "statutory_remittance_payments_remittance_fkey" FOREIGN KEY ("remittanceId")
    REFERENCES "statutory_remittances"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "statutory_remittance_payments_account_fkey" FOREIGN KEY ("financialAccountId")
    REFERENCES "financial_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "statutory_remittance_payments_transaction_fkey" FOREIGN KEY ("financialTransactionId")
    REFERENCES "financial_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "statutory_remittance_payments_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "statutory_remittance_payments_reference_not_blank" CHECK (length(btrim("reference")) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "statutory_remittance_payments_financialTransactionId_key"
  ON "statutory_remittance_payments" ("financialTransactionId");
CREATE INDEX IF NOT EXISTS "statutory_remittance_payments_remittanceId_idx" ON "statutory_remittance_payments" ("remittanceId");

-- A payment row is a record of money that moved: it is never changed.
CREATE OR REPLACE FUNCTION finance_p5_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY: rows of % are never changed or deleted', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

DROP TRIGGER IF EXISTS "statutory_remittance_payments_append_only_trg" ON "statutory_remittance_payments";
CREATE TRIGGER "statutory_remittance_payments_append_only_trg" BEFORE UPDATE OR DELETE ON "statutory_remittance_payments"
  FOR EACH ROW EXECUTE FUNCTION finance_p5_append_only();

-- ── TRG-08: payroll and statutory rows are never deleted ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION finance_p5_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FINANCIAL_ROW_KEPT: rows of % are kept for the record and cannot be deleted. Void or cancel instead.', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['payroll_runs', 'payslips', 'payroll_disbursements', 'payslip_payments', 'statutory_remittances'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = t || '_no_delete_trg') THEN
      EXECUTE format(
        'CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION finance_p5_no_delete()',
        t || '_no_delete_trg', t);
    END IF;
  END LOOP;
END $$;

COMMIT;
