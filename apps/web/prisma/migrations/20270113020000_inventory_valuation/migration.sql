-- [P8-06] Inventory valuation: stock at cost, cost of what is issued, goods received not invoiced.
--
-- Adds four ledger accounts (1210, 2400, 5310, 5930), four posting-map keys, and three tables. Nothing that exists is
-- changed: quantities stay derived from "inventory_transactions", exactly as before. The valuation is a second, append-only
-- record of what each movement was worth. Safe to run twice.
--
-- 1210 "Stores Inventory" is new and separate from 1200 "Library Inventory", which is a non-current account the books
-- already use and which no posting key points to.
--
-- THE COSTING METHOD IS DATA, NOT CODE. The owner had not chosen one (OQ-15), so "inventory_policies" holds it: Finance
-- proposes a revision, High Rank approves it. Revision 1 is a labelled DEFAULT (weighted average, all categories) that the
-- school must confirm. A change affects later issues only; entries already written are never recosted.

-- ── 1. Accounts ─────────────────────────────────────────────────────────────────────────────────

INSERT INTO "chart_of_accounts" ("id", "code", "name", "type", "category", "statementSection", "isSystem", "balance", "isActive", "createdAt", "updatedAt")
SELECT 'coa_' || replace(gen_random_uuid()::text, '-', ''), v.code, v.name, v.type::"AccountType", v.category,
       v.section::"StatementSection", v.is_system, 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES
  ('1210', 'Stores Inventory', 'ASSET', 'Current Assets', 'CURRENT_ASSET', true),
  ('2400', 'Goods Received Not Invoiced', 'LIABILITY', 'Current Liabilities', 'CURRENT_LIABILITY', true),
  ('5310', 'Inventory Consumed', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true),
  ('5930', 'Inventory Losses', 'EXPENSE', 'Operating Expense', 'OPERATING_EXPENSE', true)
) AS v(code, name, type, category, section, is_system)
WHERE NOT EXISTS (SELECT 1 FROM "chart_of_accounts" c WHERE c."code" = v.code);

-- ── 2. Posting-map keys ─────────────────────────────────────────────────────────────────────────

INSERT INTO "account_mappings" ("id", "key", "accountId", "status", "proposedByUid", "proposalReason", "decidedByUid", "decidedAt", "updatedAt")
SELECT 'map_' || replace(gen_random_uuid()::text, '-', ''), m.key, c."id", 'ACTIVE'::"AccountMappingStatus", 'system',
       'Initial mapping: the account this posting always uses', 'system', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES
  ('ASSET.INVENTORY', '1210'),
  ('LIAB.GRNI', '2400'),
  ('EXPENSE.INVENTORY_CONSUMED', '5310'),
  ('EXPENSE.INVENTORY_LOSS', '5930')
) AS m(key, code)
JOIN "chart_of_accounts" c ON c."code" = m.code
WHERE NOT EXISTS (SELECT 1 FROM "account_mappings" x WHERE x."key" = m.key AND x."status" = 'ACTIVE');

-- finance_no_delete_guard() is created by 20270113010000; re-created here so this migration stands alone.
CREATE OR REPLACE FUNCTION finance_no_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FINANCE_RECORD_KEPT: % rows are never deleted; reverse or supersede them instead', TG_TABLE_NAME;
END $$;

-- ── 3. The costing policy ───────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "inventory_policies" (
  "id"            TEXT         NOT NULL,
  "revision"      SERIAL       NOT NULL,
  "label"         TEXT         NOT NULL,
  "status"        TEXT         NOT NULL,
  "method"        TEXT         NOT NULL,
  "scope"         TEXT         NOT NULL,
  "categories"    JSONB        NOT NULL DEFAULT '[]'::jsonb,
  "reason"        TEXT,
  "proposedByUid" TEXT         NOT NULL,
  "proposedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedByUid"  TEXT,
  "decidedAt"     TIMESTAMP(3),
  "decisionNote"  TEXT,
  CONSTRAINT "inventory_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "inventory_policies_status_chk" CHECK ("status" IN ('PROPOSED','ACTIVE','SUPERSEDED','REJECTED')),
  CONSTRAINT "inventory_policies_method_chk" CHECK ("method" IN ('WEIGHTED_AVERAGE','FIFO')),
  CONSTRAINT "inventory_policies_scope_chk" CHECK ("scope" IN ('ALL','CATEGORIES')),
  CONSTRAINT "inventory_policies_categories_chk" CHECK (jsonb_typeof("categories") = 'array')
);
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_policies_revision_key" ON "inventory_policies"("revision");
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_policies_one_active" ON "inventory_policies"(("status")) WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_policies_one_proposed" ON "inventory_policies"(("status")) WHERE "status" = 'PROPOSED';

DROP TRIGGER IF EXISTS "inventory_policies_no_delete_trg" ON "inventory_policies";
CREATE TRIGGER "inventory_policies_no_delete_trg" BEFORE DELETE ON "inventory_policies"
  FOR EACH ROW EXECUTE FUNCTION finance_no_delete_guard();

INSERT INTO "inventory_policies" ("id", "label", "status", "method", "scope", "categories", "reason", "proposedByUid", "decidedByUid", "decidedAt", "decisionNote")
SELECT 'ivp_' || replace(gen_random_uuid()::text, '-', ''), 'DEFAULT (implementer default, to be confirmed by the school)', 'ACTIVE',
       'WEIGHTED_AVERAGE', 'ALL', '[]'::jsonb,
       'Starting policy so stock can be valued. Not a decision of the school.', 'system', 'system', CURRENT_TIMESTAMP,
       'Seeded by migration 20270113020000. Replace it by proposing a new revision.'
WHERE NOT EXISTS (SELECT 1 FROM "inventory_policies");

-- ── 4. The valuation record: one append-only row per valued movement ────────────────────────────

CREATE TABLE IF NOT EXISTS "inventory_valuation_entries" (
  "id"                       TEXT          NOT NULL,
  "seq"                      SERIAL        NOT NULL,
  "itemId"                   TEXT          NOT NULL,
  "kind"                     TEXT          NOT NULL,
  "quantity"                 DECIMAL(12,2) NOT NULL,
  "valueChange"              DECIMAL(14,2) NOT NULL,
  "unitCost"                 DECIMAL(14,4) NOT NULL,
  "method"                   TEXT          NOT NULL,
  "policyRevision"           INTEGER       NOT NULL,
  "inventoryTransactionId"   TEXT,
  "goodsReceiptLineId"       TEXT,
  "financialTransactionId"   TEXT,
  "note"                     TEXT,
  "createdByUid"             TEXT          NOT NULL,
  "occurredAt"               TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "inventory_valuation_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "inventory_valuation_entries_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "inventory_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "inventory_valuation_entries_kind_chk" CHECK ("kind" IN ('OPENING','RECEIPT','ISSUE','ADJUSTMENT','WRITE_OFF','REVALUATION')),
  CONSTRAINT "inventory_valuation_entries_method_chk" CHECK ("method" IN ('WEIGHTED_AVERAGE','FIFO')),
  CONSTRAINT "inventory_valuation_entries_sign_chk" CHECK (
    ("kind" IN ('OPENING','RECEIPT') AND "quantity" > 0 AND "valueChange" >= 0)
    OR ("kind" IN ('ISSUE','WRITE_OFF') AND "quantity" < 0 AND "valueChange" <= 0)
    OR ("kind" = 'ADJUSTMENT')
    OR ("kind" = 'REVALUATION' AND "quantity" = 0))
);
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_valuation_entries_seq_key" ON "inventory_valuation_entries"("seq");
CREATE INDEX IF NOT EXISTS "inventory_valuation_entries_item_idx" ON "inventory_valuation_entries"("itemId", "seq");
-- A stock movement and a goods-receipt line are each valued at most once.
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_valuation_entries_txn_key" ON "inventory_valuation_entries"("inventoryTransactionId") WHERE "inventoryTransactionId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_valuation_entries_grl_receipt_key" ON "inventory_valuation_entries"("goodsReceiptLineId") WHERE "goodsReceiptLineId" IS NOT NULL AND "kind" = 'RECEIPT';

CREATE OR REPLACE FUNCTION inventory_valuation_entries_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'VALUATION_ENTRY_KEPT: a valuation entry is never changed or deleted; write a correcting entry instead';
END $$;

DROP TRIGGER IF EXISTS "inventory_valuation_entries_guard_trg" ON "inventory_valuation_entries";
CREATE TRIGGER "inventory_valuation_entries_guard_trg" BEFORE UPDATE OR DELETE ON "inventory_valuation_entries"
  FOR EACH ROW EXECUTE FUNCTION inventory_valuation_entries_guard();
DROP TRIGGER IF EXISTS "inventory_valuation_entries_truncate_trg" ON "inventory_valuation_entries";
CREATE TRIGGER "inventory_valuation_entries_truncate_trg" BEFORE TRUNCATE ON "inventory_valuation_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION inventory_valuation_entries_guard();

-- ── 5. Goods received not invoiced: what a valued receipt accrued, and when the supplier invoice cleared it ─────

CREATE TABLE IF NOT EXISTS "inventory_grni_lines" (
  "id"                  TEXT          NOT NULL,
  "goodsReceiptLineId"  TEXT          NOT NULL,
  "valuationEntryId"    TEXT          NOT NULL,
  "accruedAmount"       DECIMAL(14,2) NOT NULL,
  "clearedAmount"       DECIMAL(14,2) NOT NULL DEFAULT 0,
  "supplierInvoiceId"   TEXT,
  "clearedAt"           TIMESTAMP(3),
  "createdAt"           TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "inventory_grni_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "inventory_grni_lines_entry_fkey" FOREIGN KEY ("valuationEntryId") REFERENCES "inventory_valuation_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "inventory_grni_lines_amount_chk" CHECK ("accruedAmount" >= 0 AND "clearedAmount" >= 0 AND "clearedAmount" <= "accruedAmount")
);
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_grni_lines_goodsReceiptLineId_key" ON "inventory_grni_lines"("goodsReceiptLineId");
CREATE INDEX IF NOT EXISTS "inventory_grni_lines_open_idx" ON "inventory_grni_lines"("goodsReceiptLineId") WHERE "clearedAt" IS NULL;

DROP TRIGGER IF EXISTS "inventory_grni_lines_no_delete_trg" ON "inventory_grni_lines";
CREATE TRIGGER "inventory_grni_lines_no_delete_trg" BEFORE DELETE ON "inventory_grni_lines"
  FOR EACH ROW EXECUTE FUNCTION finance_no_delete_guard();
