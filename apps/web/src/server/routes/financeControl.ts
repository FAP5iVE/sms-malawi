/**
 * apps/web/src/server/routes/financeControl.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-04 (API catalogue §14.1, §14.8; Part 5 §4.14 and §4.15).
 * [PURPOSE]: The Control Centre numbers and the financial audit trail, mounted at /finance-control. All are reads.
 *   The exception list and its Acknowledge / Resolve / Retry actions stay where P1-07 put them (/finances/exceptions).
 *
 *     GET /summary      controlCentre.view   cards: queue, last integrity run, ledger balances, control accounts, periods
 *     GET /audit-chain  auditTrail.view      walks the whole hash chain (INV-29)
 *     GET /audit-trail  auditTrail.view      newest first, 50 a page, filtered
 */
import 'server-only'
import { Router } from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import { auditChainVerdict, auditTrail, controlCentreSummary } from '@/server/services/controlCentreService'
import { AuditTrailQuerySchema } from '@shared/schemas/finance'

export const financeControlRouter: Router = Router()

const tag = (route: string) => ({ tags: { module: 'financeControl', route } })

financeControlRouter.get('/summary', verifyAuth, requireFinancePermission('controlCentre.view'), async (_req, res) => {
  try {
    return res.json(await controlCentreSummary())
  } catch (err) {
    return sendError(res, err, tag('summary'))
  }
})

financeControlRouter.get('/audit-chain', verifyAuth, requireFinancePermission('auditTrail.view'), async (_req, res) => {
  try {
    return res.json(await auditChainVerdict())
  } catch (err) {
    return sendError(res, err, tag('audit-chain'))
  }
})

financeControlRouter.get('/audit-trail', verifyAuth, requireFinancePermission('auditTrail.view'), async (req, res) => {
  const query = AuditTrailQuerySchema.safeParse(req.query)
  if (!query.success) return res.status(400).json({ errors: query.error.flatten() })
  try {
    return res.json(await auditTrail(query.data))
  } catch (err) {
    return sendError(res, err, tag('audit-trail'))
  }
})
