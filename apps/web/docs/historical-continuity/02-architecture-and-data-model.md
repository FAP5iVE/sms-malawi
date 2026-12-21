# Part 2: Architecture and data model

[CHANGE TYPE]: NEW FILE. **Specification only.** The Prisma snippets below are a *design sketch* to be implemented in the phases of Part 5; nothing here has been applied, and no migration exists yet. New migrations must sort **after** `20270111000000_period_close_guards`.

---

## 1. Design principles

1. **Capture what would otherwise be lost; project what is already kept.** If a durable row already tells the story (ledger entries, `AssetAssignment`, `StaffPromotion`), we read it; we only add storage where the current code destroys or never records the fact.
2. **Seal at publication.** Facts a person relied on (a report card, a transcript) are frozen at the moment they are published. We do not try to make every attribute bitemporal.
3. **Additive only.** New tables and nullable columns. No change to finance tables or write paths. Legacy columns stay as the "current value" cache.
4. **Same-transaction capture.** A history row is written in the same database transaction as the change it describes, using the existing `tx` parameter (`auditService.log(entry, tx)`) or the existing array `$transaction` form where a service already uses one.
5. **Never invent history.** Backfill labels every row `EXACT | DERIVED | ESTIMATED`, with the evidence used, and refuses to guess below a floor (Part 3 §11).
6. **History is personal data of children.** Every history row must be redactable and retention must be configurable (§10). Minimise what is copied: store *what changed*, not whole records.
7. **Fit the platform.** Vercel Hobby 60 s function ceiling, one daily cron, Prisma interactive-transaction defaults (maxWait 2 s, timeout 5 s). History capture must be cheap inside a transaction, and heavy work (projection, integrity rules) runs from its own route, not the crowded 13-task daily cron.

## 2. Time model (what "when" means)

| Column | Meaning | Where used |
|---|---|---|
| `occurredAt` | When it happened in the real world (may be back-dated by staff) | `StudentEvent`, `FinancialTransaction` (existing) |
| `recordedAt` / `createdAt` | When the system learned it (server clock, never user-supplied) | all new tables |
| `startDate`/`endDate` (date) | Effective range for facts that **have duration** | `StudentEnrollment`, support-need `identifiedAt..endedAt`, `AcademicTerm` |
| `releasedAt` | When a result set was published | `TermResult`/`TermResultRevision` |

Rule: **only enrollment, support needs and terms carry an effective range**. Everything else has `occurredAt` + `recordedAt`, and the rest is answered from revisions or audit. (Fowler, *Temporal Patterns*: additive-only changes, and "know which dimension you have in your model and which you leave to the audit log".)

## 3. The pieces at a glance

```
                       writes (same transaction)                         reads
 studentService  ─┐                                                   ┌─ Journey tab (timeline API)
 promotionService ├─► enrollmentService ─► StudentEnrollment ─┐       │
 examService      ├─► releaseService ───► TermResultRevision  ├──► emitStudentEvent(tx) ─► StudentEvent ─► keyset-paged API
 attendanceService┘   AttendanceCorrection / IdentityRevision ┘                                 ▲
                                                                                               │ idempotent catch-up
 FinancialTransaction (partyType=STUDENT) ──────────── financeProjector (job, read-only on finance) ┘
 StudentDocument ◄── report card / transcript generation (dedupe by inputHash, supersede on change)
 FollowUp ◄── a handful of event triggers + staff-created
 DataQualityFinding ◄── HINV-xx integrity rules (own route, own schedule)
```

## 4. `StudentEvent`: the generic spine

One append-only table answers "what happened to this subject, in order". It is a **curated index**, not a copy of every audit row, and it is generic (`subjectType`) so staff, users and assets can reuse it later without a second system (D-02, D-22).

```prisma
// SPECIFICATION - not applied
model StudentEvent {                       // table: history_events (name kept generic on purpose)
  id               String   @id @default(cuid())
  subjectType      HistorySubject            // STUDENT | STAFF | USER | ASSET   (v1 emits STUDENT only)
  subjectId        String
  domain           HistoryDomain             // LIFECYCLE ACADEMIC ATTENDANCE FINANCE WELFARE GUARDIAN DOCUMENT
  eventType        String                    // e.g. "enrollment.started"; catalogue in §4.2
  occurredAt       DateTime                  // real-world time (staff may back-date)
  recordedAt       DateTime @default(now())  // server time
  actorUid         String?
  actorRole        String?
  sourceEntityType String?                   // e.g. "TermResultRevision"
  sourceEntityId   String?
  eventKey         String   @unique          // idempotency: "<sourceType>:<sourceId>:<eventType>[:v]"
  correlationId    String?                   // groups one user action (e.g. one promotion run)
  causationId      String?                   // the event that caused this one
  supersedesEventId String?                  // a correction replaces, never edits
  summaryKey       String                    // UI formatter key, e.g. "results.released"
  summaryParams    Json?                     // small, non-sensitive params (names of terms, class labels)
  sensitivity      Sensitivity @default(NORMAL)   // NORMAL | RESTRICTED (welfare/health)
  redactedAt       DateTime?                 // set when params/summary were nulled on request
  schemaVersion    Int      @default(1)

  @@index([subjectType, subjectId, occurredAt(sort: Desc), id(sort: Desc)])  // keyset paging
  @@index([domain, occurredAt])
  @@index([correlationId])
  @@map("history_events")
}
```

### 4.1 Rules

- **Append-only.** No update path in code, except `redactedAt` + nulling of `summaryParams` through the redaction service (§10). A correction is a *new* event with `supersedesEventId`.
- **`eventKey` makes emission idempotent**: re-running a projector or a retried request cannot duplicate.
- **`summaryParams` holds no welfare content, no marks, no national-ID values.** Anything sensitive stays in its protected source row (identity revision, support need) and the event points at it by `sourceEntityId`.
- **Emission failure policy:** inside the same transaction as the change, so it either commits with the change or the change rolls back. (A missing event is worse than a failed request for this feature.) Projected finance events are the exception: they are produced by the catch-up job and tolerate lag.
- **No global hash chain** (D-10). Tamper-evidence = append-only + `eventKey` uniqueness + HINV rules that compare events against source rows.

### 4.2 Event catalogue (v1, ≈22 types; kept deliberately small)

| Domain | eventType | Emitted by | Sensitivity |
|---|---|---|---|
| LIFECYCLE | `student.admitted`, `enrollment.started`, `enrollment.ended`, `class.changed`, `status.changed`, `student.exited`, `student.readmitted`, `student.graduated` | enrollment service, studentService | NORMAL (`exitNote` never in params) |
| LIFECYCLE | `identity.revised` | studentService.update | NORMAL (field names only) |
| ACADEMIC | `results.released`, `results.revised`, `results.reopened`, `outcome.recorded` (promoted/repeated/graduated) | release flow, promotionService | NORMAL |
| ATTENDANCE | `attendance.corrected` | attendanceService | NORMAL |
| FINANCE | `invoice.issued/adjusted/voided`, `penalty.applied`, `payment.received/reversed`, `credit.applied`, `refund.paid`, `fine.*` | **projector only** (reads posted `FinancialTransaction` rows where `partyType = STUDENT`, whitelist in Part 3 §9) | NORMAL |
| WELFARE | `support_need.opened`, `support_need.ended` | studentService | **RESTRICTED** |
| GUARDIAN | `guardian.linked`, `guardian.status_changed` | guardian services (existing audit actions already name these moments) | NORMAL |
| DOCUMENT | `document.issued`, `document.superseded` | document registry | NORMAL |

Library, inventory and assignment events are **not** in v1. If a school wants them in the story they arrive as read-only projections in C6, using the same pattern as finance.

## 5. Attendance: `AttendanceCorrection` and `Attendance.updatedAt`

Today `markAttendance` upserts status **and** `markedBy`, so the first marker is lost and a flip from ABSENT→PRESENT is invisible.

```prisma
// SPECIFICATION - not applied
model AttendanceCorrection {
  id                    String   @id @default(cuid())
  attendanceId          String
  studentId             String
  classId               String
  date                  DateTime @db.Date
  previousStatus        AttendanceStatus
  newStatus             AttendanceStatus
  previousMarkedByUid   String?
  correctedByUid        String
  reason                String?          // required when the entry is older than today (OQ-07)
  correctedAt           DateTime @default(now())
  @@index([studentId, date])
  @@index([attendanceId])
  @@map("attendance_corrections")
}
// Attendance: add  updatedAt DateTime @updatedAt   (nullable backfill = createdAt)
```

- Written **only when an existing row's status actually changes** (not on first marking, not on a no-op re-save). The original marker is recoverable: if corrections exist, the earliest correction's `previousMarkedByUid`; otherwise `Attendance.markedBy`.
- Emits `attendance.corrected`.

## 6. Identity: `StudentIdentityRevision`

```prisma
// SPECIFICATION - not applied
model StudentIdentityRevision {
  id            String   @id @default(cuid())
  studentId     String
  revisionNo    Int
  changedFields String[]        // names only, e.g. ["village","guardianPhone"]
  before        Json            // only the changed fields
  after         Json
  nrbChanged    Boolean @default(false)   // the number itself is NEVER copied here
  changedByUid  String
  reason        String?
  recordedAt    DateTime @default(now())
  redactedAt    DateTime?
  @@unique([studentId, revisionNo])
  @@map("student_identity_revisions")
}
```

- Fixes the audit gap in the `update()` before-state select (missing `dateOfBirth, sex, nationality, district, village, address, phone, email, guardianName/Phone/Relation`).
- Access is permission-gated (it holds personal data); redaction nulls `before/after` and sets `redactedAt` while keeping `changedFields` (the *fact* of change survives, the values do not).

## 7. Results: `TermResultRevision` (seal at release)

```prisma
// SPECIFICATION - not applied
model TermResultRevision {
  id               String   @id @default(cuid())
  termResultId     String
  studentId        String
  academicYear     Int
  term             Int
  revisionNo       Int
  // frozen facts, exactly as published:
  classId          String
  className        String
  form             Int
  classTeacherName String?
  subjectResults   Json            // copy of TermResult.subjectResults at release
  summary          Json            // totals, average, position, overall grade
  attendanceDays   Int?
  absentDays       Int?
  gradingPolicyRevisionId String?  // AcademicPolicyRevision used to grade
  contentHash      String          // sha256 of the canonical frozen content
  releasedAt       DateTime
  releasedByUid    String?
  reason           String?         // required for revisionNo > 1
  supersedesRevisionId String?
  createdAt        DateTime @default(now())
  @@unique([termResultId, revisionNo])
  @@unique([termResultId, contentHash])   // re-sealing identical content is a no-op
  @@map("term_result_revisions")
}
// TermResult: write releasedAt (already exists, never written today); add currentRevisionId String?
```

- **Auto-seal in `releaseTermEndResults`**, no new "term close" ritual (D-08). Release → revision 1. `unlockMarks` after release → emits `results.reopened` and marks that term's documents STALE; the next release creates revision N+1 **only if** `contentHash` differs.
- Report cards and transcripts for released terms are built **from the revision**, not from live `student.class`, current scale or "now" (Part 3 §4).
- Unreleased terms keep the existing live preview, clearly labelled provisional.

## 8. Documents: `StudentDocument`

```prisma
// SPECIFICATION - not applied
model StudentDocument {
  id             String   @id @default(cuid())
  studentId      String
  kind           DocumentKind        // REPORT_CARD | TRANSCRIPT   (extensible)
  academicYear   Int?
  term           Int?
  storageKey     String              // R2 object (never overwritten)
  sha256         String
  sizeBytes      Int
  templateVersion String
  inputHash      String              // hash of the revision ids / outcome ids used
  status         DocStatus           // CURRENT | SUPERSEDED | STALE
  issuedAt       DateTime @default(now())
  issuedByUid    String?
  supersededById String?
  supersededAt   DateTime?
  @@unique([studentId, kind, academicYear, term, templateVersion, inputHash])  // dedupe regenerate-on-click
  @@index([studentId, kind, status])
  @@map("student_documents")
}
```

- Stops "regenerate on every click" and orphaned PDFs: same inputs + same template = same document row.
- `TermResult.reportCardKey` and `Student.transcriptKey` stay as pointers to the **CURRENT** document so existing UI keeps working (D-10 additive).
- Old PDFs are retained (cheap in R2; OQ-10).

## 9. Policies and calendar

```prisma
// SPECIFICATION - not applied
model AcademicPolicyRevision {
  id            String   @id @default(cuid())
  kind          PolicyKind   // GRADING_SCALE | PROMOTION_RULES | CA_CONFIG   (CA only if stored as a setting; verify V-08)
  payload       Json
  contentHash   String
  reason        String?
  createdByUid  String?
  createdAt     DateTime @default(now())
  @@index([kind, createdAt])
  @@map("academic_policy_revisions")
}

model AcademicTerm {
  id           String   @id @default(cuid())
  academicYear Int
  term         Int
  startDate    DateTime @db.Date
  endDate      DateTime @db.Date
  source       String   // SETTINGS_SEED | MANUAL
  createdAt    DateTime @default(now())
  @@unique([academicYear, term])
  @@map("academic_terms")
}
```

- A new policy revision is written **only if `contentHash` differs from the latest of that kind** (hash dedupe), inside the same transaction as the scale change. `gradeService.updateGradeScale` and `resetToDefaults` also get their first real audit entry (X-01).
- `AcademicTerm` is seeded from today's settings; `getAttendanceSummaryForTerm` reads it and falls back to the hard-coded constants when a row is missing, so rollout cannot break reports.

## 10. Enrollment: `StudentEnrollment`

```prisma
// SPECIFICATION - not applied
model StudentEnrollment {
  id            String   @id @default(cuid())
  studentId     String
  classId       String            // year-specific Class
  academicYear  Int               // denormalised from Class for queries
  startDate     DateTime @db.Date
  endDate       DateTime? @db.Date   // null = open
  startReason   EnrollStart       // ADMISSION | PROMOTION | REPEAT | TRANSFER_IN | READMISSION | CLASS_CHANGE
  endReason     EnrollEnd?        // PROMOTED | REPEATED | CLASS_CHANGED | GRADUATED | TRANSFERRED_OUT | DROPPED_OUT | DISMISSED | DECEASED | WITHDRAWN | OTHER
  exitNote      String?           // restricted; moved here from the student row so readmission cannot erase it
  source        HistorySource @default(LIVE)     // LIVE | BACKFILL
  confidence    Confidence    @default(EXACT)    // EXACT | DERIVED | ESTIMATED
  evidenceRef   String?
  createdByUid  String?
  recordedAt    DateTime @default(now())
  @@index([studentId, startDate])
  @@index([classId])
  @@map("student_enrollments")
}
```

- `endReason` reuses the **existing** `ExitReason` vocabulary (`TRANSFERRED_OUT, DROPPED_OUT, DISMISSED, DECEASED, WITHDRAWN, OTHER`) plus promotion/repeat/class-change/graduated values, so exit data is not re-invented.
- **Invariant:** a student has an open enrollment **iff** `Student.status ∈ {ACTIVE, AWAITING_MANEB_RESULTS}`, and that episode's `classId == Student.classId`. Enforced two ways:
  1. **One service choke point** (`enrollmentService`): the only code allowed to change `Student.classId`/`status`; the ~10 existing writers call it (Part 3 §2).
  2. **Database constraints** via raw SQL migration: partial unique index `(studentId) WHERE endDate IS NULL`, `CHECK (endDate IS NULL OR endDate >= startDate)`, and later (after backfill is clean) `EXCLUDE USING gist (studentId WITH =, daterange(startDate, endDate, '[)') WITH &&)`. Neon supports `btree_gist`, so `CREATE EXTENSION IF NOT EXISTS btree_gist` is available; PostgreSQL 18's `WITHOUT OVERLAPS` is **not** needed (D-07).
- Nightly **HINV-01** compares `Student.classId/status` with the open episode and files a finding on mismatch.
- `Student.exitReason/exitDate/exitNote` remain (current-state cache); on readmission they are still cleared as today, but the episode keeps them.

## 11. Follow-ups and findings

```prisma
// SPECIFICATION - not applied
model FollowUp {
  id           String   @id @default(cuid())
  studentId    String
  domain       HistoryDomain
  kind         FollowUpKind     // ATTENDANCE_CONCERN | SUPPORT_REVIEW | EXIT_CLEARANCE | DOCUMENTS_STALE | OTHER
  status       FollowUpStatus @default(OPEN)    // OPEN | DONE | DISMISSED
  ownerUid     String?
  ownerRole    String?
  dueDate      DateTime? @db.Date
  reasonCodes  String[]        // domain codes only, e.g. ["ATTENDANCE"]; never a score, never welfare detail
  sourceEventId String?
  outcomeNote  String?
  createdByUid String?
  createdAt    DateTime @default(now())
  closedAt     DateTime?
  closedByUid  String?
  @@index([status, dueDate])
  @@index([studentId, status])
  @@map("follow_ups")
}

model DataQualityFinding {           // same shape idea as PostingException
  id           String   @id @default(cuid())
  ruleCode     String               // HINV-01 ...
  severity     String
  subjectType  String
  subjectId    String
  fingerprint  String
  details      Json                 // ids and counts only
  status       FindingStatus @default(OPEN)   // OPEN | ACKNOWLEDGED | RESOLVED | WONT_FIX
  firstSeenAt  DateTime @default(now())
  lastSeenAt   DateTime @default(now())
  resolvedAt   DateTime?
  resolvedByUid String?
  @@unique([ruleCode, fingerprint])
  @@map("data_quality_findings")
}
```

## 12. Support needs

Add `endedAt`, `endedReason`, `endedByUid` to `StudentSupportNeed`; `deleteSupportNeed` becomes "end", all reads filter `endedAt IS NULL`. The existing `onDelete: Cascade` from `Student` stays (a student row is never hard-deleted in normal operation; `softDelete` exists). The welfare audit stays field-names-only; the event is `RESTRICTED`.

## 13. Privacy, retention and redaction

Malawi's Data Protection Act, 2024 (as read for this plan; **not legal advice**, see OQ-05) treats a child as under 18, requires parental/guardian consent for processing a child's data, and imposes data minimisation, accuracy, storage-limitation (with public-interest archiving allowed if minimised or pseudonymised), a 14-day rectification window and a right to erasure in defined cases. The Act sets **no fixed retention period**. Design consequences:

- **Every history table can be redacted** without breaking referential integrity: payload columns are nulled (`before/after`, `summaryParams`, `exitNote`) and `redactedAt` is set; the *shape* of the history (that a change happened, when) survives.
- **Retention is a setting, not code.** v1 ships a **dry-run report only** (what would be eligible at N years after exit). No automatic deletion until the owner sets N and confirms the legal stance (OQ-03, OQ-05). Proposed default: results, enrollment and transcripts kept for life (the school's own legal/academic obligation); routine records (attendance corrections, follow-ups, welfare reviews) eligible N years after exit.
- **Minimisation:** identity revisions copy changed fields only; NRB numbers are never copied; welfare content never enters events or audit (existing rule, kept).
- **Access:** timeline is staff-only in v1, filtered per domain by existing permission keys (Part 4). Guardian/student-facing views are later and out of scope.

## 14. Migration ordering and safety

1. All migrations additive, sorted after `20270111000000`.
2. Suggested order (matches the phases in Part 5): `C1` spine, terms, policy revisions, attendance corrections, identity revisions, support-need columns → `C2` result revisions, then documents → `C3` enrollment (+ partial unique index and CHECK in the same SQL) and findings → later `EXCLUDE` constraint in its own migration, after the backfill report shows zero overlaps → `C5` follow-ups. `C6` adds no new tables.
3. Merging to `main` runs `tools/migrate-deploy.mjs` on production, so each migration PR must be reviewable on its own and safe on a non-empty table (nullable columns, no rewrites, indexes created in the same migration only on new/small tables; for large existing tables like `Attendance` use `ADD COLUMN ... NULL` then `CREATE INDEX` in a separate migration).
4. Rollback story: all new structures are additive, so rollback = stop reading them (settings flag, Part 5 §4); the legacy columns still hold the current truth.
