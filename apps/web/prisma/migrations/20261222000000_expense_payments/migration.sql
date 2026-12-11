-- Finance Hardening Plan P4-03 (A1-F9, CT-04/05; PR-12; UQ-24; INV-21; plan migration M08, third part): expense payment vouchers.
--
--   expenses.paymentStatus ... UNPAID, PARTIALLY_PAID or PAID (SM-05). expenses.paidTotal is the sum of the allocations of RECORDED
--                              vouchers; expenses.heldTotal is the sum held by vouchers that are waiting for approval. A new voucher
--                              can take only what is left (amount - paidTotal - heldTotal): this is the claim two simultaneous payments
--                              race for, and the check constraint makes the database refuse an overpayment whatever the code does.
--   expense_payments .......... one voucher: who is paid, how much, by which payment account (financial_accounts), how, with what
--                              reference, when, by whom prepared and by whom approved (never the same person, SoD-04), its evidence,
--                              and the register transaction that booked it (PR-12: Dr Accounts Payable / Cr the payment account).
--   expense_payment_allocations which expense a voucher pays, and how much. Written once; never changed or deleted.
--   UQ-24 ..................... one reference per payment account among live vouchers (a transfer slip is not paid twice).
--
-- BACKFILL: an approved expense that version 1 already marked paid (paidAt is set) becomes PAID with paidTotal = amount. No voucher
-- rows are invented for it; INV-21 skips an expense that has no allocations.
--
-- EXPAND ONLY. Nothing is dropped. The previous application version ignores the new columns and tables. Safe to run twice. One transaction.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ExpensePaidStatus' AND typnamespace = to_regnamespace(current_schema())) THEN
    CREATE TYPE "ExpensePaidStatus" AS ENUM ('UNPAID', 'PARTIALLY_PAID', 'PAID');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ExpensePaymentStatus' AND typnamespace = to_regnamespace(current_schema())) THEN
    CREATE TYPE "ExpensePaymentStatus" AS ENUM ('PENDING_APPROVAL', 'RECORDED', 'REJECTED', 'REVERSED');
  END IF;
END $$;

ALTER TABLE "expenses"
  ADD COLUMN IF NOT EXISTS "paymentStatus" "ExpensePaidStatus" NOT NULL DEFAULT 'UNPAID',
  ADD COLUMN IF NOT EXISTS "paidTotal"     DECIMAL(12,2)        NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "heldTotal"     DECIMAL(12,2)        NOT NULL DEFAULT 0;

-- Backfill what version 1 already paid. Only rows still at the defaults, so a second run changes nothing.
UPDATE "expenses"
   SET "paymentStatus" = 'PAID', "paidTotal" = "amount"
 WHERE "status" = 'APPROVED' AND "paidAt" IS NOT NULL
   AND "paymentStatus" = 'UNPAID' AND "paidTotal" = 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'expenses_payment_totals' AND conrelid = to_regclass('"expenses"')) THEN
    ALTER TABLE "expenses" ADD CONSTRAINT "expenses_payment_totals"
      CHECK ("paidTotal" >= 0 AND "heldTotal" >= 0 AND "paidTotal" + "heldTotal" <= "amount");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'expenses_payment_status_matches' AND conrelid = to_regclass('"expenses"')) THEN
    ALTER TABLE "expenses" ADD CONSTRAINT "expenses_payment_status_matches"
      CHECK (
        ("paymentStatus" = 'UNPAID'         AND "paidTotal" = 0)
     OR ("paymentStatus" = 'PARTIALLY_PAID' AND "paidTotal" > 0 AND "paidTotal" < "amount")
     OR ("paymentStatus" = 'PAID'           AND "paidTotal" = "amount")
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "expenses_paymentStatus_idx" ON "expenses" ("paymentStatus");

CREATE TABLE IF NOT EXISTS "expense_payments" (
  "id"                     TEXT                   NOT NULL,
  "voucherNumber"          TEXT                   NOT NULL,
  "supplierId"             TEXT,
  "payeeName"              TEXT                   NOT NULL,
  "amount"                 DECIMAL(12,2)          NOT NULL,
  "method"                 "PaymentMethod"        NOT NULL,
  "financialAccountId"     TEXT                   NOT NULL,
  "reference"              TEXT,
  "referenceNormalized"    TEXT,
  "paidAt"                 TIMESTAMP(3)           NOT NULL,
  "status"                 "ExpensePaymentStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
  "preparedByUid"          TEXT                   NOT NULL,
  "approvedByUid"          TEXT,
  "approvedAt"             TIMESTAMP(3),
  "decisionReason"         TEXT,
  "evidenceId"             TEXT                   NOT NULL,
  "financialTransactionId" TEXT,
  "reversedAt"             TIMESTAMP(3),
  "reversedByUid"          TEXT,
  "reversalReason"         TEXT,
  "createdAt"              TIMESTAMP(3)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"              TIMESTAMP(3)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "expense_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "expense_payments_amount_positive" CHECK ("amount" > 0),
  -- SoD-04: whoever prepared the voucher is not the person who approved it.
  CONSTRAINT "expense_payments_approver_not_preparer" CHECK ("approvedByUid" IS NULL OR "approvedByUid" <> "preparedByUid"),
  -- A voucher that moved money names the register transaction that booked it.
  CONSTRAINT "expense_payments_recorded_has_register"
    CHECK ("status" NOT IN ('RECORDED', 'REVERSED') OR "financialTransactionId" IS NOT NULL),
  CONSTRAINT "expense_payments_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "expense_payments_financialAccountId_fkey" FOREIGN KEY ("financialAccountId") REFERENCES "financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "expense_payments_evidenceId_fkey" FOREIGN KEY ("evidenceId") REFERENCES "financial_evidence" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "expense_payments_financialTransactionId_fkey" FOREIGN KEY ("financialTransactionId") REFERENCES "financial_transactions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "expense_payments_voucherNumber_key" ON "expense_payments" ("voucherNumber");
CREATE INDEX IF NOT EXISTS "expense_payments_status_idx" ON "expense_payments" ("status");
CREATE INDEX IF NOT EXISTS "expense_payments_financialAccountId_idx" ON "expense_payments" ("financialAccountId");
CREATE INDEX IF NOT EXISTS "expense_payments_supplierId_idx" ON "expense_payments" ("supplierId");

-- UQ-24: one reference per payment account among live vouchers (a rejected or reversed voucher frees its reference).
CREATE UNIQUE INDEX IF NOT EXISTS "expense_payments_reference_key"
  ON "expense_payments" ("financialAccountId", "referenceNormalized")
  WHERE "referenceNormalized" IS NOT NULL AND "status" IN ('PENDING_APPROVAL', 'RECORDED');

CREATE TABLE IF NOT EXISTS "expense_payment_allocations" (
  "id"               TEXT          NOT NULL,
  "expensePaymentId" TEXT          NOT NULL,
  "expenseId"        TEXT          NOT NULL,
  "amount"           DECIMAL(12,2) NOT NULL,
  "createdAt"        TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "expense_payment_allocations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "expense_payment_allocations_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "expense_payment_allocations_expensePaymentId_fkey" FOREIGN KEY ("expensePaymentId") REFERENCES "expense_payments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "expense_payment_allocations_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "expenses" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "expense_payment_allocations_payment_expense_key"
  ON "expense_payment_allocations" ("expensePaymentId", "expenseId");
CREATE INDEX IF NOT EXISTS "expense_payment_allocations_expenseId_idx" ON "expense_payment_allocations" ("expenseId");

-- TRG-08: vouchers are never deleted. What a voucher is (amount, payee, method, account, date, preparer, number) is fixed once written;
-- only its decision (status, approver, reason, register link) and reversal fields move. Allocations are never changed or deleted.
CREATE OR REPLACE FUNCTION expense_payments_keep() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'expense_payments rows are never deleted' USING ERRCODE = '55000';
  END IF;
  IF NEW."amount" <> OLD."amount" OR NEW."method" <> OLD."method" OR NEW."financialAccountId" <> OLD."financialAccountId"
     OR NEW."voucherNumber" <> OLD."voucherNumber" OR NEW."payeeName" <> OLD."payeeName" OR NEW."paidAt" <> OLD."paidAt"
     OR NEW."preparedByUid" <> OLD."preparedByUid" OR NEW."evidenceId" <> OLD."evidenceId"
     OR NEW."supplierId" IS DISTINCT FROM OLD."supplierId" OR NEW."reference" IS DISTINCT FROM OLD."reference" THEN
    RAISE EXCEPTION 'expense_payments: what a voucher pays cannot be changed; reverse it and record a new one' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "expense_payments_keep_trg" ON "expense_payments";
CREATE TRIGGER "expense_payments_keep_trg"
  BEFORE UPDATE OR DELETE ON "expense_payments"
  FOR EACH ROW EXECUTE FUNCTION expense_payments_keep();

CREATE OR REPLACE FUNCTION expense_payment_allocations_no_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'expense_payment_allocations rows are never changed or deleted' USING ERRCODE = '55000';
END $$;

DROP TRIGGER IF EXISTS "expense_payment_allocations_no_change_trg" ON "expense_payment_allocations";
CREATE TRIGGER "expense_payment_allocations_no_change_trg"
  BEFORE UPDATE OR DELETE ON "expense_payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION expense_payment_allocations_no_change();

COMMIT;
