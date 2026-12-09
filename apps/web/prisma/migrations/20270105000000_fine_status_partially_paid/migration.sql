-- Finance Hardening Plan P6-01 (M10; Part 3 SM-12): a library fine can be part paid.
--
-- Adds the value PARTIALLY_PAID to "FineStatus". It is alone in its own migration because PostgreSQL does not let a new
-- enum value be used in the transaction that adds it.
--
-- EXPAND ONLY: one enum value. The previous version of the application never writes it, and it appears only after a
-- part payment made by the new version with finance.v2.fines on. The previous version cannot read a fine that carries it.
-- Safe to run twice. One transaction.

BEGIN;

ALTER TYPE "FineStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_PAID';

COMMIT;
