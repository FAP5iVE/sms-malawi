/**
 * apps/web/src/server/routes/cases.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5.2 (Part 4 §11). Mounted at /cases; a case is opened at POST /students/:id/cases.
 * [ACCESS]: staff only. Which cases a person sees, and whether they may write to one, depends on the case itself
 *   (welfare or not, whose it is), so studentCaseService decides it for every read and write.
 */
import 'server-only'

import { Router, type Request, type Response } from 'express'
import { verifyAuth, requireRole } from '@/lib/verifyAuth'
import { requirePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import { parsePageParams } from '@/lib/requestLimits'
import * as studentCaseService from '@/server/services/studentCaseService'
import { CaseListQuerySchema, CaseNoteSchema, UpdateCaseSchema } from '@shared/schemas/studentCase'
import { STAFF_ROLES } from '@shared/types/roles'

export const casesRouter = Router()

casesRouter.use(verifyAuth)
casesRouter.use(requireRole([...STAFF_ROLES]))

const viewerOf = (req: Request): studentCaseService.CaseViewer => ({
  uid:       req.user!.uid,
  role:      req.user!.role,
  superUser: req.user!.superUser,
})

const report = (res: Response, err: unknown, route: string) =>
  sendError(res, err, { tags: { module: 'cases', route } })

casesRouter.get('/', async (req: Request, res: Response) => {
  const query = CaseListQuerySchema.safeParse(req.query)
  if (!query.success) {
    res.status(400).json({ error: 'Invalid case filter.' })
    return
  }
  try {
    const page = parsePageParams(req.query, { defaultSize: 25, maxSize: 100 })
    res.json(await studentCaseService.listCases(query.data, page, viewerOf(req)))
  } catch (err) {
    return report(res, err, 'list')
  }
})

// Registered before '/:id' so 'owners' is not read as a case id.
casesRouter.get('/owners', requirePermission('student.manageCases'), async (req: Request, res: Response) => {
  try {
    res.json({ owners: await studentCaseService.listOwners(viewerOf(req)) })
  } catch (err) {
    return report(res, err, 'owners')
  }
})

casesRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    res.json(await studentCaseService.getCase(String(req.params['id'] ?? ''), viewerOf(req)))
  } catch (err) {
    return report(res, err, 'detail')
  }
})

casesRouter.post('/:id/notes', requirePermission('student.manageCases'), async (req: Request, res: Response) => {
  const parsed = CaseNoteSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the note.' })
    return
  }
  try {
    res.status(201).json(await studentCaseService.addNote(String(req.params['id'] ?? ''), parsed.data.body, viewerOf(req)))
  } catch (err) {
    return report(res, err, 'note')
  }
})

casesRouter.patch('/:id', requirePermission('student.manageCases'), async (req: Request, res: Response) => {
  const parsed = UpdateCaseSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the details.' })
    return
  }
  try {
    await studentCaseService.updateCase(String(req.params['id'] ?? ''), parsed.data, viewerOf(req))
    res.json({ ok: true })
  } catch (err) {
    return report(res, err, 'update')
  }
})
