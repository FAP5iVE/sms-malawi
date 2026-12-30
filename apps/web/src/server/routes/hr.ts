/*
 * apps/web/src/server/routes/hr.ts
 *
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R11 — HR Domain: Loans UI, Leave-Conflict Wiring & Directory
 *   Access Correction
 * [PURPOSE]:
 *   1. GET / (staff directory): corrected the role list to
 *      ['admin','hr','high_rank'] — hr.viewAnyProfile's real, verified
 *      grant (S/types/permissions.ts). Previously all 8 non-student
 *      roles could list the full staff directory; five of those
 *      (finance, academic, library, lower_rank, exam_officer) hold no
 *      formal permission for it at all.
 *   2. Added GET /loans — hrService.listLoans() (new this phase) needs a
 *      route; the Loans tab's admin-management view has nothing else to
 *      call to see loan requests across all staff. Gated to the union of
 *      roles that can act on a loan in some way (admin/hr/finance) plus
 *      high_rank, who formally holds hr.approveLoan on paper even though
 *      the approve route below still gates by role, not permission (that
 *      mismatch is pre-existing and unauthorized for this phase to
 *      change — see hr/page.tsx's header for how the frontend reconciles
 *      this).
 *   3. POST /:id/photo — fixed a build-breaking call to a nonexistent
 *      `getViewUrl` export (no such export exists in storage.ts — the
 *      real helper is `getSignedViewUrl(fileId)`); discovered while
 *      wiring this same route's hrService.uploadStaffPhoto() fix.
 *      staff_photo is a READ_ROLES-gated category
 *      (admin/high_rank/hr only), so the signed-proxy-URL helper is the
 *      correct one, not a public/download-style URL.
 *   4. PATCH /leave/requests/:id/review — no change to the route itself;
 *      hrService.reviewLeave()'s return value now includes a `conflicts`
 *      array (this phase's own leave-conflict wiring), which this route
 *      already passes straight through via `res.json(...)`.
 *   Added `import 'server-only'`.
 *
 *   [POST-R11, user-requested follow-up beyond the roadmap's literal
 *   scope]:
 *   5. Added GET /loans/mine — self-service loan status for the
 *      requesting staff member; hrService.getMyLoans(uid) (same follow-up).
 *   6. PATCH /loans/:id/approve converted from requireRole(['admin','hr'])
 *      to requirePermission('hr.approveLoan') — high_rank formally holds
 *      this permission but was locked out by the role-only gate; admin
 *      does not hold it and loses the role-based bypass, matching this
 *      codebase's consistently-applied "admin does not perform business
 *      operations" design elsewhere. disburse/repay are intentionally
 *      left role-gated — no dedicated permission exists for either.
 * [DEPENDS ON]: hrService.ts (listLoans, reviewLeave conflicts, getMyLoans
 *   — same phase/follow-up)
 *
 * [MAINT 2026-09-16 — Class Subject Presets / Teacher Roster]: Added GET
 *   /teacher-roster — see its own inline header note for the full
 *   rationale and permission gate.
 */
import 'server-only'
import { Router } from 'express'
import { rateLimit } from '@/lib/ratelimit'
import { boundedInt, REQUEST_LIMITS } from '@/lib/requestLimits'
import { verifyAuth, requireRole } from '@/lib/verifyAuth'
import { requirePermission, requireAnyPermission, requireFinancePermission } from '@/server/middleware/verifyPermission'
import { hasPermission } from '@shared/types/permissions'
import { CreateStaffSchema, UpdateStaffSchema, UpdateOwnDetailsSchema, TerminateStaffSchema, StaffResponsibilitySchema, LeaveRequestSchema, ReviewLeaveSchema, LoanRequestSchema, PerformanceNoteSchema, UpdateSalarySchema, CreateAllowanceSchema } from '@shared/schemas/hr'
import * as hrService from '@/server/services/hrService'
import { getSignedViewUrl, createDirectUploadTicket, FILE_PREFIX } from '@/lib/storage'
import { sendError } from '@/server/lib/sendError'
import { idempotent } from '@/server/middleware/idempotency'
import { FinancialError, financialIdempotency, replayAwareStatus } from '@/server/lib/financialUnitOfWork'
import { evidenceFile, bodyWithFileHash } from '@/server/lib/evidenceFileUpload'
import * as staffLoanService from '@/server/services/staffLoanService'
import * as settingsService from '@/server/services/settingsService'
import { DisburseStaffLoanSchema, RecordStaffLoanRepaymentSchema, WriteOffStaffLoanSchema } from '@shared/schemas/finance'
import { prisma } from '@/lib/prisma'

export const hrRouter = Router()

const HR_ADMIN = ['admin', 'hr'] as const
const REVIEWERS = ['admin', 'hr', 'high_rank'] as const

// ── STAFF DIRECTORY (admin/hr/high_rank only — hr.viewAnyProfile's real grant) ──
hrRouter.get('/', verifyAuth, requireRole([...REVIEWERS]),
  async (req, res) => {
    const { department, jobTitle, status, search } = req.query as Record<string, string>
    const staff = await hrService.listStaff({ department, jobTitle, status, search })
    return res.json(staff)
  })

// [PRODUCTION FIX — Salary Structure & Allowances tab, user-requested]
// finance holds hr.manageSalaryStructure/finance.manageSalaryStructure and
// genuinely needs a staff picker to use it, but GET / (the real staff
// directory, immediately above) is role-gated to REVIEWERS
// (admin/hr/high_rank) — finance was never in that list and has no other
// route in this file that lists staff at all. A lightweight roster scoped
// to the exact same permission pair the salary/allowance routes below
// already use, rather than widening the real directory's role list (a
// broader change than this tab needs, and not this task's to make).
// Registered before GET /:id (immediately below) so this literal path
// can't be shadowed by that single-segment catch-all.
//
// [PRODUCTION FIX, user-requested] Also now doubles as the roster behind
// My Pay (Self-Service)'s "Viewing Employee" picker — that picker used
// GET / (the real directory) directly, which works for hr/high_rank (both
// are in REVIEWERS) but not finance, who was just granted
// hr.viewAnyPayslips and needs the exact same picker to work. Rather than
// widen the real directory's role list for this too, added
// hr.viewAnyPayslips as a third qualifying permission here — same
// reasoning as above, and it keeps both pickers (salary editing, payslip
// viewing) sharing one lightweight, correctly-scoped roster instead of
// each route re-deriving its own.
hrRouter.get('/salary-roster', verifyAuth,
  requireAnyPermission(['hr.manageSalaryStructure', 'finance.manageSalaryStructure', 'hr.viewAnyPayslips']),
  async (req, res) => {
    const staff = await hrService.listStaff({ status: 'ACTIVE' })
    return res.json(staff)
  })

// [NEW 2026-09-16 — Class Subject Presets / Teacher Roster] The searchable
// staff picker behind "assign a class teacher" (classService.
// assertNotAlreadyClassTeacher's UI counterpart), timetable slot teachers,
// and subject-teacher assignment — every place this codebase previously
// asked for a raw Firebase UID in a free-text field. role: 'academic' is
// this system's existing definition of "teacher" (see ExamForm.tsx's
// isTeacher check) — non-teaching staff never appear here, matching the
// requirement that this list "strictly contain the names of teachers
// only." Gated to the union of permissions actually used to assign a
// teacher somewhere (class.assignTeacher: class teacher;
// class.assignSubject: subject-teacher pairing, also held by exam_officer;
// timetable.editDirect/editWithApproval: timetable slot teacher, covering
// admin via class.assignSubject and high_rank/exam_officer directly).
// Registered before GET /:id for the same shadowing reason as
// /salary-roster above.
hrRouter.get('/teacher-roster', verifyAuth,
  requireAnyPermission(['class.assignTeacher', 'class.assignSubject', 'timetable.editDirect', 'timetable.editWithApproval']),
  async (req, res) => {
    const staff = await hrService.listStaff({ role: 'academic', status: 'ACTIVE' })
    return res.json(staff)
  })

// [FIX 2026-10 — Assets "Allocate" dropdown was empty for Finance Staff]
// The Allocate dialog filled its staff <select> from GET / (the real directory),
// which is role-gated to admin/hr/high_rank. finance — the only role holding
// assets.allocateItem — got a 403, the hook swallowed it, and the dropdown
// rendered with just "Select…". Same remedy as /salary-roster and
// /teacher-roster above: a purpose-scoped picker route rather than widening
// the directory. Unlike those two it returns a MINIMAL projection (id, name,
// employee no., department, job title) via hrService.listStaffForPicker().
// Registered before GET /:id so the literal path isn't shadowed.
hrRouter.get('/staff-picker', verifyAuth,
  requireAnyPermission(['assets.allocateItem', 'hr.viewAnyProfile']),
  async (_req, res) => {
    return res.json(await hrService.listStaffForPicker())
  })

// [PRODUCTION FIX 2026-11-25 — GET /hr/loans was answered by GET /:id]
// [R11] hrService.listLoans() needs a route; the Loans tab's admin-management
// view has no other way to see loan requests across all staff. See the header
// comment for the role-list rationale.
//
// This route used to be registered further down, AFTER GET /:id. Express
// matches in registration order and /:id accepts any single segment, so
// "loans" was treated as a staff id: the request hit
// hrService.getStaffProfile("loans"), found nothing, and threw Prisma P2025
// ("No record was found for a query") — ~600 unhandled Sentry events — while
// the Loans tab never received a loan list. (It also meant `finance`, which
// this route allows but GET /:id does not, got a 403 instead.) Every
// single-segment literal GET path must be registered before GET /:id.
hrRouter.get('/loans', verifyAuth, requireFinancePermission('loan.list'),
  async (req, res) => {
    const { status } = req.query as { status?: string }
    return res.json(await hrService.listLoans(
      status as 'PENDING' | 'APPROVED' | 'DISBURSED' | 'REPAYING' | 'SETTLED' | 'REJECTED' | undefined
    ))
  })

// ── Terminate: records WHY and WHEN. Needs hr.terminateStaff. The login stays
//    enabled until it is disabled in User Management (a separate permission).
hrRouter.post('/:id/terminate', verifyAuth, requirePermission('hr.terminateStaff'),
  async (req, res) => {
    const parsed = TerminateStaffSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Exit reason and date are required.' })
    }
    try {
      return res.json(await hrService.terminateStaff(String(req.params.id), parsed.data, { uid: req.user!.uid, role: req.user!.role }))
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Could not terminate this staff member.', tags: { module: 'hr' } })
    }
  })

// ── Responsibilities (Head of Department, house master, patron ...) ──────────
hrRouter.post('/:id/responsibilities', verifyAuth, requirePermission('hr.editStaff'),
  async (req, res) => {
    const parsed = StaffResponsibilitySchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid responsibility.' })
    try {
      return res.status(201).json(await hrService.addResponsibility(String(req.params.id), parsed.data, { uid: req.user!.uid, role: req.user!.role }))
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Could not add the responsibility.', tags: { module: 'hr' } })
    }
  })

hrRouter.patch('/:id/responsibilities/:responsibilityId', verifyAuth, requirePermission('hr.editStaff'),
  async (req, res) => {
    const parsed = StaffResponsibilitySchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid responsibility.' })
    try {
      return res.json(await hrService.updateResponsibility(
        String(req.params.id), String(req.params.responsibilityId), parsed.data, { uid: req.user!.uid, role: req.user!.role },
      ))
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Could not update the responsibility.', tags: { module: 'hr' } })
    }
  })

hrRouter.delete('/:id/responsibilities/:responsibilityId', verifyAuth, requirePermission('hr.editStaff'),
  async (req, res) => {
    try {
      await hrService.deleteResponsibility(
        String(req.params.id), String(req.params.responsibilityId), { uid: req.user!.uid, role: req.user!.role },
      )
      return res.json({ ok: true })
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Could not remove the responsibility.', tags: { module: 'hr' } })
    }
  })

// Identity, next-of-kin and retirement data are returned only to roles holding
// hr.viewStaffSensitive (admin / hr / high_rank today). The role gate above
// already limits this route to those roles; the redaction keeps the rule in
// force if the gate is ever widened.
const STAFF_IDENTITY_KEYS = [
  'dateOfBirth', 'nationality', 'homeDistrict', 'nrbNumber', 'tpin',
  'nextOfKinName', 'nextOfKinPhone', 'nextOfKinRelation',
  // Compliance fields are HR-only as well.
  'tcmRegistrationNo', 'tcmLicenceNo', 'tcmLicenceExpiry',
  'highestQualification', 'qualificationProgram', 'trainingRoute',
] as const

hrRouter.get('/:id', verifyAuth, requireRole([...REVIEWERS]),
  async (req, res) => {
    try {
      const profile = await hrService.getStaffProfile(String(req.params.id))
      const canSeeSensitive = hasPermission(req.user!.role, 'hr.viewStaffSensitive', req.user!.superUser === true)
      return res.json(canSeeSensitive ? profile : hrService.redactStaffSensitive(profile))
    } catch (err) {
      return sendError(res, err, { tags: { module: 'hr', route: 'staff-get' } })
    }
  })

hrRouter.patch('/:id', verifyAuth, requirePermission('hr.editStaff'),
  async (req, res) => {
    const parsed = UpdateStaffSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    const touchesIdentity = STAFF_IDENTITY_KEYS.some((k) => parsed.data[k] !== undefined)
    if (touchesIdentity && !hasPermission(req.user!.role, 'hr.viewStaffSensitive', req.user!.superUser === true)) {
      return res.status(403).json({ error: 'You do not have permission to change staff identity details.' })
    }
    try {
      return res.json(await hrService.updateStaff(String(req.params.id), parsed.data, { uid: req.user!.uid, role: req.user!.role }))
    } catch (err) {
      const status = (err as { status?: number }).status ?? 500
      return res.status(status).json({ error: (err as Error).message ?? 'Failed to update staff member.' })
    }
  })

// [PRODUCTION FIX] Salary was never settable anywhere in this codebase —
// StaffForm.tsx had no field for it, and no route/service function ever
// wrote to SalaryStructure at all (payrollService.ts reads baseSalary/
// allowances from it, but nothing created it). Gated on the permissions
// the matrix already defined for exactly this
// (hr.manageSalaryStructure / finance.manageSalaryStructure) — both roles
// were already granted these, they just had nothing to call.
hrRouter.get('/:id/salary', verifyAuth,
  requireAnyPermission(['hr.manageSalaryStructure', 'finance.manageSalaryStructure']),
  async (req, res) => {
    try {
      const salary = await hrService.getSalaryStructure(String(req.params.id))
      return res.json(salary) // null if none set yet — the form treats that as "not yet configured"
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'hr', route: 'salary-get' } })
    }
  })

hrRouter.put('/:id/salary', verifyAuth,
  requireFinancePermission('salaryStructure.manage'),
  async (req, res) => {
    const parsed = UpdateSalarySchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const result = await hrService.upsertSalaryStructure(
        String(req.params.id), parsed.data, req.user!.uid, req.user!.role,
      )
      return res.json(result)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'hr', route: 'salary-upsert' } })
    }
  })

// [PRODUCTION FIX] Itemized allowances — see StaffAllowance in
// schema.prisma / CreateAllowanceSchema for why a flat number wasn't
// enough. Same permission gate as the salary routes above.
hrRouter.get('/:id/allowances', verifyAuth,
  requireAnyPermission(['hr.manageSalaryStructure', 'finance.manageSalaryStructure']),
  async (req, res) => {
    try {
      return res.json(await hrService.listAllowances(String(req.params.id)))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'hr', route: 'allowances-list' } })
    }
  })

hrRouter.post('/:id/allowances', verifyAuth,
  requireFinancePermission('salaryStructure.manage'),
  async (req, res) => {
    const parsed = CreateAllowanceSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const result = await hrService.addAllowance(
        String(req.params.id), parsed.data, req.user!.uid, req.user!.role,
      )
      return res.status(201).json(result)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'hr', route: 'allowances-create' } })
    }
  })

hrRouter.delete('/allowances/:allowanceId', verifyAuth,
  requireFinancePermission('salaryStructure.manage'),
  async (req, res) => {
    try {
      await hrService.deleteAllowance(String(req.params.allowanceId), req.user!.uid, req.user!.role)
      return res.json({ ok: true })
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'hr', route: 'allowances-delete' } })
    }
  })

hrRouter.post('/', verifyAuth, requireRole([...HR_ADMIN]),
  async (req, res) => {
    const parsed = CreateStaffSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.status(201).json(await hrService.createStaff(parsed.data, req.user!.uid, req.user!.role))
  })

// POST /hr/:id/photo/upload-ticket — mints a presigned R2 upload
// URL for this staff member's photo. Staff photos are private
// (FILE_PREFIX.STAFF_PHOTO is not one of the public prefixes), so the
// staff-photos bucket has no public URL — viewing it still goes
// through getSignedViewUrl()'s role-checked proxy, same as before.
hrRouter.post('/:id/photo/upload-ticket', verifyAuth, requireRole([...HR_ADMIN]),
  rateLimit('upload-ticket'),
  async (req, res) => {
    try {
      const ticket = await createDirectUploadTicket(FILE_PREFIX.STAFF_PHOTO, req.body)
      res.json(ticket)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'hr', route: 'photo-upload-ticket' } })
    }
  })

// POST /hr/:id/photo — records a photo the browser has ALREADY uploaded
// directly to R2 via /:id/photo/upload-ticket. Takes the resulting
// fileId (JSON body), not the file itself.
// [PRODUCTION FIX] Was multer-based, going through this app's own Vercel
// function for the raw file bytes — hitting the same two hard limits as
// every other upload in this codebase (Vercel's 4.5MB request-body cap,
// and no retry on a dropped connection mid-upload).
hrRouter.post('/:id/photo', verifyAuth, requireRole([...HR_ADMIN]),
  async (req, res) => {
    try {
      const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId : undefined
      if (!fileId || !fileId.startsWith(`${FILE_PREFIX.STAFF_PHOTO}_`)) {
        return res.status(400).json({ error: 'Missing or invalid fileId — upload the photo via /:id/photo/upload-ticket first.' })
      }
      await hrService.attachStaffPhoto(String(req.params.id), fileId)
      const url = await getSignedViewUrl(fileId)
      return res.json({ fileId, url })
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'hr', route: 'photo-upload' } })
    }
  })

// ── CONTRACT EXPIRY ALERTS ──
hrRouter.get('/alerts/contracts', verifyAuth, requireRole([...HR_ADMIN]),
  async (req, res) => {
    const days = boundedInt(req.query.days, 60, REQUEST_LIMITS.maxDays, 'days')
    return res.json(await hrService.getContractExpiryAlert(days))
  })

// [PRODUCTION FIX] Range version of the above for the HR dashboard's
// "Contract Expiry Alerts" widget — see getUpcomingContractExpiries()'s
// header comment for why the exact-day /alerts/contracts route above is
// the wrong data source for a "what's coming up" display.
hrRouter.get('/alerts/contracts-upcoming', verifyAuth, requireRole([...HR_ADMIN]),
  async (req, res) => {
    const days = boundedInt(req.query.days, 60, REQUEST_LIMITS.maxDays, 'days')
    return res.json(await hrService.getUpcomingContractExpiries(days))
  })

// ── LEAVE ──
// Self-service: the signed-in staff member's own requests. (The reviewer list
// below is for HR and cannot be used for this: it is role-gated and keyed by
// StaffProfile.id, not the sign-in uid.)
hrRouter.get('/leave/mine', verifyAuth,
  async (req, res) => {
    return res.json(await hrService.listMyLeaveRequests(req.user!.uid))
  })

// What this person can ask for, the days left, and how each type is paid.
hrRouter.get('/leave/options', verifyAuth,
  async (req, res) => {
    return res.json(await hrService.getMyLeaveOptions(req.user!.uid))
  })

// Who is away today. Not filtered by request status: it is about dates.
hrRouter.get('/leave/on-leave', verifyAuth, requireRole([...REVIEWERS]),
  async (_req, res) => {
    return res.json(await hrService.listOnLeaveNow())
  })

hrRouter.get('/leave/requests', verifyAuth, requireRole([...REVIEWERS]),
  async (req, res) => {
    const { staffId, status } = req.query as Record<string, string>
    return res.json(await hrService.listLeaveRequests({ staffId, status }))
  })

hrRouter.post('/leave/apply', verifyAuth,
  async (req, res) => {
    const parsed = LeaveRequestSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    // Staff can only apply for themselves
    const staffProfile = await prisma.staffProfile.findFirst({
      where: { uid: req.user!.uid }, select: { id: true },
    })
    if (!staffProfile) return res.status(404).json({ error: 'Staff profile not found for this user.' })
    return res.status(201).json(await hrService.applyForLeave(staffProfile.id, parsed.data))
  })

// [NEW — Approvals Hub] Applicant withdraws their own pending request.
hrRouter.patch('/leave/requests/:id/cancel', verifyAuth,
  async (req, res) => {
    return res.json(await hrService.cancelLeave(String(req.params.id), req.user!.uid))
  })

hrRouter.patch('/leave/requests/:id/review', verifyAuth, requireRole([...REVIEWERS]),
  async (req, res) => {
    const parsed = ReviewLeaveSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    // [R11] Return value now includes `conflictResult` (leaveConflictService's
    // full output, non-blocking) for LeaveConflictWarning.tsx to render.
    return res.json(await hrService.reviewLeave(String(req.params.id), parsed.data, req.user!.uid))
  })

// ── LOANS ──
// GET /loans (the all-staff loan list) is registered near the top of this
// file, BEFORE GET /:id — see the note there.

// [POST-R11] NEW — self-service loan status. A staff member who submits
// a request via POST /loans/request previously had no way to check on
// it afterward. Placed before /loans/:id/... below so the literal
// "mine" segment is never captured by a later :id param route (Express
// matches in registration order; not strictly required here since no
// existing route is a bare GET /loans/:id, but kept for clarity).
// ── Own details (phone, next of kin). The subject is the token's uid only.
hrRouter.get('/me/details', verifyAuth, requirePermission('hr.editOwnLimitedFields'),
  async (req, res) => {
    try {
      return res.json(await hrService.getOwnDetails(req.user!.uid))
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Could not load your details.', tags: { module: 'hr' } })
    }
  })

hrRouter.patch('/me/details', verifyAuth, requirePermission('hr.editOwnLimitedFields'),
  async (req, res) => {
    const parsed = UpdateOwnDetailsSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid details.' })
    try {
      return res.json(await hrService.updateOwnDetails(req.user!.uid, parsed.data, req.user!.role))
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Could not save your details.', tags: { module: 'hr' } })
    }
  })

hrRouter.get('/loans/mine', verifyAuth,
  async (req, res) => {
    return res.json(await hrService.getMyLoans(req.user!.uid))
  })

hrRouter.post('/loans/request', verifyAuth,
  async (req, res) => {
    const parsed = LoanRequestSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    const sp = await prisma.staffProfile.findFirst({ where: { uid: req.user!.uid }, select: { id: true } })
    if (!sp) return res.status(404).json({ error: 'Staff profile not found.' })
    try {
      return res.status(201).json(await hrService.requestLoan(sp.id, parsed.data,
        { uid: req.user!.uid, role: req.user!.role }))
    } catch (err) {
      return sendError(res, err, { tags: { module: 'hr', route: 'loan-request' } })
    }
  })

// [POST-R11] Converted to requirePermission('hr.approveLoan') from
// requireRole(['admin','hr']) — verified against S/types/permissions.ts:
// high_rank formally holds hr.approveLoan but was locked out by the
// role-only gate; admin does not hold it at all. This matches the
// codebase's own consistently-applied design (admin does not perform
// // business operations — recording payments, entering marks, approving
// loans — those belong to domain/senior-staff roles) rather than
// perpetuating the one inconsistent exception.
// [P1-10] Approve, reject, disburse and repay are now rows of FINANCE_GATES;
// with `finance.v2.permissions` on, disburse and repay need
// finance.disburseLoan / finance.recordLoanRepayment (Finance only).
// [P1-08] Approve, disburse and repay are claims: a step already taken answers 409. Each takes an Idempotency-Key.
hrRouter.patch('/loans/:id/approve', verifyAuth, requireFinancePermission('loan.decide'), idempotent(),
  async (req, res) => {
    try {
      const idempotency = await financialIdempotency(req, 'hr.loan_approve')
      const loan = await hrService.approveLoan(String(req.params.id), req.user!.uid,
        { actorRole: req.user!.role, idempotency })
      return res.status(replayAwareStatus(res, idempotency)).json(loan)
    } catch (err) {
      return sendError(res, err, { tags: { module: 'hr', route: 'loan-approve' } })
    }
  })

// [NEW — Approvals Hub] The missing half of loan review — the schema has a
// REJECTED status but nothing could ever set it.
hrRouter.patch('/loans/:id/reject', verifyAuth, requireFinancePermission('loan.decide'),
  async (req, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : ''
    if (!reason) return res.status(400).json({ error: 'A reason is required to reject a loan.' })
    try {
      return res.json(await hrService.rejectLoan(String(req.params.id), req.user!.uid, req.user!.role, reason))
    } catch (err) {
      return sendError(res, err, { tags: { module: 'hr', route: 'loan-reject' } })
    }
  })

hrRouter.patch('/loans/:id/disburse', verifyAuth, requireFinancePermission('loan.disburse'), idempotent(),
  async (req, res) => {
    try {
      // [P5-06] With finance.v2.loans on, money is released through POST /loans/:id/disbursement, which records the
      // paying account, method, reference and evidence.
      if (await settingsService.isFinanceV2('loans')) {
        throw new FinancialError('GONE', 410, 'Loans are now paid out with the payment account and a reference. Use the disburse form on the loan.')
      }
      const idempotency = await financialIdempotency(req, 'hr.loan_disburse')
      const loan = await hrService.disburseLoan(String(req.params.id), req.user!.uid,
        { actorRole: req.user!.role, idempotency })
      return res.status(replayAwareStatus(res, idempotency)).json(loan)
    } catch (err) {
      return sendError(res, err, { tags: { module: 'hr', route: 'loan-disburse' } })
    }
  })

hrRouter.patch('/loans/:id/repay', verifyAuth, requireFinancePermission('loan.recordRepayment'), idempotent(),
  async (req, res) => {
    const { amount } = req.body as { amount: number }
    if (!amount || amount <= 0) return res.status(400).json({ error: 'Valid amount required.' })
    try {
      // [P5-06] With finance.v2.loans on, a repayment is recorded with POST /loans/:id/repayments (account, reference, evidence).
      if (await settingsService.isFinanceV2('loans')) {
        throw new FinancialError('GONE', 410, 'Repayments are now recorded with the payment account and a reference. Use the repayment form on the loan.')
      }
      const idempotency = await financialIdempotency(req, 'hr.loan_repay')
      const loan = await hrService.recordLoanRepayment(String(req.params.id), amount,
        { actorUid: req.user!.uid, actorRole: req.user!.role, idempotency })
      return res.status(replayAwareStatus(res, idempotency)).json(loan)
    } catch (err) {
      return sendError(res, err, { tags: { module: 'hr', route: 'loan-repay' } })
    }
  })

// ── [P5-06/P5-07] STAFF LOANS WITH REAL MONEY RECORDS (finance.v2.loans) ──────────────────────────────────────
const loanTags = (route: string) => ({ tags: { module: 'hr', route } })

// The statement as a PDF (P5-07). Returned as base64 inside JSON so the signed-in app can open it like a payslip.
hrRouter.get('/loans/:id/statement-pdf', verifyAuth, requireFinancePermission('loan.list'), async (req, res) => {
  try {
    const { buildLoanStatementPdf } = await import('@/server/services/loanStatementPdf')
    const { buffer, filename } = await buildLoanStatementPdf(String(req.params.id))
    return res.json({ filename, base64: buffer.toString('base64') })
  } catch (err) {
    return sendError(res, err, loanTags('loan-statement-pdf'))
  }
})

// Which flow the loan screens should show: with this true, money is released and received through the new forms.
hrRouter.get('/loans/money-mode', verifyAuth, requireFinancePermission('loan.list'), async (_req, res) => {
  try {
    const [loans, payroll, registry] = await Promise.all([
      settingsService.isFinanceV2('loans'), settingsService.isFinanceV2('payroll'), settingsService.isFinanceV2('accountsRegistry'),
    ])
    return res.json({ moneyRecords: loans && payroll && registry })
  } catch (err) {
    return sendError(res, err, loanTags('loan-money-mode'))
  }
})

hrRouter.get('/loans/:id/statement', verifyAuth, requireFinancePermission('loan.list'), async (req, res) => {
  try {
    return res.json(await staffLoanService.statement(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, loanTags('loan-statement'))
  }
})

// Multipart: financialAccountId, method, reference, paidAt?, and the evidence in `file`.
hrRouter.post('/loans/:id/disbursement', verifyAuth, requireFinancePermission('loan.disburse'), rateLimit('upload-ticket'), evidenceFile,
  async (req, res) => {
    const parsed = DisburseStaffLoanSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    if (!req.file) return res.status(400).json({ error: 'Attach the bank slip or mobile-money message that shows the payment.' })
    try {
      const idempotency = await financialIdempotency(
        { headers: req.headers, params: { id: String(req.params.id) }, body: bodyWithFileHash(req.body, req.file) }, 'hr.loan_disbursement',
      )
      const { paidAt, ...rest } = parsed.data
      const loan = await staffLoanService.disburse(
        String(req.params.id), { ...rest, ...(paidAt ? { paidAt: new Date(`${paidAt}T12:00:00.000Z`) } : {}) },
        req.file, req.user!.uid, req.user!.role, idempotency,
      )
      return res.status(replayAwareStatus(res, idempotency, 201)).json(loan)
    } catch (err) {
      return sendError(res, err, loanTags('loan-disbursement'))
    }
  })

hrRouter.post('/loans/:id/repayments', verifyAuth, requireFinancePermission('loan.recordRepayment'), rateLimit('upload-ticket'), evidenceFile,
  async (req, res) => {
    const parsed = RecordStaffLoanRepaymentSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    if (!req.file) return res.status(400).json({ error: 'Attach the receipt, bank slip or mobile-money message for this repayment.' })
    try {
      const idempotency = await financialIdempotency(
        { headers: req.headers, params: { id: String(req.params.id) }, body: bodyWithFileHash(req.body, req.file) }, 'hr.loan_repayment',
      )
      const { paidAt, amount, ...rest } = parsed.data
      const loan = await staffLoanService.recordRepayment(
        String(req.params.id), amount, { ...rest, ...(paidAt ? { paidAt: new Date(`${paidAt}T12:00:00.000Z`) } : {}) },
        req.file, req.user!.uid, req.user!.role, idempotency,
      )
      return res.status(replayAwareStatus(res, idempotency, 201)).json(loan)
    } catch (err) {
      return sendError(res, err, loanTags('loan-repayment'))
    }
  })

hrRouter.post('/loans/:id/write-off', verifyAuth, requireFinancePermission('loan.writeOff'), idempotent(),
  async (req, res) => {
    const parsed = WriteOffStaffLoanSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const idempotency = await financialIdempotency(req, 'hr.loan_write_off')
      const loan = await staffLoanService.writeOff(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, idempotency)
      return res.status(replayAwareStatus(res, idempotency)).json(loan)
    } catch (err) {
      return sendError(res, err, loanTags('loan-write-off'))
    }
  })

// ── PERFORMANCE ──
hrRouter.post('/performance', verifyAuth, requireRole([...REVIEWERS]),
  async (req, res) => {
    const parsed = PerformanceNoteSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      return res.status(201).json(await hrService.addPerformanceNote(parsed.data, req.user!.uid, req.user!.role))
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, fallbackMessage: 'Could not save this performance note.', tags: { module: 'hr' } })
    }
  })