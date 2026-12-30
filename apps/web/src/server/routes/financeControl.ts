/**
 * apps/web/src/server/routes/financeControl.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-04 (API catalogue §14.1, §14.8; Part 5 §4.14 and §4.15).
 * [PURPOSE]: The Control Centre numbers, the financial audit trail and [P9-06] go-live, mounted at /finance-control.
 *   Everything is a read except the go-live sign-off and its withdrawal.
 *   The exception list and its Acknowledge / Resolve / Retry actions stay where P1-07 put them (/finances/exceptions).
 *
 *     GET /summary      controlCentre.view   cards: queue, last integrity run, ledger balances, control accounts, periods
 *     GET /audit-chain  auditTrail.view      walks the whole hash chain (INV-29)
 *     GET /audit-trail  auditTrail.view      newest first, 50 a page, filtered
 *     GET  /go-live                          goLive.view   readiness checks and the sign-offs in force
 *     POST /go-live/sign-offs                goLive.sign   Finance, then High Rank
 *     POST /go-live/sign-offs/:id/withdraw   goLive.sign
 */
import 'server-only'
import { Router } from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import { auditChainVerdict, auditTrail, controlCentreSummary } from '@/server/services/controlCentreService'
import { getGoLiveStatus, signGoLive, withdrawGoLive } from '@/server/services/goLiveService'
import { AuditTrailQuerySchema, GoLiveSignSchema, GoLiveWithdrawSchema } from '@shared/schemas/finance'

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

financeControlRouter.get('/go-live', verifyAuth, requireFinancePermission('goLive.view'), async (_req, res) => {
  try {
    return res.json(await getGoLiveStatus())
  } catch (err) {
    return sendError(res, err, tag('go-live'))
  }
})

financeControlRouter.post('/go-live/sign-offs', verifyAuth, requireFinancePermission('goLive.sign'), async (req, res) => {
  const body = GoLiveSignSchema.safeParse(req.body)
  if (!body.success) return res.status(400).json({ errors: body.error.flatten() })
  try {
    return res.status(201).json(await signGoLive(body.data, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('go-live-sign'))
  }
})

financeControlRouter.post('/go-live/sign-offs/:id/withdraw', verifyAuth, requireFinancePermission('goLive.sign'), async (req, res) => {
  const body = GoLiveWithdrawSchema.safeParse(req.body)
  if (!body.success) return res.status(400).json({ errors: body.error.flatten() })
  try {
    return res.json(await withdrawGoLive(String(req.params.id), body.data.reason, req.user!.uid, req.user!.role))
  } catch (err) {
    return sendError(res, err, tag('go-live-withdraw'))
  }
})
