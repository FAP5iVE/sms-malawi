-- Finance Hardening Plan P5-08 (D-23, OQ-12): which payroll run and payslip used a fine-deduction consent.
--
--   fine_deduction_consents  + appliedPayrollRunId, appliedPayslipId, appliedAt   set when a locked run takes the fine
--                              from salary (status USED) and cleared again if that run is rolled back.
--   CHECK: a USED consent names its run and payslip; any other status names none.
--
-- The channel is still OFF (nothing writes these columns until it is switched on). EXPAND ONLY: three nullable columns
-- and one check. Safe to run twice. One transaction. Needs migration 20261230030000.

BEGIN;

ALTER TABLE "fine_deduction_consents"
  ADD COLUMN IF NOT EXISTS "appliedPayrollRunId" TEXT,
  ADD COLUMN IF NOT EXISTS "appliedPayslipId"    TEXT,
  ADD COLUMN IF NOT EXISTS "appliedAt"           TIMESTAMP(3);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fine_deduction_consents_applied_chk') THEN
    ALTER TABLE "fine_deduction_consents" ADD CONSTRAINT "fine_deduction_consents_applied_chk" CHECK (
      ("status" = 'USED' AND "appliedPayrollRunId" IS NOT NULL AND "appliedPayslipId" IS NOT NULL AND "appliedAt" IS NOT NULL)
      OR ("status" <> 'USED' AND "appliedPayrollRunId" IS NULL AND "appliedPayslipId" IS NULL AND "appliedAt" IS NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "fine_deduction_consents_appliedPayrollRunId_idx" ON "fine_deduction_consents" ("appliedPayrollRunId");

COMMIT;
