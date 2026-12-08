-- Finance Hardening Plan P5-02 and P5-06 (UQ-18; PR-20 to PR-22): two new enum values.
--
--   "PayrollStatus"       VOIDED      a wrong payroll run is voided and kept, never deleted; a new version may then be run.
--   "FinancialSourceType" STAFF_LOAN  the register source of a staff loan's disbursement, repayments and write-off.
--
-- They are alone in this migration because PostgreSQL does not let a new enum value be used in the transaction that
-- adds it. The next migrations use them.
--
-- EXPAND ONLY: two enum values. The previous version of the application never writes them and cannot read a row that
-- carries them, but no such row exists until the new version voids a run or disburses a loan. Safe to run twice.
-- One transaction.

BEGIN;

ALTER TYPE "PayrollStatus" ADD VALUE IF NOT EXISTS 'VOIDED';
ALTER TYPE "FinancialSourceType" ADD VALUE IF NOT EXISTS 'STAFF_LOAN';

COMMIT;
