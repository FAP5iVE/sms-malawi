-- Student 360: how a closed case ended, as a fixed value. Retention clears the written outcome and keeps this.
-- Additive: cases closed before this change have no type.
CREATE TYPE "CaseOutcomeType" AS ENUM ('RESOLVED', 'IMPROVED', 'NO_CHANGE', 'REFERRED', 'STUDENT_LEFT');

ALTER TABLE "student_cases" ADD COLUMN "outcomeType" "CaseOutcomeType";
