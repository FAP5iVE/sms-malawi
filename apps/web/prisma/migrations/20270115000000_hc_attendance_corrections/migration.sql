-- Historical Continuity HC-1.2: attendance corrections (decision HD-17).
--
-- EXPAND ONLY. One new enum, one new table, one new column with a default. No existing value changes, and code
-- that does not know them is unaffected. Rows already in attendance_records get the time of this migration as
-- "updatedAt"; nothing reads it as a correction, because only attendance_corrections rows mean "edited".
-- Dated after 20270114000000 (HC-1.1).

ALTER TABLE "attendance_records" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DO $$ BEGIN
    CREATE TYPE "AttendanceCorrectionReason" AS ENUM ('MARKED_IN_ERROR', 'ARRIVED_LATE', 'ABSENCE_EXPLAINED', 'OTHER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "attendance_corrections" (
    "id" TEXT NOT NULL,
    "attendanceId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "classId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "previousStatus" "AttendanceStatus" NOT NULL,
    "newStatus" "AttendanceStatus" NOT NULL,
    "previousMarkedByUid" TEXT,
    "correctedByUid" TEXT NOT NULL,
    "reasonCode" "AttendanceCorrectionReason",
    "reasonText" TEXT,
    "correctedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "attendance_corrections_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "attendance_corrections_studentId_date_idx" ON "attendance_corrections"("studentId", "date");
CREATE INDEX IF NOT EXISTS "attendance_corrections_attendanceId_idx" ON "attendance_corrections"("attendanceId");
