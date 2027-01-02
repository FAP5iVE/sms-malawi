-- Student 360 SIS-2.1: the placement ledger. Additive only: two new types and one new table.
-- No history is backfilled (D-02). A student who already has a class and no open row is
-- repaired once by the reconcile action on the Data checks page.

-- CreateEnum
CREATE TYPE "EnrollmentStartReason" AS ENUM ('ADMISSION', 'PROMOTION', 'REPEAT', 'CLASS_CHANGE', 'REACTIVATION', 'CORRECTION');

-- CreateEnum
CREATE TYPE "EnrollmentEndReason" AS ENUM ('PROMOTED', 'REPEATED', 'CLASS_CHANGE', 'EXITED', 'GRADUATED', 'CORRECTION');

-- CreateTable
CREATE TABLE "student_enrollments" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "classId" TEXT NOT NULL,
    "academicYear" TEXT NOT NULL,
    "form" INTEGER NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "startReason" "EnrollmentStartReason" NOT NULL,
    "endReason" "EnrollmentEndReason",
    "exitReason" "ExitReason",
    "exitNote" TEXT,
    "exitSnapshot" JSONB,
    "createdByUid" TEXT NOT NULL,
    "endedByUid" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "student_enrollments_studentId_startDate_idx" ON "student_enrollments"("studentId", "startDate");

-- CreateIndex
CREATE INDEX "student_enrollments_classId_idx" ON "student_enrollments"("classId");

-- CreateIndex
CREATE INDEX "student_enrollments_academicYear_idx" ON "student_enrollments"("academicYear");

-- AddForeignKey
ALTER TABLE "student_enrollments" ADD CONSTRAINT "student_enrollments_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_enrollments" ADD CONSTRAINT "student_enrollments_classId_fkey" FOREIGN KEY ("classId") REFERENCES "classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Rules Prisma cannot express, written by hand.
-- A student is in at most one class at a time.
CREATE UNIQUE INDEX "student_enrollments_one_open_per_student" ON "student_enrollments"("studentId") WHERE "endDate" IS NULL;

ALTER TABLE "student_enrollments" ADD CONSTRAINT "student_enrollments_dates_check"
    CHECK ("endDate" IS NULL OR "endDate" >= "startDate");

ALTER TABLE "student_enrollments" ADD CONSTRAINT "student_enrollments_end_pair_check"
    CHECK (("endDate" IS NULL) = ("endReason" IS NULL));

ALTER TABLE "student_enrollments" ADD CONSTRAINT "student_enrollments_exit_reason_check"
    CHECK ("exitReason" IS NULL OR "endReason" = 'EXITED');
