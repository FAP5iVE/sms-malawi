-- Historical Continuity HC-2.3: the register of issued report cards and transcripts.
--
-- EXPAND ONLY. Two new types and one new table. No existing table or value changes, and code that does not know them
-- is unaffected. The table starts empty: a document is registered the next time it is generated. Dated after
-- 20270120000000 (HC-2.1).

DO $$ BEGIN
  CREATE TYPE "DocumentKind" AS ENUM ('REPORT_CARD', 'TRANSCRIPT');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "DocumentStatus" AS ENUM ('CURRENT', 'SUPERSEDED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "student_documents" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "kind" "DocumentKind" NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "templateVersion" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "sourceRevisionIds" TEXT[],
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "status" "DocumentStatus" NOT NULL DEFAULT 'CURRENT',
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedByUid" TEXT,
    "supersededById" TEXT,
    "supersededAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "student_documents_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "student_documents_studentId_kind_scopeKey_templateVersion_i_key" ON "student_documents"("studentId", "kind", "scopeKey", "templateVersion", "inputHash");
CREATE INDEX IF NOT EXISTS "student_documents_studentId_kind_status_idx" ON "student_documents"("studentId", "kind", "status");
