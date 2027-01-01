# Part 3 — Data model and lifecycle spec

**Plan only.** The Prisma fragments below are specifications, not applied changes. All migrations are additive, uniquely named, lowercase `migration.sql`, and sort after `20270111000000_period_close_guards` (V-08). Prisma 6.19 cannot express partial unique indexes or CHECKs in `schema.prisma`; they live in the migration SQL (generate with `--create-only`, then edit), as the finance work already does.

## 1. Entities at a glance

| Entity | New / changed | Role |
|---|---|---|
| `StudentEnrollment` | **new** (SIS-2) | Class-placement ledger; stints derived from it |
| `Student` | unchanged columns | `classId`, `status`, `exit*` remain the **current-state projection** |
| `Application` | changed (SIS-3) | `convertedStudentId` gets a unique FK |
| `StudentCase`, `StudentCaseNote` | **new, core** (SIS-5) | Manual intervention log |
| `StudentGuardian` | index only (SIS-2.1b) | One primary per student |
| `sequence_counters` | reused | Key `REG`, scope = year (optional, SIS-3.6) |

Nothing else changes. No column is dropped. No existing reader is repointed except where a task says so.

## 2. `StudentEnrollment` (SIS-2)

```prisma
model StudentEnrollment {
  id            String   @id @default(cuid())
  studentId     String
  student       Student  @relation(fields: [studentId], references: [id], onDelete: Restrict)
  classId       String
  class         Class    @relation(fields: [classId], references: [id], onDelete: Restrict)
  academicYear  String   // copied from the class when the row is written; never recomputed
  form          Int      // copied from the class
  startDate     DateTime @db.Date            // placement covers [startDate, endDate)
  endDate       DateTime? @db.Date           // null = open (current) placement
  startReason   EnrollmentStartReason
  endReason     EnrollmentEndReason?
  exitReason    ExitReason?                  // only when endReason = EXITED; copied so it survives reactivation
  exitNote      String?
  exitSnapshot  Json?                        // clearance snapshot at exit (D-08)
  createdByUid  String
  endedByUid    String?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@index([studentId, startDate])
  @@index([classId])
  @@index([academicYear])
  @@map("student_enrollments")
}

enum EnrollmentStartReason { ADMISSION PROMOTION REPEAT CLASS_CHANGE REACTIVATION CORRECTION }
enum EnrollmentEndReason   { PROMOTED REPEATED CLASS_CHANGE EXITED GRADUATED CORRECTION }
```

Naming follows the repo: PascalCase model, `@@map` plural snake_case, `…Uid` plain strings for Firebase identities, `ExitReason` reused from the existing enum. `Student` gains `enrollments StudentEnrollment[]`, `Class` gains `enrollments StudentEnrollment[]`.

**Migration SQL (added by hand to the generated file):**

```sql
CREATE UNIQUE INDEX student_enrollments_one_open_per_student
  ON student_enrollments ("studentId") WHERE "endDate" IS NULL;

ALTER TABLE student_enrollments ADD CONSTRAINT student_enrollments_dates_check
  CHECK ("endDate" IS NULL OR "endDate" >= "startDate");
ALTER TABLE student_enrollments ADD CONSTRAINT student_enrollments_end_pair_check
  CHECK (("endDate" IS NULL) = ("endReason" IS NULL));
ALTER TABLE student_enrollments ADD CONSTRAINT student_enrollments_exit_reason_check
  CHECK ("exitReason" IS NULL OR "endReason" = 'EXITED');
```

Optional, only if V-09 passes: `EXCLUDE USING gist ("studentId" WITH =, daterange("startDate","endDate",'[)') WITH &&)`. Half-open ranges mean a same-day class change (end = next start) does not overlap.

**Invariants (INV)**

- **INV-E1** A student has at most one open row (DB).
- **INV-E2** If `Student.classId` is not null and the student is ACTIVE or AWAITING_MANEB_RESULTS, exactly one open row exists and its `classId` equals `Student.classId` (service + integrity check IC-03/05).
- **INV-E3** `Student.classId` / `status` / `exit*` are written only by `enrollmentService` and `lifecycleService`, always in the same transaction as the ledger row (X-08).
- **INV-E4** A closed row is never edited except to set `exitSnapshot` within the exit transaction. Corrections append a `CORRECTION` pair.
- **INV-E5** `academicYear` and `form` equal the class's at write time.

**Edge cases decided**

- Student with no class: no open row (allowed today, "No class yet"). An exit for such a student has no row to carry the exit reason; the exit lives on the `Student` columns and the audit entry.
- AWAITING_MANEB_RESULTS: promotion changes status only (`promotionService.ts:590`); the Form 4 placement stays open until the student graduates (end reason `GRADUATED`) or exits.
- Repeat: end `REPEATED`, open `REPEAT` in the next year's class of the same form.
- Reactivation: new row with `REACTIVATION`; earlier rows and their `exitReason` stay.

## 3. Lifecycle state machine (SIS-2.4)

States are the existing `StudentStatus`: ACTIVE, AWAITING_MANEB_RESULTS, GRADUATED, ARCHIVED. Exit reasons are the existing `ExitReason`.

| From → To | Trigger | Guard | Who | Ledger effect |
|---|---|---|---|---|
| (none) → ACTIVE | Admission / create | Class valid (D-05) | admin, high_rank; lower_rank via pending | open `ADMISSION` |
| ACTIVE → ACTIVE (class) | Class change | D-05 policy | `student.edit`; lower_rank via pending | end `CLASS_CHANGE`, open `CLASS_CHANGE` |
| ACTIVE → ACTIVE (next year) | Promotion / repeat | Promotion commit, drift-free | promotion run | end `PROMOTED`/`REPEATED`, open `PROMOTION`/`REPEAT` |
| ACTIVE → AWAITING_MANEB_RESULTS | Promotion of final form | Promotion commit | promotion run | none (placement stays open) |
| AWAITING_MANEB_RESULTS → GRADUATED | Results in / manual | `StudentYearOutcome` row set to GRADUATED **in the same transaction** | admin, high_rank | end `GRADUATED` |
| ACTIVE → GRADUATED | Manual graduation | Current class is the final form, or `override` + reason | admin, high_rank | end `GRADUATED` |
| ACTIVE / AWAITING → ARCHIVED | Exit | Exit reason + date required; clearance acknowledged if non-zero | `student.edit`; lower_rank via `student.statusChange` pending | end `EXITED` (+ `exitReason`, `exitSnapshot`) |
| ARCHIVED → ACTIVE | Reactivation / returnee | Reason required; duplicate/active-account checks | admin, high_rank | open `REACTIVATION`; exit columns cleared on `Student` but kept on the ledger |
| GRADUATED → ACTIVE, AWAITING → ACTIVE | Correction | Reason required | admin, high_rank only | end `CORRECTION`, open `CORRECTION` |
| Anything else | — | rejected with 409 and the allowed set | — | — |

Rules that apply to every transition: validated in the service; audited **inside** the transaction with `auditService.log(entry, tx)`; Algolia sync stays fire-and-forget after commit; the pending-action executor calls the same function, so approval and direct paths cannot diverge.

## 4. Application link (SIS-3)

```prisma
model Application {
  // …existing fields…
  convertedStudentId String?  @unique
  convertedStudent   Student? @relation("ApplicationConvertedStudent", fields: [convertedStudentId], references: [id], onDelete: Restrict)
}
model Student {
  // …
  application Application? @relation("ApplicationConvertedStudent")
}
```
Pre-flight V-04 must pass first. Postgres allows many nulls under a unique index, so unconverted applications are unaffected.

## 5. Cases (SIS-5, core)

```prisma
model StudentCase {
  id           String      @id @default(cuid())
  studentId    String
  student      Student     @relation(fields: [studentId], references: [id], onDelete: Restrict)
  domain       CaseDomain          // ACADEMIC ATTENDANCE FEES LIBRARY WELFARE OTHER
  source       CaseSource          // RISK_ALERT MANUAL
  status       CaseStatus  @default(OPEN)   // OPEN IN_PROGRESS CLOSED
  title        String
  ownerUid     String
  openedByUid  String
  openedAt     DateTime    @default(now())
  dueDate      DateTime?
  closedAt     DateTime?
  closedByUid  String?
  outcomeType  CaseOutcomeType?  // RESOLVED IMPROVED NO_CHANGE REFERRED STUDENT_LEFT
  outcome      String?
  riskSnapshot Json?               // level, score, factors when opened (never welfare)
  academicYear String
  term         Int
  notes        StudentCaseNote[]
  @@index([studentId, status])
  @@index([ownerUid, status])
  @@map("student_cases")
}
model StudentCaseNote {
  id         String      @id @default(cuid())
  caseId     String
  case       StudentCase @relation(fields: [caseId], references: [id], onDelete: Restrict)
  authorUid  String
  authorRole String
  body       String
  createdAt  DateTime    @default(now())
  @@index([caseId, createdAt])
  @@map("student_case_notes")
}
```
SQL: `CREATE UNIQUE INDEX student_cases_one_open_per_domain ON student_cases ("studentId","domain") WHERE "status" <> 'CLOSED';` Notes are append-only: no update or delete route, no `updatedAt`. `academicYear`/`term` come from `settingsService`, never literals.

## 6. Guardian index (SIS-2.1b)

`CREATE UNIQUE INDEX student_guardians_one_primary ON student_guardians ("studentId") WHERE "isPrimary";` after V-06. The service keeps the "at least one emergency contact" rule and the mirror into the legacy `Student.guardian*` columns.

## 7. No backfill; reconcile (SIS-2.3)

The database holds no production data (owner, 21 Dec), so there is no history to reconstruct and the ledger is **strict from the first record**: `enrollmentService.changeClass` on a student with a class but no open row fails with an integrity error instead of guessing.

`reconcile` exists only for seed/test rows created before go-live: for every ACTIVE/AWAITING student with a class and no open row it opens one (`startReason ADMISSION`, `startDate` = the student's `createdAt`). It is idempotent, admin-only, listed by IC-03, and exposed as a "Fix missing placements" button on the Data checks page. Exit criterion: IC-03, IC-04 and IC-05 report zero.

## 8. Invariants for other phases

- **INV-A1** An application is converted at most once (unique link + conditional claim).
- **INV-A2** A converted student's first class belongs to the application's year.
- **INV-P1** A promotion commit never changes a student whose class/status differs from the preview.
- **INV-X1** A student who exits has a snapshot recorded and, for ARCHIVED, a disabled login (or a visible "sync needs attention" flag).
- **INV-R1** A term's results are visible to student, parent and report card under the same predicate.
