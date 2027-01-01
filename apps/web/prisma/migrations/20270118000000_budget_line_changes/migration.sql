-- A change to the amount of an approved budget line waits for approval on the line itself. Additive and safe to run twice.

BEGIN;

ALTER TABLE "budgets" ADD COLUMN IF NOT EXISTS "pendingAllocated" DECIMAL(12,2);
ALTER TABLE "budgets" ADD COLUMN IF NOT EXISTS "pendingReason" TEXT;
ALTER TABLE "budgets" ADD COLUMN IF NOT EXISTS "pendingByUid" TEXT;
ALTER TABLE "budgets" ADD COLUMN IF NOT EXISTS "pendingAt" TIMESTAMP(3);

-- A waiting change is complete or absent, and asks for a positive amount.
ALTER TABLE "budgets" DROP CONSTRAINT IF EXISTS "budgets_pending_change_chk";
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_pending_change_chk" CHECK (
  ("pendingAllocated" IS NULL AND "pendingReason" IS NULL AND "pendingByUid" IS NULL AND "pendingAt" IS NULL)
  OR ("pendingAllocated" > 0 AND "pendingReason" IS NOT NULL AND "pendingByUid" IS NOT NULL AND "pendingAt" IS NOT NULL)
);

COMMIT;
