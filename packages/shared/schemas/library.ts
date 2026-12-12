/*
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: packages/shared/schemas/library.ts
 * [R-PHASE]: R12 — Library Domain & the Storage API Contract Fix
 * [PURPOSE]: Adds CreateRecommendationSchema/ReviewRecommendationSchema and
 *   CreateFineWaiverSchema/ReviewFineWaiverSchema — libraryWorkflowService.ts's
 *   two workflows (this phase's fix) are now wired to real routes
 *   (library.ts, this phase) that need real request-body validation,
 *   matching the Create<Model>Schema/Update<Model>Schema pairing pattern
 *   established elsewhere in this file.
 * [DEPENDS ON]: apps/web/src/server/services/libraryWorkflowService.ts
 *   (CreateRecommendationInput/CreateFineWaiverInput — same phase, field
 *   shapes matched exactly)
 */
import { z } from 'zod'
import { getMaxPublishedYear } from '../constants/malawi'

export const CreateBookSchema = z.object({
  title:         z.string().min(1),
  author:        z.string().min(1),
  isbn:          z.string().optional(),
  category:      z.enum(['TEXTBOOK','REFERENCE','FICTION','NONFICTION','SCIENCE','MATHEMATICS','HUMANITIES','PAST_PAPER','OTHER']),
  publisher:     z.string().optional(),
  publishedYear: z.number().int().min(1900).max(getMaxPublishedYear()).optional(),
  totalCopies:   z.number().int().positive().default(1),
  barcode:       z.string().optional(),
  // [R21] Physical shelf/location label (e.g. "M-02") — shown under the
  // barcode in the redesigned catalog UI.
  shelf:         z.string().optional(),
})

// [PRODUCTION FIX 2026-07-28] Catalog management had create + list, but no
// way to edit or archive an existing book anywhere — neither a schema, a
// service function, nor a route existed for it.
export const UpdateBookSchema = CreateBookSchema.partial()

export const IssueBorrowingSchema = z.object({
  bookId:       z.string().min(1),
  studentId:    z.string().min(1).optional(),
  staffId:      z.string().min(1).optional(),
  borrowerType: z.enum(['STUDENT','STAFF']),
  dueDate:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes:        z.string().optional(),
}).refine(
  (data) => {
    if (data.borrowerType === 'STUDENT') return !!data.studentId
    if (data.borrowerType === 'STAFF')   return !!data.staffId
    return false
  },
  {
    message: 'studentId is required for STUDENT borrowers, staffId is required for STAFF borrowers',
    path: ['borrowerType'],
  }
)

export const ReturnBorrowingSchema = z.object({
  condition: z.enum(['GOOD','DAMAGED','LOST']).default('GOOD'),
  notes:     z.string().optional(),
  /**
   * MWK charged to the borrower for a DAMAGED or LOST copy. Recorded in the same
   * transaction as the return (as a DAMAGED/LOST LibraryFine), so a return and its
   * charge can never get out of step. Ignored for GOOD; 0 / omitted = no charge.
   * Separate from the overdue (LATE) fine, which is always computed server-side.
   */
  fee:       z.number().nonnegative().max(99_999_999).optional(),
})

// [R21.2] "no where to change [a book's] status" outside of the return
// flow — marks a *shelf* copy (not currently on loan) damaged/lost
// directly from the Catalog. `copies` is capped server-side at the
// book's current availableCopies (you can't mark a copy that's out with
// a borrower this way — that's still the return flow's job).
export const MarkBookConditionSchema = z.object({
  condition: z.enum(['DAMAGED', 'LOST']),
  copies:    z.number().int().positive().default(1),
  notes:     z.string().optional(),
})

export const CreateDigitalResourceSchema = z.object({
  title:        z.string().min(1),
  type:         z.enum(['EBOOK','PAST_PAPER','REFERENCE','STUDY_GUIDE']),
  subject:      z.string().optional(),
  form:         z.number().int().min(1).max(4).optional(),
  academicYear: z.string().optional(),
})

export const CreateRecommendationSchema = z.object({
  title:   z.string().min(1),
  author:  z.string().optional(),
  isbn:    z.string().optional(),
  type:    z.enum(['BOOK', 'EBOOK', 'JOURNAL', 'OTHER']),
  subject: z.string().optional(),
  reason:  z.string().min(1),
  // [R21] Requester Name & Role / Class-Form-Department fields added to
  // match the redesigned "Recommend a Resource" form — all optional and
  // purely display-side; requestedByUid (set server-side from the
  // authenticated user) remains the real identity link.
  requesterName:  z.string().optional(),
  requesterRole:  z.enum(['Student', 'Staff', 'Parent', 'Other']).optional(),
  requesterClass: z.string().optional(),
})

export const ReviewRecommendationSchema = z.object({
  notes: z.string().optional(),
})

export const RejectRecommendationSchema = z.object({
  reason: z.string().min(1, 'A rejection reason is required.'),
})

export const CreateFineWaiverSchema = z.object({
  fineId: z.string().min(1),
  reason: z.string().min(1),
})

export const RejectFineWaiverSchema = z.object({
  reason: z.string().min(1, 'A rejection reason is required.'),
})

/** [P6-03] Ask for a fine raised in error to be cancelled (a fine with nothing paid against it). */
export const CancelFineRequestSchema = z.object({
  reason: z.string().trim().min(3, 'Say why the fine should be cancelled.').max(500),
})

export type CreateBookInput             = z.infer<typeof CreateBookSchema>
export type UpdateBookInput             = z.infer<typeof UpdateBookSchema>
export type IssueBorrowingInput         = z.infer<typeof IssueBorrowingSchema>
export type ReturnBorrowingInput        = z.infer<typeof ReturnBorrowingSchema>
export type MarkBookConditionInput      = z.infer<typeof MarkBookConditionSchema>
export type CreateDigitalResourceInput  = z.infer<typeof CreateDigitalResourceSchema>
export type CreateRecommendationInput   = z.infer<typeof CreateRecommendationSchema>
export type ReviewRecommendationInput   = z.infer<typeof ReviewRecommendationSchema>
export type RejectRecommendationInput   = z.infer<typeof RejectRecommendationSchema>
export type CreateFineWaiverInput       = z.infer<typeof CreateFineWaiverSchema>
export type RejectFineWaiverInput       = z.infer<typeof RejectFineWaiverSchema>
export type CancelFineRequestInput      = z.infer<typeof CancelFineRequestSchema>