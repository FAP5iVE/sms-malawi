/**
 * apps/web/src/server/routes/financeReconciliation.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7 (Part 4 §14.6; Part 5 §4.12).
 * [PURPOSE]: Cash control routes, mounted at /finances (before the main finances router). Every change needs
 *   `finance.v2.accountsRegistry` and `finance.v2.reconciliation` to be on (the services check), and an
 *   Idempotency-Key where it moves money.
 *
 *   Transfers between payment accounts (P7-01)
 *     GET    /transfers                  list (status, accountId, page, pageSize)
 *     GET    /transfers/options          accounts a transfer may use, with balances and settlement details
 *     GET    /transfers/:id              one transfer
 *     GET    /transfers/:id/advice       the transfer advice as a PDF
 *     POST   /transfers                  start one
 *     POST   /transfers/:id/approve      High Rank, never the person who started it
 *     POST   /transfers/:id/reject       with a reason
 *     POST   /transfers/:id/cancel       Finance withdraws it before money moves
 *     POST   /transfers/:id/send         the money has left
 *     POST   /transfers/:id/receive      the money has arrived
 *     POST   /transfers/:id/reverse      High Rank undoes it
 * [WHY NEW]: finances.ts is already the size of three routers; these routes have their own gates, tests and key handling.
 */
import 'server-only'
import { Router, type Request, type Response } from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import { financialIdempotency, replayAwareStatus, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import * as transfers from '@/server/services/accountTransferService'
import { generateTransferAdvice } from '@/server/services/transferAdviceService'
import {
  AccountTransferListQuerySchema,
  AccountTransferReasonSchema,
  CreateAccountTransferSchema,
  DecideAccountTransferSchema,
  ReceiveAccountTransferSchema,
  SendAccountTransferSchema,
} from '@shared/schemas/finance'

export const financeReconciliationRouter: Router = Router()

const tag = (route: string) => ({ tags: { module: 'financeReconciliation', route } })

// ── TRANSFERS: READ ───────────────────────────────────────────────────────────

financeReconciliationRouter.get('/transfers', verifyAuth, requireFinancePermission('transfer.view'), async (req, res) => {
  const parsed = AccountTransferListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await transfers.listTransfers(parsed.data))
  } catch (err) {
    return sendError(res, err, tag('transfer-list'))
  }
})

financeReconciliationRouter.get('/transfers/options', verifyAuth, requireFinancePermission('transfer.view'), async (_req, res) => {
  try {
    return res.json(await transfers.transferOptions())
  } catch (err) {
    return sendError(res, err, tag('transfer-options'))
  }
})

financeReconciliationRouter.get('/transfers/:id', verifyAuth, requireFinancePermission('transfer.view'), async (req, res) => {
  try {
    return res.json(await transfers.getTransfer(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('transfer-get'))
  }
})

financeReconciliationRouter.get('/transfers/:id/advice', verifyAuth, requireFinancePermission('transfer.view'), async (req, res) => {
  try {
    const { pdf, filename } = await generateTransferAdvice(String(req.params.id))
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    return res.send(pdf)
  } catch (err) {
    return sendError(res, err, tag('transfer-advice'))
  }
})

// ── TRANSFERS: CHANGE ─────────────────────────────────────────────────────────

/** Run one change under its idempotency key and answer with the transfer as it is now. */
async function change(
  req: Request,
  res: Response,
  name: string,
  status: number,
  work: (idempotency: IdempotencyContext | undefined) => Promise<unknown>,
) {
  try {
    const idempotency = await financialIdempotency(req, `transfer.${name}`)
    const result = await work(idempotency)
    return res.status(replayAwareStatus(res, idempotency, status)).json(result)
  } catch (err) {
    return sendError(res, err, tag(`transfer-${name}`))
  }
}

financeReconciliationRouter.post('/transfers', verifyAuth, requireFinancePermission('transfer.manage'), (req, res) => {
  const parsed = CreateAccountTransferSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return change(req, res, 'create', 201, (idempotency) =>
    transfers.createTransfer(parsed.data, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/transfers/:id/approve', verifyAuth, requireFinancePermission('transfer.approve'), (req, res) => {
  const parsed = DecideAccountTransferSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return change(req, res, 'approve', 200, (idempotency) =>
    transfers.approveTransfer(String(req.params.id), req.user!.uid, req.user!.role, parsed.data.notes, { idempotency }))
})

financeReconciliationRouter.post('/transfers/:id/reject', verifyAuth, requireFinancePermission('transfer.approve'), (req, res) => {
  const parsed = AccountTransferReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return change(req, res, 'reject', 200, (idempotency) =>
    transfers.rejectTransfer(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/transfers/:id/cancel', verifyAuth, requireFinancePermission('transfer.manage'), (req, res) => {
  const parsed = AccountTransferReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return change(req, res, 'cancel', 200, (idempotency) =>
    transfers.cancelTransfer(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/transfers/:id/send', verifyAuth, requireFinancePermission('transfer.manage'), (req, res) => {
  const parsed = SendAccountTransferSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return change(req, res, 'send', 200, (idempotency) =>
    transfers.sendTransfer(String(req.params.id), parsed.data, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/transfers/:id/receive', verifyAuth, requireFinancePermission('transfer.manage'), (req, res) => {
  const parsed = ReceiveAccountTransferSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return change(req, res, 'receive', 200, (idempotency) =>
    transfers.receiveTransfer(String(req.params.id), parsed.data, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/transfers/:id/reverse', verifyAuth, requireFinancePermission('transfer.approve'), (req, res) => {
  const parsed = AccountTransferReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return change(req, res, 'reverse', 200, (idempotency) =>
    transfers.reverseTransfer(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})
