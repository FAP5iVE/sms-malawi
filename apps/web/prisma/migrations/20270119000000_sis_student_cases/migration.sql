-- Student 360 SIS-5.1: student cases. Additive only: three new types and two new tables.
-- No history is backfilled.

-- CreateEnum
CREATE TYPE "CaseDomain" AS ENUM ('ACADEMIC', 'ATTENDANCE', 'FEES', 'LIBRARY', 'WELFARE', 'OTHER');

-- CreateEnum
CREATE TYPE "CaseSource" AS ENUM ('RISK_ALERT', 'MANUAL');

-- CreateEnum
CREATE TYPE "CaseStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'CLOSED');

-- CreateTable
CREATE TABLE "student_cases" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "domain" "CaseDomain" NOT NULL,
    "source" "CaseSource" NOT NULL,
    "status" "CaseStatus" NOT NULL DEFAULT 'OPEN',
    "title" TEXT NOT NULL,
    "ownerUid" TEXT NOT NULL,
    "openedByUid" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueDate" DATE,
    "closedAt" TIMESTAMP(3),
    "closedByUid" TEXT,
    "outcome" TEXT,
    "riskSnapshot" JSONB,
    "academicYear" TEXT NOT NULL,
    "term" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_case_notes" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "authorUid" TEXT NOT NULL,
    "authorRole" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_case_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "student_cases_studentId_status_idx" ON "student_cases"("studentId", "status");

-- CreateIndex
CREATE INDEX "student_cases_ownerUid_status_idx" ON "student_cases"("ownerUid", "status");

-- CreateIndex
CREATE INDEX "student_case_notes_caseId_createdAt_idx" ON "student_case_notes"("caseId", "createdAt");

-- AddForeignKey
ALTER TABLE "student_cases" ADD CONSTRAINT "student_cases_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_case_notes" ADD CONSTRAINT "student_case_notes_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "student_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Rules Prisma cannot express, written by hand.
-- One case per student and domain may be open or in progress.
CREATE UNIQUE INDEX "student_cases_one_open_per_domain" ON "student_cases"("studentId", "domain") WHERE "status" <> 'CLOSED';
