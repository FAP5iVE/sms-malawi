-- [P8-05] Fixed assets: capitalisation, monthly depreciation, disposal.
--
-- Adds six ledger accounts (1400, 1410, 4950, 4960, 5500, 5510), six posting-map keys, and five tables. Nothing that exists
-- is changed. Safe to run twice.
--
-- THE POLICY IS DATA, NOT CODE. The owner had not given a fixed-asset policy (OQ-14), so the capitalisation threshold and
-- the method, life and residual value of each asset category live in "fixed_asset_policies": Finance proposes a new
-- revision, High Rank approves it, and the old one is kept as SUPERSEDED. Revision 1 below is a labelled DEFAULT that the
-- school must confirm; changing it never changes a depreciation run that has already been posted.
--
-- Statuses are TEXT with CHECK constraints (not enum types) so a later status can be added without an enum migration.

-- ── 1. Accounts (never overwrites an existing code) ─────────────────────────────────────────────

INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "category", "statementSection", "isSystem", "balance", "isActive", "createdAt", "updatedAt")
SELECT 'coa_' || replace(gen_random_uuid()::text, '-', ''), v.code, v.name, v.type::"AccountType", v.category,
       v.section::"StatementSection", v.is_system, 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES
  ('1400', 'Fixed Assets at Cost', 'ASSET', 'Non-Current Assets', 'NON_CURRENT_ASSET', true),
  ('1410', 'Accumulated Depreciation', 'ASSET', 'Non-Current Assets', 'NON_CURRENT_ASSET', true),
  ('4950', 'Gain on Disposal of Assets', 'REVENUE', 'Other Revenue', 'OTHER_REVENUE', true),
  ('4960', 'Donated Assets', 'REVENUE', 'Other Revenue', 'OTHER_REVENUE', true),
  ('5500', 'Depreciation Expense', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5510', 'Loss on Disposal of Assets', 'EXPENSE', 'Other Expense', 'OTHER_EXPENSE', true)
) AS v(code, name, type, category, section, is_system)
WHERE NOT EXISTS (SELECT 1 FROM "chart_of_accounts" c WHERE c."code" = v.code);

-- ── 2. Posting-map keys (an ACTIVE mapping is never replaced here) ──────────────────────────────

INSERT INTO "account_mappings" ("id", "key", "accountId", "status", "proposedByUid", "proposalReason", "decidedByUid", "decidedAt", "updatedAt")
SELECT 'map_' || replace(gen_random_uuid()::text, '-', ''), m.key, c."id", 'ACTIVE'::"AccountMappingStatus", 'system',
       'Initial mapping: the account this posting always uses', 'system', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES
  ('ASSET.FIXED_COST', '1400'),
  ('ASSET.ACCUM_DEPRECIATION', '1410'),
  ('REVENUE.ASSET_DISPOSAL_GAIN', '4950'),
  ('REVENUE.DONATED_ASSETS', '4960'),
  ('EXPENSE.DEPRECIATION', '5500'),
  ('EXPENSE.ASSET_DISPOSAL_LOSS', '5510')
) AS m(key, code)
JOIN "chart_of_accounts" c ON c."code" = m.code
WHERE NOT EXISTS (SELECT 1 FROM "account_mappings" x WHERE x."key" = m.key AND x."status" = 'ACTIVE');

-- ── 3. A guard shared by the append-only tables of P8-05 and P8-06 ──────────────────────────────

CREATE OR REPLACE FUNCTION finance_no_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FINANCE_RECORD_KEPT: % rows are never deleted; reverse or supersede them instead', TG_TABLE_NAME;
END $$;

-- ── 4. The policy ───────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "fixed_asset_policies" (
  "id"                      TEXT          NOT NULL,
  "revision"                SERIAL        NOT NULL,
  "label"                   TEXT          NOT NULL,
  "status"                  TEXT          NOT NULL,
  "capitalisationThreshold" DECIMAL(14,2) NOT NULL,
  "rules"                   JSONB         NOT NULL,
  "reason"                  TEXT,
  "proposedByUid"           TEXT          NOT NULL,
  "proposedAt"              TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedByUid"            TEXT,
  "decidedAt"               TIMESTAMP(3),
  "decisionNote"            TEXT,
  CONSTRAINT "fixed_asset_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fixed_asset_policies_status_chk" CHECK ("status" IN ('PROPOSED','ACTIVE','SUPERSEDED','REJECTED')),
  CONSTRAINT "fixed_asset_policies_threshold_chk" CHECK ("capitalisationThreshold" >= 0),
  CONSTRAINT "fixed_asset_policies_rules_chk" CHECK (jsonb_typeof("rules") = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS "fixed_asset_policies_revision_key" ON "fixed_asset_policies"("revision");
CREATE UNIQUE INDEX IF NOT EXISTS "fixed_asset_policies_one_active" ON "fixed_asset_policies"(("status")) WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS "fixed_asset_policies_one_proposed" ON "fixed_asset_policies"(("status")) WHERE "status" = 'PROPOSED';

DROP TRIGGER IF EXISTS "fixed_asset_policies_no_delete_trg" ON "fixed_asset_policies";
CREATE TRIGGER "fixed_asset_policies_no_delete_trg" BEFORE DELETE ON "fixed_asset_policies"
  FOR EACH ROW EXECUTE FUNCTION finance_no_delete_guard();

-- Revision 1: the DEFAULT. Straight line, whole-month lives, no residual value except for vehicles. The school must
-- confirm or replace it (open question OQ-14); nothing here is an accounting decision made by the system.
INSERT INTO "fixed_asset_policies" ("id", "label", "status", "capitalisationThreshold", "rules", "reason", "proposedByUid", "decidedByUid", "decidedAt", "decisionNote")
SELECT 'fap_' || replace(gen_random_uuid()::text, '-', ''), 'DEFAULT (implementer default, to be confirmed by the school)', 'ACTIVE', 100000,
  '{
    "FURNITURE":         {"method": "STRAIGHT_LINE", "usefulLifeMonths": 120, "residualPercent": 0},
    "IT_EQUIPMENT":      {"method": "STRAIGHT_LINE", "usefulLifeMonths": 48,  "residualPercent": 0},
    "LAB_EQUIPMENT":     {"method": "STRAIGHT_LINE", "usefulLifeMonths": 96,  "residualPercent": 0},
    "SPORTS_EQUIPMENT":  {"method": "STRAIGHT_LINE", "usefulLifeMonths": 60,  "residualPercent": 0},
    "KITCHEN_EQUIPMENT": {"method": "STRAIGHT_LINE", "usefulLifeMonths": 96,  "residualPercent": 0},
    "VEHICLE":           {"method": "STRAIGHT_LINE", "usefulLifeMonths": 60,  "residualPercent": 10},
    "MAINTENANCE_TOOL":  {"method": "STRAIGHT_LINE", "usefulLifeMonths": 60,  "residualPercent": 0},
    "OTHER":             {"method": "STRAIGHT_LINE", "usefulLifeMonths": 60,  "residualPercent": 0}
  }'::jsonb,
  'Starting policy so depreciation can run. Not a decision of the school.', 'system', 'system', CURRENT_TIMESTAMP,
  'Seeded by migration 20270113010000. Replace it by proposing a new revision.'
WHERE NOT EXISTS (SELECT 1 FROM "fixed_asset_policies");

-- ── 5. The register of capitalised assets (one row per physical asset, the cost side of "assets") ───

CREATE TABLE IF NOT EXISTS "fixed_asset_records" (
  "id"                       TEXT          NOT NULL,
  "assetId"                  TEXT          NOT NULL,
  "policyId"                 TEXT          NOT NULL,
  "policyRevision"           INTEGER       NOT NULL,
  "category"                 TEXT          NOT NULL,
  "method"                   TEXT          NOT NULL,
  "usefulLifeMonths"         INTEGER       NOT NULL,
  "annualRatePercent"        DECIMAL(7,4),
  "cost"                     DECIMAL(14,2) NOT NULL,
  "residualValue"            DECIMAL(14,2) NOT NULL DEFAULT 0,
  "openingAccumulated"       DECIMAL(14,2) NOT NULL DEFAULT 0,
  "accumulatedDepreciation"  DECIMAL(14,2) NOT NULL DEFAULT 0,
  "capitalisedAt"            DATE          NOT NULL,
  "depreciateFrom"           DATE          NOT NULL,
  "status"                   TEXT          NOT NULL,
  "kind"                     TEXT          NOT NULL,
  "supplierInvoiceId"        TEXT,
  "financialTransactionId"   TEXT,
  "requestedByUid"           TEXT          NOT NULL,
  "requestedAt"              TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedByUid"             TEXT,
  "decidedAt"                TIMESTAMP(3),
  "decisionNote"             TEXT,
  "createdAt"                TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"                TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fixed_asset_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fixed_asset_records_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fixed_asset_records_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "fixed_asset_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fixed_asset_records_status_chk" CHECK ("status" IN ('PENDING','ACTIVE','FULLY_DEPRECIATED','DISPOSED','REJECTED')),
  CONSTRAINT "fixed_asset_records_kind_chk" CHECK ("kind" IN ('PROCUREMENT','OPENING','DONATION')),
  CONSTRAINT "fixed_asset_records_method_chk" CHECK ("method" IN ('STRAIGHT_LINE','REDUCING_BALANCE')),
  CONSTRAINT "fixed_asset_records_amounts_chk" CHECK (
    "cost" > 0 AND "residualValue" >= 0 AND "residualValue" <= "cost"
    AND "openingAccumulated" >= 0 AND "accumulatedDepreciation" >= "openingAccumulated" AND "accumulatedDepreciation" <= "cost"
    AND "usefulLifeMonths" > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "fixed_asset_records_assetId_key" ON "fixed_asset_records"("assetId");
CREATE INDEX IF NOT EXISTS "fixed_asset_records_status_idx" ON "fixed_asset_records"("status");
CREATE INDEX IF NOT EXISTS "fixed_asset_records_supplierInvoiceId_idx" ON "fixed_asset_records"("supplierInvoiceId");

DROP TRIGGER IF EXISTS "fixed_asset_records_no_delete_trg" ON "fixed_asset_records";
CREATE TRIGGER "fixed_asset_records_no_delete_trg" BEFORE DELETE ON "fixed_asset_records"
  FOR EACH ROW EXECUTE FUNCTION finance_no_delete_guard();

-- ── 6. Disposals ────────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "fixed_asset_disposals" (
  "id"                     TEXT          NOT NULL,
  "recordId"               TEXT          NOT NULL,
  "kind"                   TEXT          NOT NULL,
  "disposalDate"           DATE          NOT NULL,
  "proceeds"               DECIMAL(14,2) NOT NULL DEFAULT 0,
  "financialAccountId"     TEXT,
  "reason"                 TEXT          NOT NULL,
  "status"                 TEXT          NOT NULL,
  "carryingAmount"         DECIMAL(14,2),
  "gainLoss"               DECIMAL(14,2),
  "financialTransactionId" TEXT,
  "requestedByUid"         TEXT          NOT NULL,
  "requestedAt"            TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedByUid"           TEXT,
  "decidedAt"              TIMESTAMP(3),
  "decisionNote"           TEXT,
  CONSTRAINT "fixed_asset_disposals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fixed_asset_disposals_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "fixed_asset_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fixed_asset_disposals_kind_chk" CHECK ("kind" IN ('SALE','WRITE_OFF','LOST')),
  CONSTRAINT "fixed_asset_disposals_status_chk" CHECK ("status" IN ('REQUESTED','APPROVED','REJECTED')),
  CONSTRAINT "fixed_asset_disposals_proceeds_chk" CHECK ("proceeds" >= 0 AND ("kind" = 'SALE' OR "proceeds" = 0)),
  CONSTRAINT "fixed_asset_disposals_account_chk" CHECK ("proceeds" = 0 OR "financialAccountId" IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS "fixed_asset_disposals_status_idx" ON "fixed_asset_disposals"("status");
CREATE UNIQUE INDEX IF NOT EXISTS "fixed_asset_disposals_one_open_per_record" ON "fixed_asset_disposals"("recordId") WHERE "status" IN ('REQUESTED','APPROVED');

DROP TRIGGER IF EXISTS "fixed_asset_disposals_no_delete_trg" ON "fixed_asset_disposals";
CREATE TRIGGER "fixed_asset_disposals_no_delete_trg" BEFORE DELETE ON "fixed_asset_disposals"
  FOR EACH ROW EXECUTE FUNCTION finance_no_delete_guard();

-- ── 7. Depreciation runs ────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "depreciation_runs" (
  "id"                       TEXT          NOT NULL,
  "runNumber"                SERIAL        NOT NULL,
  "periodId"                 TEXT          NOT NULL,
  "periodEnd"                DATE          NOT NULL,
  "status"                   TEXT          NOT NULL,
  "assetCount"               INTEGER       NOT NULL,
  "totalAmount"              DECIMAL(14,2) NOT NULL,
  "policyRevision"           INTEGER       NOT NULL,
  "financialTransactionId"   TEXT,
  "postedByUid"              TEXT          NOT NULL,
  "postedAt"                 TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reversedByUid"            TEXT,
  "reversedAt"               TIMESTAMP(3),
  "reversalReason"           TEXT,
  "reversalTransactionId"    TEXT,
  CONSTRAINT "depreciation_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "depreciation_runs_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "financial_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "depreciation_runs_status_chk" CHECK ("status" IN ('POSTED','REVERSED')),
  CONSTRAINT "depreciation_runs_total_chk" CHECK ("totalAmount" >= 0 AND "assetCount" >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "depreciation_runs_runNumber_key" ON "depreciation_runs"("runNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "depreciation_runs_one_posted_per_period" ON "depreciation_runs"("periodId") WHERE "status" = 'POSTED';

CREATE TABLE IF NOT EXISTS "depreciation_lines" (
  "id"                  TEXT          NOT NULL,
  "runId"               TEXT          NOT NULL,
  "recordId"            TEXT          NOT NULL,
  "amount"              DECIMAL(14,2) NOT NULL,
  "openingAccumulated"  DECIMAL(14,2) NOT NULL,
  "closingAccumulated"  DECIMAL(14,2) NOT NULL,
  CONSTRAINT "depreciation_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "depreciation_lines_runId_fkey" FOREIGN KEY ("runId") REFERENCES "depreciation_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "depreciation_lines_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "fixed_asset_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "depreciation_lines_amount_chk" CHECK ("amount" > 0 AND "closingAccumulated" = "openingAccumulated" + "amount")
);
CREATE UNIQUE INDEX IF NOT EXISTS "depreciation_lines_run_record_key" ON "depreciation_lines"("runId", "recordId");
CREATE INDEX IF NOT EXISTS "depreciation_lines_recordId_idx" ON "depreciation_lines"("recordId");

DROP TRIGGER IF EXISTS "depreciation_runs_no_delete_trg" ON "depreciation_runs";
CREATE TRIGGER "depreciation_runs_no_delete_trg" BEFORE DELETE ON "depreciation_runs"
  FOR EACH ROW EXECUTE FUNCTION finance_no_delete_guard();
DROP TRIGGER IF EXISTS "depreciation_lines_no_delete_trg" ON "depreciation_lines";
CREATE TRIGGER "depreciation_lines_no_delete_trg" BEFORE DELETE ON "depreciation_lines"
  FOR EACH ROW EXECUTE FUNCTION finance_no_delete_guard();
