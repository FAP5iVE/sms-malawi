-- Historical Continuity HC-1.3: history of the grading scale, promotion rules and continuous assessment (HD-09).
--
-- EXPAND ONLY. One new enum and one new table. No existing table or value changes, and code that does not know
-- them is unaffected. The table starts empty: the first change of each kind also records the version it replaces.
-- Dated after 20270115000000 (HC-1.2).

DO $$ BEGIN
    CREATE TYPE "PolicyKind" AS ENUM ('GRADING_SCALE', 'PROMOTION_RULES', 'CA_CONFIG');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "academic_policy_revisions" (
    "id" TEXT NOT NULL,
    "kind" "PolicyKind" NOT NULL,
    "payload" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "reason" TEXT,
    "createdByUid" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "academic_policy_revisions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "academic_policy_revisions_kind_createdAt_idx" ON "academic_policy_revisions"("kind", "createdAt");
