-- Finance Hardening Plan P3 follow-up (I-159, INV-23): keep an instalment plan in step with its invoice.
--
-- When an invoice changes after its plan was made (credit note, added fee, late penalty, void), the instalments that are
-- not yet paid are re-sized so that what is still owed on them equals the invoice balance. An instalment that is no longer
-- needed is deleted when it never had money on it; if it has allocation history (which is never deleted) its amount becomes 0
-- and it shows as PAID, "cleared by an adjustment". That needs the amount CHECK to allow 0.
--
-- Only the amount CHECK changes: `amount > 0` becomes `amount >= 0`. Everything else about the row rules stays. No data changes.
-- Safe to run twice. One transaction.

BEGIN;

ALTER TABLE "installments" DROP CONSTRAINT IF EXISTS "installments_paid_range_chk";
ALTER TABLE "installments" ADD CONSTRAINT "installments_paid_range_chk"
  CHECK ("amount" >= 0 AND "paidAmount" >= 0 AND "paidAmount" <= "amount") NOT VALID;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "installments" WHERE NOT ("amount" >= 0 AND "paidAmount" >= 0 AND "paidAmount" <= "amount")) THEN
    ALTER TABLE "installments" VALIDATE CONSTRAINT "installments_paid_range_chk";
  ELSE
    RAISE NOTICE 'installments_paid_range_chk left NOT VALID: some instalments have a negative amount or a paid amount outside 0..amount. Repair them (P9), then validate.';
  END IF;
END $$;

COMMIT;
