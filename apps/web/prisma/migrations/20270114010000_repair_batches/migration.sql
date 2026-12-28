-- [P9-02..05] Historical repair: batches, their items, the manual-review list, and the few database guards that must let an
-- approved batch through (Finance Hardening Plan Part 6 §5.1 to §5.5; 05 §4.16).
--
-- A batch is a dry run stored in full: every row it would change or post. High Rank approves it, Finance applies it, the
-- result is verified, and it can be reversed as a whole. The preparation of a batch can never be edited.
--
-- ADDITIVE: three new tables, one new nullable column, and four guard functions replaced with the same rules plus one
-- narrow exception each. An exception applies only while the transaction setting "finance.repair_batch" holds a batch id,
-- which only the repair service sets (SET LOCAL). No existing row is changed. Safe to run twice. One transaction.

BEGIN;

-- ── 1. Batches ─────────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "repair_batches" (
  "id"              TEXT          NOT NULL,
  "batchNumber"     SERIAL        NOT NULL,
  "scanId"          TEXT          NOT NULL,
  "repairClass"     TEXT          NOT NULL,
  "ruleIds"         TEXT[]        NOT NULL,
  "status"          TEXT          NOT NULL DEFAULT 'PENDING_APPROVAL',
  "cutoverDate"     DATE,
  "planHash"        TEXT          NOT NULL,
  "itemCount"       INTEGER       NOT NULL,
  "totalAmount"     DECIMAL(16,2) NOT NULL,
  "preparedByUid"   TEXT          NOT NULL,
  "preparedAt"      TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedByUid"    TEXT,
  "decidedAt"       TIMESTAMP(3),
  "decisionNote"    TEXT,
  "appliedByUid"    TEXT,
  "appliedAt"       TIMESTAMP(3),
  "backupReference" TEXT,
  "reversedByUid"   TEXT,
  "reversedAt"      TIMESTAMP(3),
  "reversalReason"  TEXT,
  "verification"    JSONB,
  "version"         INTEGER       NOT NULL DEFAULT 0,
  CONSTRAINT "repair_batches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "repair_batches_scanId_fkey" FOREIGN KEY ("scanId")
    REFERENCES "repair_scan_reports" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "repair_batches_class_chk" CHECK ("repairClass" IN ('A', 'B', 'CUTOVER')),
  CONSTRAINT "repair_batches_status_chk"
    CHECK ("status" IN ('PENDING_APPROVAL', 'APPROVED', 'APPLIED', 'REJECTED', 'CANCELLED', 'REVERSED')),
  CONSTRAINT "repair_batches_cutover_date_chk" CHECK (("repairClass" = 'CUTOVER') = ("cutoverDate" IS NOT NULL)),
  CONSTRAINT "repair_batches_plan_hash_chk" CHECK ("planHash" ~ '^[0-9a-f]{64}$'),
  -- §5.1: whoever prepares a batch never approves it, and nothing is applied without that approval.
  CONSTRAINT "repair_batches_decided_chk" CHECK (
    "status" NOT IN ('APPROVED', 'APPLIED', 'REVERSED')
    OR ("decidedByUid" IS NOT NULL AND "decidedAt" IS NOT NULL AND "decidedByUid" <> "preparedByUid")),
  CONSTRAINT "repair_batches_applied_chk" CHECK (
    "status" NOT IN ('APPLIED', 'REVERSED')
    OR ("appliedByUid" IS NOT NULL AND "appliedAt" IS NOT NULL AND length(btrim(COALESCE("backupReference", ''))) > 0)),
  CONSTRAINT "repair_batches_reversed_chk" CHECK (
    "status" <> 'REVERSED'
    OR ("reversedByUid" IS NOT NULL AND "reversedAt" IS NOT NULL AND length(btrim(COALESCE("reversalReason", ''))) > 0))
);

CREATE UNIQUE INDEX IF NOT EXISTS "repair_batches_batchNumber_key" ON "repair_batches" ("batchNumber");
CREATE INDEX IF NOT EXISTS "repair_batches_status_idx" ON "repair_batches" ("status");
CREATE INDEX IF NOT EXISTS "repair_batches_scanId_idx" ON "repair_batches" ("scanId");
-- The cutover happens once: at most one cutover batch is open or applied.
CREATE UNIQUE INDEX IF NOT EXISTS "repair_batches_one_cutover_key" ON "repair_batches" ("repairClass")
  WHERE "repairClass" = 'CUTOVER' AND "status" IN ('PENDING_APPROVAL', 'APPROVED', 'APPLIED');

CREATE OR REPLACE FUNCTION repair_batches_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'REPAIR_BATCH_KEPT: a repair batch is never deleted; cancel or reverse it instead'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW."scanId", NEW."repairClass", NEW."ruleIds", NEW."cutoverDate", NEW."planHash", NEW."itemCount", NEW."totalAmount",
      NEW."preparedByUid", NEW."preparedAt", NEW."batchNumber")
     IS DISTINCT FROM
     (OLD."scanId", OLD."repairClass", OLD."ruleIds", OLD."cutoverDate", OLD."planHash", OLD."itemCount", OLD."totalAmount",
      OLD."preparedByUid", OLD."preparedAt", OLD."batchNumber") THEN
    RAISE EXCEPTION 'REPAIR_BATCH_FIXED: what batch % prepared cannot be changed; cancel it and prepare a new one', OLD."batchNumber"
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
       (OLD."status" = 'PENDING_APPROVAL' AND NEW."status" IN ('APPROVED', 'REJECTED', 'CANCELLED'))
    OR (OLD."status" = 'APPROVED' AND NEW."status" IN ('APPLIED', 'CANCELLED'))
    OR (OLD."status" = 'APPLIED' AND NEW."status" = 'REVERSED')
  ) THEN
    RAISE EXCEPTION 'REPAIR_BATCH_STATE: a % batch cannot become %', OLD."status", NEW."status"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "repair_batches_guard_trg" ON "repair_batches";
CREATE TRIGGER "repair_batches_guard_trg" BEFORE UPDATE OR DELETE ON "repair_batches"
  FOR EACH ROW EXECUTE FUNCTION repair_batches_guard();
-- TRUNCATE skips row triggers, so it gets its own.
DROP TRIGGER IF EXISTS "repair_batches_truncate_trg" ON "repair_batches";
CREATE TRIGGER "repair_batches_truncate_trg" BEFORE TRUNCATE ON "repair_batches"
  FOR EACH STATEMENT EXECUTE FUNCTION repair_batches_guard();

-- ── 2. Items: one row per change of a batch ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "repair_items" (
  "id"         TEXT          NOT NULL,
  "batchId"    TEXT          NOT NULL,
  "seq"        INTEGER       NOT NULL,
  "ruleId"     TEXT          NOT NULL,
  "sourceType" TEXT          NOT NULL,
  "sourceId"   TEXT          NOT NULL,
  "amount"     DECIMAL(16,2) NOT NULL,
  "change"     JSONB         NOT NULL,
  "status"     TEXT          NOT NULL DEFAULT 'PLANNED',
  "result"     JSONB,
  CONSTRAINT "repair_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "repair_items_batchId_fkey" FOREIGN KEY ("batchId")
    REFERENCES "repair_batches" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "repair_items_status_chk" CHECK ("status" IN ('PLANNED', 'APPLIED', 'SKIPPED', 'REVERSED')),
  CONSTRAINT "repair_items_change_chk" CHECK (jsonb_typeof("change") = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS "repair_items_batchId_seq_key" ON "repair_items" ("batchId", "seq");
CREATE INDEX IF NOT EXISTS "repair_items_source_idx" ON "repair_items" ("sourceType", "sourceId");
-- The same record is never repaired twice by the same rule while a repair of it stands.
CREATE UNIQUE INDEX IF NOT EXISTS "repair_items_applied_once_key" ON "repair_items" ("ruleId", "sourceType", "sourceId")
  WHERE "status" = 'APPLIED';

CREATE OR REPLACE FUNCTION repair_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  batch_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'REPAIR_ITEM_KEPT: repair items are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT "status" INTO batch_status FROM "repair_batches" WHERE "id" = NEW."batchId";
  IF TG_OP = 'INSERT' THEN
    IF batch_status IS DISTINCT FROM 'PENDING_APPROVAL' OR NEW."status" <> 'PLANNED' THEN
      RAISE EXCEPTION 'REPAIR_ITEM_LATE: items are added only while their batch is being prepared'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW."batchId", NEW."seq", NEW."ruleId", NEW."sourceType", NEW."sourceId", NEW."amount", NEW."change")
     IS DISTINCT FROM (OLD."batchId", OLD."seq", OLD."ruleId", OLD."sourceType", OLD."sourceId", OLD."amount", OLD."change") THEN
    RAISE EXCEPTION 'REPAIR_ITEM_FIXED: what repair item % proposed cannot be changed', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
       (OLD."status" = 'PLANNED' AND NEW."status" IN ('APPLIED', 'SKIPPED'))
    OR (OLD."status" = 'APPLIED' AND NEW."status" = 'REVERSED')
  ) THEN
    RAISE EXCEPTION 'REPAIR_ITEM_STATE: a % item cannot become %', OLD."status", NEW."status"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "repair_items_guard_trg" ON "repair_items";
CREATE TRIGGER "repair_items_guard_trg" BEFORE INSERT OR UPDATE OR DELETE ON "repair_items"
  FOR EACH ROW EXECUTE FUNCTION repair_items_guard();
DROP TRIGGER IF EXISTS "repair_items_truncate_trg" ON "repair_items";
CREATE TRIGGER "repair_items_truncate_trg" BEFORE TRUNCATE ON "repair_items"
  FOR EACH STATEMENT EXECUTE FUNCTION repair_batches_guard();

-- ── 3. Manual review (Class C): who owns a record the system must not repair by itself ──────────

CREATE TABLE IF NOT EXISTS "repair_review_items" (
  "id"             TEXT          NOT NULL,
  "ruleId"         TEXT          NOT NULL,
  "sourceType"     TEXT          NOT NULL,
  "sourceId"       TEXT          NOT NULL,
  "amount"         DECIMAL(16,2) NOT NULL,
  "evidence"       TEXT          NOT NULL,
  "status"         TEXT          NOT NULL DEFAULT 'OPEN',
  "assigneeUid"    TEXT,
  "resolutionNote" TEXT,
  "resolvedByUid"  TEXT,
  "resolvedAt"     TIMESTAMP(3),
  "firstScanId"    TEXT,
  "createdAt"      TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "repair_review_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "repair_review_items_status_chk" CHECK ("status" IN ('OPEN', 'RESOLVED')),
  CONSTRAINT "repair_review_items_resolved_chk" CHECK (
    "status" <> 'RESOLVED'
    OR ("resolvedByUid" IS NOT NULL AND "resolvedAt" IS NOT NULL AND length(btrim(COALESCE("resolutionNote", ''))) > 0))
);

CREATE UNIQUE INDEX IF NOT EXISTS "repair_review_items_source_key" ON "repair_review_items" ("ruleId", "sourceType", "sourceId");
CREATE INDEX IF NOT EXISTS "repair_review_items_status_idx" ON "repair_review_items" ("status");

CREATE OR REPLACE FUNCTION repair_review_items_keep() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'REPAIR_REVIEW_KEPT: manual-review rows are resolved, never deleted' USING ERRCODE = 'restrict_violation';
END $$;

DROP TRIGGER IF EXISTS "repair_review_items_keep_trg" ON "repair_review_items";
CREATE TRIGGER "repair_review_items_keep_trg" BEFORE DELETE ON "repair_review_items"
  FOR EACH ROW EXECUTE FUNCTION repair_review_items_keep();
DROP TRIGGER IF EXISTS "repair_review_items_truncate_trg" ON "repair_review_items";
CREATE TRIGGER "repair_review_items_truncate_trg" BEFORE TRUNCATE ON "repair_review_items"
  FOR EACH STATEMENT EXECUTE FUNCTION repair_review_items_keep();

-- ── 4. Guard exceptions for an approved batch ──────────────────────────────────────────────────

-- 4a. expense_budget_allocations: a row a repair batch wrote can be removed by reversing that same batch.
ALTER TABLE "expense_budget_allocations" ADD COLUMN IF NOT EXISTS "repairBatchId" TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'expense_budget_allocations_repairBatchId_fkey') THEN
    ALTER TABLE "expense_budget_allocations" ADD CONSTRAINT "expense_budget_allocations_repairBatchId_fkey"
      FOREIGN KEY ("repairBatchId") REFERENCES "repair_batches" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION expense_budget_allocations_no_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD."repairBatchId" IS NOT NULL
     AND OLD."repairBatchId" = current_setting('finance.repair_batch', true) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'expense_budget_allocations rows are never changed or deleted' USING ERRCODE = '55000';
END $$;

-- 4b. staff_loan_repayments: a backfilled repayment is history, so it may exceed what is owed today.
CREATE OR REPLACE FUNCTION finance_staff_loan_repayment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  outstanding NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'LOAN_REPAYMENT_KEPT: loan repayments are never deleted. Reverse the repayment instead.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."source" <> 'SETTLEMENT' AND COALESCE(current_setting('finance.repair_batch', true), '') = '' THEN
      SELECT "balance" INTO outstanding FROM "staff_loans" WHERE "id" = NEW."loanId";
      IF outstanding IS NULL OR NEW."amount" > outstanding THEN
        RAISE EXCEPTION 'LOAN_REPAYMENT_TOO_LARGE: a repayment of % is more than the % still owed on loan %',
          NEW."amount", COALESCE(outstanding, 0), NEW."loanId";
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: only a first reversal may change a row.
  IF OLD."reversedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'LOAN_REPAYMENT_REVERSED: repayment % was already reversed', OLD."id";
  END IF;
  IF NEW."loanId" <> OLD."loanId" OR NEW."amount" <> OLD."amount" OR NEW."principalPortion" <> OLD."principalPortion"
     OR NEW."interestPortion" <> OLD."interestPortion" OR NEW."source" <> OLD."source"
     OR NEW."payslipId" IS DISTINCT FROM OLD."payslipId" OR NEW."balanceAfter" <> OLD."balanceAfter"
     OR NEW."financialTransactionId" IS DISTINCT FROM OLD."financialTransactionId" THEN
    RAISE EXCEPTION 'LOAN_REPAYMENT_FIXED: what repayment % recorded cannot be changed', OLD."id";
  END IF;
  RETURN NEW;
END $$;

-- 4c. payments: the credit a legacy payment (no payment account) really created can be filled in.
CREATE OR REPLACE FUNCTION payments_freeze_money() RETURNS trigger AS $fn$
BEGIN
  IF OLD."paymentNumber" IS NOT NULL AND (
       NEW."amount"             IS DISTINCT FROM OLD."amount"
    OR NEW."invoiceId"          IS DISTINCT FROM OLD."invoiceId"
    OR NEW."method"             IS DISTINCT FROM OLD."method"
    OR NEW."financialAccountId" IS DISTINCT FROM OLD."financialAccountId"
    OR NEW."paidAt"             IS DISTINCT FROM OLD."paidAt"
    OR NEW."paymentNumber"      IS DISTINCT FROM OLD."paymentNumber"
    OR (NEW."creditAmount" IS DISTINCT FROM OLD."creditAmount"
        AND NOT (OLD."financialAccountId" IS NULL
                 AND COALESCE(current_setting('finance.repair_batch', true), '') <> ''))
  ) THEN
    RAISE EXCEPTION 'The money fields of payment % cannot be changed; reverse the payment instead.', OLD."paymentNumber"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;

-- 4d. journal_entries: the same guard as before, plus the source link of a legacy entry.
CREATE OR REPLACE FUNCTION "journal_entries_guard"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_scope  text;
  v_number integer;
  v_lines  bigint;
  v_debit  numeric;
  v_credit numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'LEDGER_IMMUTABLE: journal entry % is % and cannot be deleted; reverse it instead', OLD."id", OLD."status"
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' OR NEW."isPosted" OR NEW."reversedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'LEDGER_IMMUTABLE: journal entry % must be inserted as a draft and then posted', NEW."id"
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."reversalOfId" IS NOT NULL AND NEW."entryKind" = 'NORMAL' THEN
      NEW."entryKind" := 'REVERSAL';
    END IF;
    IF NEW."entryNumber" <> '' THEN
      RAISE EXCEPTION 'LEDGER_IMMUTABLE: journal entry numbers are assigned by the database; % was supplied', NEW."entryNumber"
        USING ERRCODE = 'restrict_violation';
    END IF;
    v_scope := to_char((NEW."entryDate" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Blantyre', 'YYYY');
    INSERT INTO "sequence_counters" AS c ("key", "scope", "nextValue") VALUES ('JE', v_scope, 2)
    ON CONFLICT ("key", "scope") DO UPDATE SET "nextValue" = c."nextValue" + 1
    RETURNING c."nextValue" - 1 INTO v_number;
    NEW."entryNumber" := 'JE-' || v_scope || '-' || lpad(v_number::text, GREATEST(6, length(v_number::text)), '0');
    RETURN NEW;
  END IF;

  -- UPDATE. First, writers that predate "status" (the previous application version) change only the old flags.
  IF NEW."status" = OLD."status" THEN
    IF OLD."status" = 'DRAFT' AND NEW."isPosted" AND NOT OLD."isPosted" THEN
      NEW."status" := 'POSTED';
    ELSIF OLD."status" = 'POSTED' AND OLD."reversedAt" IS NULL AND NEW."reversedAt" IS NOT NULL THEN
      NEW."status" := 'REVERSED';
    END IF;
  END IF;

  IF NEW."entryNumber" IS DISTINCT FROM OLD."entryNumber" THEN
    RAISE EXCEPTION 'LEDGER_IMMUTABLE: the number of journal entry % cannot be changed', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF OLD."status" = 'DRAFT' THEN
    IF NEW."status" = 'REVERSED' OR NEW."reversedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'LEDGER_IMMUTABLE: journal entry % is a draft and cannot be reversed', OLD."id"
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."status" = 'POSTED' THEN
      -- TRG-03. This row is locked here, and line writers update it (below), so the lines cannot change under us.
      SELECT count(*), COALESCE(sum("debit"), 0), COALESCE(sum("credit"), 0)
        INTO v_lines, v_debit, v_credit
        FROM "journal_lines" WHERE "journalEntryId" = OLD."id";
      IF v_lines < 2 THEN
        RAISE EXCEPTION 'LEDGER_TOO_FEW_LINES: journal entry % has % line(s); at least 2 are needed to post', OLD."id", v_lines
          USING ERRCODE = 'check_violation';
      END IF;
      IF v_debit <> v_credit THEN
        RAISE EXCEPTION 'LEDGER_UNBALANCED: journal entry % cannot be posted: debits % <> credits %', OLD."id", v_debit, v_credit
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- OLD is POSTED or REVERSED.
  IF to_jsonb(NEW) = to_jsonb(OLD) THEN
    RETURN NEW;
  END IF;
  IF OLD."status" = 'POSTED' AND NEW."status" = 'REVERSED' AND NEW."reversedAt" IS NOT NULL
     AND (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUid', 'reversalReason'])
       = (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUid', 'reversalReason'])
  THEN
    RETURN NEW;
  END IF;
  -- [P9-02] A repair batch may link a legacy entry (no register row) to its source document, or take that link away
  -- when the batch is reversed. Nothing else about the entry can change. The setting is SET LOCAL by the repair service.
  IF COALESCE(current_setting('finance.repair_batch', true), '') <> ''
     AND OLD."financialTransactionId" IS NULL
     AND (to_jsonb(NEW) - ARRAY['sourceType', 'sourceId']) = (to_jsonb(OLD) - ARRAY['sourceType', 'sourceId'])
     AND ((OLD."sourceType" IS NULL AND OLD."sourceId" IS NULL) OR (NEW."sourceType" IS NULL AND NEW."sourceId" IS NULL))
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'LEDGER_IMMUTABLE: journal entry % is % and cannot be changed; only a one-time reversal is allowed', OLD."id", OLD."status"
    USING ERRCODE = 'restrict_violation';
END;
$fn$;

COMMIT;
