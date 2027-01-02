-- Student 360 SIS-7.3: clears what has passed its retention period (docs/student-360/runbooks/retention.md).
-- It opens a transaction and does NOT commit. Run it inside psql with \i, check the counts, then type COMMIT or
-- ROLLBACK. Run non-interactively with -f it changes nothing, because the open transaction is thrown away.
-- The rules here must stay the same as services/retentionReportService.ts; retentionReport.itest.ts runs this file.

BEGIN;

CREATE TEMP TABLE retention_run ON COMMIT DROP AS SELECT now()::timestamp(3) AS at;

-- Students who left (archived) or graduated 24 months ago or more.
CREATE TEMP TABLE retention_students ON COMMIT DROP AS
SELECT s."id"
FROM "students" s, retention_run r
WHERE (CASE
         WHEN s."status" = 'ARCHIVED' THEN s."exitDate"
         WHEN s."status" = 'GRADUATED' THEN COALESCE(
           (SELECT max(e."endDate") FROM "student_enrollments" e WHERE e."studentId" = s."id" AND e."endReason" = 'GRADUATED'),
           (SELECT max(y."createdAt") FROM "student_year_outcomes" y WHERE y."studentId" = s."id" AND y."outcome" = 'GRADUATED'))
       END) <= r.at - interval '24 months';

-- Of those, the ones who owe no fees. Guardian details of the others are kept until the fees are settled.
CREATE TEMP TABLE retention_contacts ON COMMIT DROP AS
SELECT d."id" FROM retention_students d
WHERE NOT EXISTS (
  SELECT 1 FROM "invoices" i WHERE i."studentId" = d."id" AND i."status" <> 'VOID' AND i."balance" > 0);

SELECT (SELECT count(*) FROM retention_students) AS students_past_period,
       (SELECT count(*) FROM retention_contacts) AS of_which_guardian_details_due;

-- ── Support needs, welfare and cases: written details only ──

UPDATE "student_support_needs" SET "accommodation" = NULL, "assistiveDevice" = NULL, "endedReason" = NULL
WHERE "studentId" IN (SELECT "id" FROM retention_students)
  AND ("accommodation" IS NOT NULL OR "assistiveDevice" IS NOT NULL OR "endedReason" IS NOT NULL);

UPDATE "students" SET "vulnerabilityNote" = NULL, "medicalAlert" = NULL, "exitNote" = NULL
WHERE "id" IN (SELECT "id" FROM retention_students)
  AND ("vulnerabilityNote" IS NOT NULL OR "medicalAlert" IS NOT NULL OR "exitNote" IS NOT NULL);

UPDATE "student_enrollments" SET "exitNote" = NULL
WHERE "studentId" IN (SELECT "id" FROM retention_students) AND "exitNote" IS NOT NULL;

-- On the application, each support need keeps its type; only the written details are taken out.
UPDATE "applications" a SET "vulnerabilityNote" = NULL, "medicalAlert" = NULL,
  "supportNeeds" = CASE WHEN jsonb_typeof(a."supportNeeds") = 'array' THEN
      (SELECT jsonb_agg(CASE WHEN jsonb_typeof(n) = 'object' THEN n - 'accommodation' - 'assistiveDevice' ELSE n END)
       FROM jsonb_array_elements(a."supportNeeds") n)
    ELSE a."supportNeeds" END
WHERE a."convertedStudentId" IN (SELECT "id" FROM retention_students)
  AND (a."vulnerabilityNote" IS NOT NULL OR a."medicalAlert" IS NOT NULL OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(a."supportNeeds") = 'array' THEN a."supportNeeds" ELSE '[]'::jsonb END) n
    WHERE COALESCE(n->>'accommodation', '') <> '' OR COALESCE(n->>'assistiveDevice', '') <> ''));

-- The case, its domain, dates and outcome type stay: that support was given, and how it ended.
UPDATE "student_cases" SET "title" = 'Redacted', "riskSnapshot" = NULL,
  "outcome" = CASE WHEN "outcome" IS NULL THEN NULL ELSE 'Redacted' END
WHERE "studentId" IN (SELECT "id" FROM retention_students)
  AND ("title" <> 'Redacted' OR "riskSnapshot" IS NOT NULL OR "outcome" <> 'Redacted');

UPDATE "student_case_notes" SET "body" = 'Redacted'
WHERE "caseId" IN (SELECT c."id" FROM "student_cases" c WHERE c."studentId" IN (SELECT "id" FROM retention_students))
  AND "body" <> 'Redacted';

UPDATE "attendance_corrections" SET "reasonText" = NULL
WHERE "studentId" IN (SELECT "id" FROM retention_students) AND "reasonText" IS NOT NULL;

-- ── Parent and guardian contact details ──

UPDATE "student_guardians"
SET "fullName" = 'Redacted', "phone" = 'Redacted', "altPhone" = NULL, "email" = NULL, "address" = NULL, "nrbNumber" = NULL
WHERE "studentId" IN (SELECT "id" FROM retention_contacts) AND "fullName" <> 'Redacted';

UPDATE "students" SET "guardianName" = 'Redacted', "guardianPhone" = 'Redacted'
WHERE "id" IN (SELECT "id" FROM retention_contacts) AND "guardianName" <> 'Redacted';

UPDATE "applications"
SET "guardianName" = 'Redacted', "guardianPhone" = 'Redacted', "guardianEmail" = NULL, "guardianAddress" = NULL
WHERE "convertedStudentId" IN (SELECT "id" FROM retention_contacts) AND "guardianName" <> 'Redacted';

-- The parent portal's copies. On the links of these children: the copy of the contact card and the typed notes.
UPDATE "guardian_links" SET "verifiedSnapshot" = NULL, "relationshipNote" = NULL, "statusReason" = NULL
WHERE "studentId" IN (SELECT "id" FROM retention_contacts)
  AND (COALESCE("verifiedSnapshot"->>'fullName', 'Redacted') <> 'Redacted'
       OR "relationshipNote" IS NOT NULL OR "statusReason" IS NOT NULL);

-- A parent's own profile is cleared when every child on it is past the period and owes nothing, and no portal
-- account is open on it (runbook step 1 closes those first). A sibling still in school keeps it.
CREATE TEMP TABLE retention_profiles ON COMMIT DROP AS
SELECT p."id" FROM "guardian_profiles" p
WHERE p."firebaseUid" IS NULL
  AND EXISTS (SELECT 1 FROM "guardian_links" l WHERE l."profileId" = p."id")
  AND NOT EXISTS (
    SELECT 1 FROM "guardian_links" l
    WHERE l."profileId" = p."id" AND l."studentId" NOT IN (SELECT "id" FROM retention_contacts));

UPDATE "guardian_profiles"
SET "fullName" = 'Redacted', "normalizedName" = 'redacted', "nationalId" = NULL, "updatedAt" = (SELECT at FROM retention_run)
WHERE "id" IN (SELECT "id" FROM retention_profiles) AND ("fullName" <> 'Redacted' OR "nationalId" IS NOT NULL);

-- The row id keeps the cleared values apart: a profile may not hold the same value twice.
UPDATE "guardian_contacts"
SET "value" = 'Redacted', "normalizedValue" = 'redacted:' || "id", "verification" = 'UNVERIFIED', "verifiedAt" = NULL,
  "updatedAt" = (SELECT at FROM retention_run)
WHERE "profileId" IN (SELECT "id" FROM retention_profiles) AND "value" <> 'Redacted';

UPDATE "guardian_link_requests" SET "note" = NULL, "reviewNote" = NULL
WHERE "profileId" IN (SELECT "id" FROM retention_profiles) AND ("note" IS NOT NULL OR "reviewNote" IS NOT NULL);

-- Earlier identity and contact values (Historical Continuity): which fields changed, when and by whom stays.
UPDATE "student_identity_revisions" SET "before" = NULL, "after" = NULL, "redactedAt" = (SELECT at FROM retention_run)
WHERE "studentId" IN (SELECT "id" FROM retention_contacts) AND "redactedAt" IS NULL;

-- ── Refused applications, 12 months after the decision: anonymise ──
-- Sex, district, nationality, form applied for and the year of birth stay, for admissions statistics.

UPDATE "applications" a SET
  "firstName" = 'Redacted', "lastName" = 'Redacted', "otherNames" = NULL,
  "dateOfBirth" = date_trunc('year', a."dateOfBirth"),
  "village" = NULL, "traditionalAuthority" = NULL, "religion" = NULL, "homeLanguage" = NULL, "nrbNumber" = NULL,
  "physicalAddress" = NULL, "address" = NULL, "email" = NULL, "phone" = NULL,
  "previousSchool" = NULL, "reasonForTransfer" = NULL,
  "orphanStatus" = 'UNKNOWN', "isVulnerable" = false, "vulnerabilityNote" = NULL, "medicalAlert" = NULL,
  "supportNeeds" = NULL, "notes" = NULL,
  "guardianName" = 'Redacted', "guardianPhone" = 'Redacted', "guardianEmail" = NULL, "guardianAddress" = NULL
FROM retention_run r
WHERE a."status" = 'DENIED' AND COALESCE(a."reviewedAt", a."updatedAt") <= r.at - interval '12 months'
  AND NOT (a."firstName" = 'Redacted' AND a."lastName" = 'Redacted');
