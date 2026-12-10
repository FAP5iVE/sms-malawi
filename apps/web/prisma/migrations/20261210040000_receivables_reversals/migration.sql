-- Finance Hardening Plan P3-06 (A1-§7; SM-03, PR-06, PR-07, PR-09; Part 4 §2.6, §3.2):
-- the request-then-approve records for reversing a payment, voiding an invoice and issuing a credit note.
--
--   payment_reversal_requests   one row per request to reverse a payment; at most one open request per payment
--   invoice_adjustment_requests one row per request to void an invoice or to reduce one fee on it (credit note);
--                               at most one open void request per invoice
--
-- EXPAND ONLY: two new tables and two new enums. Nothing existing is changed; the previous version of the application
-- never reads them. Safe to run twice. One transaction.

BEGIN;

DO $$ BEGIN
  CREATE TYPE "AdjustmentRequestStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "InvoiceAdjustmentKind" AS ENUM ('VOID', 'CREDIT_NOTE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "payment_reversal_requests" (
  "id"                     TEXT NOT NULL,
  "paymentId"              TEXT NOT NULL,
  "status"                 "AdjustmentRequestStatus" NOT NULL DEFAULT 'REQUESTED',
  "reason"                 TEXT NOT NULL,
  "requestedByUid"         TEXT NOT NULL,
  "requestedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedByUid"           TEXT,
  "decidedAt"              TIMESTAMP(3),
  "decisionNotes"          TEXT,
  "reversalTransactionId"  TEXT,
  CONSTRAINT "payment_reversal_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_reversal_requests_reason_chk" CHECK (length(btrim("reason")) > 0),
  -- SoD-02 at the database: whoever asked is never the one who decided.
  CONSTRAINT "payment_reversal_requests_sod_chk" CHECK ("decidedByUid" IS NULL OR "status" = 'CANCELLED' OR "decidedByUid" <> "requestedByUid")
);

CREATE TABLE IF NOT EXISTS "invoice_adjustment_requests" (
  "id"                   TEXT NOT NULL,
  "invoiceId"            TEXT NOT NULL,
  "kind"                 "InvoiceAdjustmentKind" NOT NULL,
  "lineItemId"           TEXT,
  "amount"               DECIMAL(12,2),
  "status"               "AdjustmentRequestStatus" NOT NULL DEFAULT 'REQUESTED',
  "reason"               TEXT NOT NULL,
  "requestedByUid"       TEXT NOT NULL,
  "requestedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedByUid"         TEXT,
  "decidedAt"            TIMESTAMP(3),
  "decisionNotes"        TEXT,
  "resultLineItemId"     TEXT,
  "transactionId"        TEXT,
  CONSTRAINT "invoice_adjustment_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "invoice_adjustment_requests_reason_chk" CHECK (length(btrim("reason")) > 0),
  CONSTRAINT "invoice_adjustment_requests_shape_chk" CHECK (
    ("kind" = 'VOID' AND "lineItemId" IS NULL AND "amount" IS NULL)
    OR ("kind" = 'CREDIT_NOTE' AND "lineItemId" IS NOT NULL AND "amount" IS NOT NULL AND "amount" > 0)
  ),
  CONSTRAINT "invoice_adjustment_requests_sod_chk" CHECK ("decidedByUid" IS NULL OR "status" = 'CANCELLED' OR "decidedByUid" <> "requestedByUid")
);

CREATE INDEX IF NOT EXISTS "payment_reversal_requests_paymentId_idx" ON "payment_reversal_requests" ("paymentId");
CREATE INDEX IF NOT EXISTS "payment_reversal_requests_status_idx"    ON "payment_reversal_requests" ("status");
CREATE INDEX IF NOT EXISTS "invoice_adjustment_requests_invoiceId_idx" ON "invoice_adjustment_requests" ("invoiceId");
CREATE INDEX IF NOT EXISTS "invoice_adjustment_requests_status_idx"    ON "invoice_adjustment_requests" ("status");

-- One open request per payment, one open void per invoice: a second one is refused by the database, not by a lookup.
CREATE UNIQUE INDEX IF NOT EXISTS "payment_reversal_requests_one_open_uq"
  ON "payment_reversal_requests" ("paymentId") WHERE "status" = 'REQUESTED';
CREATE UNIQUE INDEX IF NOT EXISTS "invoice_adjustment_requests_one_open_void_uq"
  ON "invoice_adjustment_requests" ("invoiceId") WHERE "status" = 'REQUESTED' AND "kind" = 'VOID';

DO $$ BEGIN
  ALTER TABLE "payment_reversal_requests"
    ADD CONSTRAINT "payment_reversal_requests_paymentId_fkey" FOREIGN KEY ("paymentId")
    REFERENCES "payments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "invoice_adjustment_requests"
    ADD CONSTRAINT "invoice_adjustment_requests_invoiceId_fkey" FOREIGN KEY ("invoiceId")
    REFERENCES "invoices" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "invoice_adjustment_requests"
    ADD CONSTRAINT "invoice_adjustment_requests_lineItemId_fkey" FOREIGN KEY ("lineItemId")
    REFERENCES "invoice_line_items" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMIT;
