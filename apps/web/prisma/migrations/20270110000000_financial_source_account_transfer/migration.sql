-- Finance Hardening Plan P7-01 (Part 3 §4.1, §13; PR-26): an account transfer as a source of money events.
--
-- Adds the value ACCOUNT_TRANSFER to "FinancialSourceType" (the register TYPE of the same name already exists). It is
-- alone in its own migration because PostgreSQL does not let a new enum value be used in the transaction that adds it.
--
-- EXPAND ONLY: one enum value. The previous version of the application never writes it. It appears only on the
-- register row and journal entry of a transfer between two payment accounts, which only the new version with
-- finance.v2.reconciliation on can make. Safe to run twice. One transaction.

BEGIN;

ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'ACCOUNT_TRANSFER';

COMMIT;
