-- Finance Hardening Plan P7-02 (Part 3 §4.1, §13; PR-27, PR-30): a reconciliation adjustment as a source of money events.
--
-- Adds the value RECONCILIATION to "FinancialSourceType" (the register TYPE RECONCILIATION_ADJUSTMENT already exists).
-- It is alone in its own migration because PostgreSQL does not let a new enum value be used in the transaction that
-- adds it.
--
-- EXPAND ONLY: one enum value. The previous version of the application never writes it. It appears only on a bank
-- charge or an unidentified receipt booked from a statement, which only the new version with
-- finance.v2.reconciliation on can make. Safe to run twice. One transaction.

BEGIN;

ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'RECONCILIATION';

COMMIT;
