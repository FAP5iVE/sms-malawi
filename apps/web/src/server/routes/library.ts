/*
 * apps/web/src/server/routes/library.ts
 *
 * [CHANGE TYPE]: TARGETED EDIT (route/permission corrections; the
 *   eBook-upload multer configuration is unaffected — see R16)
 * [R-PHASE]: R12 — Library Domain & the Storage API Contract Fix
 * [PURPOSE]:
 *   1. Corrected the shared LIB_STAFF = ['admin', 'library'] constant's use
 *      on manageCatalog/issueBook/processReturn/uploadDigitalResource/
 *      approveDigitalResource — all five are held by `library` alone per
 *      PERMISSIONS_MAP.md; LIB_STAFF baked the admin over-grant into all
 *      five simultaneously. Each now gates on requirePermission() against
 *      its own real permission instead.
 *   2. Removed the redundant explicit re-listing of 'admin' in GET
 *      /stats's requireRole([...LIB_STAFF, 'admin', 'high_rank']) —
 *      LIB_STAFF already contained it.
 *   3. Added real role/permission gating to GET /, GET /:id, GET /digital,
 *      and GET /digital/:id/view — previously none of the four had any
 *      restriction beyond verifyAuth, so lower_rank (explicitly excluded
 *      from library.viewCatalog per the permission matrix) could call
 *      them freely.
 *   4. Added POST/PATCH /recommendations and POST/PATCH /fine-waivers —
 *      the two now-repaired libraryWorkflowService.ts workflows
 *      (this phase's schema-mismatch fix), permission-gated appropriately:
 *      recommendation create/list needs library.recommendResource,
 *      approve/reject needs library.approveRecommendation; fine-waiver
 *      create is self-service (verifyAuth only, matching the established
 *      "narrowing not granting" self-service pattern — see
 *      sms-erp-security's clear-password-change-flag precedent), and
 *      approve/reject needs library.waiveFine or finance.waiveFine (the
 *      permission's own doc comment: "requires finance coordination").
 *      Both route groups are registered BEFORE GET /:id — Express matches
 *      routes in registration order, and /:id would otherwise shadow
 *      /recommendations and /fine-waivers by treating either literal
 *      segment as an :id value.
 * [DEPENDS ON]: packages/shared/schemas/library.ts (the four new schemas
 *   — same phase), apps/web/src/server/services/libraryWorkflowService.ts
 *   (this phase's rewrite), packages/shared/types/permissions.ts
 *   (library.viewCatalog / .viewDigitalResources / .recommendResource /
 *   .approveRecommendation / .waiveFine, finance.waiveFine — unchanged,
 *   read directly from source this phase)
 */
import { Router } from 'express'
import { rateLimit } from '@/lib/ratelimit'
import { verifyAuth, requireRole } from '@/lib/verifyAuth'
import {
  requirePermission, requireAnyPermission, requireFinancePermission, mayDoFinance,
} from '@/server/middleware/verifyPermission'
import { hasPermission } from '@shared/types/permissions'
import {
  CreateBookSchema,
  UpdateBookSchema,
  IssueBorrowingSchema,
  ReturnBorrowingSchema,
  MarkBookConditionSchema,
  CreateDigitalResourceSchema,
  CreateRecommendationSchema,
  ReviewRecommendationSchema,
  RejectRecommendationSchema,
  CreateFineWaiverSchema,
  RejectFineWaiverSchema,
} from '@shared/schemas/library'
import * as libService from '@/server/services/libraryService'
import * as workflowService from '@/server/services/libraryWorkflowService'
import { createDirectUploadTicket, FILE_PREFIX } from '@/lib/storage'
import { sendError } from '@/server/lib/sendError'
import { idempotent } from '@/server/middleware/idempotency'
import { FinancialError, financialIdempotency, replayAwareStatus } from '@/server/lib/financialUnitOfWork'

export const libraryRouter = Router()

const LIB_STAFF = ['admin', 'library'] as const

// ── CATALOG (static/collection routes first) ──
libraryRouter.get('/', verifyAuth, requirePermission('library.viewCatalog'),
  async (req, res) => {
    const { category, search, available, publisher, year, sortBy, sortDir } = req.query as Record<string, string>
    return res.json(await libService.listBooks({
      category, search, available: available === 'true',
      publisher, year: year ? Number(year) : undefined,
      sortBy: sortBy as never, sortDir: sortDir as never,
    }))
  })

libraryRouter.get('/stats', verifyAuth, requireRole([...LIB_STAFF, 'high_rank']),
  async (_req, res) => {return res.json(await libService.getLibraryStats())})

// [PRODUCTION FIX 2026-07-28] Most-borrowed/most-read/category breakdown —
// requested for librarian reports, never computed anywhere before.
libraryRouter.get('/reports/catalog', verifyAuth, requireRole([...LIB_STAFF, 'high_rank']),
  async (_req, res) => {return res.json(await libService.getCatalogReportStats())})

libraryRouter.get('/reports/overdue-by-class', verifyAuth, requireRole([...LIB_STAFF, 'high_rank']),
  async (_req, res) => {return res.json(await libService.getOverdueByClass())})

// [R21] "no where to see how many and what books are lost, damaged" —
// Borrowing.condition was set on return but never had a listing route.
libraryRouter.get('/reports/conditions', verifyAuth, requireRole([...LIB_STAFF, 'high_rank']),
  async (_req, res) => {return res.json(await libService.getConditionReport())})

libraryRouter.get('/barcode/:barcode', verifyAuth, requireRole([...LIB_STAFF]),
  async (req, res) => {
    const book = await libService.findBookByBarcode(String(req.params.barcode))
    if (!book) return res.status(404).json({ error: 'Book not found for this barcode.' })
    return res.json(book)
  })

// [PRODUCTION FIX 2026-07-28] Fines were created automatically but had no
// listing route at all — only the separate waiver-request workflow
// existed. library.clearFine already existed as a real permission with
// nothing implementing it.
libraryRouter.get('/fines', verifyAuth, requireFinancePermission('libraryFine.report'),
  async (req, res) => {
    const { status } = req.query as Record<string, string>
    return res.json(await libService.listFines(status))
  })

// [P1-09] Closed (A1-F11, C-04): this route marked any fine paid, with no money received and nothing in the ledger.
// Payment is recorded by Finance (PATCH /finances/library-fines/:id/pay).
libraryRouter.patch('/fines/:id/clear', verifyAuth, requireFinancePermission('libraryFine.clearClosed'),
  (_req, res) => sendError(res, new FinancialError(
    'GONE', 410,
    'Fines are no longer marked paid in the library. Send the borrower to Finance, which records the payment.',
    { replacement: 'PATCH /finances/library-fines/:id/pay' },
  ), { tags: { module: 'library', route: 'fine-clear' } }))

// ── BORROWING ──
libraryRouter.get('/borrowings/list', verifyAuth, requireRole([...LIB_STAFF, 'high_rank']),
  async (req, res) => {
    const { studentId, staffId, status, overdue, unreturned, dueSoon, search } = req.query as Record<string, string>
    return res.json(await libService.listBorrowings({
      studentId, staffId, status, search,
      overdue:    overdue === 'true',
      unreturned: unreturned === 'true',
      dueSoon:    dueSoon === 'true',
    }))
  })

libraryRouter.post('/borrowings/issue', verifyAuth, requirePermission('library.issueBook'),
  async (req, res) => {
    const parsed = IssueBorrowingSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      return res.status(201).json(await libService.issueBorrowing(parsed.data, req.user!.uid))
    } catch (err: unknown) {
      return sendError(res, err, { defaultStatus: 400, tags: { module: 'library' } })
    }
  })

libraryRouter.patch('/borrowings/:id/return', verifyAuth, requirePermission('library.processReturn'),
  async (req, res) => {
    const parsed = ReturnBorrowingSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      return res.json(await libService.returnBook(String(req.params.id), parsed.data, req.user!.uid))
    } catch (err: unknown) {
      // [P6-01] A loan closed meanwhile, or a fine that cannot be booked, is answered with its reason.
      return sendError(res, err, { defaultStatus: 400, tags: { module: 'library', route: 'return' } })
    }
  })

// [R21.2] "no where to change [a book's] status" outside of the return
// flow — marks a *shelf* copy damaged/lost directly from the Catalog.
// Gated on holding EITHER markDamaged or markLost so a role with just
// one still reaches the handler; the handler then checks the specific
// permission for the condition actually being set, since a role could
// plausibly hold one but not the other.
libraryRouter.patch('/:id/condition', verifyAuth, requireAnyPermission(['library.markDamaged', 'library.markLost']),
  async (req, res) => {
    const parsed = MarkBookConditionSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    const requiredPermission = parsed.data.condition === 'LOST' ? 'library.markLost' : 'library.markDamaged'
    if (!hasPermission(req.user!.role, requiredPermission, req.user!.superUser === true)) {
      return res.status(403).json({ error: 'You do not have permission to perform this action.', required: requiredPermission })
    }
    try {
      return res.json(await libService.markBookCondition(String(req.params.id), parsed.data, req.user!.uid))
    } catch (err: unknown) {
      return sendError(res, err, { defaultStatus: 400, tags: { module: 'library' } })
    }
  })

// [R21] "Renew (+14d)" — the Active Borrowings table's renew action had no
// backend at all. Gated on library.issueBook — renewing is, functionally,
// re-extending an issue, and every role that may issue a book may extend
// one already out.
libraryRouter.patch('/borrowings/:id/renew', verifyAuth, requirePermission('library.issueBook'),
  async (req, res) => {
    try {
      return res.json(await libService.renewBorrowing(String(req.params.id), req.user!.uid))
    } catch (err: unknown) {
      return sendError(res, err, { defaultStatus: 400, tags: { module: 'library' } })
    }
  })

// ── DIGITAL LIBRARY (static/collection routes before /digital/:id/view) ──
libraryRouter.get('/digital', verifyAuth, requirePermission('library.viewDigitalResources'),
  async (req, res) => {
    const { type, form, subject } = req.query as Record<string, string>
    const approvedOnly = req.user!.role === 'student'
    return res.json(await libService.listDigitalResources({
      type, subject, form: form ? Number(form) : undefined, approvedOnly,
    }))
  })

// POST /digital/upload-ticket — mints a presigned R2 upload
// URL. Digital resources (eBooks, past papers, notes) are private —
// FILE_PREFIX.DIGITAL_RESOURCE is not one of the public prefixes — so the
// digital-resources bucket has no public URL; viewing still goes through
// GET /digital/:id/view's role-checked signed URL, same as before.
libraryRouter.post('/digital/upload-ticket', verifyAuth, requirePermission('library.uploadDigitalResource'),
  rateLimit('upload-ticket'),
  async (req, res) => {
    try {
      const ticket = await createDirectUploadTicket(FILE_PREFIX.DIGITAL_RESOURCE, req.body)
      res.json(ticket)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'library', route: 'digital-upload-ticket' } })
    }
  })

// POST /digital/upload — records a resource the browser has ALREADY
// uploaded directly to R2 via /digital/upload-ticket. Takes the
// resulting fileId/fileSize/mimeType (JSON body) instead of the file
// itself.
// [PRODUCTION FIX] Was multer-based (100MB limit, for eBooks/past papers),
// going through this app's own Vercel function for the raw file bytes —
// hitting the same two hard limits as every other upload in this
// codebase: Vercel's 4.5MB request-body cap (far below the 100MB this
// route was actually meant to allow) and no retry on a dropped connection
// mid-upload. This was the specific "PDF resources don't go through" bug
// reported at the very start of this investigation.
libraryRouter.post('/digital/upload', verifyAuth, requirePermission('library.uploadDigitalResource'),
  async (req, res) => {
    try {
      const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId : undefined
      if (!fileId || !fileId.startsWith(`${FILE_PREFIX.DIGITAL_RESOURCE}_`)) {
        return res.status(400).json({ error: 'Missing or invalid fileId — upload the file via /digital/upload-ticket first.' })
      }
      const fileSize = typeof req.body?.fileSize === 'number' ? req.body.fileSize : undefined
      const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : undefined
      if (!fileSize || !mimeType) {
        return res.status(400).json({ error: 'Missing fileSize or mimeType.' })
      }
      const parsed = CreateDigitalResourceSchema.safeParse(req.body)
      if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
      const resource = await libService.recordDigitalResource(
        parsed.data, fileId, fileSize, mimeType, req.user!.uid
      )
      return res.status(201).json(resource)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'library', route: 'digital-upload' } })
    }
  })

libraryRouter.get('/digital/:id/view', verifyAuth, requirePermission('library.viewDigitalResources'),
  async (req, res) => {
    try {
      const url = await libService.getDigitalResourceViewUrl(String(req.params.id), req.user!.role, req.user!.uid)
      return res.json({ url })
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'library' } })
    }
  })

libraryRouter.patch('/digital/:id/approve', verifyAuth, requirePermission('library.approveDigitalResource'),
  async (req, res) => { return res.json(await libService.approveDigitalResource(String(req.params.id), req.user!.uid))})

// PATCH /digital/:id/reject — turns down an upload, keeping it with who/when/why.
// Same permission as approving: whoever may approve resources may also reject them.
libraryRouter.patch('/digital/:id/reject', verifyAuth, requirePermission('library.approveDigitalResource'),
  async (req, res) => {
    try {
      const { reason } = (req.body ?? {}) as { reason?: string }
      return res.json(await libService.rejectDigitalResource(String(req.params.id), req.user!.uid, String(reason ?? '')))
    } catch (err: unknown) {
      return sendError(res, err, { defaultStatus: 400, tags: { module: 'library' } })
    }
  })

// ── RESOURCE RECOMMENDATIONS (registered before GET /:id — see header) ──
libraryRouter.get('/recommendations', verifyAuth, requirePermission('library.recommendResource'),
  async (req, res) => {
    const { status } = req.query as Record<string, string>
    return res.json(await workflowService.listRecommendations(
      status as 'PENDING' | 'APPROVED' | 'REJECTED' | undefined,
    ))
  })

libraryRouter.post('/recommendations', verifyAuth, requirePermission('library.recommendResource'),
  async (req, res) => {
    const parsed = CreateRecommendationSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    const id = await workflowService.createRecommendation({
      ...parsed.data,
      requestedByUid: req.user!.uid,
    })
    return res.status(201).json({ id })
  })

libraryRouter.patch('/recommendations/:id/approve', verifyAuth, requirePermission('library.approveRecommendation'),
  async (req, res) => {
    const parsed = ReviewRecommendationSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    await workflowService.approveRecommendation(String(req.params.id), req.user!.uid, parsed.data.notes)
    return res.json({ ok: true })
  })

libraryRouter.patch('/recommendations/:id/reject', verifyAuth, requirePermission('library.approveRecommendation'),
  async (req, res) => {
    const parsed = RejectRecommendationSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    await workflowService.rejectRecommendation(String(req.params.id), req.user!.uid, parsed.data.reason)
    return res.json({ ok: true })
  })

// ── MY OWN LOANS AND FINES (registered before GET /:id — see header) ──
// Scoped to the signed-in person by auth uid; nothing is read from the request.
libraryRouter.get('/my/borrowings', verifyAuth, requirePermission('library.viewOwnBorrowings'),
  async (req, res) => {
    return res.json(await libService.listMyBorrowings(req.user!.uid))
  })

libraryRouter.get('/my/fines', verifyAuth, requirePermission('library.viewOwnFines'),
  async (req, res) => {
    return res.json(await libService.listMyFines(req.user!.uid))
  })

// [P6-04] "My library fines": the same person-scoped list with the receipts that paid each fine and, while something is
// owed, the How to pay panel (accounts flagged RECEIVE_FINES, masked numbers). GET /my/fines above is kept as it was.
libraryRouter.get('/fines/mine', verifyAuth, requirePermission('library.viewOwnFines'),
  async (req, res) => {
    return res.json(await libService.getMyFinesOverview(req.user!.uid))
  })

// ── FINE WAIVER REQUESTS (registered before GET /:id — see header) ──
libraryRouter.get('/fine-waivers', verifyAuth, requireFinancePermission('fineWaiver.list'),
  async (req, res) => {
    const { status } = req.query as Record<string, string>
    return res.json(await workflowService.listFineWaiverRequests(
      status as 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | undefined,
    ))
  })

// Self-service create — a person may request a waiver on a fine charged to THEM.
// Previously any signed-in user could name any fine id; ownership is now checked
// (staff allowed by 'fineWaiver.requestForOthers' may still file on someone's
// behalf). createFineWaiverRequest() itself confirms the fine exists and still
// has an outstanding balance.
libraryRouter.post('/fine-waivers', verifyAuth,
  async (req, res) => {
    const parsed = CreateFineWaiverSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    let allowed: boolean
    try {
      allowed = await mayDoFinance(req.user!, 'fineWaiver.requestForOthers')
        || await libService.fineBelongsTo(req.user!.uid, parsed.data.fineId)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'library', route: 'waiver-create' } })
    }
    if (!allowed) {
      return res.status(403).json({ error: 'You can only request a waiver on a fine charged to you.' })
    }
    try {
      const id = await workflowService.createFineWaiverRequest({
        ...parsed.data,
        requestedByUid: req.user!.uid,
      })
      return res.status(201).json({ id })
    } catch (err: unknown) {
      return sendError(res, err, { defaultStatus: 400, tags: { module: 'library' } })
    }
  })

// [P1-08] The fine and the request are claimed together: a fine already paid or waived is not waived again.
libraryRouter.patch('/fine-waivers/:id/approve', verifyAuth, requireFinancePermission('fineWaiver.decide'),
  idempotent(),
  async (req, res) => {
    try {
      const idempotency = await financialIdempotency(req, 'library.waiver_approve')
      await workflowService.approveFineWaiver(String(req.params.id), req.user!.uid, { idempotency })
      return res.status(replayAwareStatus(res, idempotency)).json({ ok: true })
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'library', route: 'waiver-approve' } })
    }
  })

// [P6-03] The person who asked takes the request back while it is waiting. The service checks who asked (403 otherwise).
libraryRouter.patch('/fine-waivers/:id/withdraw', verifyAuth,
  async (req, res) => {
    try {
      await workflowService.withdrawFineWaiver(String(req.params.id), req.user!.uid)
      return res.json({ ok: true })
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'library', route: 'waiver-withdraw' } })
    }
  })

libraryRouter.patch('/fine-waivers/:id/reject', verifyAuth, requireFinancePermission('fineWaiver.decide'),
  async (req, res) => {
    const parsed = RejectFineWaiverSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await workflowService.rejectFineWaiver(String(req.params.id), parsed.data.reason, req.user!.uid)
      return res.json({ ok: true })
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'library', route: 'waiver-reject' } })
    }
  })

// ── CATALOG single-item route — MUST be registered after /recommendations
// and /fine-waivers above, or it would shadow both by matching their path
// segment as an :id value. ──
libraryRouter.get('/:id', verifyAuth, requirePermission('library.viewCatalog'),
  async (req, res) =>{return res.json(await libService.getBook(String(req.params.id)))})

libraryRouter.post('/', verifyAuth, requirePermission('library.manageCatalog'),
  async (req, res) => {
    const parsed = CreateBookSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.status(201).json(await libService.createBook(parsed.data, req.user!.uid))
  })

// [PRODUCTION FIX 2026-07-28] No edit or archive path existed for an
// existing catalog entry at all — create + list only.
libraryRouter.patch('/:id', verifyAuth, requirePermission('library.manageCatalog'),
  async (req, res) => {
    const parsed = UpdateBookSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.json(await libService.updateBook(String(req.params.id), parsed.data))
  })

libraryRouter.delete('/:id', verifyAuth, requirePermission('library.manageCatalog'),
  async (req, res) => {
    return res.json(await libService.archiveBook(String(req.params.id)))
  })