-- [P9-06] Enforcement (Finance Hardening Plan Part 6 §3, P9-06 / M13) and the database half of decisions I-136.
--
--  1. One invoice per student per term now ignores voided invoices, so a voided invoice can be re-issued (I-136).
--  2. Demo data: awards stored as PERCENTAGE with a value above 100 are kwacha amounts; they become FIXED_AMOUNT and
--     say so in their notes. The database is seed data (owner, 2026-11-25).
--  3. The constraints added NOT VALID earlier are validated. One that still has bad rows stays NOT VALID and is named
--     in a NOTICE (the go-live screen lists it), so a deployment never fails on old data.
--  4. Four finance foreign keys stop cascading deletes (RESTRICT).
--  5. New table golive_signoffs: the UAT sign-off by Finance and High Rank, never edited, only withdrawn.
--
-- PREVIOUS APP VERSION against this schema: keeps working. It still refuses to re-issue a voided term itself, it never
-- deletes these parent rows, and it does not know the new table. Safe to run twice. One transaction.

BEGIN;

-- ── 1. Invoices (I-136) ────────────────────────────────────────────────────────────────────────
ALTER TABLE "invoices" DROP CONSTRAINT IF EXISTS "invoices_studentId_academicYear_term_key";
DROP INDEX IF EXISTS "invoices_studentId_academicYear_term_key";
CREATE UNIQUE INDEX IF NOT EXISTS "invoices_student_term_live_key"
  ON "invoices" ("studentId", "academicYear", "term") WHERE "status" <> 'VOID';
CREATE INDEX IF NOT EXISTS "invoices_studentId_academicYear_term_idx"
  ON "invoices" ("studentId", "academicYear", "term");

-- ── 2. Demo awards recorded as percentages but holding amounts ─────────────────────────────────
UPDATE "scholarships"
   SET "discountType" = 'FIXED_AMOUNT',
       "notes" = btrim(COALESCE("notes", '') || ' [P9-06: was recorded as PERCENTAGE ' || "value"::text
                       || '; treated as a fixed MWK amount]')
 WHERE "discountType" = 'PERCENTAGE' AND "value" > 100;

-- ── 3. Validate what was added NOT VALID ───────────────────────────────────────────────────────
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname, rel.relname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace ns ON ns.oid = rel.relnamespace
     WHERE NOT con.convalidated AND con.contype IN ('c', 'f') AND ns.nspname = current_schema()
  LOOP
    BEGIN
      EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', c.relname, c.conname);
    EXCEPTION WHEN check_violation OR foreign_key_violation THEN
      RAISE NOTICE 'P9-06: % on % still has rows that break it and stays NOT VALID.', c.conname, c.relname;
    END;
  END LOOP;
END $$;

-- ── 4. No cascading deletes on finance rows ────────────────────────────────────────────────────
ALTER TABLE "purchase_requisition_lines"
  DROP CONSTRAINT IF EXISTS "purchase_requisition_lines_purchaseRequisitionId_fkey",
  ADD CONSTRAINT "purchase_requisition_lines_purchaseRequisitionId_fkey" FOREIGN KEY ("purchaseRequisitionId")
    REFERENCES "purchase_requisitions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_order_lines"
  DROP CONSTRAINT IF EXISTS "purchase_order_lines_purchaseOrderId_fkey",
  ADD CONSTRAINT "purchase_order_lines_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId")
    REFERENCES "purchase_orders" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "student_fee_commitments"
  DROP CONSTRAINT IF EXISTS "student_fee_commitments_studentId_fkey",
  ADD CONSTRAINT "student_fee_commitments_studentId_fkey" FOREIGN KEY ("studentId")
    REFERENCES "students" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT IF EXISTS "student_fee_commitments_feeStructureId_fkey",
  ADD CONSTRAINT "student_fee_commitments_feeStructureId_fkey" FOREIGN KEY ("feeStructureId")
    REFERENCES "fee_structures" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── 5. Go-live UAT sign-off ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "golive_signoffs" (
  "id"              TEXT         NOT NULL,
  "role"            TEXT         NOT NULL,
  "signedByUid"     TEXT         NOT NULL,
  "signedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "scripts"         TEXT[]       NOT NULL,
  "backupReference" TEXT         NOT NULL,
  "note"            TEXT,
  "checks"          JSONB        NOT NULL,
  "checksHash"      TEXT         NOT NULL,
  "withdrawnAt"     TIMESTAMP(3),
  "withdrawnByUid"  TEXT,
  "withdrawnReason" TEXT,
  CONSTRAINT "golive_signoffs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "golive_signoffs_role_chk" CHECK ("role" IN ('finance', 'high_rank')),
  CONSTRAINT "golive_signoffs_backup_chk" CHECK (length(btrim("backupReference")) > 0),
  CONSTRAINT "golive_signoffs_hash_chk" CHECK ("checksHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "golive_signoffs_withdrawn_chk" CHECK (
    "withdrawnAt" IS NULL OR ("withdrawnByUid" IS NOT NULL AND length(btrim(COALESCE("withdrawnReason", ''))) > 0))
);

-- One sign-off in force per role.
CREATE UNIQUE INDEX IF NOT EXISTS "golive_signoffs_active_role_key"
  ON "golive_signoffs" ("role") WHERE "withdrawnAt" IS NULL;

CREATE OR REPLACE FUNCTION "golive_signoffs_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'golive_signoffs rows are never deleted';
  END IF;
  IF OLD."withdrawnAt" IS NOT NULL
     OR (to_jsonb(NEW) - ARRAY['withdrawnAt', 'withdrawnByUid', 'withdrawnReason'])
        <> (to_jsonb(OLD) - ARRAY['withdrawnAt', 'withdrawnByUid', 'withdrawnReason']) THEN
    RAISE EXCEPTION 'golive_signoffs rows are never edited, only withdrawn once';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "golive_signoffs_guard_trg" ON "golive_signoffs";
CREATE TRIGGER "golive_signoffs_guard_trg" BEFORE UPDATE OR DELETE ON "golive_signoffs"
  FOR EACH ROW EXECUTE FUNCTION "golive_signoffs_guard"();

COMMIT;
