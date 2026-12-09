-- Finance Hardening Plan P6-01 (M10; Part 3 SM-12): a library fine raised in error can be cancelled.
--
-- Adds the value CANCELLED to "FineStatus". Alone in its own migration for the same reason as PARTIALLY_PAID.
--
-- EXPAND ONLY: one enum value. The previous version of the application never writes it, and it appears only after an
-- approved cancellation made by the new version. The previous version cannot read a fine that carries it.
-- Safe to run twice. One transaction.

BEGIN;

ALTER TYPE "FineStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

COMMIT;
