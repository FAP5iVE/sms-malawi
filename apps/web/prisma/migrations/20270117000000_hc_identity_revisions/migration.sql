-- Historical Continuity HC-1.4: history of changes to a student's identity details.
--
-- EXPAND ONLY. One new table. No existing table or value changes, and code that does not know it is unaffected.
-- The table starts empty: history begins with the first change after this is applied.
-- Dated after 20270116000000 (HC-1.3).

CREATE TABLE IF NOT EXISTS "student_identity_revisions" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "changedFields" TEXT[],
    "before" JSONB,
    "after" JSONB,
    "nrbChanged" BOOLEAN NOT NULL DEFAULT false,
    "changedByUid" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "redactedAt" TIMESTAMP(3),
    CONSTRAINT "student_identity_revisions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "student_identity_revisions_studentId_recordedAt_idx" ON "student_identity_revisions"("studentId", "recordedAt");
