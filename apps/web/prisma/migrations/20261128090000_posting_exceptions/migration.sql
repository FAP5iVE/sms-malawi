-- Finance Hardening Plan P1-07 (A1-F3, A2-MC-11; plan migration M01, next part):
-- the queue of financial problems that need attention ("posting exceptions").
--
-- ADDITIVE: three new enum types, one new table, indexes and two constraints. No existing table is touched and no
-- row is written. One transaction: it applies completely or not at all. Safe to run twice.
--
-- The previous version of the application keeps working against this schema: it does not know this table.

BEGIN;

-- ── 1. Enum types ──────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
                 WHERE t.typname = 'PostingExceptionKind' AND n.nspname = current_schema()) THEN
    CREATE TYPE "PostingExceptionKind" AS ENUM (
      'MISSING_JOURNAL', 'POSTING_FAILED', 'UNBALANCED_ENTRY', 'DUPLICATE_SOURCE', 'ORPHAN_SOURCE',
      'LEDGER_CACHE_MISMATCH', 'SUBLEDGER_MISMATCH', 'INVARIANT_VIOLATION', 'STALE_COMMITMENT', 'UNMATCHED_RECEIPT',
      'EVIDENCE_MISSING', 'PERIOD_BLOCKED', 'JOB_FAILURE');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
                 WHERE t.typname = 'PostingExceptionSeverity' AND n.nspname = current_schema()) THEN
    CREATE TYPE "PostingExceptionSeverity" AS ENUM ('INFO', 'WARNING', 'ERROR', 'CRITICAL');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
                 WHERE t.typname = 'PostingExceptionStatus' AND n.nspname = current_schema()) THEN
    CREATE TYPE "PostingExceptionStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'ACCEPTED');
  END IF;
END $$;

-- ── 2. Table ───────────────────────────────────────────────────────────────────────────────────

-- One row per problem. "sourceType"/"sourceId" name the record concerned (text: not every problem is a money event).
CREATE TABLE IF NOT EXISTS "posting_exceptions" (
  "id"                TEXT                       NOT NULL,
  "kind"              "PostingExceptionKind"     NOT NULL,
  "severity"          "PostingExceptionSeverity" NOT NULL,
  "sourceType"        TEXT                       NOT NULL,
  "sourceId"          TEXT                       NOT NULL,
  "fingerprint"       TEXT                       NOT NULL,
  "detail"            JSONB                      NOT NULL DEFAULT '{}',
  "status"            "PostingExceptionStatus"   NOT NULL DEFAULT 'OPEN',
  "autoRetry"         BOOLEAN                    NOT NULL DEFAULT false,
  "detectedAt"        TIMESTAMP(3)               NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "acknowledgedByUid" TEXT,
  "acknowledgedAt"    TIMESTAMP(3),
  "resolvedByUid"     TEXT,
  "resolvedAt"        TIMESTAMP(3),
  "resolutionNote"    TEXT,
  CONSTRAINT "posting_exceptions_pkey" PRIMARY KEY ("id")
);

-- ── 3. Indexes ─────────────────────────────────────────────────────────────────────────────────

-- One unresolved row per problem: finding it again does not list it twice. (Partial: Prisma cannot declare it.)
CREATE UNIQUE INDEX IF NOT EXISTS "posting_exceptions_unresolved_fingerprint_key"
  ON "posting_exceptions"("fingerprint") WHERE "status" IN ('OPEN', 'ACKNOWLEDGED');
CREATE INDEX IF NOT EXISTS "posting_exceptions_fingerprint_idx" ON "posting_exceptions"("fingerprint");
CREATE INDEX IF NOT EXISTS "posting_exceptions_status_severity_idx" ON "posting_exceptions"("status", "severity");
CREATE INDEX IF NOT EXISTS "posting_exceptions_sourceType_sourceId_idx"
  ON "posting_exceptions"("sourceType", "sourceId");

-- ── 4. Constraints ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  -- A closed problem names who closed it and when.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'posting_exceptions_closed_by_check'
                   AND conrelid = 'posting_exceptions'::regclass) THEN
    ALTER TABLE "posting_exceptions" ADD CONSTRAINT "posting_exceptions_closed_by_check"
      CHECK ("status" NOT IN ('RESOLVED', 'ACCEPTED') OR ("resolvedByUid" IS NOT NULL AND "resolvedAt" IS NOT NULL));
  END IF;
  -- Accepting a problem (leaving it as it is) always says why.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'posting_exceptions_accepted_note_check'
                   AND conrelid = 'posting_exceptions'::regclass) THEN
    ALTER TABLE "posting_exceptions" ADD CONSTRAINT "posting_exceptions_accepted_note_check"
      CHECK ("status" <> 'ACCEPTED' OR length(btrim(COALESCE("resolutionNote", ''))) > 0);
  END IF;
END $$;

COMMIT;
