-- Finance Hardening Plan P1-11 (X-17, A2-Phase5; plan migration M01, last part; TRG-05):
-- the financial audit log. One row for each change to money, written in the same transaction as the change.
--
-- Each row carries the hash of the row before it, so a row that is altered, removed or slipped in afterwards breaks
-- the chain. The database refuses UPDATE, DELETE and TRUNCATE, and refuses an insert that does not follow the last row.
-- The hash itself is computed by the application (auditService.recordFinancial) and re-computed by its verifier.
--
-- ADDITIVE: one new table, indexes, checks, one function pair and three triggers. No existing table is touched and no
-- row is written. One transaction: it applies completely or not at all. Safe to run twice.
--
-- The previous version of the application keeps working against this schema: it does not know this table. Changes it
-- makes are not in this log.

BEGIN;

-- ── 1. Table ───────────────────────────────────────────────────────────────────────────────────

-- No foreign keys on purpose: the log names records of many kinds and must outlive every one of them.
CREATE TABLE IF NOT EXISTS "financial_audit_log" (
  "seq"                    INTEGER      NOT NULL,
  "occurredAt"             TIMESTAMP(3) NOT NULL,
  "actorUid"               TEXT         NOT NULL,
  "actorRole"              TEXT         NOT NULL,
  "action"                 TEXT         NOT NULL,
  "entityType"             TEXT         NOT NULL,
  "entityId"               TEXT         NOT NULL,
  "financialTransactionId" TEXT,
  "before"                 JSONB,
  "after"                  JSONB,
  "reason"                 TEXT,
  "requestId"              TEXT,
  "ipAddress"              TEXT,
  "prevHash"               TEXT         NOT NULL,
  "hash"                   TEXT         NOT NULL,
  CONSTRAINT "financial_audit_log_pkey" PRIMARY KEY ("seq"),
  CONSTRAINT "financial_audit_log_seq_positive" CHECK ("seq" >= 1),
  CONSTRAINT "financial_audit_log_hash_format" CHECK ("hash" ~ '^[0-9a-f]{64}$' AND "prevHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "financial_audit_log_named" CHECK (
    "actorUid" <> '' AND "actorRole" <> '' AND "action" <> '' AND "entityType" <> '' AND "entityId" <> '')
);

-- ── 2. Indexes ─────────────────────────────────────────────────────────────────────────────────

-- A row is followed by one row only: the chain cannot fork.
CREATE UNIQUE INDEX IF NOT EXISTS "financial_audit_log_hash_key" ON "financial_audit_log"("hash");
CREATE UNIQUE INDEX IF NOT EXISTS "financial_audit_log_prevHash_key" ON "financial_audit_log"("prevHash");
CREATE INDEX IF NOT EXISTS "financial_audit_log_entityType_entityId_idx"
  ON "financial_audit_log"("entityType", "entityId");
CREATE INDEX IF NOT EXISTS "financial_audit_log_occurredAt_idx" ON "financial_audit_log"("occurredAt");
CREATE INDEX IF NOT EXISTS "financial_audit_log_actorUid_idx" ON "financial_audit_log"("actorUid");
CREATE INDEX IF NOT EXISTS "financial_audit_log_financialTransactionId_idx"
  ON "financial_audit_log"("financialTransactionId");

-- ── 3. TRG-05: append only, and each row follows the last ──────────────────────────────────────

CREATE OR REPLACE FUNCTION "financial_audit_log_append_only"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'AUDIT_APPEND_ONLY: the financial audit log can only be added to; % is refused', TG_OP
    USING ERRCODE = 'restrict_violation';
END
$fn$;

CREATE OR REPLACE FUNCTION "financial_audit_log_chain"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_seq  integer;
  v_hash text;
BEGIN
  -- Held to the end of the transaction. The application takes the same lock before it reads the last row.
  PERFORM pg_advisory_xact_lock(hashtextextended('financial-audit-chain', 0));
  SELECT "seq", "hash" INTO v_seq, v_hash FROM "financial_audit_log" ORDER BY "seq" DESC LIMIT 1;
  IF NEW."seq" <> COALESCE(v_seq, 0) + 1 THEN
    RAISE EXCEPTION 'AUDIT_CHAIN_BROKEN: row % does not follow row %', NEW."seq", COALESCE(v_seq, 0)
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."prevHash" <> COALESCE(v_hash, repeat('0', 64)) THEN
    RAISE EXCEPTION 'AUDIT_CHAIN_BROKEN: row % does not carry the hash of the row before it', NEW."seq"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS "financial_audit_log_chain_insert" ON "financial_audit_log";
CREATE TRIGGER "financial_audit_log_chain_insert"
  BEFORE INSERT ON "financial_audit_log"
  FOR EACH ROW EXECUTE FUNCTION "financial_audit_log_chain"();

DROP TRIGGER IF EXISTS "financial_audit_log_no_change" ON "financial_audit_log";
CREATE TRIGGER "financial_audit_log_no_change"
  BEFORE UPDATE OR DELETE ON "financial_audit_log"
  FOR EACH ROW EXECUTE FUNCTION "financial_audit_log_append_only"();

DROP TRIGGER IF EXISTS "financial_audit_log_no_truncate" ON "financial_audit_log";
CREATE TRIGGER "financial_audit_log_no_truncate"
  BEFORE TRUNCATE ON "financial_audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION "financial_audit_log_append_only"();

COMMIT;
