# API, services and existing code

## New router `server/routes/imports.ts`, mounted `/api/imports`
All routes use `verifyAuth` and `requirePermission`. "A" means the adapter's domain permission is also checked in the service.

| Method and path | Needs | Does |
|---|---|---|
| GET `/adapters` | run | Adapters this user may use, with columns, modes, context fields |
| GET `/templates/:adapterKey` | run + A | XLSX for the given context (query validated by the adapter's schema) |
| POST `/upload-ticket` | run | Presigned R2 PUT, size and type bound |
| GET `/` | run | Own batches; all with `import.viewAll`. Cursor paging, filters: adapter, status |
| POST `/` | run + A | Create batch from `{adapterKey, fileKey, fileName, mode, context}`; returns sheets, headings, suggested mapping, earlier batches with the same file hash |
| GET `/:id` | owner or viewAll | Batch, totals, progress |
| PUT `/:id/mapping` | owner + A | `{sheetName, mapping, options}`; stages rows |
| POST `/:id/check` | owner + A | One chunk of checking; `{done, checked, total}` |
| GET `/:id/rows` | owner or viewAll + A | Paged; filter by status; restricted columns masked |
| PATCH `/:id/rows/:rowNumber` | owner + A | Change values, choose a match, exclude; re-checks the row |
| POST `/:id/submit` | owner + A | To approval (adapters that need it) |
| POST `/:id/approve` | approve + A, not creator | `{revision}`; stale revision returns 409 |
| POST `/:id/reject` | approve + A | `{reason}` |
| POST `/:id/commit` | owner or approver + A | One chunk; `Idempotency-Key` |
| GET `/:id/result-file` | owner or viewAll + A | XLSX of every row with its outcome and reason (formula safe) |
| GET `/:id/source` | owner or viewAll + A | Short signed URL; audited |
| POST `/:id/reverse-preview` | approve + A | What can be undone and why not the rest |
| POST `/:id/reverse` | approve + A | `{reason}`; chunked like commit |
| DELETE `/:id` | owner | Discard before commit; deletes rows and file |
| GET/POST/DELETE `/mappings` | run | Saved column mappings |

Also: POST `/api/accounts/invitations` and GET same (IMP-2.7).

Errors use the existing `sendError`: 400 bad input, 403 permission or ownership, 404 (also for other people's batches), 409 state, lease or revision, 413 too large, 415 wrong type, 422 file rejected (`code` names the reason), 429.

Audit actions (add to `ACTION_SEVERITY`): `import.created`, `.mapped`, `.submitted`, `.approved`, `.rejected`, `.committed`, `.reversed`, `.discarded`, `.source_downloaded`; `account.invited`. Commit and reverse are HIGH. Entries carry batch id and counts, not row values.

## Adapter contract (`services/imports/types.ts`)
```ts
export interface ImportAdapter<Row, Ctx> {
  key: string; version: number; label: string
  permission: Permission
  modes: ImportMode[]
  context: z.ZodType<Ctx>
  columns: ColumnSpec[]        // key, label, aliases, type, required, restricted
  needsApproval: boolean
  atomicity: 'batch' | 'group'
  chunkSize: number
  authorize(user: AuthUser, ctx: Ctx): Promise<void>      // ownership, closed periods
  groupKey?(row: Row): string
  load(ctx: Ctx, rows: Row[], db: Db): Promise<Lookups>   // bulk reads, no N+1
  check(row: Row, lookups: Lookups, ctx: Ctx, mode: ImportMode): RowVerdict   // pure
  commit(tx: Tx, rows: CheckedRow<Row>[], ctx: Ctx, actor: Actor): Promise<RecordLink[]>
  reverse(tx: Tx, link: RecordLink, actor: Actor): Promise<{ done: true } | { done: false; reason: string }>
  afterCommit?(links: RecordLink[]): Promise<void>
}
```

## New files
`packages/shared/schemas/imports.ts`, `packages/shared/types/imports.ts`.
`server/services/imports/`: `types.ts`, `registry.ts`, `batchService.ts` (create, map, discard, transitions), `checkService.ts`, `commitService.ts` (lease, chunks), `approvalService.ts`, `reverseService.ts`, `identityService.ts` (matching, external ids), `resultFile.ts`, `retention.ts`, `files/{inspectXlsx,readWorkbook,readCsv,template,cells}.ts`, `adapters/<key>.ts`.
`server/services/accounts/invitationService.ts`.

## Existing code that changes
| File | Change |
|---|---|
| `packages/shared/types/permissions.ts` | `import.run` (admin, high_rank, finance, library, lower_rank, academic, hr, exam_officer), `import.approve` and `import.viewAll` (admin, high_rank) |
| `packages/shared/constants/pageAccess.ts` | `/imports` for the `import.run` roles |
| `lib/api-app.ts` | mount router; keep 50 KB global limit |
| `lib/storage.ts`, `lib/directUpload.ts` | `FILE_PREFIX.IMPORT`, private, 4 MB |
| `lib/ratelimit-policies.ts` | `import-upload`, `import-commit` |
| `server/lib/statementFile.ts` | use `readWorkbook`/`inspectXlsx`; keep bank rules here |
| `services/reconciliationService.ts` | none beyond the parser call |
| `services/studentService.ts` | after the Student 360 merge: extract `createStudentRecord(tx, data, effects)` from the one-transaction admission, using `studentDuplicateService` and `enrollmentService.openPlacement`; effects: account, mail, guardian proposal, search index. Screen passes all on; importer all off. Registration numbers via `SequenceCounter` |
| HR services (`hr/employmentService`, `hr/accountService`) | call them; no changes of our own. `hrService.ts` is replaced by HR-1 |
| `services/classService.ts` | extract create and subject-assignment cores |
| `services/examService.ts` | export marks checks only, after exam EX-13; merge-safe saving and never recomputing `IMPORTED` are built by the exam lane |
| `services/attendanceService.ts` | export mark core; reject non-members and future dates; keep HC's correction rule and `HC-SEAM` lines |
| `services/feeService.ts`, `bulkInvoiceService.ts`, `invoiceAccrualService.ts`, `studentStatementService.ts`, `services/studentClearanceService.ts` | handle `kind/term 0` ("Brought forward"); exclude from bulk generation and late penalties. Reporting figures are analytics AH-1.3's |
| `services/libraryService.ts` | counters owned by `bookCopyService`; issue and return by copy, keeping the lending rules settings ACC-3.1 adds |
| assets plan services (`resources/stockCommandService`, `assetService`, `catalogueService`) | call them; `inventoryService.ts` is deleted by assets AIH-1.2. Opening stock and valuation cores are theirs |
| timetable writers (`routes/classes.ts`, `services/classService.ts`, approvals `academicAdapters.ts`; confirm with grep on `timetableSlot`) | export the clash check |
| `services/supplierInvoiceService.ts`, `staffLoanService.ts` | opening-record cores without new disbursement or expense posting |
| `services/algoliaService.ts` | bulk index |
| `services/auditService.ts` | new actions |
| `app/api/cron/daily-tasks/route.ts` | call `retention.purge()` and release dead leases |
| `components/exams/ManebRegistrationPanel.tsx`, `app/(auth)/library/page.tsx` | use `lib/csv.ts` |

Route files with **no change**: algoliaAdmin, analytics, announcements, applications, approvals, assets, assignments, audit, auth, calendar, financeAccounts, financeAssets, financeControl, financeLedger, financeRepair, financeReports, gallery, guardianClaim, guardians, health, holidays, locations, monitoring, monitoring-vercel, notifications, openingBalances, parent, payroll, pendingActions, placements, procurement, promotion, public, reporting, reports, search, settings, signatures, stocktakes. Changed: hr (0.1), exams (0.4), financeReconciliation (parser), finances, library, students, attendance, classes, inventory (their services gain extracted cores; request and response shapes stay), users and sessions (`pend_`). Plus the new `imports` and invitation routes.
