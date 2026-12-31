-- [P9-07] Correction tools (DECISIONS-FINAL.md §5): expense reversal (PR-13), payment voucher reversal and manual
-- journals with approval and reversal. Each is a request by one person, decided by another.
--
--  1. ExpenseStatus gains REVERSED, so every query that asks for APPROVED expenses leaves a reversed one out.
--  2. FinancialSourceType gains MANUAL_JOURNAL.
--  3. New table finance_corrections: never deleted; a decided row is never edited.
--
-- PREVIOUS APP VERSION against this schema: keeps working until a correction is approved; after one, the old version
-- cannot read a row that carries a new enum value. Do not roll the app back once a correction has been approved.
-- Additive, safe to run twice. The new enum values are not used inside this transaction.

BEGIN;

ALTER TYPE "ExpenseStatus" ADD VALUE IF NOT EXISTS 'REVERSED';
ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'MANUAL_JOURNAL';

CREATE TABLE IF NOT EXISTS "finance_corrections" (
  "id"             TEXT          NOT NULL,
  "kind"           TEXT          NOT NULL,
  "status"         TEXT          NOT NULL DEFAULT 'REQUESTED',
  -- expense, voucher, or (for a journal reversal) the approved manual journal being reversed
  "targetId"       TEXT,
  "title"          TEXT          NOT NULL,
  "amount"         DECIMAL(14,2) NOT NULL,
  "payload"        JSONB,
  "reason"         TEXT          NOT NULL,
  "requestedByUid" TEXT          NOT NULL,
  "requestedAt"    TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedByUid"   TEXT,
  "decidedAt"      TIMESTAMP(3),
  "decisionNotes"  TEXT,
  "transactionId"  TEXT,
  CONSTRAINT "finance_corrections_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "finance_corrections_kind_chk"
    CHECK ("kind" IN ('EXPENSE_REVERSAL', 'VOUCHER_REVERSAL', 'MANUAL_JOURNAL', 'JOURNAL_REVERSAL')),
  CONSTRAINT "finance_corrections_status_chk" CHECK ("status" IN ('REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED')),
  CONSTRAINT "finance_corrections_reason_chk" CHECK (length(btrim("reason")) >= 5),
  CONSTRAINT "finance_corrections_target_chk" CHECK (("kind" = 'MANUAL_JOURNAL') = ("targetId" IS NULL)),
  CONSTRAINT "finance_corrections_payload_chk" CHECK (("kind" = 'MANUAL_JOURNAL') = ("payload" IS NOT NULL)),
  CONSTRAINT "finance_corrections_decided_chk" CHECK (
    "status" = 'REQUESTED' OR ("decidedByUid" IS NOT NULL AND "decidedAt" IS NOT NULL)),
  CONSTRAINT "finance_corrections_not_self_chk" CHECK ("status" <> 'APPROVED' OR "decidedByUid" <> "requestedByUid")
);

CREATE INDEX IF NOT EXISTS "finance_corrections_status_idx" ON "finance_corrections" ("status", "requestedAt");
-- One open request per thing being corrected, and it is corrected at most once.
CREATE UNIQUE INDEX IF NOT EXISTS "finance_corrections_live_target_key"
  ON "finance_corrections" ("kind", "targetId") WHERE "targetId" IS NOT NULL AND "status" IN ('REQUESTED', 'APPROVED');

CREATE OR REPLACE FUNCTION "finance_corrections_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_corrections rows are never deleted' USING ERRCODE = '55000';
  END IF;
  IF OLD."status" <> 'REQUESTED' THEN
    RAISE EXCEPTION 'finance_corrections: a decided request is never edited' USING ERRCODE = '55000';
  END IF;
  IF NEW."kind" <> OLD."kind" OR NEW."targetId" IS DISTINCT FROM OLD."targetId" OR NEW."amount" <> OLD."amount"
     OR NEW."payload" IS DISTINCT FROM OLD."payload" OR NEW."reason" <> OLD."reason"
     OR NEW."requestedByUid" <> OLD."requestedByUid" OR NEW."title" <> OLD."title" THEN
    RAISE EXCEPTION 'finance_corrections: what was asked for cannot be changed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "finance_corrections_guard_trg" ON "finance_corrections";
CREATE TRIGGER "finance_corrections_guard_trg" BEFORE UPDATE OR DELETE ON "finance_corrections"
  FOR EACH ROW EXECUTE FUNCTION "finance_corrections_guard"();

COMMIT;
