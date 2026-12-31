-- [P9-02..05] Historical repair: sources of the money events a repair batch posts.
--
-- Adds two values to "FinancialSourceType": HISTORICAL_REPAIR (a correction, reclassification or attested entry posted by
-- a repair batch; the source id is the repair item) and ACCRUAL_CUTOVER (one opening transition entry of the accrual
-- cutover, PR-33).
--
-- Alone in its own migration because PostgreSQL does not let a new enum value be used in the transaction that adds it.
-- EXPAND ONLY: two enum values. The previous version of the application never writes them. Safe to run twice.

BEGIN;

ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'HISTORICAL_REPAIR';
ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'ACCRUAL_CUTOVER';

COMMIT;
