/**
 * apps/web/src/server/routes/openingBalances.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-06 (A2-§5; Part 4 §14.1; PR-28).
 * [PURPOSE]: Opening balances of payment accounts. Mounted at /finances/opening-balances (before /finances).
 *
 *   GET    /?accountId=       the requests of one account, with their evidence
 *   POST   /                  prepare one (multipart: financialAccountId, asOfDate, amount, note?, file)
 *   POST   /:id/approve       approve and post it
 *   POST   /:id/reject        reject it, with a reason
 *
 * Writes need `finance.v2.accountsRegistry`. Approving is never open to the preparer (the service checks).
 */
import 'server-only'
import crypto from 'node:crypto'
import { Router, type NextFunction, type Request, type Response } from 'express'
import multer from 'multer'
import { verifyAuth } from '@/lib/verifyAuth'
import { rateLimit } from '@/lib/ratelimit'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import { financialIdempotency, replayAwareStatus } from '@/server/lib/financialUnitOfWork'
import { assertRegistryOn } from '@/server/services/accountMappingService'
import { lookupNames } from '@/server/services/approvals/helpers'
import * as service from '@/server/services/openingBalanceService'
import {
  OpeningBalanceDecisionSchema,
  OpeningBalanceListQuerySchema,
  PrepareOpeningBalanceSchema,
} from '@shared/schemas/finance'

export const openingBalancesRouter: Router = Router()

const tag = (route: string) => ({ tags: { module: 'openingBalances', route } })

const MAX_BYTES = 4 * 1024 * 1024
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } })

/** One file in the field `file`. A refusal by the parser is the sender's mistake, not a server error. */
function evidenceFile(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) return next()
    const tooLarge = (err as { code?: string }).code === 'LIMIT_FILE_SIZE'
    res.status(400).json({ error: tooLarge ? 'The file is larger than 4 MB.' : 'The upload could not be read.' })
  })
}

openingBalancesRouter.get('/', verifyAuth, requireFinancePermission('openingBalance.view'), async (req, res) => {
  const parsed = OpeningBalanceListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const rows = await service.listForAccount(parsed.data.accountId)
    const names = await lookupNames(rows.flatMap((row) => [row.preparedByUid, row.decidedByUid]))
    return res.json(rows.map((row) => ({
      ...row,
      preparedByName: names.get(row.preparedByUid) ?? null,
      decidedByName: row.decidedByUid ? names.get(row.decidedByUid) ?? null : null,
    })))
  } catch (err) {
    return sendError(res, err, tag('list'))
  }
})

openingBalancesRouter.post('/', verifyAuth, requireFinancePermission('openingBalance.prepare'), rateLimit('upload-ticket'), evidenceFile, async (req, res) => {
  const parsed = PrepareOpeningBalanceSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  if (!req.file) return res.status(400).json({ error: 'Attach the statement or cash count that shows this balance.' })
  try {
    await assertRegistryOn()
    // The key covers the file too: the same key with another document is refused.
    const idempotency = await financialIdempotency(
      { headers: req.headers, params: {}, body: { ...parsed.data, file: crypto.createHash('sha256').update(req.file.buffer).digest('hex') } },
      'openingBalance.prepare',
    )
    const result = await service.prepareOpeningBalance(parsed.data, req.file, req.user!.uid, idempotency)
    return res.status(replayAwareStatus(res, idempotency, 201)).json(result)
  } catch (err) {
    return sendError(res, err, tag('prepare'))
  }
})

async function decide(req: Request, res: Response, decision: 'APPROVE' | 'REJECT') {
  const path = decision === 'APPROVE' ? 'approve' : 'reject'
  const parsed = OpeningBalanceDecisionSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await assertRegistryOn()
    const idempotency = await financialIdempotency(req, `openingBalance.${path}`)
    const result = await service.decideOpeningBalance(String(req.params.id), decision, parsed.data.note, req.user!.uid, idempotency)
    return res.status(replayAwareStatus(res, idempotency)).json(result)
  } catch (err) {
    return sendError(res, err, tag(path))
  }
}

openingBalancesRouter.post('/:id/approve', verifyAuth, requireFinancePermission('openingBalance.approve'), (req, res) => decide(req, res, 'APPROVE'))

openingBalancesRouter.post('/:id/reject', verifyAuth, requireFinancePermission('openingBalance.approve'), (req, res) => decide(req, res, 'REJECT'))
