-- Finance Hardening Plan P4-06 (A1-F7, A2-MC-08; X-46; C-03; UQ-23; INV-22; plan migration M08, sixth part): supplier invoices and the three-way match.
--
--   supplier_invoices .......... what a supplier billed: its number (and a normalised spelling for UQ-23), the order and goods receipt it is
--                                against, subtotal, tax and total (stored as billed: VAT and withholding tax are not modelled, OQ-07),
--                                status RECEIVED -> MATCHED or DISPUTED -> APPROVED -> PAID, or VOID (SM-07), the match result, who
--                                recorded and who approved it (never the same person, SoD), and its evidence.
--   supplier_invoice_lines ..... what was billed per line, against the order line it belongs to.
--   expenses.supplierInvoiceId . the expense that approval of a matched invoice creates (the traceability that had no writer, C-03). One expense per invoice.
--   supplier_payment_details ... where a supplier is paid (X-46): the account number is stored ENCRYPTED, with its last four digits and a keyed
--                                fingerprint (a second registration of the same number is refused); a new detail is PENDING_APPROVAL until a
--                                different person approves it. The old free-text `suppliers.bankDetails` is left as it is, read-only, and is
--                                moved over by hand.
--   UQ-23 ....................... one live invoice per (supplier, normalised number). A VOID invoice frees its number.
--
-- EXPAND ONLY. Nothing is dropped. Safe to run twice. One transaction.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SupplierInvoiceStatus' AND typnamespace = to_regnamespace(current_schema())) THEN
    CREATE TYPE "SupplierInvoiceStatus" AS ENUM ('RECEIVED', 'MATCHED', 'DISPUTED', 'APPROVED', 'PAID', 'VOID');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SupplierPaymentDetailStatus' AND typnamespace = to_regnamespace(current_schema())) THEN
    CREATE TYPE "SupplierPaymentDetailStatus" AS ENUM ('PENDING_APPROVAL', 'ACTIVE', 'RETIRED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "supplier_invoices" (
  "id"                    TEXT                    NOT NULL,
  "supplierId"            TEXT                    NOT NULL,
  "invoiceNumber"         TEXT                    NOT NULL,
  "invoiceNumberNormalized" TEXT                  NOT NULL,
  "invoiceDate"           TIMESTAMP(3)            NOT NULL,
  "dueDate"               TIMESTAMP(3),
  "purchaseOrderId"       TEXT,
  "goodsReceiptId"        TEXT,
  "subtotal"              DECIMAL(12,2)           NOT NULL,
  "tax"                   DECIMAL(12,2)           NOT NULL DEFAULT 0,
  "total"                 DECIMAL(12,2)           NOT NULL,
  "status"                "SupplierInvoiceStatus" NOT NULL DEFAULT 'RECEIVED',
  "matchResult"           JSONB,
  "matchedAt"             TIMESTAMP(3),
  "disputeReason"         TEXT,
  "acceptedVarianceReason" TEXT,
  "recordedByUid"         TEXT                    NOT NULL,
  "approvedByUid"         TEXT,
  "approvedAt"            TIMESTAMP(3),
  "evidenceId"            TEXT,
  "version"               INTEGER                 NOT NULL DEFAULT 0,
  "createdAt"             TIMESTAMP(3)            NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             TIMESTAMP(3)            NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supplier_invoices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supplier_invoices_amounts" CHECK ("subtotal" >= 0 AND "tax" >= 0 AND "total" = "subtotal" + "tax"),
  CONSTRAINT "supplier_invoices_approver_not_recorder" CHECK ("approvedByUid" IS NULL OR "approvedByUid" <> "recordedByUid"),
  CONSTRAINT "supplier_invoices_approved_has_approver" CHECK ("status" NOT IN ('APPROVED', 'PAID') OR "approvedByUid" IS NOT NULL),
  CONSTRAINT "supplier_invoices_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "supplier_invoices_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "supplier_invoices_goodsReceiptId_fkey" FOREIGN KEY ("goodsReceiptId") REFERENCES "goods_receipts" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "supplier_invoices_evidenceId_fkey" FOREIGN KEY ("evidenceId") REFERENCES "financial_evidence" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- UQ-23
CREATE UNIQUE INDEX IF NOT EXISTS "supplier_invoices_number_key"
  ON "supplier_invoices" ("supplierId", "invoiceNumberNormalized") WHERE "status" <> 'VOID';
CREATE INDEX IF NOT EXISTS "supplier_invoices_status_idx" ON "supplier_invoices" ("status");
CREATE INDEX IF NOT EXISTS "supplier_invoices_purchaseOrderId_idx" ON "supplier_invoices" ("purchaseOrderId");

CREATE TABLE IF NOT EXISTS "supplier_invoice_lines" (
  "id"                  TEXT          NOT NULL,
  "supplierInvoiceId"   TEXT          NOT NULL,
  "purchaseOrderLineId" TEXT,
  "description"         TEXT          NOT NULL,
  "quantity"            DECIMAL(12,2) NOT NULL,
  "unitPrice"           DECIMAL(12,2) NOT NULL,
  "lineTotal"           DECIMAL(12,2) NOT NULL,
  CONSTRAINT "supplier_invoice_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supplier_invoice_lines_amounts" CHECK ("quantity" > 0 AND "unitPrice" >= 0 AND "lineTotal" >= 0),
  CONSTRAINT "supplier_invoice_lines_supplierInvoiceId_fkey" FOREIGN KEY ("supplierInvoiceId") REFERENCES "supplier_invoices" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "supplier_invoice_lines_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId") REFERENCES "purchase_order_lines" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "supplier_invoice_lines_supplierInvoiceId_idx" ON "supplier_invoice_lines" ("supplierInvoiceId");
CREATE INDEX IF NOT EXISTS "supplier_invoice_lines_purchaseOrderLineId_idx" ON "supplier_invoice_lines" ("purchaseOrderLineId");

-- The expense an approved invoice created. One expense per invoice.
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "supplierInvoiceId" TEXT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'expenses_supplierInvoiceId_fkey' AND conrelid = to_regclass('"expenses"')) THEN
    ALTER TABLE "expenses" ADD CONSTRAINT "expenses_supplierInvoiceId_fkey"
      FOREIGN KEY ("supplierInvoiceId") REFERENCES "supplier_invoices" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "expenses_supplierInvoiceId_key" ON "expenses" ("supplierInvoiceId") WHERE "supplierInvoiceId" IS NOT NULL;

-- An invoice is never deleted (void it). Once approved, what it bills and who billed cannot change; its lines cannot change once it has
-- left RECEIVED.
CREATE OR REPLACE FUNCTION supplier_invoices_keep() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'supplier_invoices rows are never deleted; void the invoice instead' USING ERRCODE = '55000';
  END IF;
  IF OLD."status" IN ('APPROVED', 'PAID') AND (
       NEW."supplierId" <> OLD."supplierId" OR NEW."subtotal" <> OLD."subtotal" OR NEW."tax" <> OLD."tax" OR NEW."total" <> OLD."total"
    OR NEW."invoiceNumber" <> OLD."invoiceNumber" OR NEW."purchaseOrderId" IS DISTINCT FROM OLD."purchaseOrderId") THEN
    RAISE EXCEPTION 'supplier_invoices: an approved invoice cannot be changed; void it and record a new one' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "supplier_invoices_keep_trg" ON "supplier_invoices";
CREATE TRIGGER "supplier_invoices_keep_trg" BEFORE UPDATE OR DELETE ON "supplier_invoices"
  FOR EACH ROW EXECUTE FUNCTION supplier_invoices_keep();

CREATE OR REPLACE FUNCTION supplier_invoice_lines_keep() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_status "SupplierInvoiceStatus";
BEGIN
  SELECT i."status" INTO parent_status FROM "supplier_invoices" i WHERE i."id" = COALESCE(OLD."supplierInvoiceId", NEW."supplierInvoiceId");
  IF parent_status IS DISTINCT FROM 'RECEIVED' THEN
    RAISE EXCEPTION 'supplier_invoice_lines: the lines of an invoice cannot change once it has been matched' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "supplier_invoice_lines_keep_trg" ON "supplier_invoice_lines";
CREATE TRIGGER "supplier_invoice_lines_keep_trg" BEFORE UPDATE OR DELETE ON "supplier_invoice_lines"
  FOR EACH ROW EXECUTE FUNCTION supplier_invoice_lines_keep();

-- Supplier payment details (X-46).
CREATE TABLE IF NOT EXISTS "supplier_payment_details" (
  "id"               TEXT                          NOT NULL,
  "supplierId"       TEXT                          NOT NULL,
  "method"           "PaymentMethod"               NOT NULL,
  "providerName"     TEXT                          NOT NULL,
  "accountName"      TEXT                          NOT NULL,
  "accountNumberEnc" TEXT                          NOT NULL,
  "last4"            TEXT                          NOT NULL,
  "fingerprint"      TEXT                          NOT NULL,
  "status"           "SupplierPaymentDetailStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
  "createdByUid"     TEXT                          NOT NULL,
  "approvedByUid"    TEXT,
  "approvedAt"       TIMESTAMP(3),
  "retiredByUid"     TEXT,
  "retiredAt"        TIMESTAMP(3),
  "createdAt"        TIMESTAMP(3)                  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supplier_payment_details_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supplier_payment_details_approver_not_creator" CHECK ("approvedByUid" IS NULL OR "approvedByUid" <> "createdByUid"),
  CONSTRAINT "supplier_payment_details_active_has_approver" CHECK ("status" <> 'ACTIVE' OR "approvedByUid" IS NOT NULL),
  CONSTRAINT "supplier_payment_details_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "supplier_payment_details_fingerprint_key"
  ON "supplier_payment_details" ("supplierId", "fingerprint") WHERE "status" <> 'RETIRED';
CREATE INDEX IF NOT EXISTS "supplier_payment_details_supplierId_idx" ON "supplier_payment_details" ("supplierId");

COMMIT;
