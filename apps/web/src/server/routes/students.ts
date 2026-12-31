/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: apps/web/src/server/routes/students.ts
 * [R-PHASE]: R5 — Academics I: Admissions & Student Records
 * [PURPOSE]: PATCH /:id/status: removed the requireRole(['admin',
 *   'high_rank','exam_officer']) check entirely — Phase 10A confirmed the
 *   permission matrix itself is correct (student.edit is scoped to
 *   high_rank/lower_rank); the route's own requireRole list was the
 *   incorrect, over-granting half of the contradiction (it let admin and
 *   exam_officer through despite neither holding student.edit), not the
 *   permission check. requirePermission('student.edit') alone is now
 *   authoritative. The inline VALID_STATUSES array is replaced with a
 *   derivation from StudentStatusSchema.options.
 * [DEPENDS ON]: @shared/schemas/student (StudentStatusSchema)
 */
import 'server-only'

import { Router, type Request, type Response } from 'express'
import { rateLimit } from '@/lib/ratelimit'
import { verifyAuth, requireRole }              from '@/lib/verifyAuth'
import {
  requirePermission,
  requireAnyPermission,
  attachPermissions,
} from '@/server/middleware/verifyPermission'
import { convertApplication, sendDuplicateAware } from '@/server/lib/admissionRoute'
import { describeMatch } from '@/server/services/studentDuplicateService'
import type { ApiDuplicateMatch } from '@shared/types/api'
import * as studentService             from '@/server/services/studentService'
import * as studentClearanceService    from '@/server/services/studentClearanceService'
import * as lifecycleService           from '@/server/services/lifecycleService'
import * as studentAccessService       from '@/server/services/studentAccessService'
import * as riskService                from '@/server/services/riskService'
import * as classService               from '@/server/services/classService'
import * as pendingActionService       from '@/server/services/pendingActionService'
import {
  StudentStatusSchema,
  StudentDemographicsShape,
  GuardianInputSchema,
  UpdateGuardianSchema,
  UpdateWelfareSchema,
  SupportNeedInputSchema,
  UpdateSupportNeedSchema,
  StudentExitSchema,
  StudentSelfRegistrationSchema,
  STUDENT_STATUS_LABELS,
  StatusChangeNoteSchema,
} from '@shared/schemas/student'
import { EndSupportNeedSchema } from '@shared/schemas/history'
import { endSupportNeed, listSupportNeeds } from '@/server/services/history/supportNeeds'
import type { StudentStatus, Sex }     from '@prisma/client'
import { sendError } from '@/server/lib/sendError'
import { parsePageParams } from '@/lib/requestLimits'
import * as studentIntegrityService from '@/server/services/studentIntegrityService'
import * as retentionReportService from '@/server/services/retentionReportService'
import * as enrollmentService from '@/server/services/enrollmentService'
import * as studentCaseService from '@/server/services/studentCaseService'
import * as student360Service from '@/server/services/student360Service'
import * as studentTimelineService from '@/server/services/studentTimelineService'
import { TimelineQuerySchema } from '@shared/schemas/studentTimeline'
import { OpenCaseSchema } from '@shared/schemas/studentCase'
import { z } from 'zod'

const StudentListQuerySchema = z.object({
  status: StudentStatusSchema.optional(),
  sex:    z.enum(['MALE', 'FEMALE']).optional(),
  form:   z.coerce.number().int().min(1).max(6).optional(),
})
import { createDirectUploadTicket, FILE_PREFIX } from '@/lib/storage'
import { hasPermission } from '@shared/types/permissions'

export const studentsRouter = Router()

studentsRouter.use(verifyAuth)

// ─────────────────────────────────────────────────────────
//  HELPERS
// ─────────────────────────────────────────────────────────

/**
 * The global viewing period travels as ?academicYear=&term= — the same params
 * every other period-aware endpoint takes. Missing/invalid values fall back to
 * the school's current period inside riskService.resolveRiskPeriod().
 */
function periodFromQuery(req: Request): { academicYear?: string; term?: number } {
  const year = typeof req.query['academicYear'] === 'string' && /^\d{4}\/\d{4}$/.test(req.query['academicYear'])
    ? req.query['academicYear']
    : undefined
  const t = Number(req.query['term'])
  return { academicYear: year, term: t === 1 || t === 2 || t === 3 ? t : undefined }
}

/** What this caller may see of the risk engine's output (see riskService.riskViewerFor). */
function riskViewerOf(req: Request): riskService.RiskViewer {
  return riskService.riskViewerFor(req.user?.role, req.user?.superUser === true)
}

/**
 * SIS-1.2: the fee balance and the number of books on loan are left out, not
 * zeroed, for a viewer without the matching permission. `/me` is not masked:
 * it is the student's own record.
 */
function maskFigures<T extends { feeBalance?: number; currentBorrowings?: number }>(
  user: { role: Parameters<typeof hasPermission>[0]; superUser?: boolean | undefined },
  row: T,
): T {
  const superUser = user.superUser === true
  const masked = { ...row }
  if (!hasPermission(user.role, 'student.viewFeeStatus', superUser)) delete masked.feeBalance
  if (!hasPermission(user.role, 'student.viewLibraryStatus', superUser)) delete masked.currentBorrowings
  return masked
}

/** The snapshot goes with the refusal, so the screen can show what has to be confirmed. */
function exitRefusalFields(err: unknown): Record<string, unknown> {
  const { code, clearance } = err as { code?: unknown; clearance?: unknown }
  return code === 'CLEARANCE_ACK_REQUIRED' ? { code, clearance } : {}
}

/** Tells the approver what the requester confirmed. */
function outstandingNote(clearance: { holds: string[] } | null): string {
  return clearance && clearance.holds.length > 0 ? ` — outstanding: ${clearance.holds.join('; ')}` : ''
}

// ─────────────────────────────────────────────────────────
//  GET /students
//  Staff: filtered list with role-appropriate columns.
//  Student: redirected to /students/me (cannot list other students).
// ─────────────────────────────────────────────────────────

studentsRouter.get(
  '/',
  requirePermission('student.view'),
  attachPermissions([
    'student.create', 'student.edit', 'student.softDelete',
    'student.viewFeeStatus', 'student.viewLibraryStatus',
    'student.approvePendingAction',
  ]),
  async (req: Request, res: Response) => {
    const { user } = req

    // Students may not list all students — redirect to self
    if (user?.role === 'student') {
      res.redirect('/api/students/me')
      return
    }

    const {
      search, classId, status, sex, form, sortBy, sortDir,
    } = req.query
    // [Issue 7] Server-side validation of list filters. `status` / `sex` were cast
    // straight from the query string into the Prisma filter, and page/pageSize went
    // through parseInt (NaN / negative / huge values reached the query).
    const parsedFilters = StudentListQuerySchema.safeParse({
      status: status || undefined, sex: sex || undefined, form: form || undefined,
    })
    if (!parsedFilters.success) {
      res.status(400).json({ error: 'Invalid status, sex or form filter.' })
      return
    }
    // Malformed values fall back; the service still clamps to its own MAX_PAGE_SIZE as before,
    // so oversize requests are bounded rather than newly rejected.
    const pageParams = parsePageParams(req.query, { defaultSize: 25, maxSize: 1000 })

    const result = await studentService.list({
      search:   search   ? String(search)                : undefined,
      classId:  classId  ? String(classId)               : undefined,
      status:   parsedFilters.data.status as StudentStatus | undefined,
      sex:      parsedFilters.data.sex as Sex | undefined,
      form:     parsedFilters.data.form,
      page:     pageParams.page,
      pageSize: pageParams.pageSize,
      // R15 — server-side sort; the service allow-lists the column and
      // falls back to the default ordering for anything unrecognised.
      sortBy:   sortBy   ? String(sortBy)                : undefined,
      sortDir:  sortDir === 'desc' ? 'desc' : sortDir === 'asc' ? 'asc' : undefined,
      ...periodFromQuery(req),
    }, riskViewerOf(req))

    res.json({
      ...result,
      students: result.students.map((row) => maskFigures(req.user!, row)),
      capabilities: req.can,
    })
  }
)

// ─────────────────────────────────────────────────────────
//  GET /students/at-risk?limit=&academicYear=&term=
//  HIGH-risk active students for the "Students Needing Attention" widget.
//  This route did not exist before (the hook called it, it fell through to
//  /:id and failed), so the widget could never populate. Registered BEFORE
//  /:id on purpose.
//  Oversight roles see the whole school; a teacher only sees students in
//  classes they teach — same scoping rule as exam analytics.
// ─────────────────────────────────────────────────────────

studentsRouter.get(
  '/at-risk',
  requirePermission('student.viewRiskStatus'),
  async (req: Request, res: Response) => {
    const { user } = req
    const limit = Math.min(Math.max(parseInt(String(req.query['limit'] ?? '6'), 10) || 6, 1), 50)
    const period = await riskService.resolveRiskPeriod(periodFromQuery(req))

    let classIds: string[] | undefined
    if (user && user.superUser !== true && user.role !== 'admin' && user.role !== 'high_rank') {
      classIds = await classService.listClassIdsTaughtBy(user.uid, period.academicYear)
    }

    // SIS-1.2: the factor line can quote money owed or books out.
    const { visibility } = riskService.riskViewerFor(user?.role, user?.superUser === true)
    const students = await riskService.getHighRiskStudents(period.term, period.academicYear, limit, classIds, visibility)
    // SIS-5.4: who is already following each student up.
    const openCases = await studentCaseService.openCaseLabels(students.map((s) => s.id))
    res.json({
      students: students.map((s) => ({
        id: s.id, firstName: s.firstName, lastName: s.lastName, className: s.className,
        riskLevel: s.riskLevel, riskScore: s.riskScore, topFactor: s.topFactor, domains: s.domains,
        openCases: openCases.get(s.id) ?? [],
      })),
    })
  }
)

// ─────────────────────────────────────────────────────────
//  GET /students/risk-summary?academicYear=&term=
//  School-wide counts per risk level and per module (fees / academics /
//  attendance / library). Oversight only — it is a whole-school figure.
// ─────────────────────────────────────────────────────────

studentsRouter.get(
  '/risk-summary',
  requirePermission('student.viewRiskStatus'),
  requireRole(['admin', 'high_rank']),
  async (req: Request, res: Response) => {
    const period = await riskService.resolveRiskPeriod(periodFromQuery(req))
    res.json(await riskService.getSchoolRiskSummary(period.term, period.academicYear))
  }
)

// ─────────────────────────────────────────────────────────
//  GET /students/welfare-summary
//  Welfare COUNTS only (orphans, vulnerable, support needs by type) for
//  dashboards - never names. Needs student.viewWelfare. Registered before the
//  '/:id' routes so 'welfare-summary' is not read as a student id.
// ─────────────────────────────────────────────────────────
studentsRouter.get(
  '/welfare-summary',
  requirePermission('student.viewWelfare'),
  async (_req: Request, res: Response) => {
    res.json(await studentService.getWelfareSummary())
  }
)

// ─────────────────────────────────────────────────────────
//  GET /students/integrity-report
//  Read-only checks on student records (counts and up to 20 ids each). Admin
//  only. Registered before the '/:id' routes so it is not read as an id.
// ─────────────────────────────────────────────────────────
studentsRouter.get(
  '/integrity-report',
  requirePermission('student.view'),
  requireRole(['admin']),
  async (_req: Request, res: Response) => {
    try {
      res.json(await studentIntegrityService.runIntegrityReport())
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: 'integrity-report' } })
    }
  }
)

// GET /students/retention-report (SIS-7.1): what has passed its retention period, per rule. Read-only; admin only.
studentsRouter.get(
  '/retention-report',
  requirePermission('student.view'),
  requireRole(['admin']),
  async (_req: Request, res: Response) => {
    try {
      res.json(await retentionReportService.runRetentionReport())
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: 'retention-report' } })
    }
  }
)

// POST /students/integrity-report/reconcile (SIS-2.3): opens the placement row for every student who has a class
// and none. Admin only, audited, and safe to run again.
studentsRouter.post(
  '/integrity-report/reconcile',
  requirePermission('student.edit'),
  requireRole(['admin']),
  async (req: Request, res: Response) => {
    try {
      res.json(await enrollmentService.reconcile({ uid: req.user!.uid, role: req.user!.role }))
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: 'reconcile' } })
    }
  }
)

// ─────────────────────────────────────────────────────────
//  GET /students/me
//  Student-role self-lookup — derives studentId from firebaseUid.
// ─────────────────────────────────────────────────────────

// PATCH /students/me/registration: first-login registration form (student role only).
// Whitelisted low-risk fields only; see StudentSelfRegistrationSchema.
studentsRouter.patch(
  '/me/registration',
  requirePermission('student.viewOwn'),
  async (req: Request, res: Response) => {
    if (req.user?.role !== 'student') {
      res.status(400).json({ error: 'This endpoint is for student role only.' })
      return
    }
    const parsed = StudentSelfRegistrationSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid registration details.' })
      return
    }
    try {
      await studentService.completeOwnRegistration(req.user.uid, parsed.data)
    } catch (err) {
      return sendError(res, err, { defaultStatus: 400, tags: { module: 'students' } })
    }
    res.json({ ok: true })
  }
)

studentsRouter.get(
  '/me',
  requirePermission('student.viewOwn'),
  async (req: Request, res: Response) => {
    const { user } = req

    if (user?.role !== 'student') {
      // Staff reaching this endpoint — not intended; redirect to /:id
      res.status(400).json({ error: 'This endpoint is for student role only.' })
      return
    }

    const student = await studentService.resolveStudentFromUid(user.uid)
    if (!student) {
      res.status(403).json({
        error: 'No student record is linked to your account.',
      })
      return
    }

    const detail = await studentService.getById(student.id, periodFromQuery(req), riskViewerOf(req))
    if (!detail) {
      res.status(404).json({ error: 'Student record not found.' })
      return
    }

    res.json(detail)
  }
)

// ─────────────────────────────────────────────────────────
//  GET /students/:id
//  Staff: any student by ID.
//  Student: only their own record (enforced by UID check).
// ─────────────────────────────────────────────────────────

studentsRouter.get(
  '/:id',
  requireAnyPermission(['student.view', 'student.viewOwn']),
  async (req: Request, res: Response) => {
    const { user } = req
    const id = String(req.params['id'] ?? '')

    if (!id) {
      res.status(400).json({ error: 'Student ID is required.' })
      return
    }

    // Student role: enforce ownership — cannot access other students
    if (user?.role === 'student') {
      try {
        await studentService.assertStudentOwnership(user.uid, id)
      } catch (err) {
        return sendError(res, err, { defaultStatus: 403, tags: { module: 'students' } })
      }
    }

    const detail = await studentService.getById(id, periodFromQuery(req), riskViewerOf(req))
    if (!detail) {
      res.status(404).json({ error: 'Student not found.' })
      return
    }

    // Why an archived student left, and what was outstanding. Staff only; each part needs its permission.
    const exitRecord = detail.status === 'ARCHIVED' && user && user.role !== 'student'
      ? await studentClearanceService.exitRecord(id, {
          seesFees:    hasPermission(user.role, 'student.viewFeeStatus', user.superUser === true),
          seesLibrary: hasPermission(user.role, 'student.viewLibraryStatus', user.superUser === true),
          seesNote:    hasPermission(user.role, 'student.viewWelfare', user.superUser === true),
        })
      : null

    // Those who can record an exit are told when the login did not follow it (SIS-4.4).
    const loginSyncFailed = user && hasPermission(user.role, 'student.softDelete', user.superUser === true)
      ? await studentAccessService.loginNeedsAttention(id)
      : false

    res.json({
      ...maskFigures(req.user!, detail),
      ...(exitRecord ? { exitRecord } : {}),
      ...(loginSyncFailed ? { loginSyncFailed } : {}),
    })
  }
)

// ─────────────────────────────────────────────────────────
//  STUDENT 360 (SIS-6): the story and the sections of one student's page.
//  Each route states the permission that opens it; the services leave out any
//  block or chapter the viewer may not see.
// ─────────────────────────────────────────────────────────
studentsRouter.get(
  '/:id/timeline',
  requirePermission('student.view'),
  async (req: Request, res: Response) => {
    const parsed = TimelineQuerySchema.safeParse(req.query)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid story request.' })
      return
    }
    try {
      res.json(await studentTimelineService.timeline(String(req.params['id'] ?? ''), parsed.data, req.user!))
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: 'timeline' } })
    }
  }
)

studentsRouter.get(
  '/:id/360/academics',
  requirePermission('student.view'),
  async (req: Request, res: Response) => {
    try {
      res.json(await student360Service.academics(String(req.params['id'] ?? ''), req.user!))
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: '360-academics' } })
    }
  }
)

studentsRouter.get(
  '/:id/360/accounts',
  requireAnyPermission(['student.viewFeeStatus', 'student.viewLibraryStatus']),
  async (req: Request, res: Response) => {
    try {
      res.json(await student360Service.accounts(String(req.params['id'] ?? ''), req.user!))
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: '360-accounts' } })
    }
  }
)

studentsRouter.get(
  '/:id/360/care',
  requireAnyPermission(['student.viewWelfare', 'student.viewRiskStatus']),
  async (req: Request, res: Response) => {
    try {
      res.json(await student360Service.care(String(req.params['id'] ?? ''), req.user!))
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: '360-care' } })
    }
  }
)

// GET /students/:id/exit-clearance (SIS-4.1): what is still open, read live, for whoever can record an exit.
studentsRouter.get(
  '/:id/exit-clearance',
  requirePermission('student.softDelete'),
  async (req: Request, res: Response) => {
    try {
      res.json(await studentClearanceService.compute(String(req.params['id'] ?? '')))
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: 'exit-clearance' } })
    }
  }
)

// POST /students/:id/auth-resync (SIS-4.4): sets the login to what the current status implies. Admin only.
studentsRouter.post(
  '/:id/auth-resync',
  requirePermission('student.edit'),
  requireRole(['admin']),
  async (req: Request, res: Response) => {
    try {
      const login = await studentAccessService.syncLogin(
        String(req.params['id'] ?? ''), { uid: req.user!.uid, role: req.user!.role },
      )
      if (!login.ok) {
        res.status(502).json({ error: 'The login could not be updated. Try again in a few minutes.' })
        return
      }
      res.json({ hasLogin: login.hasLogin, disabled: login.disabled })
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: 'auth-resync' } })
    }
  }
)

// GET /students/:id/placements (SIS-2.10): the class history, newest first. Staff only.
studentsRouter.get(
  '/:id/placements',
  requirePermission('student.view'),
  async (req: Request, res: Response) => {
    try {
      res.json({ placements: await enrollmentService.listForStudent(String(req.params['id'] ?? '')) })
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: 'placements' } })
    }
  }
)

// POST /students/:id/cases (SIS-5.2): open a case. A welfare case also needs student.editWelfare (service).
studentsRouter.post(
  '/:id/cases',
  requirePermission('student.manageCases'),
  async (req: Request, res: Response) => {
    const parsed = OpenCaseSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the details.' })
      return
    }
    try {
      res.status(201).json(await studentCaseService.openCase(
        String(req.params['id'] ?? ''), parsed.data,
        { uid: req.user!.uid, role: req.user!.role, superUser: req.user!.superUser },
      ))
    } catch (err) {
      // A 409 for an existing open case names it, so the screen can open it.
      const caseId = (err as { caseId?: string } | null)?.caseId
      return sendError(res, err, { tags: { module: 'students', route: 'open-case' }, ...(caseId ? { extraFields: { caseId } } : {}) })
    }
  }
)

// ─────────────────────────────────────────────────────────
//  POST /students
//  Admin and high_rank: direct create.
//  lower_rank: routes to PendingAction workflow.
// ─────────────────────────────────────────────────────────

/** Validates only the demographic subset of a student body (NRB length, enums, travel minutes). */
const StudentDemographicsBodySchema = z.object(StudentDemographicsShape)

studentsRouter.post(
  '/',
  requirePermission('student.create'),
  async (req: Request, res: Response) => {
    const { user } = req

    if (!user) {
      res.status(401).json({ error: 'Not authenticated.' })
      return
    }

    const demographics = StudentDemographicsBodySchema.safeParse(req.body)
    if (!demographics.success) {
      res.status(400).json({ error: demographics.error.issues[0]?.message ?? 'Invalid demographic details.' })
      return
    }

    const {
      firstName, lastName, otherNames, dateOfBirth, sex, nationality,
      district, village, address, phone, email,
      guardianName, guardianPhone, guardianRelation,
      classId, photoKey, firebaseUid,
    } = req.body as studentService.CreateStudentInput

    if (!firstName || !lastName || !dateOfBirth || !sex || !nationality ||
        !district || !email || !guardianName || !guardianPhone || !guardianRelation) {
      res.status(400).json({
        error: 'firstName, lastName, dateOfBirth, sex, nationality, district, email, guardianName, guardianPhone, and guardianRelation are required.',
      })
      return
    }

    // SIS-3.4: the confirmation sent after a duplicate match was shown, if any.
    const {
      confirmNotDuplicate, duplicateReason, duplicateConfirmation, confirmedDuplicateIds,
    } = req.body as studentService.CreateStudentInput
    const duplicateAnswer = {
      ...(confirmNotDuplicate !== undefined ? { confirmNotDuplicate } : {}),
      ...(duplicateReason !== undefined ? { duplicateReason } : {}),
      ...(duplicateConfirmation !== undefined ? { duplicateConfirmation } : {}),
      ...(confirmedDuplicateIds !== undefined ? { confirmedDuplicateIds } : {}),
    }

    // lower_rank must go through pending action workflow
    if (user.role === 'lower_rank') {
      const alreadyPending = await pendingActionService.hasPendingAction(
        'Student', `new:${guardianPhone}:${dateOfBirth}`, 'student.create'
      )
      if (alreadyPending) {
        res.status(409).json({
          error: 'A pending student creation request already exists with these details.',
        })
        return
      }

      // Show a duplicate to the person filling in the form, not to the approver later.
      let confirmedAgainst: ApiDuplicateMatch[] = []
      try {
        confirmedAgainst = await studentService.assertNotDuplicate(req.body as studentService.CreateStudentInput)
      } catch (err) {
        sendDuplicateAware(req, res, err)
        return
      }

      const pendingAction = await pendingActionService.create({
        entityType:     'Student',
        entityId:       `new:${guardianPhone}:${dateOfBirth}`,
        action:         'student.create',
        description:    `Create student: ${firstName} ${lastName} (guardian: ${guardianName})` +
          (confirmedAgainst.length === 0
            ? ''
            : ` - says this is not ${confirmedAgainst.map(describeMatch).join(', ')}`),
        requestedByUid: user.uid,
        requestedByRole:user.role,
        targetState:    req.body as Record<string, unknown>,
      })

      res.status(202).json({
        message: 'Student creation submitted for approval.',
        pendingActionId: pendingAction.id,
      })
      return
    }

    // Admin / high_rank — direct create. The body carries a one-time tempPassword
    // (when a login was created) so the form can show it, as the staff form does.
    try {
      const student = await studentService.create(
        {
          firstName, lastName, otherNames, dateOfBirth, sex, nationality,
          district, village, address, phone, email,
          guardianName, guardianPhone, guardianRelation,
          classId, photoKey, firebaseUid,
          ...demographics.data,
          ...duplicateAnswer,
        },
        user.uid,
        user.role
      )
      res.status(201).json(student)
    } catch (err) {
      sendDuplicateAware(req, res, err)
    }
  }
)

// ─────────────────────────────────────────────────────────
//  POST /students/:id/photo/upload-ticket + POST /students/:id/photo
//  [NEW] These didn't exist at all — StudentForm.tsx has been calling
//  POST /students/:id/photo (multipart FormData) since it was written,
//  but no such route was ever defined on this router, so every student
//  photo upload has been silently 404ing (the client swallows the
//  failure with only a console.error, never shown to the user — see
//  StudentForm.tsx's uploadPhotoIfNeeded()). Built directly as a
//  direct-to-R2 upload (matching the rest of the app's upload
//  routes) rather than as a multer route that would need fixing again
//  later. Student photos are private (FILE_PREFIX.STUDENT_PHOTO is not
//  one of the public prefixes), so its bucket has no public URL
//  — same gating as creating/editing this student.
// ─────────────────────────────────────────────────────────

studentsRouter.post(
  '/:id/photo/upload-ticket',
  requirePermission('student.edit'),
  rateLimit('upload-ticket'),
  async (req: Request, res: Response) => {
    try {
      const ticket = await createDirectUploadTicket(FILE_PREFIX.STUDENT_PHOTO, req.body)
      res.json(ticket)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'students', route: 'photo-upload-ticket' } })
    }
  }
)

studentsRouter.post(
  '/:id/photo',
  requirePermission('student.edit'),
  async (req: Request, res: Response) => {
    try {
      const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId : undefined
      if (!fileId || !fileId.startsWith(`${FILE_PREFIX.STUDENT_PHOTO}_`)) {
        return res.status(400).json({ error: 'Missing or invalid fileId — upload the photo via /:id/photo/upload-ticket first.' })
      }
      await studentService.attachStudentPhoto(String(req.params.id), fileId)
      res.json({ ok: true, photoKey: fileId })
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'students', route: 'photo-upload' } })
    }
  }
)

// ─────────────────────────────────────────────────────────
//  PATCH /students/:id
//  Admin and high_rank: direct update.
//  lower_rank: routes to PendingAction.
//  Student: cannot update own record via this endpoint (read-only self).
// ─────────────────────────────────────────────────────────

studentsRouter.patch(
  '/:id',
  requirePermission('student.edit'),
  async (req: Request, res: Response) => {
    const { user } = req
    const id = String(req.params['id'] ?? '')

    if (!user || !id) {
      res.status(400).json({ error: 'Student ID is required.' })
      return
    }

    // Student role cannot edit own record via this endpoint
    if (user.role === 'student') {
      res.status(403).json({ error: 'Students may not edit their own records.' })
      return
    }

    // Validate before the request can be parked as a pending action, so a bad
    // value is rejected now rather than when an approver later runs it.
    const demographicsCheck = StudentDemographicsBodySchema.safeParse(req.body)
    if (!demographicsCheck.success) {
      res.status(400).json({ error: demographicsCheck.error.issues[0]?.message ?? 'Invalid demographic details.' })
      return
    }

    const reasonCheck = StatusChangeNoteSchema.shape.reason.safeParse((req.body as Record<string, unknown>)['classChangeReason'])
    if (!reasonCheck.success) {
      res.status(400).json({ error: 'The reason for the class change must be text of up to 300 characters.' })
      return
    }

    // lower_rank → pending action
    if (user.role === 'lower_rank') {
      const pendingAction = await pendingActionService.create({
        entityType:     'Student',
        entityId:       id,
        action:         'student.edit',
        description:    `Edit student record ${id}`,
        requestedByUid: user.uid,
        requestedByRole:user.role,
        targetState:    req.body as Record<string, unknown>,
      })

      res.status(202).json({
        message:         'Student edit submitted for approval.',
        pendingActionId: pendingAction.id,
      })
      return
    }

    const student = await studentService.update(id, req.body as studentService.UpdateStudentInput, user.uid, user.role)
    res.json(student)
  }
)

// ─────────────────────────────────────────────────────────
//  DELETE /students/:id  (soft delete — archives)
//  Admin and high_rank: direct archive.
//  lower_rank: pending action.
// ─────────────────────────────────────────────────────────

studentsRouter.delete(
  '/:id',
  requirePermission('student.softDelete'),
  async (req: Request, res: Response) => {
    const { user } = req
    const id = String(req.params['id'] ?? '')

    if (!user || !id) {
      res.status(400).json({ error: 'Student ID is required.' })
      return
    }

    // Archiving needs a reason for leaving and the date (Ministry returns
    // count exits by reason). Validated up front, so a lower_rank request that
    // is parked for approval already carries valid details.
    const exit = StudentExitSchema.safeParse(req.body)
    if (!exit.success) {
      res.status(400).json({ error: exit.error.issues[0]?.message ?? 'Exit reason and date are required.' })
      return
    }

    try {
      if (user.role === 'lower_rank') {
        const clearance = await lifecycleService.checkExitClearance(id, exit.data)
        const label = await studentService.describeStudent(id)
        const pendingAction = await pendingActionService.create({
          entityType:     'Student',
          entityId:       id,
          action:         'student.softDelete',
          description:    `Archive student record ${label ?? id}${outstandingNote(clearance)}`,
          requestedByUid: user.uid,
          requestedByRole:user.role,
          targetState:    { action: 'archive', ...exit.data },
        })

        res.status(202).json({
          message:         'Student archival submitted for approval.',
          pendingActionId: pendingAction.id,
        })
        return
      }

      const { loginSyncFailed } = await studentService.softDelete(id, user.uid, user.role, exit.data)
      res.json({ ok: true, archived: id, ...(loginSyncFailed ? { loginSyncFailed } : {}) })
    } catch (err) {
      return sendError(res, err, { tags: { module: 'students', route: 'archive' }, extraFields: exitRefusalFields(err) })
    }
  }
)

// ─────────────────────────────────────────────────────────
//  PATCH /students/:id/status
//  Change student lifecycle status (ACTIVE, AWAITING_MANEB, GRADUATED).
//  Admin and high_rank: direct. lower_rank: pending action.
// ─────────────────────────────────────────────────────────

studentsRouter.patch(
  '/:id/status',
  requirePermission('student.edit'),
  async (req: Request, res: Response) => {
    const { user } = req
    const id = String(req.params['id'] ?? '')
    const { status } = req.body as { status?: StudentStatus }

    if (!user || !id) {
      res.status(400).json({ error: 'Student ID is required.' })
      return
    }

    if (!status) {
      res.status(400).json({ error: 'status is required.' })
      return
    }

    if (!StudentStatusSchema.options.includes(status)) {
      res.status(400).json({ error: `Invalid status "${status}".` })
      return
    }

    let exit
    if (status === 'ARCHIVED') {
      const parsedExit = StudentExitSchema.safeParse(req.body)
      if (!parsedExit.success) {
        res.status(400).json({ error: parsedExit.error.issues[0]?.message ?? 'Exit reason and date are required.' })
        return
      }
      exit = parsedExit.data
    }

    const note = StatusChangeNoteSchema.safeParse(req.body)
    if (!note.success) {
      res.status(400).json({ error: note.error.issues[0]?.message ?? 'Invalid details.' })
      return
    }

    // lower_rank → pending action, the same as PATCH /:id and DELETE /:id (SIS-1.1).
    // The pending-action executor applies it through changeStatus on approval.
    if (user.role === 'lower_rank') {
      const label = await studentService.describeStudent(id)
      if (!label) {
        res.status(404).json({ error: 'Student not found.' })
        return
      }
      let outstanding = ''
      if (exit) {
        try {
          outstanding = outstandingNote(await lifecycleService.checkExitClearance(id, exit))
        } catch (err) {
          return sendError(res, err, { tags: { module: 'students', route: 'status' }, extraFields: exitRefusalFields(err) })
        }
      }
      const pendingAction = await pendingActionService.create({
        entityType:      'Student',
        entityId:        id,
        action:          'student.statusChange',
        description:     `Change the status of ${label} to ${STUDENT_STATUS_LABELS[status]}${outstanding}`,
        requestedByUid:  user.uid,
        requestedByRole: user.role,
        targetState:     { status, ...(exit ?? {}), ...note.data },
      })
      res.status(202).json({
        message:         'Status change submitted for approval.',
        pendingActionId: pendingAction.id,
      })
      return
    }

    try {
      res.json(await studentService.changeStatus(id, status, user.uid, user.role, exit, note.data))
    } catch (err) {
      // A refused transition says which states are allowed, so the screen can offer them.
      const allowed = (err as { allowed?: unknown }).allowed
      return sendError(res, err, {
        tags: { module: 'students', route: 'status' },
        extraFields: { ...(allowed ? { allowed } : {}), ...exitRefusalFields(err) },
      })
    }
  }
)

// ─────────────────────────────────────────────────────────
//  /students/:id/welfare  and  /students/:id/support-needs
//  Sensitive child data: orphan status, vulnerability, medical alert, support
//  needs. Reads need student.viewWelfare (admin, high_rank, hr); writes need
//  student.editWelfare (admin, high_rank). Never part of the student detail
//  payload, so a role without the permission has nothing to receive. Every
//  write is audited by studentService.
// ─────────────────────────────────────────────────────────

studentsRouter.get(
  '/:id/welfare',
  requirePermission('student.viewWelfare'),
  async (req: Request, res: Response) => {
    const id = String(req.params['id'] ?? '')
    const welfare = await studentService.getWelfare(id)
    await student360Service.recordWelfareView(id, req.user!, 'welfare-card')
    res.json(welfare)
  }
)

studentsRouter.patch(
  '/:id/welfare',
  requirePermission('student.editWelfare'),
  async (req: Request, res: Response) => {
    const { user } = req
    if (!user) { res.status(401).json({ error: 'Not authenticated.' }); return }
    const parsed = UpdateWelfareSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid welfare details.' })
      return
    }
    res.json(await studentService.updateWelfare(String(req.params['id'] ?? ''), parsed.data, user.uid, user.role))
  }
)

studentsRouter.post(
  '/:id/support-needs',
  requirePermission('student.editWelfare'),
  async (req: Request, res: Response) => {
    const { user } = req
    if (!user) { res.status(401).json({ error: 'Not authenticated.' }); return }
    const parsed = SupportNeedInputSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid support need.' })
      return
    }
    res.status(201).json(await studentService.addSupportNeed(String(req.params['id'] ?? ''), parsed.data, user.uid, user.role))
  }
)

studentsRouter.patch(
  '/:id/support-needs/:needId',
  requirePermission('student.editWelfare'),
  async (req: Request, res: Response) => {
    const { user } = req
    if (!user) { res.status(401).json({ error: 'Not authenticated.' }); return }
    const parsed = UpdateSupportNeedSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid support need.' })
      return
    }
    res.json(
      await studentService.updateSupportNeed(
        String(req.params['id'] ?? ''), String(req.params['needId'] ?? ''), parsed.data, user.uid, user.role,
      )
    )
  }
)

// [HC-1.5] A need is ended, never deleted. Past needs are read with ?includeEnded=true.
studentsRouter.get(
  '/:id/support-needs',
  requirePermission('student.viewWelfare'),
  async (req: Request, res: Response) => {
    const includeEnded = req.query['includeEnded'] === 'true'
    const id = String(req.params['id'] ?? '')
    const needs = await listSupportNeeds(id, { includeEnded })
    await student360Service.recordWelfareView(id, req.user!, 'support-needs')
    res.json(needs)
  }
)

studentsRouter.post(
  '/:id/support-needs/:needId/end',
  requirePermission('student.editWelfare'),
  async (req: Request, res: Response) => {
    const { user } = req
    if (!user) { res.status(401).json({ error: 'Not authenticated.' }); return }
    const parsed = EndSupportNeedSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Say why this need is ending.' })
      return
    }
    await endSupportNeed(
      String(req.params['id'] ?? ''), String(req.params['needId'] ?? ''), parsed.data, { uid: user.uid, role: user.role },
    )
    res.json({ ok: true })
  }
)

// ─────────────────────────────────────────────────────────
//  /students/:id/guardians
//  Additional guardians per student. The primary guardian is mirrored onto the
//  legacy Student columns by studentService. Reading needs student.view;
//  changing needs student.edit. lower_rank is refused: its edits normally go
//  through the pending-action approval queue, which has no guardian action yet,
//  so it must not write guardian rows directly.
// ─────────────────────────────────────────────────────────

function refuseLowerRank(user: NonNullable<Request['user']>, res: Response): boolean {
  if (user.role === 'lower_rank' || user.role === 'student') {
    res.status(403).json({ error: 'Guardian changes must be made by an administrator or the headteacher.' })
    return true
  }
  return false
}

studentsRouter.get(
  '/:id/guardians',
  requirePermission('student.view'),
  async (req: Request, res: Response) => {
    res.json(await studentService.listGuardians(String(req.params['id'] ?? '')))
  }
)

studentsRouter.post(
  '/:id/guardians',
  requirePermission('student.edit'),
  async (req: Request, res: Response) => {
    const { user } = req
    if (!user) { res.status(401).json({ error: 'Not authenticated.' }); return }
    if (refuseLowerRank(user, res)) return
    const parsed = GuardianInputSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid guardian details.' })
      return
    }
    res.status(201).json(
      await studentService.addGuardian(String(req.params['id'] ?? ''), parsed.data, user.uid, user.role)
    )
  }
)

studentsRouter.patch(
  '/:id/guardians/:guardianId',
  requirePermission('student.edit'),
  async (req: Request, res: Response) => {
    const { user } = req
    if (!user) { res.status(401).json({ error: 'Not authenticated.' }); return }
    if (refuseLowerRank(user, res)) return
    const parsed = UpdateGuardianSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid guardian details.' })
      return
    }
    res.json(
      await studentService.updateGuardian(
        String(req.params['id'] ?? ''), String(req.params['guardianId'] ?? ''), parsed.data, user.uid, user.role,
      )
    )
  }
)

studentsRouter.delete(
  '/:id/guardians/:guardianId',
  requirePermission('student.edit'),
  async (req: Request, res: Response) => {
    const { user } = req
    if (!user) { res.status(401).json({ error: 'Not authenticated.' }); return }
    if (refuseLowerRank(user, res)) return
    await studentService.deleteGuardian(
      String(req.params['id'] ?? ''), String(req.params['guardianId'] ?? ''), user.uid, user.role,
    )
    // apiFetch always parses a JSON body, so reply with one rather than a bare 204.
    res.json({ ok: true })
  }
)

// ─────────────────────────────────────────────────────────
//  POST /students/:id/link-firebase-uid
//  Link an existing Firebase UID to a student record.
//  Admin only — one-time operation per student.
// ─────────────────────────────────────────────────────────

studentsRouter.post(
  '/:id/link-firebase-uid',
  requireRole(['admin']),
  async (req: Request, res: Response) => {
    const { user } = req
    const id = String(req.params['id'] ?? '')
    const { firebaseUid } = req.body as { firebaseUid?: string }

    if (!user || !id) {
      res.status(400).json({ error: 'Student ID is required.' })
      return
    }

    if (!firebaseUid || typeof firebaseUid !== 'string' || !firebaseUid.trim()) {
      res.status(400).json({ error: 'firebaseUid is required.' })
      return
    }

    await studentService.linkFirebaseUid({
      studentId:   id,
      firebaseUid: firebaseUid.trim(),
      linkedByUid: user.uid,
      linkedByRole:user.role,
    })

    res.json({ ok: true, studentId: id, firebaseUid: firebaseUid.trim() })
  }
)

// ─────────────────────────────────────────────────────────
//  POST /students/from-application/:applicationId
//  Convert an approved Application to a Student record.
//  Admin and high_rank only.
// ─────────────────────────────────────────────────────────

studentsRouter.post(
  '/from-application/:applicationId',
  requirePermission('application.convertToStudent'),
  async (req: Request, res: Response) => convertApplication(req, res, String(req.params['applicationId'] ?? ''), req.body)
)

// ─────────────────────────────────────────────────────────
//  GET /students/:id/fee-gate
//  Returns whether the student may view results for a given term.
//  Used by the exam service and student dashboard.
// ─────────────────────────────────────────────────────────

studentsRouter.get(
  '/:id/fee-gate',
  requireAnyPermission(['student.viewFeeStatus', 'student.viewOwn']),
  async (req: Request, res: Response) => {
    const { user } = req
    let id = String(req.params['id'] ?? '')

    if (!user) {
      res.status(401).json({ error: 'Not authenticated.' })
      return
    }

    // Student role: resolve their own ID — ignore any id in the URL
    if (user.role === 'student') {
      const student = await studentService.resolveStudentFromUid(user.uid)
      if (!student) {
        res.status(403).json({ error: 'No student record linked to your account.' })
        return
      }
      id = student.id
    }

    const { academicYear, term } = req.query

    if (!academicYear || !term) {
      res.status(400).json({ error: 'academicYear and term query parameters are required.' })
      return
    }

    const passes = await studentService.passesFeGate(
      id!,
      String(academicYear),
      parseInt(String(term), 10)
    )

    res.json({
      studentId:    id,
      academicYear: String(academicYear),
      term:         parseInt(String(term), 10),
      passesGate:   passes,
      message:      passes
        ? 'Fees are clear — results are accessible.'
        : 'Outstanding fee balance — results are blocked until fees are cleared.',
    })
  }
)