-- [P9-01] Historical repair: the report of a scan (Finance Hardening Plan Part 6 §5.4, "stored as a report, immutable").
--
-- Additive: one new table and one trigger. No existing row, column or constraint is touched, and nothing reads the table
-- except the Repair console. Safe to run twice (IF NOT EXISTS / OR REPLACE / DROP IF EXISTS).
--
-- A scan only reads the books. The only thing it writes is one row here, once. The row can never be changed or removed:
-- later phases (P9-02 onward) record approvals and applied batches in their own tables and refer to a scan by its id.

CREATE TABLE IF NOT EXISTS "repair_scan_reports" (
  "id"           TEXT         NOT NULL,
  "scanNumber"   SERIAL       NOT NULL,
  "rulesVersion" INTEGER      NOT NULL,
  "createdByUid" TEXT         NOT NULL,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "totals"       JSONB        NOT NULL,
  "report"       JSONB        NOT NULL,
  "reportHash"   TEXT         NOT NULL,
  CONSTRAINT "repair_scan_reports_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "repair_scan_reports_scanNumber_key" ON "repair_scan_reports"("scanNumber");
CREATE INDEX IF NOT EXISTS "repair_scan_reports_createdAt_idx" ON "repair_scan_reports"("createdAt");

-- A hash is 64 lower-case hex characters (SHA-256); the report is an object.
ALTER TABLE "repair_scan_reports" DROP CONSTRAINT IF EXISTS "repair_scan_reports_shape_chk";
ALTER TABLE "repair_scan_reports" ADD CONSTRAINT "repair_scan_reports_shape_chk"
  CHECK ("reportHash" ~ '^[0-9a-f]{64}$' AND jsonb_typeof("report") = 'object' AND jsonb_typeof("totals") = 'object');

CREATE OR REPLACE FUNCTION repair_scan_reports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'REPAIR_REPORT_KEPT: a repair scan report is never changed or deleted; run a new scan instead';
END $$;

DROP TRIGGER IF EXISTS "repair_scan_reports_guard_trg" ON "repair_scan_reports";
CREATE TRIGGER "repair_scan_reports_guard_trg" BEFORE UPDATE OR DELETE ON "repair_scan_reports"
  FOR EACH ROW EXECUTE FUNCTION repair_scan_reports_guard();

-- TRUNCATE skips row triggers, so it gets its own.
DROP TRIGGER IF EXISTS "repair_scan_reports_truncate_trg" ON "repair_scan_reports";
CREATE TRIGGER "repair_scan_reports_truncate_trg" BEFORE TRUNCATE ON "repair_scan_reports"
  FOR EACH STATEMENT EXECUTE FUNCTION repair_scan_reports_guard();
