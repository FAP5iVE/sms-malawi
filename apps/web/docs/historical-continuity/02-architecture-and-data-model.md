# Part 2: Architecture and data model

[CHANGE TYPE]: MODIFY (Revision 3, 22 Dec 2026: rewritten as the **complement** of the Student 360 plan; Revision 2 content for the enrollment ledger, event table, follow-ups and findings table is removed, see Part 7 §11). **Specification only.** The Prisma snippets are a design sketch for the tasks in Part 5; nothing is applied and no migration exists. Greenfield: the database is reset to empty, so there is no backfill and constraints apply from each table's first migration. HC migrations are named `<ts>_hc_*` and sort after the latest existing migration at the time they are created.

---

## 1. Design principles

1. **Capture what would otherwise be lost; derive or read what is already kept.** Student 360 derives the student's story from durable rows (SIS D-10). HC adds durable rows only where today's code overwrites, regenerates or never records a fact.
2. **Seal at publication.** What a parent, student or auditor relied on (a report card, a transcript) is frozen when it is published. We do not try to version every attribute.
3. **Additive and independent.** New tables reference only existing tables; no foreign key to, or change of, any Student 360 table (Part 7 §4). No change to finance tables or write paths.
4. **Same-transaction capture.** A history row is written in the same database transaction as the change it describes (`auditService.log(entry, tx)` already accepts a `tx`).
5. **History starts at go-live and is never reconstructed.** No backfill. Mistakes are corrected by making the correction visible (a new revision), never by rewriting.
6. **History is personal data of children.** Store *what changed*, not whole records; never copy national-ID values or welfare content; retention follows SIS D-22 (§9).
7. **Fit the platform.** Vercel Hobby, Prisma interactive-transaction defaults (maxWait 2 s, timeout 5 s), one daily cron. HC adds **no cron job and no projector**: every capture is a synchronous hook and every reader is on-demand.

## 2. Time model

| Column | Meaning | Used by |
|---|---|---|
| `recordedAt` / `createdAt` | When the system learned it (server clock, never user-supplied) | every HC table |
| `releasedAt` | When a result set was published | `TermResult`, `TermResultRevision` |
| `issuedAt` | When a document was produced | `StudentDocument` |
| `startDate` / `endDate` | Effective range, only for facts with duration | `AcademicTerm`; support needs use `identifiedAt` → `endedAt` |

Only terms and support needs carry a range; everything else is a point in time plus the audit log (Fowler, *Temporal Patterns*: know which dimension you model and leave the rest to the audit log). **`academicYear` is a `String` such as `"2025/2026"` everywhere** (verified on `Class`, `TermResult`, `AnnualResult`, unique keys).

## 3. Overview

```
 release flow ──► TermResultRevision (sealed, versioned) ──► StudentDocument (issued PDFs, dedupe)
 markAttendance ─► AttendanceCorrection (+ Attendance.updatedAt)
 studentService.update ─► StudentIdentityRevision (changed fields only)
 gradeService ─► AcademicPolicyRevision        AcademicTerm (term dates)
 support needs ─► ended* columns (soft end)
 user / staff / asset services ─► complete atomic AuditLog entries ─► read back by entity (no new table)
```

All of these are read by (a) their own screen in the same task and (b) Student 360's timeline, Data checks and retention through the contracts in Part 7 §6.

## 4. Attendance: `AttendanceCorrection` and `Attendance.updatedAt`

Today `markAttendance` upserts status **and** `markedBy`, so the first marker is lost and an ABSENT → PRESENT flip is invisible; the audit entry holds class-level counts only.

```prisma
// SPECIFICATION - not applied
model AttendanceCorrection {
  id                  String   @id @default(cuid())
  attendanceId        String
  studentId           String
  classId             String
  date                DateTime                      // same type as Attendance.date (midnight, day granularity)
  previousStatus      AttendanceStatus
  newStatus           AttendanceStatus
  previousMarkedByUid String?
  correctedByUid      String
  reasonCode          AttendanceCorrectionReason?   // required when the register date is before today (Blantyre), HD-17
  reasonText          String?                       // only with OTHER
  correctedAt         DateTime @default(now())
  @@index([studentId, date])
  @@index([attendanceId])
  @@map("attendance_corrections")
}
enum AttendanceCorrectionReason { MARKED_IN_ERROR ARRIVED_LATE ABSENCE_EXPLAINED OTHER }
// Attendance: add  updatedAt DateTime @updatedAt   (NOT NULL; the table is empty)
```

- Written **only when an existing row's status actually changes**; first marking and no-op re-saves write nothing.
- `attendanceId` is deliberately not a Prisma relation (no cross-model coupling, and SIS D-15 allows two rows per student per date after a same-day class transfer, so the id is the precise key).
- Original marker: the earliest correction's `previousMarkedByUid`, else `Attendance.markedBy`.
- **Reason rule (HD-17):** required when the register date is before today in Africa/Blantyre; free for same-day fixes. One reason applies to all changes in one save.

## 5. Identity: `StudentIdentityRevision`

```prisma
// SPECIFICATION - not applied
model StudentIdentityRevision {
  id            String    @id @default(cuid())
  studentId     String
  changedFields String[]               // names only, e.g. ["village","guardianPhone"]
  before        Json                   // only the changed fields
  after         Json
  nrbChanged    Boolean   @default(false)   // the number itself is NEVER copied
  changedByUid  String
  recordedAt    DateTime  @default(now())
  redactedAt    DateTime?
  @@index([studentId, recordedAt])
  @@map("student_identity_revisions")
}
```

- Fixes the audit gap: the current before-state select omits `dateOfBirth, sex, nationality, district, village, address, phone, email, guardianName/Phone/Relation` (verified, H-04), and NRB is masked on both sides so a *replacement* is invisible.
- **Excluded from this table on purpose:** `classId`, `status` and exit fields (Student 360's ledger records them), and fee-structure fields. An edit that changes only those writes no revision.
- No `revisionNo`: ordering is `(recordedAt, id)`, which avoids a max+1 race.
- Redaction (when SIS-7.3's runbook exists) nulls `before/after`, sets `redactedAt`, and keeps `changedFields` and time.

## 6. Results: `TermResultRevision` (sealed at release)

`TermResult` is verified as one row per student/year/term, recomputed in place; `releasedAt` exists but is never written; `reportCardKey` is overwritten; the row also carries `teacherComment`, `headComment`, `position`, `classPosition`, `classTotal`, `attendanceDays`, `absentDays`, `gradingTrack`, `aggregatePoints/Subjects`, `subjectResults`.

```prisma
// SPECIFICATION - not applied
model TermResultRevision {
  id                   String   @id @default(cuid())
  termResultId         String
  studentId            String
  academicYear         String
  term                 Int
  revisionNo           Int
  classId              String
  contentHash          String          // sha256 of canonical JSON of `content`
  content              Json            // frozen, exactly as published: the TermResult scoring/comment/attendance fields,
                                       // class name, form, class teacher name, subject names, scale used (see policyRevisionId)
  policyRevisionId     String?         // AcademicPolicyRevision(GRADING_SCALE) in force at release
  releasedAt           DateTime
  releasedByUid        String?
  changeReasons        String[]        // reasons recorded at each reopen since the previous revision (revisionNo > 1)
  supersedesRevisionId String?
  createdAt            DateTime @default(now())
  @@unique([termResultId, revisionNo])
  @@unique([termResultId, contentHash])    // sealing identical content again is a no-op
  @@index([studentId, academicYear, term])
  @@map("term_result_revisions")
}
// TermResult: write releasedAt (already a column); add  currentRevisionId String?
```

- **Seal inside the release flow, per class**, after `computeTermResults` succeeds for that class (Part 3 §4). Re-pressing "Release" re-seals any released class that lacks a current revision, so a crash between status change and seal self-repairs, and IC-15 reports any gap.
- **Reopen** (`unlockMarks`) is unchanged for visibility (Student 360 derives publication from exam status). HC adds: a reason is **required** when the exam is `RESULTS_RELEASED`, written into the same-transaction audit entry. When the class is released again, the new revision (only if `contentHash` differs) copies those reasons into `changeReasons`.
- Report cards and transcripts for released terms are built **from the revision**, never from live class, scale or "now" (Part 3 §5).
- Unreleased terms keep today's live preview, labelled provisional.

## 7. Documents: `StudentDocument`

```prisma
// SPECIFICATION - not applied
model StudentDocument {
  id                 String         @id @default(cuid())
  studentId          String
  kind               DocumentKind   // REPORT_CARD | TRANSCRIPT
  scopeKey           String         // NOT NULL: "TERM:2025/2026:1" or "TRANSCRIPT" (a unique index over NULLs would not dedupe)
  templateVersion    String
  inputHash          String         // hash of the revision ids + outcome/MANEB ids + template version
  sourceRevisionIds  String[]       // the TermResultRevision ids used
  storageKey         String         // R2 object; never overwritten
  sha256             String
  sizeBytes          Int
  status             DocumentStatus // CURRENT | SUPERSEDED
  issuedAt           DateTime       @default(now())
  issuedByUid        String?
  supersededById     String?
  supersededAt       DateTime?
  @@unique([studentId, kind, scopeKey, templateVersion, inputHash])
  @@index([studentId, kind, status])
  @@map("student_documents")
}
```

- Ends "regenerate on every click" and orphaned PDFs: same inputs and template → the same row.
- **Outdated is derived, not stored**: a CURRENT document is *outdated* when the student's current revision ids for its scope no longer equal `sourceRevisionIds` (IC-16, and the "Re-issue" offer on the screen). Nothing needs flipping at reopen.
- `TermResult.reportCardKey` and `Student.transcriptKey` stay as pointers to the CURRENT document's key so existing readers keep working (HV-03 lists them).
- Superseded PDFs are kept forever (no automatic deletion, HD-07).

## 8. Policies, calendar and support needs

```prisma
// SPECIFICATION - not applied
model AcademicPolicyRevision {
  id           String     @id @default(cuid())
  kind         PolicyKind        // GRADING_SCALE   (PROMOTION_RULES / CA_CONFIG only if stored as settings: HV-05)
  payload      Json
  contentHash  String
  reason       String?
  createdByUid String?
  createdAt    DateTime   @default(now())
  @@index([kind, createdAt])
  @@map("academic_policy_revisions")
}

model AcademicTerm {
  id           String   @id @default(cuid())
  academicYear String                      // "2025/2026"
  term         Int
  startDate    DateTime @db.Date
  endDate      DateTime @db.Date
  createdAt    DateTime @default(now())
  @@unique([academicYear, term])
  @@map("academic_terms")
}
```

- A new policy revision is written **only if `contentHash` differs from the latest of that kind**, in the same transaction as the change. `gradeService.updateGradeScale` and `resetToDefaults` also get their first audit entries (HX-01).
- `AcademicTerm` is maintained in Settings → Academic policy (existing roles). `getAttendanceSummaryForTerm` reads it and keeps the hard-coded `ACADEMIC_TERMS` constants as the fallback for a year with no rows; IC-18 reports a year that has attendance but no term rows.
- **Support needs:** add `endedAt`, `endedReason`, `endedByUid` to `StudentSupportNeed`; `deleteSupportNeed` becomes "end"; every reader filters `endedAt: null` (contract C5). The welfare audit stays field-names-only; no welfare text enters any HC table. The existing `onDelete: Cascade` from `Student` stays.

## 9. Staff, users and assets: no new table

The first two revisions put these on a generic event table. With the event table gone (Student 360 D-10 rejected it and HC agrees), the simplest correct design is: **make the existing `AuditLog` complete for these entities and read it back by entity**. `AuditLog` is already indexed on `[entityType, entityId]`, and the services already write most entries; the gaps are verified:

| Subject | Today | HC closes |
|---|---|---|
| Users | `userManagementService` only calls `logger.info` for create, role change, disable/enable; no audit row (action names `user.role_changed` and `user.suspended` are registered in severities but never written) | audit rows with before/after role/claims/disabled, written together with the local change |
| Staff | `hrService` audits **field names only** (`hr.staff_compliance_edited`, `hr.staff_identity_edited`) | before/after values for the HR fields job title, department, role, status, contract expiry (**never pay, bank or national-ID fields**) |
| Assets | `asset.update` / `asset.markCondition` audit the new value only | before and after for condition, status, location |

Read side: a shared `entityHistoryService` returns a **whitelisted projection** (so pay fields that sit in older audit rows are never shown) with keyset paging (`queryByEntity` is un-paged and returns max 200, H-02). Custody episodes (`AssetAssignment`) and staff promotions (`StaffPromotion`) already exist and are shown as they are.

## 10. Privacy and retention

- Minimisation: identity revisions copy changed fields only; NRB values never; welfare content never; pay data never.
- Redaction/anonymisation and retention periods belong to **Student 360 (SIS-7, D-22)**. HC only declares which rule each table follows (Part 7 §6 C3) and keeps all payload columns nullable-by-redaction (`before`, `after`, free-text reasons) so the runbook can null them without breaking the shape of the history.
- **No automatic deletion anywhere** (owner decision, 21 Dec 2026).
- Malawi Data Protection Act 2024 summary: see Student 360 D-20; not legal advice.
- Access: staff-only; each screen uses the permission key already guarding its subject (Part 4).

## 11. Migration ordering and concurrency

1. Migrations are named `<ts>_hc_<what>` and are written to replay on an **empty database** (`prisma migrate reset` must reach the end). `NOT NULL` columns and full constraints are allowed from the first migration (greenfield).
2. HC migrations are order-independent of Student 360's (disjoint tables, no cross-references), so the two lanes may merge in either order. Prisma applies pending migrations in name order regardless of merge order.
3. Proposed split (one reviewable PR each): `hc_academic_terms`; `hc_attendance_corrections` (+ `Attendance.updatedAt`); `hc_policy_revisions`; `hc_identity_revisions`; `hc_support_need_end`; `hc_result_revisions` (+ `TermResult.currentRevisionId`); `hc_student_documents`. Staff, user and asset history and the as-at statement need no migration.
4. Merging to `main` runs `tools/migrate-deploy.mjs` on production, so the owner runs each deliberately; no migration is authorised by this plan.
5. Before go-live rollback = revert the PR and reset the database; after go-live forward-fix only. There are no read flags.
