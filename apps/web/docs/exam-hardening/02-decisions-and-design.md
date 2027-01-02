# Exams Hub hardening: decisions and target design

"Owner" means you said it. "Proposed" means I chose it and you can change it.

## 1. Decisions

| ID | Question | Options weighed | Choice and reason |
|---|---|---|---|
| D-01 | How to avoid clashing with Student 360 and Historical Continuity | (a) parallel lane now; (b) wait for both; (c) small fixes first, main work after both merge | **(c), proposed.** Phase 0 stays out of functions HC owns. Everything that rewrites release, unlock, computation or grading waits for HC-2 to merge, then this work takes ownership. |
| D-02 | Subject identity | Keep free strings; add a `Subject` table | **Table, proposed.** Electives need a stable key, and string matching on "English" already disagrees (F-21). API responses keep a `subject` name so screens change little. |
| D-03 | Electives (owner: students in a class take different subjects) | Per-student registration; fixed subject combinations; a "not taking" mark status | **Registration rows, proposed.** Combinations become a bulk-fill shortcut. A "not taking" status would force teachers to repeat the choice on every exam. |
| D-04 | Who sits an exam | Derive live each time; snapshot | **Snapshot.** Built from placement history plus registrations, refreshable until marks are submitted, then frozen. |
| D-05 | Where the snapshot lives | New `ExamCandidate` table; extend `ExamMark` | **Extend `ExamMark`.** One row per exam and student already exists. Adding rows up front with an outcome avoids rewiring every reader. |
| D-06 | Missing, absent, excused | Boolean; outcome status | **Status:** PENDING, PRESENT, ABSENT, EXCUSED, EXEMPT, WITHHELD. |
| D-07 | How each status counts | | Proposed default: PRESENT uses the mark (0 is a real mark). ABSENT counts 0. EXEMPT is left out. EXCUSED and PENDING block publication for that student until resolved (a supplementary mark, or changed to EXEMPT). WITHHELD shows "Withheld" and no aggregate. |
| D-08 | Approval integrity | Allow silent edits; version the exam | **Version.** Every change after submission writes a revision row and returns the exam to MARKS_FINAL for new approval. |
| D-09 | Release | Flip then compute plus retry; one huge transaction; prepare then publish | **Prepare then publish, per class.** Prepare computes and lists problems. Publish is one short transaction: check nothing changed, flip statuses, seal the HC revision. A whole-school transaction would risk timeouts on Neon. |
| D-10 | Changing published results | Unlock in place; amendment request | **Amendment** through the existing approvals framework, approved by a different high-rank user, producing a new HC revision. |
| D-11 | Promotion basis (owner: Term 3 only; JCE results from import) | | Form 1 and Form 3: published Term 3 results. Form 2: verified JCE results. Form 4: awaits MSCE, then graduation. |
| D-12 | One run or several | One run per year; one per form | **One per year and form.** Forms become ready on different dates, and a committed cohort is then truly final. |
| D-13 | Promotion settings that do nothing | Delete; wire up | **Wire up for Form 1 only** (required passes, default 6; minimum average, default 0 = off; English compulsory). Forms 2 and 3 keep the national-style rules. Delete the unused pass-mark setting: the grading scale decides passing. |
| D-14 | Papers per subject | Equal weight; `weightPercent` | **Weights.** When a subject has several end-of-term papers, their weights must total 100. |
| D-15 | Ties | Sequential; shared | **Shared positions** (1, 2, 2, 4). Forms 1-2 rank by average; Forms 3-4 by points, then average. |
| D-16 | MANEB results | Trust on entry; verify | **Import batch (data import's engine), approved by a second user, which verifies it.** Only VERIFIED rows drive promotion, report cards and public statistics. |
| D-17 | Exam logistics (GPT proposed sessions, rooms, invigilators, incidents) | Build all; build basics | **Basics only:** date checks against the term, clash checks, a printable timetable. The rest adds screens without making records safer. |
| D-18 | Assignment marks into continuous assessment | Automatic; explicit copy; none | **Explicit copy into a CA paper, last phase, off by default.** Today's separation is deliberate, so confirm before building (Q-4). |
| D-19 | Fee restriction | Remove; keep | **Keep as a setting; apply only to students and parents.** See Q-2. |
| D-20 | Top-performer notice | Names to everyone; staff only | **Staff only, no names by default.** |
| D-21 | Seed data (owner: disposable) | Backfill; delete | Each migration deletes **exam-domain rows only** where a backfill is pointless. Students, classes, fees and staff are never touched. |

## 2. Target lifecycle

```
SCHEDULED -> MARKS_DRAFT -> MARKS_FINAL -> RESULTS_APPROVED -> RESULTS_RELEASED
                 ^              |                |                   |
                 +-- return ----+                |                   |
                                ^--- correction -+                   |
                                              amendment (approved) --+
```

`IN_PROGRESS` and `MARKS_PENDING` become derived display states (from the date), not stored transitions.

Class result set: `PREPARED -> PUBLISHED -> REOPENED -> PREPARED -> PUBLISHED`.

Rules for every transition: one function, inside a transaction, `updateMany` with the expected status and `version`, audit row written in the same transaction. Zero rows updated means HTTP 409 with a message to reload.

## 3. Data model

```prisma
model Subject {
  id        String  @id @default(cuid())
  code      String  @unique
  name      String  @unique
  isEnglish Boolean @default(false)
  isActive  Boolean @default(true)
  @@map("subjects")
}

model StudentSubject {
  id           String  @id @default(cuid())
  studentId    String
  student      Student @relation(fields: [studentId], references: [id], onDelete: Restrict)
  subjectId    String
  subject      Subject @relation(fields: [subjectId], references: [id])
  academicYear String
  fromTerm     Int     @default(1)
  toTerm       Int?    // null = rest of the year
  createdByUid String
  createdAt    DateTime @default(now())
  @@unique([studentId, subjectId, academicYear, fromTerm])
  @@index([academicYear, subjectId])
  @@map("student_subjects")
}

enum MarkOutcome { PENDING PRESENT ABSENT EXCUSED EXEMPT WITHHELD }

model ExamMarkRevision {
  id          String      @id @default(cuid())
  examMarkId  String
  examId      String
  studentId   String
  oldMark     Decimal?    @db.Decimal(6, 2)
  oldOutcome  MarkOutcome
  newMark     Decimal?    @db.Decimal(6, 2)
  newOutcome  MarkOutcome
  reason      String
  actorUid    String
  examVersion Int
  createdAt   DateTime    @default(now())
  @@index([examId, studentId])
  @@map("exam_mark_revisions")
}

enum ResultSetState { PREPARED PUBLISHED REOPENED }

model ClassResultSet {
  id             String         @id @default(cuid())
  classId        String
  academicYear   String
  term           Int
  state          ResultSetState @default(PREPARED)
  inputHash      String         // hash of exam versions, registrations, policy
  issues         Json           @default("[]")
  preparedByUid  String
  preparedAt     DateTime       @default(now())
  publishedByUid String?
  publishedAt    DateTime?
  @@unique([classId, academicYear, term])
  @@map("class_result_sets")
}
```

Changes to existing models:

| Model | Change |
|---|---|
| `Exam` | `subjectId` FK replaces `subject`; `weightPercent` becomes the paper weight; add `version Int @default(0)`, `rosterFrozenAt DateTime?`; unique becomes `[classId, subjectId, academicYear, term, caSlot]` |
| `ExamMark` | `outcome MarkOutcome @default(PENDING)` replaces `absent`; `version`; FK to `Student` (Restrict); check: `outcome = 'PRESENT'` if and only if `mark` is set, and `mark >= 0` |
| `ClassSubjectAssignment` | `subjectId`; `isCore Boolean @default(true)` |
| `TimetableSlot`, `Assignment` | `subjectId`, backfilled by name |
| `TermResult` | FKs to `Student` and `Class`; `resultSetId`; `source`; subject keys in `subjectResults` become subject ids with the name stored beside them |
| `AnnualResult` | `annualAverage` becomes `decisionAverage Decimal?` (Term 3 average; null for Form 2); add `subjectsPassed Int?` |
| `ManebRecord` | `verification` (UNVERIFIED, VERIFIED, SUPERSEDED), `importBatchId` (plain string holding data import's batch id, set by IMP-3.4; no foreign key, because the import tables are created by a later migration block), `verifiedByUid`, `verifiedAt`; unique `[studentId, examType, academicYear]` and `[examType, academicYear, candidateNo]` (drop global unique); `subjectGrades` keyed by subject id |
| `ManebRecordRevision` (new) | old grades, outcome, reason, actor |
| `PromotionRun` | add `cohortForm Int`; unique `[academicYear, cohortForm]` |
| `GradingScale` | no schema change; validated and saved a whole track at a time |

Owned elsewhere and **reused, not copied**: `StudentEnrollment`, `classForPeriod`, `promotionWrites` (Student 360); `AcademicTerm`, `AcademicPolicyRevision`, `TermResultRevision`, `StudentDocument` (Historical Continuity); student cases for academic follow-up (Student 360 SIS-5).

## 4. Migrations

`main` is at `20270114010000` and `feat/student-360` at `20270119000000`. This plan's block is `202705…` (`docs/parallel-delivery/README.md`); HC-2 uses `202702…`, so it sorts first.

| Name | Contents | Data step |
|---|---|---|
| `20270501000000_exam_subjects` | `Subject`, `StudentSubject`, `subjectId` columns | Insert subjects from shared constants; backfill by name; register core subjects for active students |
| `20270501010000_exam_mark_outcomes` | outcome, versions, revisions, FKs, checks | Delete exam marks and exams (disposable seed) |
| `20270505000000_exam_result_sets` | result sets, TermResult FKs, AnnualResult, result `source` column | Delete term and annual results |
| `20270510000000_exam_maneb_verification` | verification, revisions, new uniques | Delete MANEB records; keep registrations |
| `20270515000000_exam_promotion_cohorts` | `cohortForm` | Delete promotion runs and year outcomes written by the seed |

Run `prisma migrate deploy`, `prisma generate`, then the updated seed. Before deleting, confirm the target database holds only seed data.

## 5. Decided on 30 December 2026

| ID | Question | Decision |
|---|---|---|
| Q-1 | Does an unexcused absence count as zero? | Yes (D-07) |
| Q-2 | Should unpaid fees hide results from students and parents? | Keep the current setting (portal and results screens, students and parents only). A formal request for a copy of one's own data is always answered, whatever the balance (Data Protection Act s.19) |
| Q-3 | Who approves a change to published results? | A high-rank user who did not request it |
| Q-4 | May assignment marks count towards continuous assessment? | Yes, by explicit copy, off by default |
| Q-5 | MSCE re-sits through the school? | Not handled |
| Q-6 | MANEB result file | A CSV/XLSX template the school fills or converts to (data import IMP-3.4). Candidate number, one column per subject grade |
| Q-7 | Form 1 promotion needs 6 passes including English? | Yes, editable |
