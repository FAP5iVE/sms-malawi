# Runbook: retention (redact, anonymise, delete)

Student 360 SIS-7.3, policy D-22. **Nothing is removed automatically.** A person runs these steps, from what the
Retention review page (`/monitoring/retention`) lists. The periods are the ones in the privacy notice, section 10;
if one changes, change the other, the report service and `retention-redact.sql` together.

## When the first run is due

| Rule | First date anything can be due |
|---|---|
| Refused applications | the first decision to refuse, plus 12 months |
| Support needs, welfare, cases, guardian details, portal logins | the first leaving or graduation date, plus 2 years |

Find those two dates (read-only):

```sql
SELECT min(COALESCE("reviewedAt", "updatedAt")) + interval '12 months' AS first_application_due
FROM "applications" WHERE "status" = 'DENIED';

SELECT min(d) + interval '2 years' AS first_leaver_due FROM (
  SELECT "exitDate" AS d FROM "students" WHERE "status" = 'ARCHIVED'
  UNION ALL
  SELECT e."endDate" FROM "student_enrollments" e WHERE e."endReason" = 'GRADUATED'
  UNION ALL
  SELECT y."createdAt" FROM "student_year_outcomes" y WHERE y."outcome" = 'GRADUATED'
) left_dates;
```

Then open the Retention review once a year, at the start of the academic year.

## Before

1. Open `/monitoring/retention` and save what it lists (counts per rule).
2. Settle anything marked **decide**:
   - an application never decided: decide it in Applications, or leave it. Refusing it starts its 12 months today.
   - a student with no leaving date: correct the record (Data checks lists them too).
3. Have the head of school approve the counts, in writing.
4. Take a backup (`docs/finance-hardening/runbooks/backup-and-freeze.md`, backup steps) and run the whole procedure
   on a Neon branch of production first.

## 1. Close portal accounts (Firebase console)

Do this first: a parent's details are not cleared while a portal account is open on them.

**Students who left without graduating.** List them:

```sql
SELECT "registrationNo", "firebaseUid" FROM "students"
WHERE "status" = 'ARCHIVED' AND "firebaseUid" IS NOT NULL AND "exitDate" <= now() - interval '2 years';
```

Delete each account in the Firebase console (Authentication, search by UID). Do not delete a graduate's account.
Then, only for the accounts you deleted:

```sql
UPDATE "students" SET "firebaseUid" = NULL WHERE "firebaseUid" IN ('<uid>', '<uid>');
```

**Parents whose every child left or graduated 2 years ago or more and owes no fees.** List them:

```sql
WITH gone AS (
  SELECT s."id" FROM "students" s
  WHERE (CASE
           WHEN s."status" = 'ARCHIVED' THEN s."exitDate"
           WHEN s."status" = 'GRADUATED' THEN COALESCE(
             (SELECT max(e."endDate") FROM "student_enrollments" e WHERE e."studentId" = s."id" AND e."endReason" = 'GRADUATED'),
             (SELECT max(y."createdAt") FROM "student_year_outcomes" y WHERE y."studentId" = s."id" AND y."outcome" = 'GRADUATED'))
         END) <= now() - interval '2 years'
    AND NOT EXISTS (SELECT 1 FROM "invoices" i WHERE i."studentId" = s."id" AND i."status" <> 'VOID' AND i."balance" > 0))
SELECT p."fullName", p."firebaseUid" FROM "guardian_profiles" p
WHERE p."firebaseUid" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "guardian_links" l WHERE l."profileId" = p."id")
  AND NOT EXISTS (
    SELECT 1 FROM "guardian_links" l WHERE l."profileId" = p."id" AND l."studentId" NOT IN (SELECT "id" FROM gone));
```

Delete each account in the Firebase console, then only for those:

```sql
UPDATE "guardian_profiles" SET "firebaseUid" = NULL WHERE "firebaseUid" IN ('<uid>', '<uid>');
```

## 2. Redact and anonymise (database)

`retention-redact.sql` opens a transaction and does not commit.

```bash
psql "$DIRECT_URL" -v ON_ERROR_STOP=1
\i apps/web/docs/student-360/runbooks/retention-redact.sql
```

Check each `UPDATE n` against what the review listed, then type `COMMIT;` (or `ROLLBACK;` to change nothing).
Open the review again: everything except held guardian details and undecided applications should show nothing due.

What stays, on purpose: the student's identity, class history, results, outcomes and transcripts; that a support
need or case existed, with its type, dates and outcome type; a parent who still has a child in school; all finance
records and audit entries.

### The history tables (Historical Continuity)

The Retention review lists these beside the Student 360 rules. The script above covers them; there is no separate step.

| Table | Rule | What the script does |
|---|---|---|
| `attendance_corrections` | 2 years after exit or graduation | removes the typed note; the dates, marks, reason code and who corrected stay |
| `student_identity_revisions` | with guardian details: 2 years, and no fees owed | removes the old and new values; which fields changed, when and by whom stays |
| `student_support_needs` | 2 years after exit or graduation | removes the accommodation, device and end reason; the type and dates stay |
| `term_result_revisions` | permanent academic record | nothing |
| `student_documents` | permanent academic record | nothing |
| `academic_policy_revisions` | school configuration | nothing |
| `academic_terms` | school configuration | nothing |

## 3. After

Record the date, who ran it, the counts and who approved it, and keep that with the school's records.

## Not covered

- The "Redacted" title, note or name is what marks a record as cleared. Do not type that word into these fields for
  any other reason.
- Audit entries can hold old values inside their details. They follow the finance and audit rule and are not edited.
- Backups keep the old values until they expire under the backup schedule.
