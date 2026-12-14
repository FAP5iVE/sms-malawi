-- Finance Hardening Plan P7-01 (M12, part 1; Part 3 §13, CHK-16, INV-19, TRG-08; Part 4 §11.1; A1-§10F, A2-F6).
--
-- One row per movement of money between two of the school's own payment accounts: a mobile-money settlement to the
-- bank, a cash deposit, a cash withdrawal, funding a wallet, a cheque clearing. Money is booked when it is sent (and,
-- for money that takes time to arrive, again when it is received). A wallet receipt is never treated as a bank
-- deposit: only a row here moves it.
--
--   table     account_transfers, numbered TRF-<year>-<n>
--   enums     AccountTransferKind, AccountTransferStatus
--   CHK-16    the two accounts differ
--   INV-19    once completed, amountSent = amountReceived + feeAmount, and both legs have their register row
--   SoD-10    the approver is not the person who started it (the application checks it too)
--   triggers  TRG-08 no delete; the route and the amount sent never change; a finished or closed transfer stays so
--
-- WHAT THE PREVIOUS VERSION OF THE APPLICATION DOES AGAINST THIS SCHEMA
--   Nothing changes for it. It never reads or writes this table.
--
-- EXPAND ONLY. Safe to run twice. One transaction. Needs "financial_accounts", "financial_transactions",
-- "sequence_counters" and the enum value added by 20270110000000.

BEGIN;

DO $$ BEGIN
  CREATE TYPE "AccountTransferKind" AS ENUM ('SETTLEMENT', 'CASH_DEPOSIT', 'CASH_WITHDRAWAL', 'FUNDING', 'CHEQUE_CLEARING');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "AccountTransferStatus" AS ENUM
    ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'IN_TRANSIT', 'COMPLETED', 'REJECTED', 'CANCELLED', 'REVERSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "account_transfers" (
  "id"                          text PRIMARY KEY,
  "transferNumber"              text NOT NULL,
  "kind"                        "AccountTransferKind" NOT NULL,
  "fromAccountId"               text NOT NULL,
  "toAccountId"                 text NOT NULL,
  "amountSent"                  decimal(12,2) NOT NULL,
  "expectedFeeAmount"           decimal(12,2) NOT NULL DEFAULT 0,
  "feeAmount"                   decimal(12,2),
  "amountReceived"              decimal(12,2),
  "inTransit"                   boolean NOT NULL DEFAULT false,
  "sentReference"               text,
  "sentReferenceNormalized"     text,
  "receivedReference"           text,
  "receivedReferenceNormalized" text,
  "valueDate"                   timestamp(3),
  "receivedDate"                timestamp(3),
  "status"                      "AccountTransferStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
  "note"                        text,
  "initiatedByUid"              text NOT NULL,
  "initiatedAt"                 timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedByUid"               text,
  "approvedAt"                  timestamp(3),
  "approvalNote"                text,
  "sentByUid"                   text,
  "sentAt"                      timestamp(3),
  "completedByUid"              text,
  "completedAt"                 timestamp(3),
  "closedByUid"                 text,
  "closedAt"                    timestamp(3),
  "closedReason"                text,
  "reversedByUid"               text,
  "reversedAt"                  timestamp(3),
  "reversalReason"              text,
  "sendTransactionId"           text,
  "receiveTransactionId"        text,
  "version"                     integer NOT NULL DEFAULT 0,
  "createdAt"                   timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"                   timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "account_transfers_transferNumber_key" ON "account_transfers" ("transferNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "account_transfers_sendTransactionId_key" ON "account_transfers" ("sendTransactionId");
CREATE UNIQUE INDEX IF NOT EXISTS "account_transfers_receiveTransactionId_key" ON "account_transfers" ("receiveTransactionId");
CREATE INDEX IF NOT EXISTS "account_transfers_fromAccountId_idx" ON "account_transfers" ("fromAccountId");
CREATE INDEX IF NOT EXISTS "account_transfers_toAccountId_idx" ON "account_transfers" ("toAccountId");
CREATE INDEX IF NOT EXISTS "account_transfers_status_idx" ON "account_transfers" ("status");

-- The same slip or provider reference is not used for two live transfers out of one account.
CREATE UNIQUE INDEX IF NOT EXISTS "account_transfers_sent_reference_key"
  ON "account_transfers" ("fromAccountId", "sentReferenceNormalized")
  WHERE "sentReferenceNormalized" IS NOT NULL AND "status" NOT IN ('REJECTED', 'CANCELLED', 'REVERSED');

DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_fromAccountId_fkey" FOREIGN KEY ("fromAccountId") REFERENCES "financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_toAccountId_fkey" FOREIGN KEY ("toAccountId") REFERENCES "financial_accounts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_sendTransactionId_fkey" FOREIGN KEY ("sendTransactionId") REFERENCES "financial_transactions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_receiveTransactionId_fkey" FOREIGN KEY ("receiveTransactionId") REFERENCES "financial_transactions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CHK-16
DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_accounts_differ_check" CHECK ("fromAccountId" <> "toAccountId");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_amounts_check"
    CHECK ("amountSent" > 0 AND "expectedFeeAmount" >= 0 AND "expectedFeeAmount" < "amountSent"
           AND ("feeAmount" IS NULL) = ("amountReceived" IS NULL)
           AND ("feeAmount" IS NULL OR ("feeAmount" >= 0 AND "amountReceived" > 0)));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- INV-19: what was sent is what arrived plus what the provider kept.
DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_completed_check"
    CHECK ("status" <> 'COMPLETED' OR (
      "amountReceived" IS NOT NULL AND "amountReceived" + "feeAmount" = "amountSent"
      AND "completedAt" IS NOT NULL AND "sendTransactionId" IS NOT NULL
      AND (NOT "inTransit" OR "receiveTransactionId" IS NOT NULL)));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_in_transit_check"
    CHECK ("status" <> 'IN_TRANSIT' OR ("inTransit" AND "sentAt" IS NOT NULL AND "sendTransactionId" IS NOT NULL AND "amountReceived" IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_closed_check"
    CHECK (("status" IN ('REJECTED', 'CANCELLED')) = ("closedAt" IS NOT NULL AND "closedByUid" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_reversed_check"
    CHECK (("status" = 'REVERSED') = ("reversedAt" IS NOT NULL AND "reversedByUid" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- SoD-10
DO $$ BEGIN
  ALTER TABLE "account_transfers"
    ADD CONSTRAINT "account_transfers_approver_check" CHECK ("approvedByUid" IS NULL OR "approvedByUid" <> "initiatedByUid");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- TRG-08 and the status machine (SM-16): nothing is deleted, the route and the amount sent never change, what was
-- received is written once, and a closed or reversed transfer never comes back.
CREATE OR REPLACE FUNCTION account_transfers_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'account_transfers rows are never deleted (TRG-08)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."transferNumber"   IS DISTINCT FROM OLD."transferNumber"
     OR NEW."kind"          IS DISTINCT FROM OLD."kind"
     OR NEW."fromAccountId" IS DISTINCT FROM OLD."fromAccountId"
     OR NEW."toAccountId"   IS DISTINCT FROM OLD."toAccountId"
     OR NEW."amountSent"    IS DISTINCT FROM OLD."amountSent"
     OR NEW."inTransit"     IS DISTINCT FROM OLD."inTransit"
     OR NEW."initiatedByUid" IS DISTINCT FROM OLD."initiatedByUid" THEN
    RAISE EXCEPTION 'The accounts and the amount sent of a transfer cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."amountReceived" IS NOT NULL
     AND (NEW."amountReceived" IS DISTINCT FROM OLD."amountReceived" OR NEW."feeAmount" IS DISTINCT FROM OLD."feeAmount") THEN
    RAISE EXCEPTION 'What a transfer delivered cannot be changed once written' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (OLD."sendTransactionId" IS NOT NULL AND NEW."sendTransactionId" IS DISTINCT FROM OLD."sendTransactionId")
     OR (OLD."receiveTransactionId" IS NOT NULL AND NEW."receiveTransactionId" IS DISTINCT FROM OLD."receiveTransactionId") THEN
    RAISE EXCEPTION 'The register links of a transfer cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
       (OLD."status" = 'DRAFT'            AND NEW."status" IN ('PENDING_APPROVAL', 'CANCELLED'))
    OR (OLD."status" = 'PENDING_APPROVAL' AND NEW."status" IN ('APPROVED', 'REJECTED', 'CANCELLED'))
    OR (OLD."status" = 'APPROVED'         AND NEW."status" IN ('IN_TRANSIT', 'COMPLETED', 'CANCELLED'))
    OR (OLD."status" = 'IN_TRANSIT'       AND NEW."status" IN ('COMPLETED', 'REVERSED'))
    OR (OLD."status" = 'COMPLETED'        AND NEW."status" = 'REVERSED')
  ) THEN
    RAISE EXCEPTION 'A transfer cannot move from % to %', OLD."status", NEW."status" USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "account_transfers_guard_trg" ON "account_transfers";
CREATE TRIGGER "account_transfers_guard_trg"
  BEFORE UPDATE OR DELETE ON "account_transfers"
  FOR EACH ROW EXECUTE FUNCTION account_transfers_guard();

COMMIT;
