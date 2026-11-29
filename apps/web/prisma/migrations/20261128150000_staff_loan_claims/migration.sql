-- Finance Hardening Plan P1-08 (X-38; plan constraint UQ-16):
-- who disbursed a staff loan, and at most one active loan per staff member.
--
-- ADDITIVE: one nullable column and one partial unique index on "staff_loans". No row is written. One transaction: it
-- applies completely or not at all. Safe to run twice.
--
-- It STOPS, changing nothing, if a staff member already has two or more active loans: the message names them, and a
-- person has to decide which loan is right. This migration never changes or deletes a loan.
--
-- The previous version of the application keeps working against this schema. It does not write "disbursedByUid", and
-- it is refused (an error to the person) only if it tries to approve a second active loan for the same staff member.

BEGIN;

ALTER TABLE "staff_loans" ADD COLUMN IF NOT EXISTS "disbursedByUid" TEXT;

DO $$
DECLARE
  offenders TEXT;
BEGIN
  SELECT string_agg(d."staffId" || ' (' || d.n || ' loans)', ', ' ORDER BY d."staffId") INTO offenders
  FROM (
    SELECT "staffId", count(*) AS n FROM "staff_loans"
    WHERE "status" IN ('APPROVED', 'DISBURSED', 'REPAYING')
    GROUP BY "staffId" HAVING count(*) > 1
  ) d;
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot add the one-active-loan rule (UQ-16): these staff members have more than one active loan: %', offenders;
  END IF;
END $$;

-- UQ-16. (Partial: Prisma cannot declare it.)
CREATE UNIQUE INDEX IF NOT EXISTS "staff_loans_one_active_per_staff_key"
  ON "staff_loans"("staffId") WHERE "status" IN ('APPROVED', 'DISBURSED', 'REPAYING');

COMMIT;
