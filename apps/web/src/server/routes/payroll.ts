/*
 * apps/web/src/server/routes/payroll.ts
 *
 * [CHANGE TYPE]: MAJOR REWRITE
 * [R-PHASE]: R10 — Finance II: Payroll, Forecasting & the Finance↔Library
 *   Reconciliation; extended for the Payroll Runs & Approvals / My Pay
 *   redesign (user-requested)
 * [PURPOSE]:
 *   R10 (unchanged from this point on):
 *   1. Mounted the (now-rebuilt) payrollApprovalService behind
 *      POST /runs/:id/submit-for-approval, .../approve, .../lock,
 *      .../rollback — none of these existed in any route file before this
 *      phase, despite PayrollApprovalPanel.tsx calling equivalents since
 *      its own phase. Gated with requirePermission() against the real
 *      1-to-1 permission each action maps to (verified directly against
 *      S/types/permissions.ts, not assumed): finance.runPayroll for
 *      submit (the closest real match — there is no dedicated
 *      "submit-for-approval" permission, and finance is the role that
 *      owns the payroll run through to submission), finance.approvePayroll
 *      (high_rank only), finance.lockPayroll (finance only),
 *      finance.rollbackPayroll (finance only).
 *
 *   Redesign additions/fixes:
 *   2. GET / and POST /run: converted from requireRole to
 *      requirePermission('finance.viewPayrollRuns' / 'finance.runPayroll')
 *      — requireRole(['admin','finance']) on POST /run let admin trigger a
 *      payroll run despite admin holding none of finance.runPayroll in the
 *      permission matrix (verified against S/types/permissions.ts); GET /
 *      already had this fixed in R10, this brings POST /run to the same
 *      standard rather than leaving one route on each convention.
 *   3. POST /run now surfaces payrollService.processMonthlyPayroll()'s new
 *      run-window/already-run errors (403/409, thrown with .status) via
 *      sendError instead of the bare try-less call this route used before
 *      — a closed window or an already-run month now returns a real,
 *      readable error instead of an unhandled 500.
 *   4. GET /run-window — new. Backs the Run Payroll button's enabled state
 *      and "opens on"/"locked for this month" copy; no client-side date
 *      math duplicating payrollService's own window computation.
 *   5. GET /:id — new. "Deep Inspection"/"Inspect Payslips" drill-down;
 *      PayrollApprovalPanel.tsx's own header comment confirmed no such
 *      route existed and it removed its per-staff table rather than call
 *      one. Registered after every more-specific literal path below it
 *      (run-window, my-payslips, my-salary, payslips/:id/download,
 *      runs/:id/...) so it can't shadow them.
 *   6. GET /my-payslips and GET /my-salary (the latter new — see #7) now
 *      accept an optional ?staffUid= query param, permission-checked
 *      against hr.viewAnyPayslips when it names someone other than the
 *      caller — the "Viewing Employee" picker in My Pay (Self-Service).
 *      hr.viewAnyPayslips already existed in the permission matrix
 *      (granted to hr/high_rank) with zero routes enforcing it anywhere;
 *      verifyPermission.ts's own requireAnyPermission() doc comment even
 *      demonstrates it as an example against this exact route.
 *   7. GET /my-salary — new. useMySalaryStructure() called this exact path
 *      and 404'd; the route and its backing service function
 *      (payrollService.getMySalaryStructure) did not exist at all.
 * [DEPENDS ON]: payrollApprovalService.ts (R10), payrollService.ts
 *   (getPayrollRunWindow/getPayrollRunDetail/getMySalaryStructure — same
 *   redesign), sendError.ts
 * [P1-10] The finance routes here use requireFinancePermission(...): the same
 *   permissions as before, but with `finance.v2.permissions` on the super user
 *   is judged by the account's own role (FINANCE_GATES).
 */

import { Router, type Request, type Response } from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { rateLimit } from '@/lib/ratelimit'
import { idempotent } from '@/server/middleware/idempotency'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import { hasPermission } from '@shared/types/permissions'
import * as payrollService from '@/server/services/payrollService'
import * as payrollApprovalService from '@/server/services/payrollApprovalService'
import { getSignedViewUrl, canReadFile } from '@/lib/storage'
import { prisma } from '@/lib/prisma'
import { sendError } from '@/server/lib/sendError'
import { financialIdempotency, replayAwareStatus } from '@/server/lib/financialUnitOfWork'
import { evidenceFile, bodyWithFileHash } from '@/server/lib/evidenceFileUpload'
import * as payrollDisbursementService from '@/server/services/payrollDisbursementService'
import * as payrollLockService from '@/server/services/payrollLockService'
import * as fineDeductionService from '@/server/services/fineDeductionService'
import { storeEvidence } from '@/server/services/payrollSupport'
import { generateFinanceDocument } from '@/server/services/financeDocumentService'
import * as statutoryRemittanceService from '@/server/services/statutoryRemittanceService'
import * as settingsService from '@/server/services/settingsService'
import * as auditService from '@/server/services/auditService'
import { SETTING_KEYS } from '@shared/types/settings'
import {
  ConfirmPayrollDisbursementSchema, CreatePayrollDisbursementSchema, EmployerCostsSchema, PayrollVoidSchema,
  PayStatutoryRemittanceSchema, ReturnPayslipPaymentSchema, StatutoryRemittanceListQuerySchema,
  FineDeductionConsentListQuerySchema, RecordFineDeductionConsentSchema,
} from '@shared/schemas/finance'

export const payrollRouter = Router()

// GET /payroll?year=2026 — payroll run history
payrollRouter.get('/', verifyAuth, requireFinancePermission('payroll.view'), async (req, res) => {
  const year = Number(req.query.year ?? new Date().getFullYear())
  res.json(await payrollService.getPayrollHistory(year))
})

// GET /payroll/run-window?month=&year= — is the run window open right now,
// has this month already been run, how many staff are enrolled. Defaults to
// the current calendar month/year, matching what Run Payroll itself targets.
payrollRouter.get('/run-window', verifyAuth, requireFinancePermission('payroll.view'), async (req, res) => {
  const now = new Date()
  const month = Number(req.query.month ?? now.getMonth() + 1)
  const year = Number(req.query.year ?? now.getFullYear())
  if (!month || month < 1 || month > 12 || !year) {
    return res.status(400).json({ error: 'Valid month (1-12) and year required' })
  }
  res.json(await payrollService.getPayrollRunWindow(month, year))
})

// POST /payroll/run — trigger payroll for month/year
// In production this should queue a Cloud Task instead of running inline
// [Issue 6] Costly + side-effecting: rate limited per user and idempotent, so a client
// retrying after a timeout cannot start a second concurrent run (the month lock in
// payrollService is the final backstop).
payrollRouter.post('/run', verifyAuth, requireFinancePermission('payroll.run'), rateLimit('bulk-mutation'), idempotent(), async (req, res) => {
  const { month, year } = req.body as { month: number; year: number }
  if (!month || !year || month < 1 || month > 12) {
    return res.status(400).json({ error: 'Valid month (1-12) and year required' })
  }
  try {
    // For development: run inline. For production: enqueue Cloud Task
    const runId = await payrollService.processMonthlyPayroll(month, year, req.user!.uid)
    res.status(201).json({ runId, status: 'COMPLETED' })
  } catch (err) {
    return sendError(res, err, { defaultStatus: 400, tags: { module: 'payroll' } })
  }
})

/**
 * A caller may always view their own payroll data; viewing someone else's
 * requires hr.viewAnyPayslips (granted to hr/high_rank — see
 * S/types/permissions.ts). Shared by GET /my-payslips and GET /my-salary,
 * the two "Viewing Employee" picker endpoints.
 */
function resolveTargetUid(req: Request, res: Response): string | null {
  const requested = typeof req.query.staffUid === 'string' ? req.query.staffUid : undefined
  if (!requested || requested === req.user!.uid) return req.user!.uid
  if (!hasPermission(req.user!.role, 'hr.viewAnyPayslips', req.user!.superUser === true)) {
    res.status(403).json({
      error: 'You do not have permission to view another staff member\'s payroll details.',
      required: 'hr.viewAnyPayslips',
    })
    return null
  }
  return requested
}

// GET /payroll/my-payslips?staffUid= — staff view their own payslips, or
// (with hr.viewAnyPayslips) another staff member's.
payrollRouter.get('/my-payslips', verifyAuth, async (req, res) => {
  const targetUid = resolveTargetUid(req, res)
  if (!targetUid) return
  const payslips = await payrollService.getStaffPayslips(targetUid)
  res.json(payslips)
})

// GET /payroll/my-salary?staffUid= — self-service current salary structure.
// [PRODUCTION FIX] Did not exist at all — useMySalaryStructure() called
// this exact path and 404'd.
payrollRouter.get('/my-salary', verifyAuth, async (req, res) => {
  const targetUid = resolveTargetUid(req, res)
  if (!targetUid) return
  const structure = await payrollService.getMySalaryStructure(targetUid)
  res.json(structure)
})

// GET /payroll/payslips/:id/download — get a signed, auth-checked view URL
// [PRODUCTION FIX] Two bugs, both required for "View Payslip" to actually
// work for anyone:
//   1. This previously returned getDownloadUrl(...) — a raw, unauthenticated
//      storage URL. Payslip files are private (not in
//      PUBLIC_FILE_PREFIXES), so that URL was refused by storage itself for
//      every caller, including the payslip's own owner — the "even self
//      payslips don't work" report. getDownloadUrl's own doc comment says
//      as much: "Internal use only — callers should prefer getSignedViewUrl
//      for client-facing URLs." Switched to getSignedViewUrl(), which
//      returns this app's own auth-checked /api/files/[fileId] proxy URL —
//      the same mechanism report cards, transcripts, and every other
//      protected document already use.
//   2. The permission check here was narrower than the real access rule
//      already defined for this exact file category — lib/storage.ts's
//      READ_ROLES.payslip is ['admin','finance','hr','__self'], but this
//      route only ever allowed admin or the owner. finance/hr got a 403
//      trying to view a payslip that isn't their own, despite the
//      "Viewing Employee" picker in My Pay existing specifically so they
//      can do that. Now checks the same canReadFile() the file proxy uses,
//      so both layers agree on who's allowed in.
// 3. [PRODUCTION FIX] Payslips with no stored PDF (every seeded/demo payslip, or
//    one whose generation failed at run time) used to 404 "Payslip PDF not
//    ready" permanently. The route now authorises FIRST (against the payslip
//    category, using the row's owner — there may be no file key yet), then
//    builds the PDF on demand via payrollService.ensurePayslipPdf(), the same
//    self-heal GET /finances/payments/:id/receipt already does for receipts.
payrollRouter.get('/payslips/:id/download', verifyAuth, async (req, res) => {
  const payslip = await prisma.payslip.findUniqueOrThrow({
    where: { id: String(req.params.id) },
  })
  // 'payslip_x' is a synthetic id: canReadFile() only reads the prefix to pick
  // the READ_ROLES list, so this checks access to the category + ownership.
  if (!canReadFile('payslip_x', req.user!.role, req.user!.uid, payslip.staffUid)) {
    return res.status(403).json({ error: 'Access denied' })
  }
  let payslipKey = payslip.payslipKey
  if (!payslipKey) {
    try {
      payslipKey = await payrollService.ensurePayslipPdf(payslip.id)
    } catch (err) {
      return sendError(res, err, { tags: { module: 'payroll', route: 'payslip-regenerate' } })
    }
  }
  const url = await getSignedViewUrl(payslipKey)
  res.json({ url })
})

// ── PAYROLL APPROVAL WORKFLOW (R10 — new)
// [P1-08] Each step is a claim: a step already taken answers 409. Lock and rollback post to the ledger in the same
// transaction as the status change and take an Idempotency-Key.
const runTags = (route: string) => ({ tags: { module: 'payroll', route } })

payrollRouter.post(
  '/runs/:id/submit-for-approval',
  verifyAuth,
  requireFinancePermission('payroll.run'),
  async (req, res) => {
    try {
      const run = await payrollApprovalService.submitForApproval(
        String(req.params.id), req.user!.uid, req.user!.role
      )
      return res.json(run)
    } catch (err: unknown) {
      return sendError(res, err, runTags('submit-for-approval'))
    }
  }
)

payrollRouter.post(
  '/runs/:id/approve',
  verifyAuth,
  requireFinancePermission('payroll.approve'),
  async (req, res) => {
    try {
      const run = await payrollApprovalService.approve(
        String(req.params.id), req.user!.uid, req.user!.role
      )
      return res.json(run)
    } catch (err: unknown) {
      return sendError(res, err, runTags('approve'))
    }
  }
)

// [NEW — Approvals Hub] Decline a submitted run — sends it back to Finance.
payrollRouter.post(
  '/runs/:id/return',
  verifyAuth,
  requireFinancePermission('payroll.approve'),
  async (req, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : ''
    if (!reason) return res.status(400).json({ error: 'A reason is required to return a payroll run.' })
    try {
      const run = await payrollApprovalService.returnToFinance(
        String(req.params.id), reason, req.user!.uid, req.user!.role
      )
      return res.json(run)
    } catch (err: unknown) {
      return sendError(res, err, runTags('return'))
    }
  }
)

payrollRouter.post(
  '/runs/:id/lock',
  verifyAuth,
  requireFinancePermission('payroll.lock'),
  idempotent(),
  async (req, res) => {
    try {
      const idempotency = await financialIdempotency(req, 'payroll.lock')
      const run = await payrollApprovalService.lock(
        String(req.params.id), req.user!.uid, req.user!.role, { idempotency }
      )
      return res.status(replayAwareStatus(res, idempotency)).json(run)
    } catch (err: unknown) {
      return sendError(res, err, runTags('lock'))
    }
  }
)

payrollRouter.post(
  '/runs/:id/rollback',
  verifyAuth,
  requireFinancePermission('payroll.rollbackDecide'),
  idempotent(),
  async (req, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : ''
    if (!reason) return res.status(400).json({ error: 'A rollback reason is required.' })
    try {
      const idempotency = await financialIdempotency(req, 'payroll.rollback')
      const run = await payrollApprovalService.rollback(
        String(req.params.id), reason, req.user!.uid, req.user!.role, { idempotency }
      )
      return res.status(replayAwareStatus(res, idempotency)).json(run)
    } catch (err: unknown) {
      return sendError(res, err, runTags('rollback'))
    }
  }
)

// POST /payroll/runs/:id/discard — clear a run stuck in PROCESSING so
// Finance can retry. [NEW, user-requested] Same permission as running
// payroll in the first place — discarding a stuck run only ever makes
// sense as a prelude to running it again. See
// payrollService.discardStuckRun()'s header comment for why this needed
// to exist at all: without it, a run that got stuck mid-transaction
// permanently blocked that month via the @@unique([month,year])
// constraint, with no way to recover short of a manual DB fix.
payrollRouter.post(
  '/runs/:id/discard',
  verifyAuth,
  requireFinancePermission('payroll.run'),
  async (req, res) => {
    try {
      await payrollService.discardStuckRun(String(req.params.id), req.user!.uid, req.user!.role)
      // [NOTE] apiFetch() on the client always calls res.json() on a
      // successful response — a 204 No Content has no body to parse and
      // would throw client-side. Respond 200 with a small JSON body
      // instead, rather than special-casing 204 handling in the shared
      // apiFetch helper for this one route.
      res.json({ discarded: true })
    } catch (err) {
      return sendError(res, err, { defaultStatus: 409, tags: { module: 'payroll' } })
    }
  }
)

// GET /payroll/:id — a single run's full detail (every payslip line), for
// the "Deep Inspection" / "Inspect Payslips" drill-down. Registered last so
// this single-segment catch-all pattern can never shadow the more specific
// literal routes above it (run-window, my-payslips, my-salary,
// payslips/:id/download all have 2+ path segments and are unaffected either
// way, but ordering after them keeps the file's routes readable top-to-
// bottom by specificity).
// ── [P5] VOID, SALARY PAYMENTS, STATUTORY REMITTANCES, EMPLOYER COSTS ───────────────────────────────────────────
// Registered before GET /:id so that the literal paths below are not read as a run id.
const p5Tags = (route: string) => ({ tags: { module: 'payroll', route } })

// POST /payroll/runs/:id/void — a wrong run is kept and marked VOIDED; the month can then be run again (P5-02).
payrollRouter.post('/runs/:id/void', verifyAuth, requireFinancePermission('payroll.void'), idempotent(), async (req, res) => {
  const parsed = PayrollVoidSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const idempotency = await financialIdempotency(req, 'payroll.void')
    const run = await payrollApprovalService.voidRun(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency)).json(run)
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('void'))
  }
})

// POST /payroll/runs/:id/rollback-request — Finance asks for a locked run to be rolled back (P5-03).
payrollRouter.post('/runs/:id/rollback-request', verifyAuth, requireFinancePermission('payroll.rollback'), idempotent(), async (req, res) => {
  const parsed = PayrollVoidSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const idempotency = await financialIdempotency(req, 'payroll.rollbackRequest')
    const run = await payrollApprovalService.requestRollback(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency)).json(run)
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('rollbackRequest'))
  }
})

// POST /payroll/runs/:id/rollback-reject — High Rank closes an open request without rolling back (P5-03).
payrollRouter.post('/runs/:id/rollback-reject', verifyAuth, requireFinancePermission('payroll.rollbackDecide'), idempotent(), async (req, res) => {
  const parsed = PayrollVoidSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const idempotency = await financialIdempotency(req, 'payroll.rollbackReject')
    const run = await payrollApprovalService.rejectRollback(String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency)).json(run)
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('rollbackReject'))
  }
})

// GET /payroll/runs/:id/lock-preview — the journal lines locking would post, before anything is posted (P5-03).
payrollRouter.get('/runs/:id/lock-preview', verifyAuth, requireFinancePermission('payroll.view'), async (req, res) => {
  try {
    return res.json(await payrollLockService.previewLock(String(req.params.id)))
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('lockPreview'))
  }
})

// POST /payroll/runs/:id/payslip-pdfs — make the payslip PDFs that are still missing, one at a time (X-42).
payrollRouter.post('/runs/:id/payslip-pdfs', verifyAuth, requireFinancePermission('payroll.run'), async (req, res) => {
  try {
    const missing = await prisma.payslip.findMany({
      where: { payrollRunId: String(req.params.id), payslipKey: null }, select: { id: true }, orderBy: { id: 'asc' },
    })
    let made = 0
    let failed = 0
    for (const p of missing) {
      try { await payrollService.ensurePayslipPdf(p.id); made += 1 } catch { failed += 1 }
    }
    return res.json({ made, failed })
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('payslipPdfs'))
  }
})

// GET /payroll/runs/:id/payout — net pay of the run: paid, waiting, still to pay, with each payslip's balance (P5-04).
payrollRouter.get('/runs/:id/payout', verifyAuth, requireFinancePermission('payroll.view'), async (req, res) => {
  try {
    const runId = String(req.params.id)
    const [summary, payslips, disbursements] = await Promise.all([
      payrollDisbursementService.runPayoutSummary(runId),
      payrollDisbursementService.outstandingByPayslip(prisma, runId),
      payrollDisbursementService.listForRun(runId),
    ])
    return res.json({ summary, payslips, disbursements })
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('payout'))
  }
})

// POST /payroll/runs/:id/disbursements — one batch of salary payments (multipart; the bank or mobile-money file is `file`).
payrollRouter.post('/runs/:id/disbursements', verifyAuth, requireFinancePermission('payroll.disburse'), rateLimit('upload-ticket'), evidenceFile, async (req, res) => {
  const parsed = CreatePayrollDisbursementSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  if (!req.file) return res.status(400).json({ error: 'Attach the bank or mobile-money file for this batch.' })
  try {
    const idempotency = await financialIdempotency(
      { headers: req.headers, params: { id: String(req.params.id) }, body: bodyWithFileHash(req.body, req.file) }, 'payroll.disburse',
    )
    const row = await payrollDisbursementService.createDisbursement(
      String(req.params.id), parsed.data, req.file, req.user!.uid, req.user!.role, idempotency,
    )
    return res.status(replayAwareStatus(res, idempotency, 201)).json(row)
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('disburse'))
  }
})

// POST /payroll/disbursements/:id/confirm — say which payments were PAID or FAILED; the paid ones are posted.
payrollRouter.post('/disbursements/:id/confirm', verifyAuth, requireFinancePermission('payroll.confirmDisbursement'), idempotent(), async (req, res) => {
  const parsed = ConfirmPayrollDisbursementSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const idempotency = await financialIdempotency(req, 'payroll.confirmDisbursement')
    const row = await payrollDisbursementService.confirmDisbursement(
      String(req.params.id), parsed.data.items, req.user!.uid, req.user!.role, idempotency,
    )
    return res.status(replayAwareStatus(res, idempotency)).json(row)
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('confirm'))
  }
})

// POST /payroll/payments/:id/return — a paid salary that came back.
payrollRouter.post('/payments/:id/return', verifyAuth, requireFinancePermission('payroll.confirmDisbursement'), idempotent(), async (req, res) => {
  const parsed = ReturnPayslipPaymentSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const idempotency = await financialIdempotency(req, 'payroll.returnPayment')
    const row = await payrollDisbursementService.returnPayment(
      String(req.params.id), parsed.data.reason, req.user!.uid, req.user!.role, idempotency,
    )
    return res.status(replayAwareStatus(res, idempotency)).json(row)
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('returnPayment'))
  }
})

// GET /payroll/remittances — what is due to the tax and pension bodies.
payrollRouter.get('/remittances', verifyAuth, requireFinancePermission('statutory.view'), async (req, res) => {
  const parsed = StatutoryRemittanceListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await statutoryRemittanceService.markOverdue()
    return res.json(await statutoryRemittanceService.list(parsed.data))
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('remittances'))
  }
})

// GET /payroll/remittances/:id/advice: what was paid to the tax or pension body.
payrollRouter.get('/remittances/:id/advice', verifyAuth, requireFinancePermission('statutory.view'), async (req, res) => {
  try {
    const { pdf, filename } = await generateFinanceDocument('remittance-advice', String(req.params.id))
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`)
    return res.send(pdf)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'payroll', route: 'remittance-advice' } })
  }
})

// POST /payroll/remittances/:id/pay — one payment against a due row (multipart; the receipt or bank slip is `file`).
payrollRouter.post('/remittances/:id/pay', verifyAuth, requireFinancePermission('statutory.pay'), rateLimit('upload-ticket'), evidenceFile, async (req, res) => {
  const parsed = PayStatutoryRemittanceSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  if (!req.file) return res.status(400).json({ error: 'Attach the receipt or bank slip for this payment.' })
  try {
    const idempotency = await financialIdempotency(
      { headers: req.headers, params: { id: String(req.params.id) }, body: bodyWithFileHash(req.body, req.file) }, 'payroll.remittancePay',
    )
    const { paidAt, ...rest } = parsed.data
    const row = await statutoryRemittanceService.pay(
      String(req.params.id), { ...rest, ...(paidAt ? { paidAt: new Date(`${paidAt}T12:00:00.000Z`) } : {}) },
      req.file, req.user!.uid, req.user!.role, idempotency,
    )
    return res.status(replayAwareStatus(res, idempotency, 201)).json(row)
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('remittancePay'))
  }
})

// ── [P5-08] Library fines taken from salary (OFF; every write below refuses while the channel is off) ───────────
payrollRouter.get('/fine-deductions', verifyAuth, requireFinancePermission('fineDeduction.view'), async (req, res) => {
  const parsed = FineDeductionConsentListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json({ active: await fineDeductionService.isActive(), consents: await fineDeductionService.listConsents(parsed.data) })
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('fineDeductions'))
  }
})

// Multipart: fineId, maxAmount, consentedAt and the signed consent in `file`.
payrollRouter.post('/fine-deductions', verifyAuth, requireFinancePermission('fineDeduction.record'), rateLimit('upload-ticket'), evidenceFile, async (req, res) => {
  const parsed = RecordFineDeductionConsentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  if (!req.file) return res.status(400).json({ error: 'Attach the signed consent.' })
  try {
    await fineDeductionService.assertActive()
    const stored = await storeEvidence(req.file)
    const row = await fineDeductionService.recordConsent(
      { fineId: parsed.data.fineId, maxAmount: parsed.data.maxAmount, consentedAt: new Date(`${parsed.data.consentedAt}T12:00:00.000Z`), consentEvidenceKey: stored.fileId },
      req.user!.uid,
    )
    return res.status(201).json(row)
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('fineDeductionRecord'))
  }
})

payrollRouter.post('/fine-deductions/:id/approve', verifyAuth, requireFinancePermission('fineDeduction.approve'), async (req, res) => {
  try {
    return res.json(await fineDeductionService.approveConsent(String(req.params.id), req.user!.uid))
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('fineDeductionApprove'))
  }
})

payrollRouter.post('/fine-deductions/:id/revoke', verifyAuth, requireFinancePermission('fineDeduction.revoke'), async (req, res) => {
  try {
    await fineDeductionService.revokeConsent(String(req.params.id))
    return res.json({ ok: true })
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('fineDeductionRevoke'))
  }
})

// GET/PATCH /payroll/employer-costs — the employer pension percentage (the only employer cost modelled, OQ-06).
payrollRouter.get('/employer-costs', verifyAuth, requireFinancePermission('payroll.view'), async (_req, res) => {
  try {
    const employerPensionPercent = await settingsService.get(SETTING_KEYS.FINANCE_EMPLOYER_PENSION_PERCENT)
    return res.json({ employerPensionPercent })
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('employerCosts'))
  }
})

payrollRouter.patch('/employer-costs', verifyAuth, requireFinancePermission('financeConfig.manage'), async (req, res) => {
  const parsed = EmployerCostsSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const before = await settingsService.get(SETTING_KEYS.FINANCE_EMPLOYER_PENSION_PERCENT)
    await prisma.$transaction(async (tx) => {
      await settingsService.set(SETTING_KEYS.FINANCE_EMPLOYER_PENSION_PERCENT, parsed.data.employerPensionPercent, req.user!.uid, tx)
      await auditService.recordFinancial(tx, {
        action: 'finance.settings_updated', entityType: 'SystemSettings', entityId: 'finance.employerCosts',
        actorUid: req.user!.uid, actorRole: req.user!.role,
        before: { employerPensionPercent: before }, after: { employerPensionPercent: parsed.data.employerPensionPercent },
      })
    })
    await settingsService.invalidate(SETTING_KEYS.FINANCE_EMPLOYER_PENSION_PERCENT)
    return res.json({ employerPensionPercent: parsed.data.employerPensionPercent })
  } catch (err: unknown) {
    return sendError(res, err, p5Tags('employerCostsUpdate'))
  }
})

payrollRouter.get('/:id', verifyAuth, requireFinancePermission('payroll.view'), async (req, res) => {
  try {
    const run = await payrollService.getPayrollRunDetail(String(req.params.id))
    res.json(run)
  } catch (err) {
    return sendError(res, err, { defaultStatus: 404, tags: { module: 'payroll' } })
  }
})
