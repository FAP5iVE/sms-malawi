-- Finance Hardening Plan P6-03 (M10; Part 3 §11, SM-12, SM-13; Part 4 §9.5; A1-F11, X-04, X-06).
--
-- The waiver request table also carries the request to CANCEL an erroneous fine, and records what was actually approved.
--
--   requestKind     'WAIVER' (default) or 'CANCEL'. A cancel request is for a fine raised in error; approval posts the
--                   fine back out of revenue (PR-25 cancel) and sets the fine CANCELLED.
--   approvedAmount  the amount the approval waived or cancelled. It is the amount still owed when the approver decided,
--                   not the amount asked for (a part payment may have come in meanwhile). Empty until approved.
--   evidenceKey     optional evidence for the request (the file store key, as for other finance evidence).
--   status          stays text: PENDING, APPROVED, REJECTED and now WITHDRAWN (the requester took the request back).
--                   A CHECK keeps it to those four.
--   one open request per fine: a partial unique index on "fineId" while the status is PENDING.
--
-- Rows written before this migration are WAIVER requests; the ones already APPROVED get approvedAmount = amount.
--
-- WHAT THE PREVIOUS VERSION OF THE APPLICATION DOES AGAINST THIS SCHEMA
--   It reads and writes the old columns only; requestKind defaults to WAIVER, so what it creates is a waiver request.
--   Two waiver requests for one fine sent at the same moment used to be possible; the second now fails on the unique
--   index and the old version shows a server error instead of creating a duplicate. It cannot see cancel requests
--   (they are not created while finance.v2.fines is off) and never writes WITHDRAWN.
--
-- EXPAND ONLY. Safe to run twice. One transaction. Production holds no waiver request (read-only check 2026-12-08),
-- so the index and the CHECK cannot meet an existing duplicate or an unknown status there.

BEGIN;

ALTER TABLE "fine_waiver_requests" ADD COLUMN IF NOT EXISTS "requestKind"    text NOT NULL DEFAULT 'WAIVER';
ALTER TABLE "fine_waiver_requests" ADD COLUMN IF NOT EXISTS "approvedAmount" decimal(10,2);
ALTER TABLE "fine_waiver_requests" ADD COLUMN IF NOT EXISTS "evidenceKey"    text;

UPDATE "fine_waiver_requests" SET "approvedAmount" = "amount" WHERE "status" = 'APPROVED' AND "approvedAmount" IS NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fine_waiver_requests_kind_check') THEN
    ALTER TABLE "fine_waiver_requests" ADD CONSTRAINT "fine_waiver_requests_kind_check"
      CHECK ("requestKind" IN ('WAIVER', 'CANCEL'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fine_waiver_requests_status_check') THEN
    ALTER TABLE "fine_waiver_requests" ADD CONSTRAINT "fine_waiver_requests_status_check"
      CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fine_waiver_requests_approved_amount_check') THEN
    ALTER TABLE "fine_waiver_requests" ADD CONSTRAINT "fine_waiver_requests_approved_amount_check"
      CHECK ("approvedAmount" IS NULL OR "approvedAmount" >= 0);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "fine_waiver_requests_open_fine_key"
  ON "fine_waiver_requests" ("fineId") WHERE "status" = 'PENDING';

COMMIT;
