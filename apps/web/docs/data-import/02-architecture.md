# Architecture and data model

## Flow
```
template download -> fill offline -> upload ticket -> R2 (private)
  -> create batch  (safety check, sheets, headings)
  -> map columns   (rows staged, encrypted)
  -> check         (chunked; errors, matches, planned action)
  -> fix / exclude rows -> [approval] -> commit (chunked) -> result file
                                            -> reverse (guarded)
```

## Batch states
`UPLOADED -> MAPPING -> CHECKING -> CHECKED -> [AWAITING_APPROVAL -> APPROVED] -> COMMITTING -> COMPLETED | COMPLETED_WITH_ERRORS -> REVERSING -> REVERSED | PARTLY_REVERSED`.
`DISCARDED` from any state before `COMMITTING`. Editing a row, the mapping or an option returns the batch to `CHECKING` and clears approval. Illegal moves return 409. One function, `assertBatchTransition`, owns the table.

## Modes
`CREATE` (default, existing records are skipped and reported), `UPDATE` (only matched records, only listed fields), `UPSERT`, `HISTORY`, `CUTOVER`. Each adapter lists the modes it allows. "Check only" is not a mode: any batch can stop after checking. A blank cell always means **no change**; clearing a value is done on screen.

## Prisma models
```prisma
enum ImportMode { CREATE UPDATE UPSERT HISTORY CUTOVER }
enum ImportBatchStatus { UPLOADED MAPPING CHECKING CHECKED AWAITING_APPROVAL APPROVED
  COMMITTING COMPLETED COMPLETED_WITH_ERRORS REVERSING REVERSED PARTLY_REVERSED DISCARDED }
enum ImportRowStatus { PENDING READY WARNING ERROR EXCLUDED COMMITTED SKIPPED FAILED REVERSED KEPT }
enum ImportAction { CREATE UPDATE LINK NONE }

model ImportBatch {
  id             String   @id @default(cuid())
  number         String   @unique              // IMP-2027-0001, from SequenceCounter
  adapterKey     String                        // "students", "exam-marks"...
  adapterVersion Int
  mode           ImportMode
  status         ImportBatchStatus @default(UPLOADED)
  context        Json                          // examId, classId, cutoverDate...
  fileName       String
  fileKey        String                        // private R2 key
  fileSha256     String
  fileSize       Int
  sheetName      String?
  mapping        Json?                         // {columnKey: headerText}
  options        Json?                         // {dateOrder, acceptedWarnings}
  totals         Json?                         // counts and money control totals
  revision       Int      @default(0)          // bumps on any edit; approval binds to it
  cursor         Int      @default(0)          // last row handled in the current stage
  leaseOwner     String?
  leaseUntil     DateTime?
  createdByUid   String
  submittedAt    DateTime?
  approvedByUid  String?
  approvedAt     DateTime?
  approvedRevision Int?
  rejectedReason String?
  completedAt    DateTime?
  reversedByUid  String?
  reversedAt     DateTime?
  reverseReason  String?
  purgeAfter     DateTime?
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  rows           ImportRow[]
  links          ImportRecordLink[]
  @@index([createdByUid, createdAt])
  @@index([adapterKey, createdAt])
  @@index([status])
  @@index([fileSha256])
  @@map("import_batches")
}

model ImportRow {
  id        String  @id @default(cuid())
  batchId   String
  rowNumber Int                        // the row number the user sees in the file
  groupKey  String?                    // rows that must commit together
  payload   String?                    // encryptField(JSON); null after purge
  status    ImportRowStatus @default(PENDING)
  action    ImportAction?
  targetId  String?
  issues    Json?                      // [{code, column, severity, message}]  never cell values
  batch     ImportBatch @relation(fields: [batchId], references: [id], onDelete: Cascade)
  @@unique([batchId, rowNumber])
  @@index([batchId, status])
  @@map("import_rows")
}

model ImportRecordLink {
  id         String @id @default(cuid())
  batchId    String
  rowNumber  Int
  entityType String
  entityId   String
  action     ImportAction
  before     String?                   // encrypted previous values, UPDATE only
  afterHash  String                    // hash of the imported fields, for safe reversal
  reversedAt DateTime?
  createdAt  DateTime @default(now())
  batch      ImportBatch @relation(fields: [batchId], references: [id], onDelete: Restrict)
  @@unique([batchId, rowNumber, entityType, entityId])
  @@index([entityType, entityId])
  @@map("import_record_links")
}

model ExternalIdentifier {
  id         String @id @default(cuid())
  entityType String                    // STUDENT STAFF GUARDIAN BOOK_COPY ASSET SUPPLIER
  entityId   String
  namespace  String                    // "admission-register", "maneb:MSCE:2025"
  value      String                    // as written, leading zeros kept
  normalized String                    // upper case, spaces removed
  batchId    String?
  createdAt  DateTime @default(now())
  @@unique([entityType, namespace, normalized])
  @@index([entityType, entityId])
  @@map("external_identifiers")
}

model ImportMappingPreset {
  id           String @id @default(cuid())
  adapterKey   String
  name         String
  mapping      Json
  createdByUid String
  updatedAt    DateTime @updatedAt
  @@unique([adapterKey, name])
  @@map("import_mapping_presets")
}
```

## Migrations
Generate with `prisma migrate dev --create-only`, then add the hand-written SQL. This plan's block is `202708…` (`docs/parallel-delivery/README.md`); `main` is at `20270114010000` and `feat/student-360` at `20270119000000`. Each migration ships with the task that needs it.

| Migration | Task | Content | Hand-written SQL |
|---|---|---|---|
| `20270801000000_imp_core` | 1.1 | five tables, enums, `IMP` sequence | `CHECK (("approvedByUid" IS NULL) OR ("approvedByUid" <> "createdByUid"))` |
| `20270803000000_imp_student_optional` | 2.4 | DOB, district, guardian fields nullable | `ALTER TABLE <student table> ADD CONSTRAINT student_active_complete CHECK (status NOT IN ('ACTIVE','AWAITING_MANEB_RESULTS') OR ("dateOfBirth" IS NOT NULL AND district IS NOT NULL AND "guardianName" IS NOT NULL AND "guardianPhone" IS NOT NULL AND "guardianRelation" IS NOT NULL));` |
| `20270805000000_imp_brought_forward` | 4.2 | `InvoiceKind {TERM BROUGHT_FORWARD}`, `Invoice.kind` | `CHECK (("kind"='BROUGHT_FORWARD') = ("term"=0))` |
| `20270806000000_imp_book_copies` | 5.1a | `BookCopy`, `CopyStatus`, `Borrowing.copyId`, `BookConditionLog.copyId` | partial unique: one open loan per copy |
| `20270807000000_imp_invitations` | 2.7 | `AccountInvitation` | partial unique: one open invitation per person |

Timestamps show intent. Give each migration the date it is actually written so it sorts after `main`.

`BookCopy` and its rules: 08-book-copies.md.

Check the real table names with `@@map` in `schema.prisma` before writing the SQL.

## Upload safety (`server/services/imports/files/`)
1. Private R2 prefix `imports/`, never public. Key is server-chosen.
2. On batch creation the server reads the object, enforces 4 MB on the **bytes read** (not the client's claim), and checks the first bytes.
3. XLSX: `inspectXlsx` before ExcelJS. Walk the ZIP central directory; at most 200 entries; reject `vbaProject` and `externalLinks`; inflate every entry with `zlib.inflateRawSync(data, { maxOutputLength })`, 30 MB per entry and 40 MB total; reject other compression methods. Declared sizes are not trusted. Any parse error rejects.
4. Then: at most 5,000 data rows, 60 columns, 2,000 characters per cell.
5. A formula in an identifier, money or mark column is an error. Elsewhere its cached value is used with a warning. Hidden sheets are never chosen automatically.
6. CSV: UTF-8 first (strict); if that fails, Windows-1252 with a warning. A `?` inside a name column is a warning ("Some letters may be lost. Save as Excel instead.").
7. Identifier columns are read as text. A number cell in one is a warning when it may have lost leading zeros, and an error above 15 digits.

## Templates
Built by ExcelJS from the adapter's column list: header row, one "How to fill" sheet, list validation for fixed values, identifier columns formatted as text, and a very hidden `_meta` sheet with adapter key, version, context and an HMAC. A marks file made for Form 3A Mathematics cannot be loaded against another exam. Scoped templates arrive pre-filled with student numbers and names.

## Commit guarantees
- Authorise again (permission, context ownership, approval bound to `revision`).
- Take the lease with a conditional `updateMany`; one committer per batch.
- For each group: one transaction that re-checks against live data, writes, adds record links and marks rows `COMMITTED`. A replay finds nothing left to do, so double posting is impossible by structure.
- Stop after 45 s or one chunk, release the lease, report progress.
- `atomicity: 'batch'` adapters (marks, timetable, cutover sets up to 500 rows) use one transaction.
- Side effects (search index, cache) run after commit and may be repeated safely.

## Limits and privacy
- One batch at a time per user in `COMMITTING`. Upload and commit are rate limited.
- Staged payloads and `before` values are encrypted with `fieldCrypto` (context `import.row`). If field encryption is not configured, importing is refused with a clear message.
- Logs and Sentry get codes, counts and row numbers. Never cell values.
- Health, welfare, religion and salary are not accepted by any general importer. Salary is its own restricted adapter.
- Runbook before a `CUTOVER` or `HISTORY` commit: create a Neon branch as a restore point.
