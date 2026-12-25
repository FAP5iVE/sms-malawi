/**
 * apps/web/src/server/routes/history.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.1; permissions in docs/historical-continuity/04-timeline-ui-and-permissions.md §2.
 * [PURPOSE]: Routes owned by Historical Continuity.
 *
 * Mounted in lib/api-app.ts, ahead of /settings (whose GET /:key would otherwise answer 404 for this path):
 *   app.use('/settings/academic-terms', verifyAuth, academicTermsRouter)
 */
import 'server-only'
import { Router } from 'express'
import { requireRole } from '@/lib/verifyAuth'
import { sendError } from '@/server/lib/sendError'
import { getTermCalendar, saveTermCalendar } from '@/server/services/history/academicTerms'
import { AcademicTermsSaveSchema, AcademicYearKeySchema } from '@shared/schemas/history'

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
