-- Student 360 SIS-3.1: an application's converted student is a real link.
--
-- A student has at most one application that FIRST admitted them. A returnee's later application may point at the
-- same student (SIS-3.5 reactivates the old record), and is marked admissionType = 'RETURNEE', so it is outside
-- the unique index.
--
-- These statements fail, and the deploy stops with the previous release still serving, if existing rows are wrong.
-- Run both checks BEFORE deploying; each must return no rows:
--   SELECT "convertedStudentId", count(*) FROM applications
--    WHERE "convertedStudentId" IS NOT NULL AND "admissionType" IS DISTINCT FROM 'RETURNEE'
--    GROUP BY 1 HAVING count(*) > 1;
--   SELECT a.id, a."convertedStudentId" FROM applications a LEFT JOIN students s ON s.id = a."convertedStudentId"
--    WHERE a."convertedStudentId" IS NOT NULL AND s.id IS NULL;

-- CreateIndex
CREATE INDEX "applications_convertedStudentId_idx" ON "applications"("convertedStudentId");

-- CreateIndex
CREATE UNIQUE INDEX "applications_one_first_admission" ON "applications"("convertedStudentId") WHERE "admissionType" IS DISTINCT FROM 'RETURNEE';

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_convertedStudentId_fkey" FOREIGN KEY ("convertedStudentId") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
