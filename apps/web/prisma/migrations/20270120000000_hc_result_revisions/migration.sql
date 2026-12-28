-- Historical Continuity HC-2.1: published term results, sealed as numbered versions.
--
-- EXPAND ONLY. One new table and one new nullable column. No existing value changes, and code that does not know them
-- is unaffected. The table starts empty: results released before this is applied are sealed the next time Release is
-- pressed for their term. Dated after 20270118000000 (HC-1.5).

ALTER TABLE "term_results" ADD COLUMN IF NOT EXISTS "currentRevisionId" TEXT;

CREATE TABLE IF NOT EXISTS "term_result_revisions" (
    "id" TEXT NOT NULL,
    "termResultId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "academicYear" TEXT NOT NULL,
    "term" INTEGER NOT NULL,
    "revisionNo" INTEGER NOT NULL,
    "classId" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "policyRevisionId" TEXT,
    "releasedAt" TIMESTAMP(3) NOT NULL,
    "releasedByUid" TEXT,
    "changeReasons" TEXT[],
    "supersedesRevisionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "term_result_revisions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "term_result_revisions_termResultId_revisionNo_key" ON "term_result_revisions"("termResultId", "revisionNo");
CREATE INDEX IF NOT EXISTS "term_result_revisions_studentId_academicYear_term_idx" ON "term_result_revisions"("studentId", "academicYear", "term");
CREATE INDEX IF NOT EXISTS "term_result_revisions_classId_academicYear_term_idx" ON "term_result_revisions"("classId", "academicYear", "term");
