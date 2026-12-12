-- Finance Hardening Plan P5-03 (A1-OP-15; SM-09; SoD-06): a payroll rollback is REQUESTED by Finance and APPROVED by
-- High Rank (not the person who asked). The request is kept on the run itself:
--
--   payroll_runs  + rollbackRequestedByUid / rollbackRequestedAt / rollbackRequestReason   the open request
--                 + rollbackDecidedByUid / rollbackDecidedAt / rollbackDecision            how it ended (APPROVED or REJECTED)
--
-- A request is open while rollbackRequestedAt is set and rollbackDecidedAt is empty. A new request clears the decision.
-- CHECK: the approver is never the requester; a decision is one of APPROVED or REJECTED and is complete.
--
-- EXPAND ONLY: six nullable columns and two checks. The previous version of the application never writes them.
-- Safe to run twice. One transaction.

BEGIN;

ALTER TABLE "payroll_runs"
  ADD COLUMN IF NOT EXISTS "rollbackRequestedByUid"  TEXT,
  ADD COLUMN IF NOT EXISTS "rollbackRequestedAt"     TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "rollbackRequestReason"   TEXT,
  ADD COLUMN IF NOT EXISTS "rollbackDecidedByUid"    TEXT,
  ADD COLUMN IF NOT EXISTS "rollbackDecidedAt"       TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "rollbackDecision"        TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payroll_runs_rollback_decision_chk') THEN
    ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_rollback_decision_chk" CHECK (
      ("rollbackDecision" IS NULL AND "rollbackDecidedAt" IS NULL AND "rollbackDecidedByUid" IS NULL)
      OR ("rollbackDecision" IN ('APPROVED', 'REJECTED') AND "rollbackDecidedAt" IS NOT NULL AND "rollbackDecidedByUid" IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payroll_runs_rollback_two_people_chk') THEN
    ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_rollback_two_people_chk" CHECK (
      "rollbackDecidedByUid" IS NULL OR "rollbackRequestedByUid" IS NULL OR "rollbackDecidedByUid" <> "rollbackRequestedByUid");
  END IF;
END $$;

COMMIT;
