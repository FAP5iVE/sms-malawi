-- Finance Hardening Plan P8-05 / P8-06 (fixed assets, inventory valuation): sources of money events.
--
-- Adds three values to "FinancialSourceType": FIXED_ASSET (a capitalisation or a disposal), DEPRECIATION_RUN (one month's
-- depreciation) and STOCK_MOVEMENT (a valued stock receipt, issue or write-off). The register TYPES they use
-- (ASSET_CAPITALISATION, ASSET_DEPRECIATION, ASSET_DISPOSAL, INVENTORY_ADJUSTMENT) already exist.
--
-- Alone in its own migration because PostgreSQL does not let a new enum value be used in the transaction that adds it.
-- EXPAND ONLY: three enum values. The previous version of the application never writes them. Safe to run twice.

BEGIN;

ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'FIXED_ASSET';
ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'DEPRECIATION_RUN';
ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'STOCK_MOVEMENT';

COMMIT;
