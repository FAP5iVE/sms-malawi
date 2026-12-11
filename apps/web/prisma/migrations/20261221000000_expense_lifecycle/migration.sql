-- Finance Hardening Plan P4-02 (A1-F8, EV-A; X-08, X-27, X-32; plan migration M08, second part): expense lifecycle v2.
--
--   expenses.payeeName ........ who is owed, when there is no supplier record (free text, optional).
--   expenses.emergency .......... an expense bought without a purchase order, on High Rank's say-so (Part 4 section 5.4); the reason is required.
--   expenses.version ............ counts changes, for the claims on later steps.
--   X-32 ........................ NOT a database rule here: version 1 lets people record a SALARIES expense and the screens offer it, so a trigger would change
--                                 version 1 behaviour. The service refuses it while finance.v2.expenses is ON; a database rule can follow in the contract phase.
--   X-08 ........................ nothing to add: TRG-06 (migration 20261127090000) already makes `financial_evidence` append-only (never deleted;
--                                 an existing row changes only by being superseded). The service uses it: a replacement is a new row.
--
-- EXPAND ONLY: new columns with defaults and one check (new rows and updates; every existing row has emergency = false). Safe to run twice. One transaction.

BEGIN;

ALTER TABLE "expenses"
  ADD COLUMN IF NOT EXISTS "payeeName"       TEXT,
  ADD COLUMN IF NOT EXISTS "emergency"       BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "emergencyReason" TEXT,
  ADD COLUMN IF NOT EXISTS "version"         INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'expenses_emergency_needs_reason' AND conrelid = to_regclass('"expenses"')
  ) THEN
    ALTER TABLE "expenses" ADD CONSTRAINT "expenses_emergency_needs_reason"
      CHECK (NOT "emergency" OR NULLIF(btrim(COALESCE("emergencyReason", '')), '') IS NOT NULL);
  END IF;
END $$;

COMMIT;
