-- Finance Hardening Plan P2-06 (A2-§5; PR-28): the register can record an opening balance.
--
-- Adds the value OPENING_BALANCE to "FinancialSourceType". It is alone in its own migration because PostgreSQL does not
-- let a new enum value be used in the transaction that adds it.
--
-- EXPAND ONLY: one enum value. The previous version of the application never writes it. It cannot read a register or
-- journal row that carries it, but no such row exists until someone approves an opening balance with the new version.
-- Safe to run twice. One transaction.

BEGIN;

ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'OPENING_BALANCE';

COMMIT;
