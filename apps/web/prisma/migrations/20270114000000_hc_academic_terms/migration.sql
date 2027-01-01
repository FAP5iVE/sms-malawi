-- Historical Continuity HC-1.1: term dates per academic year (decision HD-08).
--
-- EXPAND ONLY. One new table; no existing table or row changes. Code that does not know the table is unaffected.
-- Dated after 20270113020000 (finance P8-06), the latest migration on main when this was written.
-- The CHECK constraints repeat the rules the service enforces, so no other writer can break them.

CREATE TABLE IF NOT EXISTS "academic_terms" (
    "id" TEXT NOT NULL,
    "academicYear" TEXT NOT NULL,
    "term" INTEGER NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "academic_terms_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "academic_terms_term_check" CHECK ("term" IN (1, 2, 3)),
    CONSTRAINT "academic_terms_range_check" CHECK ("startDate" < "endDate")
);

CREATE UNIQUE INDEX IF NOT EXISTS "academic_terms_academicYear_term_key" ON "academic_terms"("academicYear", "term");
