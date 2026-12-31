/**
 * apps/web/src/server/routes/history.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.1 to HC-1.3; permissions in docs/historical-continuity/04-timeline-ui-and-permissions.md §2.
 * [PURPOSE]: Routes owned by Historical Continuity.
 *
 * Mounted in lib/api-app.ts, ahead of /settings (whose GET /:key would otherwise answer 404 for this path):
 *   app.use('/settings/academic-terms', verifyAuth, academicTermsRouter)
 *   app.use('/attendance/corrections', verifyAuth, attendanceCorrectionsRouter)
 *   app.use('/students/:studentId/attendance-corrections', verifyAuth, studentAttendanceCorrectionsRouter)
 *   app.use('/grading/policy-revisions', verifyAuth, policyRevisionsRouter)
 *   app.use('/users/:uid/history', verifyAuth, userHistoryRouter)
 *   app.use('/hr/:id/history', verifyAuth, staffHistoryRouter)
 *   app.use('/assets/:id/history', verifyAuth, assetHistoryRouter)
 */
import 'server-only'
import { Router, type Request, type Response } from 'express'
import { requireRole } from '@/lib/verifyAuth'
import { requireAnyPermission, requirePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import { resolveTermDateRange } from '@/server/services/attendanceService'
import { getClassDayCorrections, getStudentCorrections } from '@/server/services/history/attendanceCorrections'
import { getTermCalendar, saveTermCalendar } from '@/server/services/history/academicTerms'
import { listPolicyRevisions } from '@/server/services/history/policyRevisions'
import { listIdentityRevisions } from '@/server/services/history/identityHistory'
import { listStudentDocuments } from '@/server/services/history/documentList'
import { compareResultVersions, listResultVersions } from '@/server/services/history/resultVersions'
import { list as listEntityHistory, type HistorySubject } from '@/server/services/history/entityHistoryService'
import {
  AcademicTermsSaveSchema, AcademicYearKeySchema, ClassCorrectionsQuerySchema, PolicyKindSchema, StudentCorrectionsQuerySchema,
  ResultCompareQuerySchema, ResultVersionsQuerySchema, StudentDocumentsQuerySchema, EntityHistoryQuerySchema,
} from '@shared/schemas/history'

export const academicTermsRouter = Router()

academicTermsRouter.get('/', requireRole(['admin', 'high_rank']), async (req, res) => {
  const year = AcademicYearKeySchema.safeParse(req.query['year'])
  if (!year.success) return res.status(400).json({ error: 'Choose an academic year.' })
  try {
    return res.json(await getTermCalendar(year.data))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'history', route: 'academic-terms' } })
  }
})

academicTermsRouter.put('/', requireRole(['admin', 'high_rank']), async (req, res) => {
  const body = req.body as { terms?: unknown; expected?: unknown } | undefined
  const input = AcademicTermsSaveSchema.safeParse({ academicYear: req.query['year'], terms: body?.terms, expected: body?.expected })
  if (!input.success) return res.status(400).json({ error: input.error.issues[0]?.message ?? 'Check the term dates.' })
  try {
    return res.json(await saveTermCalendar(input.data, { uid: req.user!.uid, role: req.user!.role }))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'history', route: 'academic-terms' } })
  }
})

// ─── Attendance corrections (HC-1.2) ────────────────────────────────────────
// Staff only (HQ-05): the roles that mark registers or read a student's attendance. Not limited to a teacher's
// own class, the same as reading the register itself.

const readCorrections = requireAnyPermission(['class.markAttendance', 'student.viewAttendance'])

export const attendanceCorrectionsRouter = Router()

attendanceCorrectionsRouter.get('/', readCorrections, async (req, res) => {
  const query = ClassCorrectionsQuerySchema.safeParse(req.query)
  if (!query.success) return res.status(400).json({ error: 'Choose a class and a date.' })
  try {
    return res.json(await getClassDayCorrections(query.data.classId, query.data.date))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'history', route: 'attendance-corrections' } })
  }
})

export const studentAttendanceCorrectionsRouter = Router({ mergeParams: true })

studentAttendanceCorrectionsRouter.get('/', readCorrections, async (req, res) => {
  const query = StudentCorrectionsQuerySchema.safeParse(req.query)
  if (!query.success) return res.status(400).json({ error: 'Choose an academic year and a term.' })
  const { studentId } = req.params as { studentId: string }
  try {
    const range = await resolveTermDateRange(query.data.year, query.data.term)
    return res.json(await getStudentCorrections(studentId, range))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'history', route: 'student-attendance-corrections' } })
  }
})

// ─── Academic policy history (HC-1.3) ───────────────────────────────────────
// The roles that can open Settings > Exam and grading.

export const policyRevisionsRouter = Router()

policyRevisionsRouter.get('/', requireRole(['admin', 'high_rank', 'exam_officer']), async (req, res) => {
  const kind = PolicyKindSchema.safeParse(req.query['kind'])
  if (!kind.success) return res.status(400).json({ error: 'Choose which history to show.' })
  try {
    return res.json(await listPolicyRevisions(kind.data))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'history', route: 'policy-revisions' } })
  }
})

// ─── Identity edit history (HC-1.4) ─────────────────────────────────────────
// The people who may edit a student record. It shows old addresses and phone numbers, so viewing the record alone
// is not enough.

export const identityRevisionsRouter = Router({ mergeParams: true })

identityRevisionsRouter.get('/', requirePermission('student.edit'), async (req, res) => {
  const { studentId } = req.params as { studentId: string }
  try {
    return res.json(await listIdentityRevisions(studentId))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'history', route: 'identity-revisions' } })
  }
})

// ─── Issued documents (HC-2.3) ──────────────────────────────────────────────
// What was issued is read by those who may issue it.

export const studentDocumentsRouter = Router({ mergeParams: true })

studentDocumentsRouter.get('/', requirePermission('exam.generateReportCard'), async (req, res) => {
  const { studentId } = req.params as { studentId: string }
  const query = StudentDocumentsQuerySchema.safeParse(req.query)
  if (!query.success) return res.status(400).json({ error: 'Choose which documents to show.' })
  try {
    return res.json(await listStudentDocuments(studentId, query.data))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'history', route: 'student-documents' } })
  }
})

// ─── Result versions (HC-2.2) ───────────────────────────────────────────────
// Staff who may see any student's results. Learners see only the current figures.

export const resultVersionsRouter = Router({ mergeParams: true })

resultVersionsRouter.get('/', requirePermission('exam.viewAllResults'), async (req, res) => {
  const { studentId } = req.params as { studentId: string }
  const query = ResultVersionsQuerySchema.safeParse(req.query)
  if (!query.success) return res.status(400).json({ error: 'Choose a school year and term.' })
  try {
    return res.json(await listResultVersions(studentId, query.data.academicYear, query.data.term))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'history', route: 'result-versions' } })
  }
})

resultVersionsRouter.get('/compare', requirePermission('exam.viewAllResults'), async (req, res) => {
  const { studentId } = req.params as { studentId: string }
  const query = ResultCompareQuerySchema.safeParse(req.query)
  if (!query.success) return res.status(400).json({ error: 'Choose two versions to compare.' })
  const { academicYear, term, from, to } = query.data
  try {
    return res.json(await compareResultVersions(studentId, academicYear, term, from, to))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'history', route: 'result-versions-compare' } })
  }
})

// ─── Staff, user and asset history (HC-3) ───────────────────────────────────
// Each route uses the gate of the screen it sits on; the service decides which fields may be shown.

const entityHistory = (kind: HistorySubject['kind'], param: string) => async (req: Request, res: Response) => {
  const query = EntityHistoryQuerySchema.safeParse(req.query)
  if (!query.success) return res.status(400).json({ error: query.error.issues[0]?.message ?? 'Open the history again.' })
  try {
    return res.json(await listEntityHistory({ kind, id: String((req.params as Record<string, string>)[param]) }, query.data.before))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'history', route: `${kind}-history` } })
  }
}

export const userHistoryRouter = Router({ mergeParams: true })
userHistoryRouter.get('/', requireRole(['admin']), entityHistory('user', 'uid'))

// The people who can open a staff record (GET /hr/:id).
export const staffHistoryRouter = Router({ mergeParams: true })
staffHistoryRouter.get('/', requireRole(['admin', 'hr', 'high_rank']), entityHistory('staff', 'id'))

// The people who can view the asset register (GET /assets/:id).
export const assetHistoryRouter = Router({ mergeParams: true })
assetHistoryRouter.get('/', requirePermission('assets.viewRegister'), entityHistory('asset', 'id'))
