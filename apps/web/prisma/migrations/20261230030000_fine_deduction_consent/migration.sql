-- Finance Hardening Plan P5-08 (D-23, OQ-12): the consent a staff member gives before a library fine may be taken from
-- their salary. The owner decided (2026-12-06) that this channel stays OFF, so nothing reads this table until it is
-- switched on in Settings; it exists so the consent can be recorded the day the school decides otherwise.
--
--   fine_deduction_consents   one consent per fine and per attempt: who agreed, the evidence of it, the most that may be
--                             taken (maxAmount), and the HR approval. Only one live (REQUESTED or APPROVED) consent per
--                             fine. "fineId" names a library_fines row; there is no foreign key to that table here
--                             because the library fines model is being reworked by another phase (P3).
--
-- EXPAND ONLY: one new type and one new table. Safe to run twice. One transaction.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FineDeductionConsentStatus') THEN
    CREATE TYPE "FineDeductionConsentStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REVOKED', 'USED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "fine_deduction_consents" (
  "id"                 TEXT                         NOT NULL,
  "fineId"             TEXT                         NOT NULL,
  "staffId"            TEXT                         NOT NULL,
  "consentedAt"        TIMESTAMP(3)                 NOT NULL,
  "consentEvidenceKey" TEXT                         NOT NULL,
  "maxAmount"          DECIMAL(10,2)                NOT NULL,
  "status"             "FineDeductionConsentStatus" NOT NULL DEFAULT 'REQUESTED',
  "recordedByUid"      TEXT                         NOT NULL,
  "approvedByHrUid"    TEXT,
  "approvedAt"         TIMESTAMP(3),
  "revokedAt"          TIMESTAMP(3),
  "createdAt"          TIMESTAMP(3)                 NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fine_deduction_consents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fine_deduction_consents_max_positive" CHECK ("maxAmount" > 0),
  CONSTRAINT "fine_deduction_consents_evidence_not_blank" CHECK (length(btrim("consentEvidenceKey")) > 0),
  CONSTRAINT "fine_deduction_consents_approval_complete" CHECK (
    "status" NOT IN ('APPROVED', 'USED') OR ("approvedByHrUid" IS NOT NULL AND "approvedAt" IS NOT NULL)),
  CONSTRAINT "fine_deduction_consents_approver_not_recorder" CHECK ("approvedByHrUid" IS NULL OR "approvedByHrUid" <> "recordedByUid")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fine_deduction_consents_one_live_per_fine_key"
  ON "fine_deduction_consents" ("fineId") WHERE "status" IN ('REQUESTED', 'APPROVED');
CREATE INDEX IF NOT EXISTS "fine_deduction_consents_staffId_idx" ON "fine_deduction_consents" ("staffId");
CREATE INDEX IF NOT EXISTS "fine_deduction_consents_fineId_idx" ON "fine_deduction_consents" ("fineId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'fine_deduction_consents_no_delete_trg') THEN
    CREATE TRIGGER "fine_deduction_consents_no_delete_trg" BEFORE DELETE ON "fine_deduction_consents"
      FOR EACH ROW EXECUTE FUNCTION finance_p5_no_delete();
  END IF;
END $$;

COMMIT;
