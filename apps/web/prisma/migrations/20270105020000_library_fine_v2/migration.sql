-- Finance Hardening Plan P6-01 (M10; Part 3 §5.7, CHK-12, INV-12, TRG-08; A1-F10, A1-OR-05/06, OP-09).
--
--   columns     fineNumber, amountPaid, accruedAt, waiverRequestId, cancelledAt / cancelledByUid / cancelReason, version
--   backfill    amountPaid = amount for fines already PAID; a number (LFN-year-n) for every existing fine, in the order
--               they were raised, and the LFN counter starts after them. Re-running changes nothing.
--   relations   a fine belongs to a real student or a real staff member, who cannot then be deleted
--   rules       exactly one of studentId / staffId; 0 <= amountPaid <= amount; amountPaid agrees with the status;
--               one live fine of each kind per loan; a fine is never deleted
--
-- accruedAt says that the fine was booked as money owed (Dr receivable / Cr revenue) when it was raised. It stays empty
-- on every fine that exists today: those are booked as revenue when they are paid, as before.
--
-- WHAT THE PREVIOUS VERSION OF THE APPLICATION DOES AGAINST THIS SCHEMA
--   It keeps working. It writes none of the new columns: its new fines have no number and amountPaid 0, and when it
--   marks a fine PAID a trigger fills in amountPaid. Two things it did before are now refused by the database: a fine
--   naming a student AND a staff member (or a person who does not exist), and deleting a fine.
--
-- Before running on a database with data: no fine may name both or neither of a student and a staff member, point at a
-- person who does not exist, or repeat a (borrowingId, kind). The migration stops if one does; nothing is changed.
--
-- EXPAND ONLY. Safe to run twice. One transaction. Needs "sequence_counters" (20261126130000) and the two FineStatus
-- values added by 20270105000000 and 20270105010000.

BEGIN;

ALTER TABLE "library_fines"
  ADD COLUMN IF NOT EXISTS "fineNumber"      text,
  ADD COLUMN IF NOT EXISTS "amountPaid"      decimal(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "accruedAt"       timestamp(3),
  ADD COLUMN IF NOT EXISTS "waiverRequestId" text,
  ADD COLUMN IF NOT EXISTS "cancelledAt"     timestamp(3),
  ADD COLUMN IF NOT EXISTS "cancelledByUid"  text,
  ADD COLUMN IF NOT EXISTS "cancelReason"    text,
  ADD COLUMN IF NOT EXISTS "version"         integer NOT NULL DEFAULT 0;

-- A fine the previous version marks PAID carries the paid amount too.
CREATE OR REPLACE FUNCTION library_fines_paid_amount() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" = 'PAID' AND NEW."amountPaid" = 0 THEN
    IF TG_OP = 'INSERT' THEN
      NEW."amountPaid" := NEW."amount";
    ELSIF OLD."status" <> 'PAID' THEN
      NEW."amountPaid" := NEW."amount";
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "library_fines_paid_amount_trg" ON "library_fines";
CREATE TRIGGER "library_fines_paid_amount_trg" BEFORE INSERT OR UPDATE ON "library_fines"
  FOR EACH ROW EXECUTE FUNCTION library_fines_paid_amount();

-- TRG-08: financial tables are never deleted from.
CREATE OR REPLACE FUNCTION library_fines_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A library fine is never deleted. Cancel or waive it instead.';
END $$;

DROP TRIGGER IF EXISTS "library_fines_no_delete_trg" ON "library_fines";
CREATE TRIGGER "library_fines_no_delete_trg" BEFORE DELETE ON "library_fines"
  FOR EACH ROW EXECUTE FUNCTION library_fines_no_delete();

UPDATE "library_fines" SET "amountPaid" = "amount" WHERE "status" = 'PAID' AND "amountPaid" = 0 AND "amount" > 0;

-- Numbers for the fines that have none. The year is the day in school time (Malawi is UTC+2 all year).
WITH waiting AS (
  SELECT "id", to_char("createdAt" + interval '2 hours', 'YYYY') AS "year", "createdAt"
    FROM "library_fines" WHERE "fineNumber" IS NULL
), numbered AS (
  SELECT w."id", w."year",
         coalesce(c."nextValue", 1) - 1 + row_number() OVER (PARTITION BY w."year" ORDER BY w."createdAt", w."id") AS "n"
    FROM waiting w
    LEFT JOIN "sequence_counters" c ON c."key" = 'LFN' AND c."scope" = w."year"
), written AS (
  UPDATE "library_fines" f
     SET "fineNumber" = 'LFN-' || x."year" || '-' || lpad(x."n"::text, greatest(4, length(x."n"::text)), '0')
    FROM numbered x
   WHERE f."id" = x."id"
  RETURNING x."year" AS "year", x."n" AS "n"
)
INSERT INTO "sequence_counters" AS c ("key", "scope", "nextValue")
SELECT 'LFN', "year", max("n")::integer + 1 FROM written GROUP BY "year"
ON CONFLICT ("key", "scope") DO UPDATE SET "nextValue" = GREATEST(c."nextValue", EXCLUDED."nextValue");

CREATE UNIQUE INDEX IF NOT EXISTS "library_fines_fineNumber_key" ON "library_fines" ("fineNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "library_fines_waiverRequestId_key" ON "library_fines" ("waiverRequestId");

-- One live fine of each kind per loan (V-08: only a return raises a fine for a loan, and a loan is returned once).
CREATE UNIQUE INDEX IF NOT EXISTS "library_fines_borrowing_kind_key"
  ON "library_fines" ("borrowingId", "kind") WHERE "borrowingId" IS NOT NULL AND "status" <> 'CANCELLED';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_fines_studentId_fkey') THEN
    ALTER TABLE "library_fines" ADD CONSTRAINT "library_fines_studentId_fkey"
      FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_fines_staffId_fkey') THEN
    ALTER TABLE "library_fines" ADD CONSTRAINT "library_fines_staffId_fkey"
      FOREIGN KEY ("staffId") REFERENCES "staff_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_fines_waiverRequestId_fkey') THEN
    ALTER TABLE "library_fines" ADD CONSTRAINT "library_fines_waiverRequestId_fkey"
      FOREIGN KEY ("waiverRequestId") REFERENCES "fine_waiver_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_fines_one_borrower_check') THEN
    ALTER TABLE "library_fines" ADD CONSTRAINT "library_fines_one_borrower_check"
      CHECK (("studentId" IS NULL) <> ("staffId" IS NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_fines_amount_paid_check') THEN
    ALTER TABLE "library_fines" ADD CONSTRAINT "library_fines_amount_paid_check"
      CHECK ("amountPaid" >= 0 AND "amountPaid" <= "amount");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'library_fines_paid_status_check') THEN
    ALTER TABLE "library_fines" ADD CONSTRAINT "library_fines_paid_status_check"
      CHECK (CASE "status"
               WHEN 'PENDING'        THEN "amountPaid" = 0
               WHEN 'PARTIALLY_PAID' THEN "amountPaid" > 0 AND "amountPaid" < "amount"
               WHEN 'PAID'           THEN "amountPaid" = "amount"
               ELSE true
             END);
  END IF;
END $$;

COMMIT;
