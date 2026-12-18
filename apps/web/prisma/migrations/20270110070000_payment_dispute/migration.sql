-- [CHANGE TYPE]: NEW MIGRATION. Finance Hardening Plan P7-05 (A1-EV-D, A2-MC-04).
-- What it adds: three nullable columns on payments (why a payment is disputed, when, by whom) and a check that a payment
-- marked DISPUTED has all three.
-- What the previous application version does: it never reads or writes them. No existing row is touched; no row is DISPUTED
-- today because nothing before P7-05 could set it. Safe to run twice.
BEGIN;

ALTER TABLE "payments"
  ADD COLUMN IF NOT EXISTS "disputeReason" TEXT,
  ADD COLUMN IF NOT EXISTS "disputedAt"    TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "disputedByUid" TEXT;

DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_dispute_check" CHECK (
    "verificationStatus" <> 'DISPUTED'
    OR ("disputeReason" IS NOT NULL AND length(btrim("disputeReason")) >= 3 AND "disputedAt" IS NOT NULL AND "disputedByUid" IS NOT NULL)
  ) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The list of open disputes.
CREATE INDEX IF NOT EXISTS "payments_disputed_idx" ON "payments" ("disputedAt") WHERE "verificationStatus" = 'DISPUTED';

COMMIT;
