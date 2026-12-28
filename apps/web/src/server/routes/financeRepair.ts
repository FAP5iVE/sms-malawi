/**
 * apps/web/src/server/routes/financeRepair.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-01..P9-06 (Part 6 §5; Part 5 §1.3 repair permissions).
 * [PURPOSE]: The historical repair, mounted at /finance-repair. A scan only reads. Money changes only when a batch that
 *   High Rank approved is applied, and each step is its own route with its own gate.
 *
 *     GET  /scans                       repair.view     the scans so far, newest first (no report bodies)
 *     GET  /scans/:id                   repair.view     one scan with its report, and whether it still matches its hash
 *     POST /scans                       repair.scan     run a scan and keep the report
 *     GET  /batches                     repair.view     the repair batches
 *     GET  /batches/:id                 repair.view     one batch with its items and verification
 *     POST /batches                     repair.prepare  prepare a batch (multipart when an attestation needs a document)
 *     GET  /cutover                     repair.view     whether the accrual cutover may run, as at a date
 *     POST /cutover                     repair.prepare  prepare the cutover batch (approved and applied like the others)
 *     POST /batches/:id/approve|reject  repair.approve  High Rank; never the preparer or the person who scanned (SoD-12)
 *     POST /batches/:id/cancel          repair.prepare  drop a batch that was not applied
 *     POST /batches/:id/apply           repair.apply    apply it, naming the backup taken first
 *     POST /batches/:id/reverse         repair.reverse  reverse the whole batch, with a reason
 *     GET  /review-items                repair.view     records left for a person to decide (class C)
 *     GET  /review-items/assignees      repair.view     who a finding can be given to
 *     POST /review-items/sync           repair.review   put a scan's class C findings on the list
 *     POST /review-items/:id/assign     repair.review
 *     POST /review-items/:id/resolve    repair.review
 *
 *   Every state change is claimed once in the database, so a repeated request is refused rather than done twice.
 */
import 'server-only'
import { Router, type NextFunction, type Request, type Response } from 'express'
import multer from 'multer'
import type { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { verifyAuth } from '@/lib/verifyAuth'
import { rateLimit } from '@/lib/ratelimit'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import * as cutover from '@/server/services/accrualCutoverService'
import * as batches from '@/server/services/repairBatchService'
import { getRepairScan, listRepairScans, runRepairScan } from '@/server/services/repairService'
import {
  ApplyRepairBatchSchema,
  CutoverStatusQuerySchema,
  PrepareCutoverSchema,
  PrepareRepairBatchSchema,
  RepairDecisionSchema,
  RepairReasonSchema,
  RepairReviewAssignSchema,
  RepairReviewResolveSchema,
} from '@shared/schemas/finance-repair'

export const financeRepairRouter: Router = Router()

const tag = (route: string) => ({ tags: { module: 'financeRepair', route } })

const MAX_BYTES = 4 * 1024 * 1024
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } })

/** One file in the field `file`, when the request is multipart. */
function evidenceFile(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) return next()
    const tooLarge = (err as { code?: string }).code === 'LIMIT_FILE_SIZE'
    res.status(400).json({ error: tooLarge ? 'The file is larger than 4 MB.' : 'The upload could not be read.' })
  })
}

const actorOf = (req: Request) => ({ uid: req.user!.uid, role: req.user!.role })

financeRepairRouter.get('/scans', verifyAuth, requireFinancePermission('repair.view'), async (_req, res) => {
  try {
    return res.json(await listRepairScans())
  } catch (err) {
    return sendError(res, err, tag('scans'))
  }
})

financeRepairRouter.get('/scans/:id', verifyAuth, requireFinancePermission('repair.view'), async (req, res) => {
  try {
    return res.json(await getRepairScan(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('scan'))
  }
})

financeRepairRouter.post('/scans', verifyAuth, requireFinancePermission('repair.scan'), async (req, res) => {
  try {
    return res.status(201).json(await runRepairScan(actorOf(req)))
  } catch (err) {
    return sendError(res, err, tag('scan-run'))
  }
})

// ─── Batches ──────────────────────────────────────────────────────────────────────────────────────────────────────

financeRepairRouter.get('/batches', verifyAuth, requireFinancePermission('repair.view'), async (_req, res) => {
  try {
    return res.json(await batches.listRepairBatches())
  } catch (err) {
    return sendError(res, err, tag('batches'))
  }
})

financeRepairRouter.get('/batches/:id', verifyAuth, requireFinancePermission('repair.view'), async (req, res) => {
  try {
    return res.json(await batches.getRepairBatch(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('batch'))
  }
})

financeRepairRouter.post('/batches', verifyAuth, requireFinancePermission('repair.prepare'), rateLimit('upload-ticket'), evidenceFile, async (req, res) => {
  const parsed = PrepareRepairBatchSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.status(201).json(await batches.prepareRepairBatch(parsed.data, actorOf(req), req.file))
  } catch (err) {
    return sendError(res, err, tag('batch-prepare'))
  }
})

/** Parses the body, runs one step, answers with what the step gives. */
function step<S extends z.ZodTypeAny>(name: string, schema: S, run: (req: Request, body: z.infer<S>) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    const parsed = schema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      return res.json(await run(req, parsed.data))
    } catch (err) {
      return sendError(res, err, tag(name))
    }
  }
}

financeRepairRouter.post('/batches/:id/approve', verifyAuth, requireFinancePermission('repair.approve'),
  step('batch-approve', RepairDecisionSchema, (req, body) => batches.approveRepairBatch(String(req.params.id), body.note, actorOf(req))))

financeRepairRouter.post('/batches/:id/reject', verifyAuth, requireFinancePermission('repair.approve'),
  step('batch-reject', RepairReasonSchema, (req, body) => batches.rejectRepairBatch(String(req.params.id), body.reason, actorOf(req))))

financeRepairRouter.post('/batches/:id/cancel', verifyAuth, requireFinancePermission('repair.prepare'),
  step('batch-cancel', RepairDecisionSchema, (req) => batches.cancelRepairBatch(String(req.params.id), actorOf(req))))

financeRepairRouter.post('/batches/:id/apply', verifyAuth, requireFinancePermission('repair.apply'),
  step('batch-apply', ApplyRepairBatchSchema, (req, body) => batches.applyRepairBatch(String(req.params.id), body.backupReference, actorOf(req))))

financeRepairRouter.post('/batches/:id/reverse', verifyAuth, requireFinancePermission('repair.reverse'),
  step('batch-reverse', RepairReasonSchema, (req, body) => batches.reverseRepairBatch(String(req.params.id), body.reason, actorOf(req))))

// ─── [P9-04] The accrual cutover ──────────────────────────────────────────────────────────────────────────────────

financeRepairRouter.get('/cutover', verifyAuth, requireFinancePermission('repair.view'), async (req, res) => {
  const parsed = CutoverStatusQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await cutover.getCutoverStatus(parsed.data.date))
  } catch (err) {
    return sendError(res, err, tag('cutover-status'))
  }
})

/** Prepares the cutover batch; it is then approved, applied and reversed like any other batch. */
financeRepairRouter.post('/cutover', verifyAuth, requireFinancePermission('repair.prepare'), rateLimit('upload-ticket'), async (req, res) => {
  const parsed = PrepareCutoverSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.status(201).json(await cutover.prepareCutover(parsed.data, actorOf(req)))
  } catch (err) {
    return sendError(res, err, tag('cutover-prepare'))
  }
})

// ─── Manual review (class C) ──────────────────────────────────────────────────────────────────────────────────────

financeRepairRouter.get('/review-items', verifyAuth, requireFinancePermission('repair.view'), async (_req, res) => {
  try {
    return res.json(await batches.listReviewItems())
  } catch (err) {
    return sendError(res, err, tag('review-list'))
  }
})

financeRepairRouter.get('/review-items/assignees', verifyAuth, requireFinancePermission('repair.view'), async (_req, res) => {
  try {
    const people = await prisma.staffProfile.findMany({
      where: { role: { in: ['finance', 'high_rank'] }, status: 'ACTIVE' },
      select: { uid: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      take: 100,
    })
    return res.json(people.map((p) => ({ uid: p.uid, name: `${p.firstName} ${p.lastName}`.trim() })))
  } catch (err) {
    return sendError(res, err, tag('review-assignees'))
  }
})

financeRepairRouter.post('/review-items/sync', verifyAuth, requireFinancePermission('repair.review'), async (req, res) => {
  const scanId = typeof req.body?.scanId === 'string' ? req.body.scanId : ''
  if (!scanId) return res.status(400).json({ error: 'Say which scan to list findings from.' })
  try {
    return res.json(await batches.syncReviewFromRules(scanId, actorOf(req)))
  } catch (err) {
    return sendError(res, err, tag('review-sync'))
  }
})

financeRepairRouter.post('/review-items/:id/assign', verifyAuth, requireFinancePermission('repair.review'),
  step('review-assign', RepairReviewAssignSchema, (req, body) => batches.assignReviewItem(String(req.params.id), body.assigneeUid, actorOf(req))))

financeRepairRouter.post('/review-items/:id/resolve', verifyAuth, requireFinancePermission('repair.review'),
  step('review-resolve', RepairReviewResolveSchema, (req, body) => batches.resolveReviewItem(String(req.params.id), body.note, actorOf(req))))
