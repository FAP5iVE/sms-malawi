-- Finance Hardening Plan P3 (receivables): new enum values the later P3 migrations and the application use.
--
--   InvoiceStatus         VOID      an invoice cancelled by an approved void (Part 3 §8.1)
--   InstallmentStatus     PARTIAL   an instalment that is part paid (Part 3 §8.7)
--   FinancialSourceType   CREDIT_APPLICATION, REFUND, SPONSOR_PAYMENT   the register sources of P3-04, P3-07, P3-08
--
-- They are alone in this migration because PostgreSQL does not let a new enum value be used in the transaction that
-- adds it; every later P3 migration may use them.
--
-- EXPAND ONLY: enum values. The previous version of the application never writes them. Safe to run twice. One transaction.

BEGIN;

ALTER TYPE "InvoiceStatus"       ADD VALUE IF NOT EXISTS 'VOID';
ALTER TYPE "InstallmentStatus"   ADD VALUE IF NOT EXISTS 'PARTIAL';
ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'CREDIT_APPLICATION';
ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'REFUND';
ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'SPONSOR_PAYMENT';

COMMIT;
