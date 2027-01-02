-- Historical Continuity HC-1.5: a special need is ended, not deleted.
--
-- EXPAND ONLY. Three optional columns on student_support_needs. Every existing row gets NULL in all three, which
-- means "still current", so nothing about today's needs changes.
-- Dated after 20270117000000 (HC-1.4).

ALTER TABLE "student_support_needs" ADD COLUMN IF NOT EXISTS "endedAt" TIMESTAMP(3);
ALTER TABLE "student_support_needs" ADD COLUMN IF NOT EXISTS "endedReason" TEXT;
ALTER TABLE "student_support_needs" ADD COLUMN IF NOT EXISTS "endedByUid" TEXT;
