# Book copies (confirmed)

Every physical book gets a record and an accession number. Loans point at a copy.

## Faults in the current counters this replaces [read, not run]
- `issueBorrowing` checks `availableCopies` before its transaction: two issues of the last copy can both succeed and leave -1.
- `archiveBook` sets both counts to 0 even with copies on loan; a later return gives 1 available of 0.
- `updateBook` accepts `totalCopies` without adjusting `availableCopies`.
- `getLibraryInventoryHealth` subtracts lost loans from a total that already excludes them, so "borrowed" is too low. Copies marked damaged on the shelf count as borrowed.
- A copy returned damaged goes back to available, but one marked damaged on the shelf does not, and nothing restores it.

## Model
```prisma
enum CopyStatus { AVAILABLE ON_LOAN DAMAGED LOST WITHDRAWN }
model BookCopy {
  id          String     @id @default(cuid())
  bookId      String
  accessionNo String     @unique
  status      CopyStatus @default(AVAILABLE)
  shelf       String?
  acquiredOn  DateTime?  @db.Date
  notes       String?
  createdAt   DateTime   @default(now())
  updatedAt   DateTime   @updatedAt
  book        Book       @relation(fields: [bookId], references: [id], onDelete: Restrict)
  @@index([bookId, status])
  @@map("book_copies")
}
```
`Borrowing.copyId` required. `BookConditionLog`: `copyId` replaces `copies`.
Hand SQL: unique index on `borrowings("copyId") WHERE status IN ('ACTIVE','OVERDUE')`; `CHECK ("availableCopies" >= 0 AND "availableCopies" <= "totalCopies")` on the books table.

## Rules
- `totalCopies` = AVAILABLE + ON_LOAN + DAMAGED. `availableCopies` = AVAILABLE. Only `bookCopyService.recount(tx, bookId)` writes them.
- Every status change claims the old status with `updateMany`; count 0 means 409.
- Return good: AVAILABLE. Return damaged: DAMAGED (new behaviour: not lendable until repaired). Return lost: LOST.
- DAMAGED to AVAILABLE is "Mark repaired". LOST to AVAILABLE is "Found"; any charge is cancelled through the existing fine request, not automatically.
- Archive withdraws shelf copies and is refused while any copy is on loan.

## API
| Route | Permission | Change |
|---|---|---|
| GET `/library/:id/copies` | viewCatalog (staff see borrower) | new |
| POST `/library/:id/copies` | registerCopies (exists, unused) | new: a list, or prefix + start + count |
| PATCH `/library/copies/:copyId/status` | markDamaged, markLost or manageCatalog by target | new |
| PATCH `/library/:id/condition` | | removed |
| GET `/library/barcode/:barcode` | | accession number first, then title barcode |
| POST `/library/borrowings/issue` | issueBook | `copyId` replaces `bookId` |
| PATCH `/library/borrowings/:id/return` | processReturn | moves the copy inside the existing financial transaction |
| POST `/library`, PATCH `/library/:id` | manageCatalog | `totalCopies` removed; create may include first copies |
| DELETE `/library/:id` | manageCatalog | guard above |

## Files
`packages/shared/schemas/library.ts`, `types/api.ts` (copy and loan types); new `services/bookCopyService.ts`; `libraryService.ts` (create, update, archive, issue, return, condition report, stats); `analyticsService.ts` and `analytics/libraryAnalytics.ts` (count from copy status); `reportService.ts`, `reportExportService.ts` (accession number on overdue and condition reports); `algoliaService.ts` unchanged fields, reindex after recount; `routes/library.ts`; `hooks/useLibrary.ts` (new `useCopies`, `useAddCopies`, `useSetCopyStatus`; update issue, scan, condition); `hooks/useStudents.ts` (loan shape).

## Screens
- `library/page.tsx`: add-book dialog asks "First copies" (prefix, start, count) instead of a number; book detail lists copies with status and borrower, **Add copies**, and per-copy **Mark damaged**, **Mark lost**, **Mark repaired**, **Found**, **Withdraw**; issue dialog takes a scanned or typed accession number, or picks from available copies; returns and overdue tables show it.
- `components/library/MyLibrary.tsx`, parent and student loan views: show accession number.
- `LibraryDashboard`, `LibraryPanels`, `reports`: add Damaged as its own figure. Do this after analytics AH-4 and AH-5 have moved these files, or through them.
- `studentClearanceService` (Student 360 SIS-4) reads open loans: update it with the loan shape.

## Accept
Integration: two issues of one copy, one wins; archive with a loan refused; counters equal a recount after issue, return in each condition, renew, repair, found; fine tests in `libraryFines.itest.ts` updated and passing.
