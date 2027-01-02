/**
 * apps/web/src/server/routes/financeControl.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-04 (API catalogue §14.1, §14.8; Part 5 §4.14 and §4.15).
 * [PURPOSE]: The Control Centre numbers, the financial audit trail and [P9-06] go-live, mounted at /finance-control.
 *   Everything is a read except go-live and the corrections.
 *   The exception list and its Acknowledge / Resolve / Retry actions stay where P1-07 put them (/finances/exceptions).
 *
 *     GET /summary      controlCentre.view   cards: queue, last integrity run, ledger balances, control accounts, periods
 *     GET /audit-chain  auditTrail.view      walks the whole hash chain (INV-29)
 *     GET /audit-trail  auditTrail.view      newest first, 50 a page, filtered
 *     GET  /go-live                          goLive.view   readiness checks and the sign-offs in force
 *     POST /go-live/sign-offs                goLive.sign   Finance, then High Rank
 *     POST /go-live/sign-offs/:id/withdraw   goLive.sign
 *     GET  /corrections                      correction.view     [P9-07] reversals and manual journals
 *     GET  /corrections/accounts             journal.request     accounts a manual journal may use
 *     POST /corrections/expenses/:id         correction.reverse  ask to reverse an expense
 *     POST /corrections/vouchers/:id         correction.reverse  ask to reverse a payment voucher
 *     POST /corrections/journals             journal.request     ask to post a manual journal
 *     POST /corrections/journals/:id/reverse correction.reverse  ask to reverse a posted journal
 *     POST /corrections/:id/approve|reject   correction.approve  never the person who asked
 *     POST /corrections/:id/cancel           correction.view     the person who asked
 */
import 'server-only'
import { Router, type Request, type Response } from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import { auditChainVerdict, auditTrail, auditTrailOptions, controlCentreSummary } from '@/server/services/controlCentreService'
import { getGoLiveStatus, signGoLive, withdrawGoLive } from '@/server/services/goLiveService'
import * as corrections from '@/server/services/financeCorrectionService' // [P9-07]
import {
  AuditTrailQuerySchema, GoLiveSignSchema, GoLiveWithdrawSchema, CorrectionRequestSchema, ManualJournalSchema, CorrectionDecisionSchema,
} from '@shared/schemas/finance'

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

financeControlRouter.get('/audit-trail/options', verifyAuth, requireFinancePermission('auditTrail.view'), async (_req, res) => {
  try {
    return res.json(await auditTrailOptions())
  } catch (err) {
    return sendError(res, err, tag('audit-trail-options'))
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

// ─── CORRECTIONS  [P9-07] ────────────────────────────────

const actorOf = (req: Request) => ({ uid: req.user!.uid, role: req.user!.role, superUser: req.user!.superUser })

financeControlRouter.get('/corrections', verifyAuth, requireFinancePermission('correction.view'), async (_req, res) => {
  try {
    return res.json(await corrections.listCorrections())
  } catch (err) {
    return sendError(res, err, tag('corrections'))
  }
})

financeControlRouter.get('/corrections/accounts', verifyAuth, requireFinancePermission('journal.request'), async (_req, res) => {
  try {
    return res.json(await corrections.journalAccounts())
  } catch (err) {
    return sendError(res, err, tag('correction-accounts'))
  }
})

type AskForReversal = (targetId: string, reason: string, actor: ReturnType<typeof actorOf>) => Promise<unknown>
const reversalRequest = (ask: AskForReversal, label: string) => async (req: Request, res: Response) => {
  const body = CorrectionRequestSchema.safeParse(req.body)
  if (!body.success) return res.status(400).json({ errors: body.error.flatten() })
  try {
    return res.status(201).json(await ask(String(req.params.id), body.data.reason, actorOf(req)))
  } catch (err) {
    return sendError(res, err, tag(label))
  }
}

financeControlRouter.post('/corrections/expenses/:id', verifyAuth, requireFinancePermission('correction.reverse'),
  reversalRequest((...a) => corrections.requestExpenseReversal(...a), 'correction-expense'))
financeControlRouter.post('/corrections/vouchers/:id', verifyAuth, requireFinancePermission('correction.reverse'),
  reversalRequest((...a) => corrections.requestVoucherReversal(...a), 'correction-voucher'))
financeControlRouter.post('/corrections/journals/:id/reverse', verifyAuth, requireFinancePermission('correction.reverse'),
  reversalRequest((...a) => corrections.requestJournalReversal(...a), 'correction-journal-reverse'))

financeControlRouter.post('/corrections/journals', verifyAuth, requireFinancePermission('journal.request'), async (req, res) => {
  const body = ManualJournalSchema.safeParse(req.body)
  if (!body.success) return res.status(400).json({ errors: body.error.flatten() })
  try {
    return res.status(201).json(await corrections.requestManualJournal(body.data, actorOf(req)))
  } catch (err) {
    return sendError(res, err, tag('correction-journal'))
  }
})

financeControlRouter.post('/corrections/:id/approve', verifyAuth, requireFinancePermission('correction.approve'), async (req, res) => {
  const body = CorrectionDecisionSchema.safeParse(req.body ?? {})
  if (!body.success) return res.status(400).json({ errors: body.error.flatten() })
  try {
    await corrections.approveCorrection(String(req.params.id), actorOf(req), body.data)
    return res.json({ ok: true })
  } catch (err) {
    return sendError(res, err, tag('correction-approve'))
  }
})

financeControlRouter.post('/corrections/:id/reject', verifyAuth, requireFinancePermission('correction.approve'), async (req, res) => {
  const body = CorrectionDecisionSchema.safeParse(req.body ?? {})
  if (!body.success) return res.status(400).json({ errors: body.error.flatten() })
  try {
    await corrections.rejectCorrection(String(req.params.id), body.data.notes, actorOf(req))
    return res.json({ ok: true })
  } catch (err) {
    return sendError(res, err, tag('correction-reject'))
  }
})

financeControlRouter.post('/corrections/:id/cancel', verifyAuth, requireFinancePermission('correction.view'), async (req, res) => {
  try {
    await corrections.cancelCorrection(String(req.params.id), actorOf(req))
    return res.json({ ok: true })
  } catch (err) {
    return sendError(res, err, tag('correction-cancel'))
  }
})
