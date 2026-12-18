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
 *
 *   Statements and matching (P7-02; Part 4 §14.6)
 *     GET    /reconciliation/accounts               bank and mobile money accounts a statement can be imported for
 *     POST   /reconciliation/imports/preview        read the headings of a file (multipart: file, financialAccountId)
 *     POST   /reconciliation/imports                import a file (multipart: file, fields of StatementImportSchema)
 *     GET    /reconciliation/imports                list (accountId, page, pageSize)
 *     GET    /reconciliation/imports/:id            one statement with its counts
 *     GET    /reconciliation/imports/:id/lines      lines, server-paged (status, page, pageSize)
 *     GET    /reconciliation/imports/:id/summary    the two sides of the reconciliation at the end of the statement
 *     POST   /reconciliation/imports/:id/rematch    run automatic matching again
 *     POST   /reconciliation/imports/:id/remove     take the statement out again, with a reason
 *     GET    /reconciliation/accounts/:id/movements recorded movements no statement accounts for yet
 *     GET    /reconciliation/lines/:id/suggestions  ranked suggestions for one line
 *     POST   /reconciliation/lines/:id/match | unmatch | split | exclude | restore | adjust | undo-adjustment
 *
 *   Sign-off and lock (P7-03; SM-17)
 *     GET    /reconciliation/imports/:id/sign-off   the sign-off a statement is under now, if any
 *     GET    /reconciliations                       list (status, accountId, page, pageSize)
 *     GET    /reconciliations/readiness             which accounts are reconciled up to a day (periodEnd)
 *     GET    /reconciliations/:id                   one reconciliation
 *     GET    /reconciliations/:id/pdf               the reconciliation report as a PDF
 *     POST   /reconciliations                       Finance sends a statement for approval
 *     POST   /reconciliations/:id/approve           High Rank, never the person who sent it; locks the statement
 *     POST   /reconciliations/:id/reject            with a reason
 *     POST   /reconciliations/:id/cancel            Finance withdraws it before it is decided
 *     POST   /reconciliations/:id/reopen            High Rank reopens a locked one, with a reason
 *
 *   Cashbook and cash counts (P7-04; Part 4 §11.5)
 *     GET    /cashbook/accounts          payment accounts that have a cashbook
 *     GET    /cashbook/:accountId        one page of the cashbook with running balance (from, to, page, pageSize)
 *     GET    /cashbook/:accountId/export every line of a period, for the download (from, to)
 *     GET    /cash-counts                list (status, accountId, page, pageSize)
 *     GET    /cash-counts/options        cash boxes with their book balance, and who can witness
 *     GET    /cash-counts/:id            one count
 *     POST   /cash-counts                Finance records a count
 *     POST   /cash-counts/:id/approve    High Rank, neither the counter nor the witness; posts the difference
 *     POST   /cash-counts/:id/reject     with a reason
 *     POST   /cash-counts/:id/cancel     the person who counted withdraws it
 *
 *   Payment verification (P7-05; A1-EV-D)
 *     GET    /payment-verification            recorded, verified and disputed money for a period (from, to), and the open disputes
 *     POST   /payments/:id/dispute            Finance marks a payment disputed, with a reason
 *     POST   /payments/:id/clear-dispute      Finance clears it, with a reason
 * [WHY NEW]: finances.ts is already the size of three routers; these routes have their own gates, tests and key handling.
 */
import 'server-only'
import { Router, type NextFunction, type Request, type Response } from 'express'
import multer from 'multer'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { sendError } from '@/server/lib/sendError'
import { financialIdempotency, replayAwareStatus, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import * as transfers from '@/server/services/accountTransferService'
import * as reconciliation from '@/server/services/reconciliationService'
import { STATEMENT_MAX_BYTES } from '@/server/lib/statementFile'
import * as signOff from '@/server/services/reconciliationSignOffService'
import * as cashbook from '@/server/services/cashbookService'
import * as cashCounts from '@/server/services/cashCountService'
import * as verification from '@/server/services/paymentVerificationService'
import { generateReconciliationReport } from '@/server/services/reconciliationReportService'
import { generateTransferAdvice } from '@/server/services/transferAdviceService'
import {
  AdjustStatementLineSchema,
  MatchStatementLineSchema,
  SplitStatementLineSchema,
  StatementImportListQuerySchema,
  StatementImportSchema,
  StatementLineListQuerySchema,
  StatementPreviewSchema,
  StatementReasonSchema,
  UnmatchedMovementQuerySchema,
  AccountTransferListQuerySchema,
  AccountTransferReasonSchema,
  CreateAccountTransferSchema,
  DecideReconciliationSchema,
  ReconciliationListQuerySchema,
  ReconciliationReadinessQuerySchema,
  ReconciliationReasonSchema,
  SendReconciliationSchema,
  DecideAccountTransferSchema,
  ReceiveAccountTransferSchema,
  SendAccountTransferSchema,
  CashbookExportQuerySchema,
  CashbookQuerySchema,
  CashCountListQuerySchema,
  CashCountReasonSchema,
  DecideCashCountSchema,
  RecordCashCountSchema,
  PaymentDisputeSchema,
  PaymentVerificationReportQuerySchema,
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

// ── STATEMENTS AND MATCHING (P7-02) ───────────────────────────────────────────

const statementUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: STATEMENT_MAX_BYTES, files: 1 } })
function statementFile(req: Request, res: Response, next: NextFunction): void {
  statementUpload.single('file')(req, res, (err: unknown) => {
    if (!err) return next()
    const tooLarge = (err as { code?: string }).code === 'LIMIT_FILE_SIZE'
    res.status(400).json({ error: tooLarge ? 'The file is larger than 4 MB.' : 'The upload could not be read.' })
  })
}

const NO_FILE = { error: 'Choose the statement file to import.' }

financeReconciliationRouter.get('/reconciliation/accounts', verifyAuth, requireFinancePermission('statement.view'), async (_req, res) => {
  try {
    return res.json(await reconciliation.statementAccounts())
  } catch (err) {
    return sendError(res, err, tag('statement-accounts'))
  }
})

financeReconciliationRouter.post('/reconciliation/imports/preview', verifyAuth, requireFinancePermission('statement.import'), statementFile, async (req, res) => {
  const parsed = StatementPreviewSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  if (!req.file) return res.status(400).json(NO_FILE)
  try {
    return res.json(await reconciliation.previewImport(parsed.data.financialAccountId, req.file))
  } catch (err) {
    return sendError(res, err, tag('statement-preview'))
  }
})

financeReconciliationRouter.post('/reconciliation/imports', verifyAuth, requireFinancePermission('statement.import'), statementFile, async (req, res) => {
  const parsed = StatementImportSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  if (!req.file) return res.status(400).json(NO_FILE)
  const file = req.file
  return changeStatement(req, res, 'import', 201, (idempotency) =>
    reconciliation.importStatement(parsed.data, file, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.get('/reconciliation/imports', verifyAuth, requireFinancePermission('statement.view'), async (req, res) => {
  const parsed = StatementImportListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await reconciliation.listImports(parsed.data))
  } catch (err) {
    return sendError(res, err, tag('statement-list'))
  }
})

financeReconciliationRouter.get('/reconciliation/imports/:id', verifyAuth, requireFinancePermission('statement.view'), async (req, res) => {
  try {
    return res.json(await reconciliation.getImport(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('statement-get'))
  }
})

financeReconciliationRouter.get('/reconciliation/imports/:id/lines', verifyAuth, requireFinancePermission('statement.view'), async (req, res) => {
  const parsed = StatementLineListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await reconciliation.listLines(String(req.params.id), parsed.data))
  } catch (err) {
    return sendError(res, err, tag('statement-lines'))
  }
})

financeReconciliationRouter.get('/reconciliation/imports/:id/summary', verifyAuth, requireFinancePermission('statement.view'), async (req, res) => {
  try {
    return res.json(await reconciliation.reconciliationSummary(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('statement-summary'))
  }
})

financeReconciliationRouter.get('/reconciliation/accounts/:id/movements', verifyAuth, requireFinancePermission('statement.view'), async (req, res) => {
  const parsed = UnmatchedMovementQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await reconciliation.unmatchedMovements(String(req.params.id), parsed.data))
  } catch (err) {
    return sendError(res, err, tag('statement-movements'))
  }
})

financeReconciliationRouter.get('/reconciliation/lines/:id/suggestions', verifyAuth, requireFinancePermission('statement.view'), async (req, res) => {
  try {
    return res.json(await reconciliation.lineSuggestions(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('statement-suggestions'))
  }
})

/** Same as `change`, for the statement routes (their own idempotency scope). */
async function changeStatement(
  req: Request,
  res: Response,
  name: string,
  status: number,
  work: (idempotency: IdempotencyContext | undefined) => Promise<unknown>,
) {
  try {
    const idempotency = await financialIdempotency(req, `statement.${name}`)
    const result = await work(idempotency)
    return res.status(replayAwareStatus(res, idempotency, status)).json(result)
  } catch (err) {
    return sendError(res, err, tag(`statement-${name}`))
  }
}

financeReconciliationRouter.post('/reconciliation/imports/:id/rematch', verifyAuth, requireFinancePermission('statement.match'), (req, res) =>
  changeStatement(req, res, 'rematch', 200, (idempotency) =>
    reconciliation.rematchImport(String(req.params.id), req.user!.uid, req.user!.role, { idempotency })))

financeReconciliationRouter.post('/reconciliation/imports/:id/remove', verifyAuth, requireFinancePermission('statement.import'), (req, res) => {
  const parsed = StatementReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeStatement(req, res, 'remove', 200, (idempotency) =>
    reconciliation.removeImport(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/reconciliation/lines/:id/match', verifyAuth, requireFinancePermission('statement.match'), (req, res) => {
  const parsed = MatchStatementLineSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeStatement(req, res, 'match', 200, (idempotency) =>
    reconciliation.matchLine(String(req.params.id), parsed.data, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/reconciliation/lines/:id/unmatch', verifyAuth, requireFinancePermission('statement.match'), (req, res) =>
  changeStatement(req, res, 'unmatch', 200, (idempotency) =>
    reconciliation.unmatchLine(String(req.params.id), req.user!.uid, req.user!.role, { idempotency })))

financeReconciliationRouter.post('/reconciliation/lines/:id/split', verifyAuth, requireFinancePermission('statement.match'), (req, res) => {
  const parsed = SplitStatementLineSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeStatement(req, res, 'split', 200, (idempotency) =>
    reconciliation.splitLine(String(req.params.id), parsed.data, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/reconciliation/lines/:id/exclude', verifyAuth, requireFinancePermission('statement.match'), (req, res) => {
  const parsed = StatementReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeStatement(req, res, 'exclude', 200, (idempotency) =>
    reconciliation.excludeLine(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/reconciliation/lines/:id/restore', verifyAuth, requireFinancePermission('statement.match'), (req, res) =>
  changeStatement(req, res, 'restore', 200, (idempotency) =>
    reconciliation.restoreLine(String(req.params.id), req.user!.uid, req.user!.role, { idempotency })))

financeReconciliationRouter.post('/reconciliation/lines/:id/adjust', verifyAuth, requireFinancePermission('statement.match'), (req, res) => {
  const parsed = AdjustStatementLineSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeStatement(req, res, 'adjust', 200, (idempotency) =>
    reconciliation.adjustLine(String(req.params.id), parsed.data, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/reconciliation/lines/:id/undo-adjustment', verifyAuth, requireFinancePermission('statement.match'), (req, res) => {
  const parsed = StatementReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeStatement(req, res, 'undo-adjustment', 200, (idempotency) =>
    reconciliation.reverseAdjustment(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})

// ── SIGN-OFF AND LOCK (P7-03) ─────────────────────────────────────────────────

financeReconciliationRouter.get('/reconciliation/imports/:id/sign-off', verifyAuth, requireFinancePermission('statement.view'), async (req, res) => {
  try {
    return res.json({ signOff: await signOff.currentForStatement(String(req.params.id)) })
  } catch (err) {
    return sendError(res, err, tag('signoff-current'))
  }
})

financeReconciliationRouter.get('/reconciliations', verifyAuth, requireFinancePermission('reconciliation.view'), async (req, res) => {
  const parsed = ReconciliationListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await signOff.listReconciliations(parsed.data))
  } catch (err) {
    return sendError(res, err, tag('signoff-list'))
  }
})

// Before `/:id`, so "readiness" is not read as an id.
financeReconciliationRouter.get('/reconciliations/readiness', verifyAuth, requireFinancePermission('reconciliation.view'), async (req, res) => {
  const parsed = ReconciliationReadinessQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await signOff.reconciliationReadiness(parsed.data.periodEnd))
  } catch (err) {
    return sendError(res, err, tag('signoff-readiness'))
  }
})

financeReconciliationRouter.get('/reconciliations/:id', verifyAuth, requireFinancePermission('reconciliation.view'), async (req, res) => {
  try {
    return res.json(await signOff.getReconciliation(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('signoff-get'))
  }
})

financeReconciliationRouter.get('/reconciliations/:id/pdf', verifyAuth, requireFinancePermission('reconciliation.view'), async (req, res) => {
  try {
    const { pdf, filename } = await generateReconciliationReport(String(req.params.id))
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    return res.send(pdf)
  } catch (err) {
    return sendError(res, err, tag('signoff-pdf'))
  }
})

/** Same as `change`, for the sign-off routes (their own idempotency scope). */
async function changeSignOff(
  req: Request,
  res: Response,
  name: string,
  status: number,
  work: (idempotency: IdempotencyContext | undefined) => Promise<unknown>,
) {
  try {
    const idempotency = await financialIdempotency(req, `signoff.${name}`)
    const result = await work(idempotency)
    return res.status(replayAwareStatus(res, idempotency, status)).json(result)
  } catch (err) {
    return sendError(res, err, tag(`signoff-${name}`))
  }
}

financeReconciliationRouter.post('/reconciliations', verifyAuth, requireFinancePermission('reconciliation.prepare'), (req, res) => {
  const parsed = SendReconciliationSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeSignOff(req, res, 'send', 201, (idempotency) =>
    signOff.sendForReview(parsed.data, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/reconciliations/:id/approve', verifyAuth, requireFinancePermission('reconciliation.approve'), (req, res) => {
  const parsed = DecideReconciliationSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeSignOff(req, res, 'approve', 200, (idempotency) =>
    signOff.approveReconciliation(String(req.params.id), parsed.data.notes, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/reconciliations/:id/reject', verifyAuth, requireFinancePermission('reconciliation.approve'), (req, res) => {
  const parsed = ReconciliationReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeSignOff(req, res, 'reject', 200, (idempotency) =>
    signOff.rejectReconciliation(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/reconciliations/:id/cancel', verifyAuth, requireFinancePermission('reconciliation.prepare'), (req, res) => {
  const parsed = ReconciliationReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeSignOff(req, res, 'cancel', 200, (idempotency) =>
    signOff.cancelReconciliation(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/reconciliations/:id/reopen', verifyAuth, requireFinancePermission('reconciliation.approve'), (req, res) => {
  const parsed = ReconciliationReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeSignOff(req, res, 'reopen', 200, (idempotency) =>
    signOff.reopenReconciliation(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})

// ── CASHBOOK AND CASH COUNTS (P7-04) ──────────────────────────────────────────

// Before `/:accountId`, so "accounts" is not read as an id.
financeReconciliationRouter.get('/cashbook/accounts', verifyAuth, requireFinancePermission('cashbook.view'), async (_req, res) => {
  try {
    return res.json(await cashbook.cashbookAccounts())
  } catch (err) {
    return sendError(res, err, tag('cashbook-accounts'))
  }
})

financeReconciliationRouter.get('/cashbook/:accountId', verifyAuth, requireFinancePermission('cashbook.view'), async (req, res) => {
  const parsed = CashbookQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await cashbook.cashbook(String(req.params.accountId), parsed.data))
  } catch (err) {
    return sendError(res, err, tag('cashbook'))
  }
})

financeReconciliationRouter.get('/cashbook/:accountId/export', verifyAuth, requireFinancePermission('cashbook.view'), async (req, res) => {
  const parsed = CashbookExportQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await cashbook.cashbookExport(String(req.params.accountId), parsed.data))
  } catch (err) {
    return sendError(res, err, tag('cashbook-export'))
  }
})

financeReconciliationRouter.get('/cash-counts', verifyAuth, requireFinancePermission('cashCount.view'), async (req, res) => {
  const parsed = CashCountListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await cashCounts.listCashCounts(parsed.data))
  } catch (err) {
    return sendError(res, err, tag('cash-count-list'))
  }
})

// Before `/:id`, so "options" is not read as an id.
financeReconciliationRouter.get('/cash-counts/options', verifyAuth, requireFinancePermission('cashCount.record'), async (req, res) => {
  try {
    return res.json(await cashCounts.cashCountOptions(req.user!.uid))
  } catch (err) {
    return sendError(res, err, tag('cash-count-options'))
  }
})

financeReconciliationRouter.get('/cash-counts/:id', verifyAuth, requireFinancePermission('cashCount.view'), async (req, res) => {
  try {
    return res.json(await cashCounts.getCashCount(String(req.params.id)))
  } catch (err) {
    return sendError(res, err, tag('cash-count-get'))
  }
})

/** Same as `change`, for the cash count routes (their own idempotency scope). */
async function changeCashCount(
  req: Request,
  res: Response,
  name: string,
  status: number,
  work: (idempotency: IdempotencyContext | undefined) => Promise<unknown>,
) {
  try {
    const idempotency = await financialIdempotency(req, `cashCount.${name}`)
    const result = await work(idempotency)
    return res.status(replayAwareStatus(res, idempotency, status)).json(result)
  } catch (err) {
    return sendError(res, err, tag(`cash-count-${name}`))
  }
}

financeReconciliationRouter.post('/cash-counts', verifyAuth, requireFinancePermission('cashCount.record'), (req, res) => {
  const parsed = RecordCashCountSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeCashCount(req, res, 'record', 201, (idempotency) =>
    cashCounts.recordCashCount(parsed.data, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/cash-counts/:id/approve', verifyAuth, requireFinancePermission('cashCount.approve'), (req, res) => {
  const parsed = DecideCashCountSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeCashCount(req, res, 'approve', 200, (idempotency) =>
    cashCounts.approveCashCount(String(req.params.id), parsed.data.notes, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/cash-counts/:id/reject', verifyAuth, requireFinancePermission('cashCount.approve'), (req, res) => {
  const parsed = CashCountReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeCashCount(req, res, 'reject', 200, (idempotency) =>
    cashCounts.rejectCashCount(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})

financeReconciliationRouter.post('/cash-counts/:id/cancel', verifyAuth, requireFinancePermission('cashCount.record'), (req, res) => {
  const parsed = CashCountReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  return changeCashCount(req, res, 'cancel', 200, (idempotency) =>
    cashCounts.cancelCashCount(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
})

// ── PAYMENT VERIFICATION (P7-05) ──────────────────────────────────────────────

financeReconciliationRouter.get('/payment-verification', verifyAuth, requireFinancePermission('paymentVerification.view'), async (req, res) => {
  const parsed = PaymentVerificationReportQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await verification.verificationReport(parsed.data))
  } catch (err) {
    return sendError(res, err, tag('payment-verification'))
  }
})

for (const [name, work] of [
  ['dispute', verification.disputePayment],
  ['clear-dispute', verification.clearPaymentDispute],
] as const) {
  financeReconciliationRouter.post(`/payments/:id/${name}`, verifyAuth, requireFinancePermission('paymentVerification.dispute'), (req, res) => {
    const parsed = PaymentDisputeSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return changeCashCount(req, res, `payment-${name}`, 200, (idempotency) =>
      work(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency }))
  })
}
