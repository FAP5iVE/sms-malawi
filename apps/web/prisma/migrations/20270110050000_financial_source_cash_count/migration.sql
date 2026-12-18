-- Finance Hardening Plan P7-04 (Part 3 §4.1, §13; PR-30): a cash count's variance as a source of money events.
--
-- Adds the value CASH_COUNT to "FinancialSourceType" (the register TYPE RECONCILIATION_ADJUSTMENT already exists).
-- It is alone in its own migration because PostgreSQL does not let a new enum value be used in the transaction that
-- adds it.
--
-- EXPAND ONLY: one enum value. The previous version of the application never writes it. It appears only when High Rank
-- approves the variance of a cash count, which only the new version with finance.v2.reconciliation on can do.
-- Safe to run twice. One transaction.

BEGIN;

ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'CASH_COUNT';

COMMIT;
