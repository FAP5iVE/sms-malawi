/*
 * apps/web/src/server/services/libraryService.ts
 *
 * [CHANGE TYPE]: MAJOR REWRITE of the digital-resource and fine-lifecycle
 *   functions — borrowing/return core logic (issueBorrowing, listBorrowings,
 *   markOverdueBorrowings, the catalog functions) is otherwise correct and
 *   unaffected.
 * [R-PHASE]: R12 — Library Domain & the Storage API Contract Fix
 *   (previously R10 — Finance II: Payroll, Forecasting & the
 *   Finance↔Library Reconciliation)
 * [PURPOSE]:
 *   1. uploadDigitalResource()/getDigitalResourceViewUrl(): fixed the
 *      build-breaking storage-contract bug — uploadFile() was called with
 *      STORAGE_BUCKETS.DIGITAL_LIBRARY (a StorageBucket, the literal
 *      'school_files', not a FilePrefix) and getDigitalResourceViewUrl()
 *      imported a `getViewUrl` export that does not exist in storage.ts.
 *      Repointed at FILE_PREFIX.DIGITAL_RESOURCE (added this phase) and
 *      getSignedViewUrl() respectively — the correct choice per that
 *      function's own doc comment ("All sensitive file access must go
 *      through this"), not getPublicViewUrl (explicitly documented as
 *      forbidden for protected categories). Also fixed
 *      uploadDigitalResource() assigning uploadFile()'s whole UploadResult
 *      object directly to the `fileKey` string column instead of its
 *      `.fileId` — the identical class of defect R10 fixed in
 *      receiptService.ts/reportExportService.ts.
 *   2. returnBook(): removed the `borrowing.borrowerType === 'STUDENT'`
 *      gate on LibraryFine creation — a staff borrower now accrues a real
 *      LibraryFine row the same as a student would (previously a staff
 *      borrower's computed fineAmount was written to Borrowing.fineAmount
 *      only, with no LibraryFine row ever created, so no finance-module
 *      consequence ever reached them). The new LibraryFine row also links
 *      back to its Borrowing via the new borrowingId relation (schema,
 *      this phase).
 *   3. returnBook(): FINE_PER_DAY_MWK is no longer a hardcoded module
 *      constant — the per-day rate now comes from
 *      settingsService.get(SETTING_KEYS.LIBRARY_FINE_PER_DAY), so an
 *      admin editing the Library Settings panel actually changes what
 *      returnBook() charges on the very next return.
 *   4. returnBook(): a DAMAGED condition is now persisted on the
 *      Borrowing row's new `condition` field (schema, this phase) instead
 *      of collapsing into the identical RETURNED status a clean return
 *      produces — the returned status/condition pair is now
 *      (RETURNED, GOOD) for a clean return, (RETURNED, DAMAGED) for a
 *      damaged-but-returned copy, and (LOST, LOST) for a lost copy.
 *   5. returnBook(): marking a copy LOST now decrements Book.totalCopies
 *      (not only availableCopies) — getLibraryStats().totalBooks
 *      previously kept counting a lost, unreplaced copy as part of the
 *      collection indefinitely.
 *   6. Added `import 'server-only'`.
 * [DEPENDS ON]: apps/web/src/lib/storage.ts (FILE_PREFIX.DIGITAL_RESOURCE,
 *   same phase), apps/web/prisma/schema.prisma (LibraryFine.staffId/
 *   borrowingId, Borrowing.condition — same phase),
 *   apps/web/src/server/services/settingsService.ts (SETTING_KEYS.
 *   LIBRARY_FINE_PER_DAY — already existed prior to this phase)
 */
import 'server-only'
import { prisma }   from '@/lib/prisma'
import { logger }   from '@/lib/logger'
import { getSignedViewUrl } from '@/lib/storage'
import { differenceInDays }   from 'date-fns'
import type { CreateBookInput, IssueBorrowingInput, ReturnBorrowingInput, CreateDigitalResourceInput } from '@shared/schemas/library'
import { recordDigitalResourceView } from './digitalViewRecorder'
import * as algolia from '@/server/services/algoliaService'
import * as settingsService from '@/server/services/settingsService'
import * as notificationFeedService from '@/server/services/notificationFeedService'
import * as auditService from '@/server/services/auditService'
import { createFine } from '@/server/services/libraryWorkflowService'
import { FinancialError, runFinancialTransaction } from '@/server/lib/financialUnitOfWork'
import { SETTING_KEYS } from '@shared/types/settings'
import { fineOutstanding, OPEN_FINE_STATUSES } from '@shared/schemas/finance'

// ─── CATALOG ─────────────────────────────────────────────
// [PRODUCTION FIX 2026-07-28] Was category/search/available only, with a
// hardcoded orderBy — the librarian console needs real sort control
// (title/author/year/availableCopies) plus publisher and year filters.
export async function listBooks(filters: {
  category?: string; search?: string; available?: boolean
  publisher?: string; year?: number
  sortBy?: 'title' | 'author' | 'publishedYear' | 'availableCopies'
  sortDir?: 'asc' | 'desc'
} = {}) {
  return prisma.book.findMany({
    where: {
      ...(filters.category  ? { category: filters.category as never } : {}),
      ...(filters.available ? { availableCopies: { gt: 0 } } : {}),
      ...(filters.publisher ? { publisher: { contains: filters.publisher, mode: 'insensitive' } } : {}),
      ...(filters.year      ? { publishedYear: filters.year } : {}),
      ...(filters.search    ? {
        OR: [
          { title:  { contains: filters.search, mode: 'insensitive' } },
          { author: { contains: filters.search, mode: 'insensitive' } },
          { isbn:   { contains: filters.search } },
        ]
      } : {}),
    },
    orderBy: { [filters.sortBy ?? 'title']: filters.sortDir ?? 'asc' },
  })
}

export async function getBook(id: string) {
  return prisma.book.findUniqueOrThrow({
    where: { id },
    // [R21] BookDetailModal's "Currently on loan" list needs a real
    // borrower name (borrowerLabel() reads .student/.staff) — this
    // previously only included the raw Borrowing rows with opaque
    // studentId/staffId strings.
    include: {
      borrowings: {
        where: { status: 'ACTIVE' },
        orderBy: { issuedAt: 'desc' },
        include: {
          student: { select: { firstName: true, lastName: true, registrationNo: true, class: { select: { name: true } } } },
          staff:   { select: { firstName: true, lastName: true, employeeNo: true, department: true } },
        },
      },
    },
  })
}

// [PRODUCTION FIX 2026-07-28] Catalog management had create + list but no
// edit/archive path at all — confirmed missing at schema, service, and
// route layers.
export async function updateBook(id: string, data: import('@shared/schemas/library').UpdateBookInput) {
  const book = await prisma.book.update({ where: { id }, data })
  // [FIX] createBook indexes to Algolia but updateBook never did — an
  // edited title/author/category/isbn would keep showing the pre-edit
  // values in search indefinitely.
  void algolia.updateBook({
    objectID:        book.id,
    title:           book.title,
    author:          book.author,
    isbn:            book.isbn ?? null,
    category:        book.category,
    availableCopies: book.availableCopies,
    totalCopies:     book.totalCopies,
    publisher:       book.publisher ?? null,
    publishedYear:   book.publishedYear ?? null,
    shelf:           book.shelf ?? null,
  })
  return book
}

/** "Archive" reduces totalCopies/availableCopies to 0 rather than a hard
 *  delete — a book with borrowing history can't be deleted without
 *  orphaning those records, and the catalog convention elsewhere in this
 *  codebase is soft-removal, not destructive delete. */
export async function archiveBook(id: string) {
  const book = await prisma.book.update({ where: { id }, data: { totalCopies: 0, availableCopies: 0 } })
  // [FIX] Same gap as updateBook — an archived book (0 copies) stayed
  // indexed in Algolia as if it were still available.
  void algolia.updateBook({
    objectID:        book.id,
    availableCopies: book.availableCopies,
    totalCopies:     book.totalCopies,
  })
  return book
}

// [PRODUCTION FIX 2026-07-28] LibraryFine rows were created automatically
// on an overdue return, and library.clearFine already existed as a real
// permission — but there was no way to actually LIST fines (only the
// separate waiver-request workflow existed) and no way to clear/mark one
// paid at all. studentId/staffId are plain string FKs with no declared
// relation on this model (documented in the model's own comments), so
// names are batch-resolved rather than joined.
export async function listFines(status?: string) {
  const fines = await prisma.libraryFine.findMany({
    where: status ? { status: status as never } : {},
    orderBy: { createdAt: 'desc' },
  })
  const studentIds = fines.filter((f) => f.studentId).map((f) => f.studentId as string)
  const staffIds = fines.filter((f) => f.staffId).map((f) => f.staffId as string)
  const [students, staff] = await Promise.all([
    studentIds.length ? prisma.student.findMany({ where: { id: { in: studentIds } }, select: { id: true, firstName: true, lastName: true } }) : [],
    staffIds.length ? prisma.staffProfile.findMany({ where: { id: { in: staffIds } }, select: { id: true, firstName: true, lastName: true } }) : [],
  ])
  const studentById = new Map(students.map((s) => [s.id, `${s.firstName} ${s.lastName}`]))
  const staffById = new Map(staff.map((s) => [s.id, `${s.firstName} ${s.lastName}`]))

  return fines.map((f) => ({
    ...f,
    // [FIX] LibraryFine.amount is a Prisma Decimal — serialized through
    // res.json() it arrives client-side as a STRING (Decimal.toJSON()),
    // not a number. Per-row display still looked correct because
    // formatMWK() internally does ToNumber() coercion, but any client-side
    // arithmetic (e.g. summing pending/paid/assessed totals with the `+`
    // operator) silently did STRING CONCATENATION instead of addition —
    // "7500.00" + "14500.00" → "7500.0014500.00" — which is exactly the
    // absurd multi-quadrillion-Kwacha totals reported on the ledger's
    // summary cards. Coercing to a real number here fixes it for every
    // consumer, not just this one screen.
    amount: Number(f.amount),
    amountPaid: Number(f.amountPaid),
    borrowerName: f.studentId ? studentById.get(f.studentId) ?? 'Unknown student'
      : f.staffId ? staffById.get(f.staffId) ?? 'Unknown staff' : 'Unknown',
  }))
}

export async function clearFine(id: string, actorUid: string) {
  return prisma.libraryFine.update({
    where: { id },
    data: { status: 'PAID', paidAt: new Date(), clearedByUid: actorUid },
  })
}

export async function createBook(data: CreateBookInput, actorUid: string) {
  const book = await prisma.book.create({
    data: {
      title:         data.title,
      author:        data.author,
      isbn:          data.isbn ?? null,
      category:      data.category,
      publisher:     data.publisher ?? null,
      publishedYear: data.publishedYear ?? null,
      totalCopies:   data.totalCopies,
      availableCopies: data.totalCopies,
      barcode:       data.barcode ?? null,
      shelf:         data.shelf ?? null,
    },
  })
  logger.info({ event: 'book.create', bookId: book.id, actorUid })
  void algolia.indexBook({
    objectID:       book.id,
    title:          book.title,
    author:         book.author,
    isbn:           book.isbn ?? null,
    category:       book.category,
    totalCopies:    book.totalCopies,
    availableCopies: book.availableCopies,
    publisher:      book.publisher ?? null,
    publishedYear:  book.publishedYear ?? null,
    shelf:          book.shelf ?? null,
  })
  return book
}

export async function findBookByBarcode(barcode: string) {
  return prisma.book.findFirst({ where: { barcode } })
}

// ─── BORROWING ───────────────────────────────────────────
export async function issueBorrowing(data: IssueBorrowingInput, actorUid: string) {
  const book = await prisma.book.findUniqueOrThrow({ where: { id: data.bookId } })
  if (book.availableCopies <= 0) throw new Error(`"${book.title}" has no copies available.`)

  // Check borrower has no overdue books
  const overdue = await prisma.borrowing.count({
    where: {
    ...(data.borrowerType === 'STUDENT' ? { studentId: data.studentId } : { staffId: data.staffId }),
    status: 'OVERDUE',
    },
    })
  if (overdue > 0) throw new Error('This borrower has overdue books. Return them first.')

  const [borrowing] = await prisma.$transaction([
    prisma.borrowing.create({
      data: {
        bookId: data.bookId, 
        borrowerType: data.borrowerType, 
        studentId:    data.studentId ?? null,
        staffId:      data.staffId  ?? null,
        issuedByUid:  actorUid, 
        dueDate:      new Date(data.dueDate), 
        notes:        data.notes ?? null,
      },
    }),
    prisma.book.update({
      where: { id: data.bookId },
      data: { availableCopies: { decrement: 1 } },
    }),
  ])
  logger.info({ event: 'book.issued', borrowingId: borrowing.id, bookId: data.bookId, borrowerId: data.studentId ?? data.staffId, actorUid })
  return borrowing}

export async function returnBook(borrowingId: string, data: ReturnBorrowingInput, actorUid: string) {
  const borrowing = await prisma.borrowing.findUniqueOrThrow({
    where: { id: borrowingId },
    include: {
      book:    true,
      student: { select: { firebaseUid: true } },
      staff:   { select: { uid: true } },
    },
  })
  if (borrowing.status === 'RETURNED') throw new Error('Book already returned.')
  // A lost loan is closed. Returning it again would restore a copy the collection no
  // longer counts and, now that a return can carry a charge, bill the borrower twice.
  if (borrowing.status === 'LOST') throw new Error('This loan is already recorded as lost.')

  const finePerDayMwk = await settingsService.get(SETTING_KEYS.LIBRARY_FINE_PER_DAY)

  const now        = new Date()
  const overdueDays = Math.max(0, differenceInDays(now, borrowing.dueDate))
  const fineAmount  = overdueDays * finePerDayMwk

  const condition = data.condition ?? 'GOOD'
  // The damage / loss charge is typed by the librarian; it only applies to a copy that
  // came back DAMAGED or was LOST. Kept separate from the computed overdue (LATE) fine.
  const conditionFee = condition === 'GOOD' ? 0 : Math.round((data.fee ?? 0) * 100) / 100
  const conditionNote = data.notes?.trim()

  let fineId: string | undefined
  let conditionFeeId: string | undefined
  const accrue = await settingsService.isFinanceV2('fines')

  // [FIX] The return and BOTH charges are written in one transaction. Previously the
  // damage / loss fee was a second HTTP call made by the browser after the return had
  // succeeded; that call was rejected by validation (null studentId/staffId) and the
  // error was swallowed, so a copy was marked lost/damaged with no charge ever saved.
  await runFinancialTransaction({ actorUid }, async (tx) => {
    const status = condition === 'LOST' ? 'LOST' : 'RETURNED'
    // [P6-01] The loan is claimed first: the check above reads outside the transaction, so two returns sent together
    // could both pass it and charge the borrower twice.
    const claim = await tx.borrowing.updateMany({
      where: { id: borrowingId, status: { in: ['ACTIVE', 'OVERDUE'] } },
      data: { returnedAt: now, status },
    })
    if (claim.count !== 1) {
      throw new FinancialError('STATE_CONFLICT', 409, 'This loan has already been closed. Reload the list.')
    }

    if (condition === 'LOST') {
      // A lost copy leaves the collection entirely — decrement both
      // totalCopies and (implicitly, by not restoring it) availableCopies,
      // so getLibraryStats().totalBooks stops overstating the collection.
      await tx.book.update({
        where: { id: borrowing.bookId },
        data: { totalCopies: { decrement: 1 } },
      })
    } else {
      // GOOD or DAMAGED — the physical copy is back on the shelf either way.
      await tx.book.update({
        where: { id: borrowing.bookId },
        data: { availableCopies: { increment: 1 } },
      })
    }

    const charged = {
      studentId:   borrowing.studentId,
      staffId:     borrowing.staffId,
      bookTitle:   borrowing.book.title,
      borrowingId: borrowing.id,
    }
    const transactionIds = new Map<string, string | undefined>()
    // Overdue fine — a STUDENT and a STAFF borrower both accrue a real fine row.
    if (fineAmount > 0) {
      const { fine, transactionId } = await createFine(tx, {
        ...charged, kind: 'LATE', amount: fineAmount,
        reason: `${overdueDays} overdue day(s) at MWK ${finePerDayMwk}/day`,
      }, { uid: actorUid }, { accrue })
      fineId = fine.id
      transactionIds.set(fine.id, transactionId)
    }

    // Damage / loss fine — linked to the same loan, told apart by `kind`.
    if (conditionFee > 0 && condition !== 'GOOD') {
      const { fine, transactionId } = await createFine(tx, {
        ...charged, kind: condition, amount: conditionFee,
        reason: conditionNote || `Book returned ${condition.toLowerCase()}.`,
      }, { uid: actorUid }, { accrue })
      conditionFeeId = fine.id
      transactionIds.set(fine.id, transactionId)
    }

    // Borrowing.fineAmount / fineId describe the overdue (LATE) fine only, as before;
    // the damage / loss fine is reachable through LibraryFine.borrowingId.
    await tx.borrowing.update({
      where: { id: borrowingId },
      data: { returnedAt: now, status, condition, fineAmount: fineAmount || null, fineId: fineId ?? null, notes: data.notes ?? null },
    })

    // [P1-11] Each charge raised by this return, recorded with it. Last: the audit chain is the last lock.
    const charges = [
      { fineId, kind: 'LATE', amount: fineAmount },
      { fineId: conditionFeeId, kind: condition, amount: conditionFee },
    ]
    for (const charge of charges) {
      if (!charge.fineId) continue
      await auditService.recordFinancial(tx, {
        action: 'library.fine_applied', entityType: 'LibraryFine', entityId: charge.fineId, actorUid,
        financialTransactionId: transactionIds.get(charge.fineId),
        after: {
          borrowingId, studentId: borrowing.studentId, staffId: borrowing.staffId,
          kind: charge.kind, amount: charge.amount,
        },
      })
    }
  })

  logger.info({ event: 'book.returned', borrowingId, overdueDays, fineAmount, conditionFee, condition, actorUid })

  // Tell the borrower what was charged and why. Best-effort: the return is already saved,
  // and pushToFeed never throws, but a notification must not be able to fail a return.
  const borrowerUid = borrowing.student?.firebaseUid ?? borrowing.staff?.uid
  if (borrowerUid && (fineId || conditionFeeId)) {
    try {
      // [I-441] With how to pay.
      const how = await settingsService.get(SETTING_KEYS.LIBRARY_FINES_PAY_INSTRUCTIONS)
      await notificationFeedService.pushToFeed(borrowerUid, {
        title: 'Library fine added',
        body: `${describeReturnCharges({
          bookTitle: borrowing.book.title,
          condition,
          overdueDays,
          lateFine: fineId ? fineAmount : 0,
          conditionFee: conditionFeeId ? conditionFee : 0,
        })} ${how ?? ''}`.trim(),
        type: 'WARNING',
        category: 'library_fine',
        actionUrl: borrowing.studentId ? '/reports?tab=library' : '/library',
      })
    } catch (err) {
      logger.error({ err, borrowingId }, '[library] fine notification failed')
    }
  }

  return { overdueDays, fineAmount, fineId, conditionFee, conditionFeeId }
}

/** One plain sentence per charge, for the borrower's notification. */
export function describeReturnCharges(p: {
  bookTitle: string
  condition: 'GOOD' | 'DAMAGED' | 'LOST'
  overdueDays: number
  lateFine: number
  conditionFee: number
}): string {
  const mwk = (n: number) => `MWK ${n.toLocaleString('en-GB')}`
  const parts: string[] = []
  if (p.conditionFee > 0) {
    parts.push(`${mwk(p.conditionFee)} for "${p.bookTitle}" — ${p.condition === 'LOST' ? 'recorded as lost' : 'returned damaged'}.`)
  }
  if (p.lateFine > 0) {
    parts.push(`${mwk(p.lateFine)} late fee for "${p.bookTitle}" — ${p.overdueDays} day${p.overdueDays === 1 ? '' : 's'} overdue.`)
  }
  return parts.join(' ')
}

// [PRODUCTION FIX — R21] The redesigned Borrowings tab (Active Borrowings)
// needs three things the previous filter set couldn't do at all:
//   1. A real borrower name/registration/class/department in the row —
//      previously only book was included; studentId/staffId were opaque
//      ids with no join anywhere in this function.
//   2. A single search box across borrower name, student ID, book title,
//      and barcode (the screenshot's "Search borrower name, student ID,
//      book title, or barcode…") — done as one OR clause across the real
//      Student/Staff/Book relations (Borrowing.student/.staff/.book are
//      all declared @relation fields, unlike LibraryFine's plain-string
//      ids, so this is a direct Prisma filter, not a batch-lookup
//      workaround).
//   3. `unreturned` (ACTIVE+OVERDUE, i.e. every currently-out loan — the
//      "All Loans" chip) and `dueSoon` (ACTIVE and due within 3 days —
//      the "Due Soon" chip) — neither existed as a queryable shape before;
//      `overdue` (dueDate < now) is kept for backward compatibility with
//      existing callers (LibraryDashboard's overdue-count usage).
export async function listBorrowings(filters: {
  studentId?: string; staffId?: string; status?: string; overdue?: boolean
  unreturned?: boolean; dueSoon?: boolean; search?: string
} = {}) {
  const now = new Date()
  const dueSoonEnd = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000)
  return prisma.borrowing.findMany({
    where: {
      ...(filters.studentId  ? { studentId: filters.studentId } : {}),
      ...(filters.staffId   ? { staffId: filters.staffId } : {}),
      ...(filters.status     ? { status: filters.status as never } : {}),
      ...(filters.overdue    ? { dueDate: { lt: now }, status: 'ACTIVE' } : {}),
      ...(filters.unreturned  ? { status: { in: ['ACTIVE', 'OVERDUE'] } } : {}),
      ...(filters.dueSoon    ? { status: 'ACTIVE', dueDate: { gte: now, lte: dueSoonEnd } } : {}),
      ...(filters.search    ? {
        OR: [
          { book:    { title:  { contains: filters.search, mode: 'insensitive' } } },
          { book:    { barcode: { contains: filters.search, mode: 'insensitive' } } },
          { student: { firstName: { contains: filters.search, mode: 'insensitive' } } },
          { student: { lastName:  { contains: filters.search, mode: 'insensitive' } } },
          { student: { registrationNo: { contains: filters.search, mode: 'insensitive' } } },
          { staff:   { firstName: { contains: filters.search, mode: 'insensitive' } } },
          { staff:   { lastName:  { contains: filters.search, mode: 'insensitive' } } },
          { staff:   { employeeNo: { contains: filters.search, mode: 'insensitive' } } },
        ],
      } : {}),
    },
    include: {
      book:    { select: { title: true, author: true, isbn: true, barcode: true } },
      student: { select: { firstName: true, lastName: true, registrationNo: true, class: { select: { name: true } } } },
      staff:   { select: { firstName: true, lastName: true, employeeNo: true, department: true } },
    },
    orderBy: { dueDate: 'asc' },
  })
}

// ─── A BORROWER'S OWN LOANS AND FINES ────────────────────
// Students and staff who hold no library-desk permissions still need to see what THEY
// have borrowed and what THEY owe (library.viewOwnBorrowings / library.viewOwnFines — held
// by every student and staff role, but until now used by no endpoint). These are scoped
// to the signed-in person by their auth uid; no id is ever taken from the request.

/** The Student or StaffProfile row that belongs to an auth uid, if either. */
async function resolveBorrower(uid: string): Promise<{ studentId: string } | { staffId: string } | null> {
  const student = await prisma.student.findUnique({ where: { firebaseUid: uid }, select: { id: true } })
  if (student) return { studentId: student.id }
  const staff = await prisma.staffProfile.findUnique({ where: { uid }, select: { id: true } })
  return staff ? { staffId: staff.id } : null
}

export type MyBorrowingStatus = 'ACTIVE' | 'OVERDUE' | 'RETURNED' | 'LOST'

export async function listMyBorrowings(uid: string) {
  const finePerDay = await settingsService.get(SETTING_KEYS.LIBRARY_FINE_PER_DAY)
  const who = await resolveBorrower(uid)
  if (!who) return { finePerDay, loans: [] }

  const loans = await prisma.borrowing.findMany({
    where: who,
    include: {
      book:         { select: { title: true, author: true, barcode: true } },
      libraryFines: { select: { amount: true, amountPaid: true, status: true } },
    },
    orderBy: { issuedAt: 'desc' },
  })

  const now = new Date()
  return {
    finePerDay,
    loans: loans.map((l) => {
      const open = l.returnedAt === null && l.status !== 'LOST'
      // Same rule returnBook() charges by: full 24-hour days past the due date.
      const daysOverdue = open ? Math.max(0, differenceInDays(now, l.dueDate)) : 0
      const status: MyBorrowingStatus = open && now > l.dueDate ? 'OVERDUE' : (l.status === 'OVERDUE' ? 'ACTIVE' : l.status)
      // A cancelled fine was raised in error, so it was never charged.
      const charged = l.libraryFines.filter((f) => f.status !== 'CANCELLED').reduce((sum, f) => sum + Number(f.amount), 0)
      const chargedPending = l.libraryFines.reduce((sum, f) => sum + fineOutstanding(f), 0)
      return {
        id:             l.id,
        bookTitle:      l.book.title,
        author:         l.book.author,
        barcode:        l.book.barcode ?? null,
        issuedAt:       l.issuedAt.toISOString(),
        dueDate:        l.dueDate.toISOString(),
        returnedAt:     l.returnedAt?.toISOString() ?? null,
        status,
        condition:      l.condition,
        daysOverdue,
        // Building up on a book still out — not charged until it is returned.
        accruedLateFee: daysOverdue * finePerDay,
        chargedTotal:   charged,
        chargedPending,
      }
    }),
  }
}

export async function listMyFines(uid: string) {
  const who = await resolveBorrower(uid)
  if (!who) return []
  const fines = await prisma.libraryFine.findMany({
    where: who,
    include: { waiverRequests: { orderBy: { createdAt: 'desc' }, take: 1 } },
    orderBy: { createdAt: 'desc' },
  })
  return fines.map((f) => {
    const w = f.waiverRequests[0]
    return {
      id:          f.id,
      fineNumber:  f.fineNumber ?? null,
      bookTitle:   f.bookTitle,
      kind:        f.kind,
      amount:      Number(f.amount),
      amountPaid:  Number(f.amountPaid),
      reason:      f.reason,
      status:      f.status,
      borrowingId: f.borrowingId ?? null,
      createdAt:   f.createdAt.toISOString(),
      settledAt:   (f.paidAt ?? f.waivedAt ?? f.cancelledAt)?.toISOString() ?? null,
      // The latest waiver request on this fine, so the person sees where it stands.
      waiver: w
        ? { id: w.id, status: w.status as 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN', requestKind: (w.requestKind === 'CANCEL' ? 'CANCEL' : 'WAIVER') as 'WAIVER' | 'CANCEL', requestedByMe: w.requestedByUid === uid, reason: w.reason, reviewNotes: w.reviewNotes ?? null, createdAt: w.createdAt.toISOString() }
        : null,
    }
  })
}

// ─── [P6-04] MY LIBRARY FINES, WITH RECEIPTS AND "HOW TO PAY" (spec Part 4 §9.4, Part 5 §4.9) ───
// One answer for the "My library fines" screen: every fine of the signed-in student or staff member with the receipts
// that paid it, and, while something is owed, the accounts Finance has flagged to take fines. Only the masked number of
// an account leaves here; the reference a payer quoted and the person who took the money stay with Finance.

export interface MyFinePayment {
  id: string; paymentNumber: string; amount: number; method: string; paidAt: string; accountName: string; status: 'RECORDED' | 'REVERSED'
}
export interface HowToPayAccount {
  id: string; displayName: string; providerName: string | null; accountNumberMasked: string | null; supportedMethods: string[]
}
export interface HowToPay { instructions: string; allowPartial: boolean; accounts: HowToPayAccount[] }

export async function getMyFinesOverview(uid: string) {
  const finesV2 = await settingsService.isFinanceV2('fines')
  const fines = await listMyFines(uid)
  if (fines.length === 0) return { finesV2, fines: [] as Array<(typeof fines)[number] & { payments: MyFinePayment[] }>, owed: 0, howToPay: null as HowToPay | null }

  const rows = await prisma.libraryFinePayment.findMany({
    where: { fineId: { in: fines.map((f) => f.id) } },
    orderBy: { paidAt: 'asc' },
    select: {
      id: true, fineId: true, paymentNumber: true, amount: true, method: true, paidAt: true, status: true,
      financialAccount: { select: { displayName: true } },
    },
  })
  const byFine = new Map<string, MyFinePayment[]>()
  for (const r of rows) {
    const list = byFine.get(r.fineId) ?? []
    list.push({
      id: r.id, paymentNumber: r.paymentNumber, amount: Number(r.amount), method: r.method,
      paidAt: r.paidAt.toISOString(), accountName: r.financialAccount.displayName, status: r.status,
    })
    byFine.set(r.fineId, list)
  }
  const owed = fines.reduce((sum, f) => sum + fineOutstanding(f), 0)

  // The panel needs the new workflow (the counter takes the money) and a balance to pay. Otherwise nothing is shown.
  let howToPay: HowToPay | null = null
  if (finesV2 && owed > 0) {
    // Loaded here, not at the top: the account service pulls in the whole money stack, which a library read need not.
    const financialAccountService = await import('@/server/services/financialAccountService')
    const [accounts, instructions, allowPartial] = await Promise.all([
      financialAccountService.listSelectable({ use: 'RECEIVE_FINES' }),
      settingsService.get(SETTING_KEYS.LIBRARY_FINES_PAY_INSTRUCTIONS),
      settingsService.get(SETTING_KEYS.LIBRARY_FINES_ALLOW_PARTIAL),
    ])
    howToPay = {
      instructions: typeof instructions === 'string' ? instructions : '',
      allowPartial: allowPartial === true,
      accounts: accounts.map((a) => ({
        id: a.id, displayName: a.displayName, providerName: a.providerName ?? null,
        accountNumberMasked: a.accountNumberMasked ?? null, supportedMethods: [...a.supportedMethods],
      })),
    }
  }
  return { finesV2, fines: fines.map((f) => ({ ...f, payments: byFine.get(f.id) ?? [] })), owed, howToPay }
}

/** True when the fine is charged to the person behind this auth uid. */
export async function fineBelongsTo(uid: string, fineId: string): Promise<boolean> {
  const who = await resolveBorrower(uid)
  if (!who) return false
  const found = await prisma.libraryFine.findFirst({ where: { id: fineId, ...who }, select: { id: true } })
  return found !== null
}

// [PRODUCTION FIX — R21] "Renew (+14d)" had no backend at all — a
// librarian could only Return a loan, never extend its due date. Renewing
// resets the window to 14 days from the moment of renewal (not from the
// old due date), which also naturally clears an OVERDUE status back to
// ACTIVE — a book renewed today is, by definition, no longer overdue.
// Blocked once a copy is already RETURNED or LOST, since there is no live
// loan left to extend.
export async function renewBorrowing(borrowingId: string, actorUid: string, days = 14) {
  const borrowing = await prisma.borrowing.findUniqueOrThrow({ where: { id: borrowingId } })
  if (borrowing.status === 'RETURNED' || borrowing.status === 'LOST') {
    throw new Error('This loan has already been closed out and cannot be renewed.')
  }
  const now = new Date()
  const newDueDate = new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
  // The count and date are stored on the loan so reports can state how often loans are renewed.
  const updated = await prisma.borrowing.update({
    where: { id: borrowingId },
    data: { dueDate: newDueDate, status: 'ACTIVE', renewalCount: { increment: 1 }, lastRenewedAt: now },
  })
  logger.info({ event: 'book.renewed', borrowingId, newDueDate, actorUid, renewalCount: updated.renewalCount })
  return updated
}

// [PRODUCTION FIX — R21] "no where to see how many and what books are
// lost, damaged" — Borrowing.condition (DAMAGED/LOST) was set on return
// but never surfaced anywhere. This reads it back with the book title and
// borrower name attached, for the Reports & Fines ledger's new
// "Damaged & Lost Books" panel.
export async function getConditionReport() {
  const [returnRows, catalogRows] = await Promise.all([
    prisma.borrowing.findMany({
      where: { condition: { in: ['DAMAGED', 'LOST'] } },
      include: {
        book:    { select: { title: true } },
        student: { select: { firstName: true, lastName: true } },
        staff:   { select: { firstName: true, lastName: true } },
      },
      orderBy: { returnedAt: 'desc' },
    }),
    // [R21.2] Shelf copies marked damaged/lost directly from the
    // Catalog (markBookCondition()) — no borrower involved, so no
    // student/staff join here.
    prisma.bookConditionLog.findMany({
      include: { book: { select: { title: true } } },
      orderBy: { createdAt: 'desc' },
    }),
  ])
  const fromReturns = returnRows.map((b) => ({
    id:           b.id,
    bookId:       b.bookId,
    bookTitle:    b.book.title,
    condition:    b.condition as 'DAMAGED' | 'LOST',
    notes:        b.notes ?? undefined,
    returnedAt:   b.returnedAt ?? undefined,
    borrowerName: b.student ? `${b.student.firstName} ${b.student.lastName}`
                : b.staff   ? `${b.staff.firstName} ${b.staff.lastName}`
                : 'Unknown',
    source:       'RETURN' as const,
  }))
  const fromCatalog = catalogRows.map((c) => ({
    id:           c.id,
    bookId:       c.bookId,
    bookTitle:    c.book.title,
    condition:    c.condition as 'DAMAGED' | 'LOST',
    notes:        c.notes ?? undefined,
    returnedAt:   c.createdAt,
    borrowerName: c.copies > 1 ? `${c.copies} copies — marked from catalog` : 'Marked from catalog',
    source:       'CATALOG' as const,
  }))
  return [...fromReturns, ...fromCatalog].sort(
    (a, b) => new Date(b.returnedAt ?? 0).getTime() - new Date(a.returnedAt ?? 0).getTime(),
  )
}

// [R21.2] "no where to change [a book's] status" outside of the return
// flow — this is the standalone path: mark a shelf copy (never checked
// out, or found damaged/lost independent of any loan) directly from the
// Catalog. Caps `copies` at the book's current availableCopies — a copy
// that's out with a borrower is marked via the return flow instead,
// which already has this covered and correctly attributes it to that
// loan. DAMAGED only removes the copy from availableCopies (presumed
// repairable, still owned); LOST removes it from both availableCopies
// and totalCopies (a write-off).
export async function markBookCondition(
  bookId: string,
  input: { condition: 'DAMAGED' | 'LOST'; copies: number; notes?: string },
  actorUid: string,
) {
  const book = await prisma.book.findUniqueOrThrow({ where: { id: bookId } })
  if (input.copies > book.availableCopies) {
    throw new Error(
      `Only ${book.availableCopies} cop${book.availableCopies === 1 ? 'y' : 'ies'} of this title are currently on the shelf. ` +
      'A copy that is out on loan can only be marked damaged or lost when it is returned.',
    )
  }
  const [updatedBook, log] = await prisma.$transaction([
    prisma.book.update({
      where: { id: bookId },
      data: {
        availableCopies: { decrement: input.copies },
        ...(input.condition === 'LOST' ? { totalCopies: { decrement: input.copies } } : {}),
      },
    }),
    prisma.bookConditionLog.create({
      data: {
        bookId,
        condition: input.condition,
        copies: input.copies,
        notes: input.notes ?? null,
        recordedByUid: actorUid,
      },
    }),
  ])
  logger.info({ event: 'book.condition.marked', bookId, condition: input.condition, copies: input.copies, actorUid })
  void algolia.updateBook({
    objectID: updatedBook.id,
    availableCopies: updatedBook.availableCopies,
    totalCopies: updatedBook.totalCopies,
  })
  return { book: updatedBook, log }
}

// ─── OVERDUE CHECK (called by cron job) ──────────────────
export async function markOverdueBorrowings(): Promise<number> {
  const result = await prisma.borrowing.updateMany({
    where: { status: 'ACTIVE', dueDate: { lt: new Date() } },
    data: { status: 'OVERDUE' },
  })
  logger.info({ event: 'borrowings.overdue_marked', count: result.count })
  return result.count
}

// ─── DIGITAL LIBRARY ─────────────────────────────────────
export async function listDigitalResources(filters: {
  type?: string; form?: number; subject?: string; approvedOnly?: boolean
} = {}) {
  return prisma.digitalResource.findMany({
    where: {
      ...(filters.type         ? { type: filters.type as never } : {}),
      ...(filters.form         ? { form: filters.form } : {}),
      ...(filters.subject      ? { subject: { contains: filters.subject, mode: 'insensitive' } } : {}),
      ...(filters.approvedOnly ? { approved: true } : {}),
    },
    orderBy: { createdAt: 'desc' },
  })
}

// [PRODUCTION FIX] Was uploadDigitalResource(data, buffer, filename,
// mimeType, fileSize, uploaderUid) — took the raw file bytes and called
// uploadFile() itself. The route now uploads directly to R2 from
// the browser (see library.ts's /digital/upload-ticket and storage.ts's
// createDirectUploadTicket()), so this only needs to record the already-
// uploaded file's id/size/mimeType against a new DigitalResource row.
export async function recordDigitalResource(
  data: CreateDigitalResourceInput,
  fileId: string,
  fileSize: number,
  mimeType: string,
  uploaderUid: string
) {
  const resource = await prisma.digitalResource.create({
    data: {
      title:        data.title,
      type:         data.type,
      subject:      data.subject ?? null,
      form:         data.form ?? null,
      academicYear: data.academicYear ?? null,
      fileKey:      fileId,
      fileSize,
      mimeType,
      uploadedByUid: uploaderUid,
      approved:     false, // must be approved before student access
    },
  })
  logger.info({ event: 'digital_resource.upload', resourceId: resource.id, uploaderUid })
  return resource
}

export async function approveDigitalResource(resourceId: string, actorUid: string) {
  const resource = await prisma.digitalResource.findUniqueOrThrow({ where: { id: resourceId } })
  if (resource.approved) return resource // already approved: nothing to change, and the approval date stays as first recorded
  if (resource.rejectedAt) {
    throw Object.assign(new Error('This resource was rejected. Ask for a corrected copy to be uploaded instead.'), { status: 409 })
  }
  return prisma.digitalResource.update({
    where: { id: resourceId },
    data: { approved: true, approvedByUid: actorUid, approvedAt: new Date() },
  })
}

/**
 * Turns down an uploaded resource. The row is kept (not deleted) with who rejected it, when and why, so the
 * uploader can be told and the reports can count rejections. A rejected resource stays hidden from students.
 */
export async function rejectDigitalResource(resourceId: string, actorUid: string, reason: string) {
  const trimmed = reason.trim()
  if (!trimmed) throw Object.assign(new Error('Give a reason for rejecting this resource.'), { status: 400 })
  const resource = await prisma.digitalResource.findUniqueOrThrow({ where: { id: resourceId } })
  if (resource.approved) throw Object.assign(new Error('This resource is already approved, so it cannot be rejected.'), { status: 409 })
  if (resource.rejectedAt) throw Object.assign(new Error('This resource has already been rejected.'), { status: 409 })
  const updated = await prisma.digitalResource.update({
    where: { id: resourceId },
    data: { rejectedAt: new Date(), rejectedByUid: actorUid, rejectionReason: trimmed },
  })
  logger.info({ event: 'digital_resource.rejected', resourceId, actorUid })
  return updated
}

export async function getDigitalResourceViewUrl(resourceId: string, actorRole: string, viewerUid?: string): Promise<string> {
  const resource = await prisma.digitalResource.findUniqueOrThrow({ where: { id: resourceId } })
  if (!resource.approved && actorRole === 'student')
    throw Object.assign(new Error('Resource not yet approved.'), { status: 403 })
  const url = await getSignedViewUrl(resource.fileKey)
  // A librarian previewing a resource that is still awaiting approval is review work, not use.
  if (viewerUid && resource.approved) await recordDigitalResourceView(resource.id, viewerUid)
  return url
}

// ─── LIBRARY REPORTS ─────────────────────────────────────
// [PRODUCTION FIX 2026-07-29] "Overdue Students List by class" on the
// library dashboard was a permanent PlaceholderWidget stub (same class of
// bug as ISSUE-03/12/29 elsewhere this session) — deferred to the
// librarian console build and never actually closed out. Borrowing.student
// is a real declared relation, so this is a direct include, not a
// workaround for a missing one.
export async function getOverdueByClass() {
  const overdue = await prisma.borrowing.findMany({
    where: { status: 'OVERDUE', borrowerType: 'STUDENT', studentId: { not: null } },
    include: {
      student: { select: { firstName: true, lastName: true, class: { select: { name: true } } } },
      book: { select: { title: true } },
    },
    orderBy: { dueDate: 'asc' },
  })

  const byClass = new Map<string, { studentName: string; bookTitle: string; dueDate: Date }[]>()
  for (const b of overdue) {
    if (!b.student) continue
    const className = b.student.class?.name ?? 'Unknown Class'
    if (!byClass.has(className)) byClass.set(className, [])
    byClass.get(className)!.push({
      studentName: `${b.student.firstName} ${b.student.lastName}`,
      bookTitle: b.book.title,
      dueDate: b.dueDate,
    })
  }
  return [...byClass.entries()]
    .map(([className, students]) => ({ className, students }))
    .sort((a, b) => a.className.localeCompare(b.className))
}

export async function getLibraryStats() {
  const [totalBooks, activeBorrowings, overdueBorrowings, pendingFines, pendingFinesSum, digitalCount] = await prisma.$transaction([
    prisma.book.aggregate({ _sum: { totalCopies: true } }),
    prisma.borrowing.count({ where: { status: 'ACTIVE' } }),
    prisma.borrowing.count({ where: { status: 'OVERDUE' } }),
    prisma.libraryFine.count({ where: { status: { in: [...OPEN_FINE_STATUSES] } } }),
    // [R21] The summary tile needs the MWK amount outstanding, not just a
    // count — pendingFines (count) is kept for existing callers.
    prisma.libraryFine.aggregate({ where: { status: { in: [...OPEN_FINE_STATUSES] } }, _sum: { amount: true, amountPaid: true } }),
    prisma.digitalResource.count({ where: { approved: true } }),
  ])
  return {
    totalBooks: totalBooks._sum.totalCopies ?? 0,
    activeBorrowings,
    overdueBorrowings,
    pendingFines,
    pendingFinesAmount: fineOutstanding({ status: 'PENDING', amount: pendingFinesSum._sum.amount ?? 0, amountPaid: pendingFinesSum._sum.amountPaid ?? 0 }),
    digitalCount,
  }
}

// [PRODUCTION FIX 2026-07-28] Most-borrowed book, most-read digital
// resource, and a catalog category breakdown were all reported/requested
// but never computed anywhere. Borrowing/DigitalResourceView both already
// track exactly what's needed — this is real aggregation over real
// history, not a new tracking mechanism.
export async function getCatalogReportStats() {
  const [mostBorrowedRaw, mostReadRaw, categoryBreakdown] = await Promise.all([
    prisma.borrowing.groupBy({
      by: ['bookId'],
      _count: { bookId: true },
      orderBy: { _count: { bookId: 'desc' } },
      take: 10,
    }),
    prisma.digitalResourceView.groupBy({
      by: ['resourceId'],
      _count: { resourceId: true },
      orderBy: { _count: { resourceId: 'desc' } },
      take: 10,
    }),
    prisma.book.groupBy({
      by: ['category'],
      _count: { category: true },
      // [R21] Catalog Distribution's redesigned cards show an
      // "In-Shelf Available: X / Y" bar per category — availableCopies
      // wasn't summed before, only totalCopies.
      _sum: { totalCopies: true, availableCopies: true },
    }),
  ])

  const [books, resources] = await Promise.all([
    prisma.book.findMany({ where: { id: { in: mostBorrowedRaw.map((r) => r.bookId) } }, select: { id: true, title: true, author: true } }),
    prisma.digitalResource.findMany({ where: { id: { in: mostReadRaw.map((r) => r.resourceId) } }, select: { id: true, title: true, type: true } }),
  ])
  const bookById = new Map(books.map((b) => [b.id, b]))
  const resourceById = new Map(resources.map((r) => [r.id, r]))

  return {
    mostBorrowed: mostBorrowedRaw
      .map((r) => ({ book: bookById.get(r.bookId), borrowCount: r._count.bookId }))
      .filter((r) => r.book),
    mostRead: mostReadRaw
      .map((r) => ({ resource: resourceById.get(r.resourceId), viewCount: r._count.resourceId }))
      .filter((r) => r.resource),
    byCategory: categoryBreakdown.map((c) => ({
      category: c.category,
      titleCount: c._count.category,
      copyCount: c._sum.totalCopies ?? 0,
      availableCount: c._sum.availableCopies ?? 0,
    })),
  }
}
