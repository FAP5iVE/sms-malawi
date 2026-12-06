-- Finance Hardening Plan P2-07 (X-25, X-26): invoice numbers come from a counter.
--
-- The application takes the next number of ("INV", opening year) from "sequence_counters" inside the transaction that
-- creates the invoice, so two invoices never get the same number and an invoice that is not saved gives its number back.
--
--   backfill   each year's counter starts after the highest INV-YYYY-n already in use (never moved backwards);
--   trigger    any invoice inserted with such a number, by any writer, moves the counter past it. This covers the
--              previous version of the application (which reads the highest number and adds one) and seed scripts.
--
-- EXPAND ONLY: rows in an existing table, one function and one trigger. The previous version of the application keeps
-- working. Safe to run twice. One transaction. Needs the "sequence_counters" table (migration 20261126130000).

BEGIN;

CREATE OR REPLACE FUNCTION invoices_number_counter() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."invoiceNumber" ~ '^INV-[0-9]{4}-[0-9]{1,9}$' THEN
    INSERT INTO "sequence_counters" AS c ("key", "scope", "nextValue")
    VALUES ('INV', split_part(NEW."invoiceNumber", '-', 2), split_part(NEW."invoiceNumber", '-', 3)::integer + 1)
    ON CONFLICT ("key", "scope") DO UPDATE SET "nextValue" = GREATEST(c."nextValue", EXCLUDED."nextValue");
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "invoices_number_counter_trg" ON "invoices";
CREATE TRIGGER "invoices_number_counter_trg" AFTER INSERT ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION invoices_number_counter();

-- Runs after the trigger exists, so nothing written in between is missed.
INSERT INTO "sequence_counters" AS c ("key", "scope", "nextValue")
SELECT 'INV', split_part("invoiceNumber", '-', 2), max(split_part("invoiceNumber", '-', 3)::integer) + 1
  FROM "invoices"
 WHERE "invoiceNumber" ~ '^INV-[0-9]{4}-[0-9]{1,9}$'
 GROUP BY 2
ON CONFLICT ("key", "scope") DO UPDATE SET "nextValue" = GREATEST(c."nextValue", EXCLUDED."nextValue");

COMMIT;
