-- Student 360 SIS-2.1b: a student has at most one primary guardian card.
--
-- This statement fails, and the deploy stops with the previous release still serving, if a
-- student already has two primary cards. The Data checks page lists them (IC-10). To check
-- beforehand:
--   SELECT "studentId" FROM "student_guardians" WHERE "isPrimary" GROUP BY "studentId" HAVING count(*) > 1;

-- CreateIndex
CREATE UNIQUE INDEX "student_guardians_one_primary" ON "student_guardians"("studentId") WHERE "isPrimary";
