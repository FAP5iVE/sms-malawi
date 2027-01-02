/**
 * apps/web/src/server/routes/finances.ts
 *
 * [CHANGE TYPE]: TARGETED EDIT — R9's five independent fixes (below),
 *   plus R10's GET /forecast addition and MAJOR REWRITE of the
 *   Finance↔Library fine-settlement routes.
 * [R-PHASE]: R9 — Finance I: Invoicing, Fees & the Accounting Ledger
 *   Reconnection; R10 — Finance II: Payroll, Forecasting & the
 *   Finance↔Library Reconciliation
 * [PURPOSE — R9]:
 *   1. GET /payments/:id/receipt — added an explicit ownership check
 *      (studentService.assertStudentOwnership) alongside the existing role
 *      list; a student-role user could previously fetch any other
 *      student's receipt by iterating payment IDs. Also fixed a
 *      build-breaking call to a nonexistent `getViewUrl` export — the real
 *      helper is `getSignedViewUrl(fileId)`, which returns this app's own
 *      authenticated proxy URL rather than a bucket/fileId pair.
 *   2. GET /invoices/:id/installments — same ownership-check pattern.
 *   3. POST /invoices/:id/installments — replaced the raw
 *      type-assertion-only body handling with real Zod validation
 *      (CreateInstallmentPlanSchema: a frequency enum and a count minimum
 *      of 1), closing both the silent-misinterpretation-as-TERM_WISE bug
 *      and the count:0 -> Infinity baseAmount division in
 *      installmentService.createInstallmentPlan().
 *   4. /library-fines routes — out of scope R9, addressed in R10 below.
 *   5. Added `import 'server-only'` (was previously absent from this file).
 *   6. GET /invoices, GET /scholarships — added a joined student name
 *      (feeService.ts fix #2's "every list function returning invoices to
 *      a UI" pattern — the real list logic lives inline in these route
 *      handlers, not in a named feeService.ts function, so that is where
 *      the include was added) for InvoicesTab.tsx's/ScholarshipTab.tsx's
 *      "Student" columns.
 *   7. GET /invoices/:id/notes — added a joined author name via a manual
 *      StaffProfile lookup (authorUid is a Firebase-UID plain string with
 *      no Prisma relation) for InvoiceNotes.tsx's author display.
 *   8. GET /balance/:studentId — a student-role requester's Firebase UID
 *      is now resolved to their real Prisma Student.id before querying
 *      (Invoice.studentId is a Prisma FK, never a Firebase UID) — the
 *      Firebase-UID-to-Prisma-ID resolution InvoicesTab.tsx's switch to
 *      this endpoint for student self-service viewing depends on.
 * [PURPOSE — R10]:
 *   9. Added GET /forecast, calling forecastService.getCashFlowForecast()
 *      — ForecastPanel.tsx has been calling this exact path since its own
 *      phase with no matching route anywhere in the Express app.
 *  10. MAJOR REWRITE of the Finance↔Library fine-settlement routes
 *      (PATCH /library-fines/:id/pay, .../waive, POST /library-fines).
 *      Removed the unsafe Prisma-and-Firestore dual write entirely —
 *      Prisma is now the sole system of record for library fines
 *      (consistent with R6's Attendance decision); POST /library-fines
 *      never actually created the Firestore document its sibling routes
 *      assumed existed, so .../pay and .../waive's `.update()` calls on a
 *      nonexistent document were always one crash away from surfacing.
 *      Role lists corrected against the real permission matrix (verified
 *      directly, not assumed): GET /library-fines →
 *      ['high_rank','finance','library'] (finance.viewLibraryFines' real
 *      grant); PATCH .../pay → ['finance','library']
 *      (finance.clearLibraryFine); PATCH .../waive → ['library'] only
 *      (finance.waiveFine is held exclusively by library — neither admin
 *      nor high_rank holds it). PATCH .../pay now also posts to the
 *      accounting ledger under the already-seeded "4300 Library Fine
 *      Revenue" account, the third revenue category (after tuition/R9 and
 *      payroll/this same phase) the chart of accounts anticipated but
 *      nothing ever posted to. POST /library-fines now validates with
 *      CreateLibraryFineSchema instead of a raw type assertion (it no
 *      longer accepts a client-supplied firestoreDocId at all).
 * [2026-11-24]:
 *  11. Added GET /billing-standing, calling feeService.listStudentBillingStanding()
 *      -- the read-only data behind the "who to bill" list under the student
 *      search bar on Invoice Entry & Allocation. Same role set as GET /invoices.
 * [P1-10]: every role list in this file became requireFinancePermission(...).
 *      Who may do what is one table, FINANCE_GATES in
 *      packages/shared/types/permissions.ts; the notes above that name roles
 *      describe the `finance.v2.permissions` flag being OFF.
 */

import 'server-only'
import { Router } from 'express'
import type { Request, Response, NextFunction } from 'express'
import { rateLimit } from '@/lib/ratelimit'
import { idempotent } from '@/server/middleware/idempotency'
import { parseDateRange, parsePageParams, RequestCostError } from '@/lib/requestLimits'
import multer from 'multer'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireFinancePermission } from '@/server/middleware/verifyPermission'
import {
  ApproveExpenseWithAllocationsSchema,
  CreateExpenseV2Schema,
  ExpenseEvidenceKindSchema,
  RejectBudgetSchema,
  RecordExpensePaymentSchema,
  DecideExpensePaymentSchema,
  RecordPaymentSchema,
  RecordPaymentV2Schema,
  ApplyCreditSchema,
  ReversalRequestSchema, RequestRefundSchema, RefundDecisionSchema, PayRefundSchema, RequestSponsorRefundSchema,
  CreateScholarshipV2Schema, ScholarshipDecisionSchema, EndScholarshipSchema, SponsorSchema, UpdateSponsorSchema, RecordSponsorPaymentSchema, AllocateSponsorPaymentSchema, // [P3-08]
  CreditNoteRequestSchema,
  GenerateInvoiceSchema,
  CreateFeeStructureSchema,
  UpdateFeeStructureSchema,
  CreateScholarshipSchema,
  CreateInstallmentPlanSchema,
  CreateLibraryFineSchema,
  CreateBudgetSchema, UpdateBudgetSchema, PaymentReversalRequestSchema, PaymentListQuerySchema, RegisterListQuerySchema,
  AddInvoiceLineItemSchema,
  BulkGenerateInvoicesSchema,
  CreateStudentFeeCommitmentSchema,
  UpdateStudentFeeCommitmentSchema,
  PostingExceptionQuerySchema,
  ResolvePostingExceptionSchema,
  ReceiveLibraryFinePaymentSchema,
  FinePaymentReversalReasonSchema,
} from '@shared/schemas/finance'
import { SETTING_KEYS } from '@shared/types/settings'
import { Prisma, InvoiceStatus, FineStatus } from '@prisma/client'
import * as feeService from '@/server/services/feeService'
import { withoutVerification } from '@/server/lib/paymentVisibility' // [P7-05]
import { recordPaymentV2 } from '@/server/services/paymentV2Service'
import { applyCreditManually } from '@/server/services/studentCreditService'
import * as reversals from '@/server/services/receivablesReversalService'
import * as refunds from '@/server/services/refundService'
import * as scholarshipsV2 from '@/server/services/scholarshipService' // [P3-08]
import * as sponsors from '@/server/services/sponsorService' // [P3-08]
import * as sponsorRefunds from '@/server/services/sponsorRefundService' // [P3-F3]
import { generateStatement } from '@/server/services/studentStatementService' // [P3-F4]
import { generateStatementAsAt } from '@/server/services/history/statementAsAt' // [HC-4.1]
import { StatementAsAtSchema } from '@shared/schemas/history'
import { ensureReceiptV2 } from '@/server/services/receiptV2Service' // [P3-10]
import { generateRefundVoucher } from '@/server/services/refundVoucherService'
import { budgetReportRows, remittanceReportRows } from '@/server/services/statementTables'
import { generateFinanceDocument } from '@/server/services/financeDocumentService'
import * as algolia from '@/server/services/algoliaService'
import { logger } from '@/lib/logger'
import * as auditService from '@/server/services/auditService'
import * as budgetService from '@/server/services/budgetService'
import * as expenseService from '@/server/services/expenseService'
import * as financeListService from '@/server/services/financeListService'
import * as financeEvidenceService from '@/server/services/financeEvidenceService'
import * as expensePaymentService from '@/server/services/expensePaymentService'
import * as expenseApprovalService from '@/server/services/expenseApprovalService'
import * as postingRecoveryService from '@/server/services/postingRecoveryService'
import * as installmentService from '@/server/services/installmentService'
import * as libraryWorkflowService from '@/server/services/libraryWorkflowService'
import { CancelFineRequestSchema } from '@shared/schemas/library'
import * as libraryFinePaymentService from '@/server/services/libraryFinePaymentService'
import * as studentService from '@/server/services/studentService'
import * as settingsService from '@/server/services/settingsService'
// [BUG FIX 2026-09-06] See lib/serialize.ts's header comment -- Decimal
// fields (FeeStructure.amount, Invoice.totalAmount/balance,
// InvoiceLineItem.amount/balance, StudentCredit.amount, ...) serialize to
// JSON as strings by default, which silently broke every client-side sum
// on the Invoice Entry & Allocation screen (string concatenation instead
// of addition). Every route below that sends a Prisma result containing
// one of these fields now wraps it in serializeDecimals() first, so the
// Api* types' `number` fields are actually numbers at runtime.
import { serializeDecimals } from '@/lib/serialize'
import * as accountingService from '@/server/services/accountingService'
import * as forecastService from '@/server/services/forecastService'
import { generateFinancialReport, type ReportType as ExportReportType } from '@/server/services/reportExportService'
import { STATEMENT_REPORT_TYPES } from '@shared/types/finance-statements'
import { getSignedViewUrl } from '@/lib/storage'
import { prisma } from '@/lib/prisma'
import { bulkGenerateInvoices } from '@/server/services/bulkInvoiceService'
import * as budgetWindowService from '@/server/services/budgetWindowService'
import { CreateBudgetWindowSchema, SetBudgetWindowStatusSchema } from '@shared/schemas/assetsInventoryProcurement'
import { sendError } from '@/server/lib/sendError'
import { money, sum, toNumber } from '@/lib/money'
import { FinancialError, financialIdempotency, replayAwareStatus } from '@/server/lib/financialUnitOfWork'
import { isStaffRole } from '@shared/types/roles'

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }) // 10MB

export const financesRouter = Router()

// Report type alias — replaces the broken Parameters<> utility type
type ReportType = 'fee_collection' | 'outstanding_balances' | 'expense_breakdown' | 'payroll_summary' | 'budget_vs_actual' | 'statutory_remittances'
const VALID_REPORT_TYPES: ReportType[] = [
  'fee_collection', 'outstanding_balances', 'expense_breakdown', 'payroll_summary',
  'budget_vs_actual',
  'statutory_remittances',
]
// [P8-02] The ledger statements can be exported as workbooks; they are viewed on the Accounting tab, not through /reports/data.
const EXPORT_REPORT_TYPES: string[] = [...VALID_REPORT_TYPES, ...STATEMENT_REPORT_TYPES]

/** Academic year from an explicit ?academicYear=, otherwise the school's
 *  CURRENT year from SystemSettings. Every route below that used to default
 *  to a literal '2025/2026' goes through this instead — a literal default
 *  quietly queries a stale (often empty) slice of data once the calendar
 *  moves on, which is exactly how the Finances summary cards ended up
 *  showing MWK 0.00 against a fully-seeded database. */
async function yearFrom(value: unknown): Promise<string> {
  return (await settingsService.resolvePeriod({ academicYear: value })).academicYear
}

// ── ACCESS [P1-10]
// Which permission rules are in force, so a screen shows the same actions the
// server will accept (FINANCE_GATES). Any signed-in user; it names no data.
financesRouter.get('/access', verifyAuth, async (_req, res) => {
  try {
    return res.json({
      permissionsV2: await settingsService.isFinanceV2('permissions'),
      // [P3-03] Whether payments name their account and carry a reference that can be used once.
      receivablesV2: await settingsService.isFinanceV2('receivables'),
      // [P4-02] The Expenses screen shows the owed-then-paid flow while this is on.
      expensesV2: await settingsService.isFinanceV2('expenses'),
      // [P7] Transfers, statement reconciliation and cashbook need the accounts registry too.
      cashControlOn:
        (await settingsService.isFinanceV2('accountsRegistry')) && (await settingsService.isFinanceV2('reconciliation')),
    })
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'access' } })
  }
})

// ── SUMMARY
financesRouter.get('/summary', verifyAuth, requireFinancePermission('summary.view'), async (req, res) => {
  const { academicYear, term } = await settingsService.resolvePeriod(req.query)
  const summary = await feeService.getFinanceSummary(academicYear, term)
  res.json(summary)
})

// ── FEE STRUCTURES (Settings & Fee Catalog / Finance Fee Structure) ──────
financesRouter.get(
  '/fee-structures',
  verifyAuth,
  // [2026-09-05] Added 'student' -- the Student Portal Statement's
  // "Approved Standard Term Fee Schedule" needs this same eligibility
  // resolution for the signed-in student's own record. See the
  // UID-resolution guard below, which mirrors GET /balance/:studentId's
  // existing tamper-proof pattern exactly.
  requireFinancePermission('feeStructure.view'),
  async (req, res) => {
    try {
      const { studentId, term, includeArchived } = req.query
      // Year and (for per-student eligibility) term default to the school's
      // CURRENT period. `term` deliberately stays optional for the catalog
      // listing below, where omitting it means "every term".
      const period = await settingsService.resolvePeriod(req.query)
      const academicYear = period.academicYear

      if (req.user!.role === 'student') {
        // A student-role client only ever knows its own Firebase UID --
        // resolve it server-side and ignore whatever (if anything) was in
        // the studentId query param, exactly like GET /balance/:studentId.
        const student = await studentService.resolveStudentFromUid(req.user!.uid)
        if (!student) {
          return res.status(403).json({ error: 'No student record linked to your account.' })
        }
        const fees = await feeService.getEligibleFeeStructuresForStudent(
          student.id,
          academicYear,
          term ? Number(term) : period.term,
        )
        return res.json(serializeDecimals(fees))
      }

      // [PRODUCTION FIX 2026-09-05] When a studentId is given, this now
      // delegates to feeService.getEligibleFeeStructuresForStudent() -- the
      // same eligibility resolution (mandatory-by-class/term plus actively
      // COMMITTED optional add-ons) bulkInvoiceService uses, instead of a
      // second, independently-drifting where-clause that used to live only
      // here and never accounted for the mandatory/optional distinction at
      // all (see FeeStructure.mandatory in schema.prisma).
      if (studentId) {
        const fees = await feeService.getEligibleFeeStructuresForStudent(
          String(studentId),
          academicYear,
          term ? Number(term) : period.term,
        )
        return res.json(serializeDecimals(fees))
      }
      // No studentId: the Settings & Fee Catalog screen's own listing --
      // every fee type for the year, active by default, with an explicit
      // opt-in to see archived ones too (the catalog's Active/Archived
      // filter tabs).
      const where: Prisma.FeeStructureWhereInput = {
        academicYear: academicYear as string,
        ...(includeArchived === 'true' ? {} : { isActive: true }),
      }
      if (term) {
        where.AND = [{ OR: [{ term: null }, { term: Number(term) }] }]
      }
      const fees = await prisma.feeStructure.findMany({ where, orderBy: { code: 'asc' } })
      res.json(serializeDecimals(fees))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'fee-structures-list' } })
    }
  }
)

financesRouter.post(
  '/fee-structures',
  verifyAuth,
  requireFinancePermission('feeStructure.manage'),
  async (req, res) => {
    const parsed = CreateFeeStructureSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const fee = await prisma.$transaction(async (tx) => {
        const created = await tx.feeStructure.create({
          data: {
            name: parsed.data.name,
            code: parsed.data.code,
            category: parsed.data.category,
            amount: parsed.data.amount,
            mandatory: parsed.data.mandatory,
            schedule: parsed.data.schedule,
            ...(parsed.data.description ? { description: parsed.data.description } : {}),
            academicYear: parsed.data.academicYear,
            ...(parsed.data.term != null ? { term: parsed.data.term } : {}),
            ...(parsed.data.classId ? { classId: parsed.data.classId } : {}),
            // [P2-02] The revenue key this fee posts to; empty means the key of its category. Read since P3-02.
            ...(parsed.data.revenueMappingKey ? { revenueMappingKey: parsed.data.revenueMappingKey } : {}),
          },
        })
        await auditService.recordFinancial(tx, {
          action: 'finance.fee_structure_created', entityType: 'FeeStructure', entityId: created.id,
          actorUid: req.user!.uid, actorRole: req.user!.role, after: created,
        })
        return created
      })
      res.status(201).json(serializeDecimals(fee))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'fee-structure-create' } })
    }
  }
)

// [NEW] Edit a catalog entry's rate/metadata, or archive/restore it (the
// Ledger Preservation Policy -- see schema.prisma's FeeStructure header
// comment: archiving only hides it from new line-item pickers, every
// existing invoice and line item keeps referencing it exactly as before).
financesRouter.patch(
  '/fee-structures/:id',
  verifyAuth,
  requireFinancePermission('feeStructure.manage'),
  async (req, res) => {
    const parsed = UpdateFeeStructureSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const id = String(req.params.id)
      const fee = await prisma.$transaction(async (tx) => {
        const before = await tx.feeStructure.findUnique({ where: { id } })
        const saved = await tx.feeStructure.update({ where: { id }, data: parsed.data })
        await auditService.recordFinancial(tx, {
          action: 'finance.fee_structure_updated', entityType: 'FeeStructure', entityId: id,
          actorUid: req.user!.uid, actorRole: req.user!.role, before: before ?? undefined, after: saved,
        })
        return saved
      })
      res.json(serializeDecimals(fee))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'fee-structure-update' } })
    }
  }
)

// ── STUDENT FEE COMMITMENTS (Finance Fee Structure workstation's
//    "Enrolled Add-ons" / "Edit Add-on Commitments") ─────────────────────
financesRouter.get(
  '/fee-commitments',
  verifyAuth,
  requireFinancePermission('feeCommitment.view'),
  async (req, res) => {
    const { studentId } = req.query
    if (!studentId) return res.status(400).json({ error: 'studentId is required' })
    try {
      const commitments = await feeService.listStudentFeeCommitments(String(studentId), await yearFrom(req.query.academicYear))
      res.json(serializeDecimals(commitments))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'fee-commitments-list' } })
    }
  }
)

financesRouter.post(
  '/fee-commitments',
  verifyAuth,
  requireFinancePermission('feeCommitment.manage'),
  async (req, res) => {
    const parsed = CreateStudentFeeCommitmentSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const commitment = await feeService.upsertStudentFeeCommitment(parsed.data, req.user!.uid)
      res.status(201).json(commitment)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'fee-commitment-create' } })
    }
  }
)

financesRouter.patch(
  '/fee-commitments/:id',
  verifyAuth,
  requireFinancePermission('feeCommitment.manage'),
  async (req, res) => {
    const parsed = UpdateStudentFeeCommitmentSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const commitment = await feeService.updateStudentFeeCommitmentStatus(
        String(req.params.id), parsed.data, req.user!.uid,
      )
      res.json(commitment)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'fee-commitment-update' } })
    }
  }
)

// ── INVOICES
// [ALGOLIA ROLLOUT — Tier 2 item 7] Was hardcoded to `take: 100` with no
// pagination at all — the same silent-truncation bug class as the
// original User Management item (invoices past the 100th just never
// appeared, no error). Real page/pageSize now, same shape as
// applicationService.listApplications()'s envelope.
financesRouter.get('/invoices', verifyAuth, requireFinancePermission('invoice.list'), async (req, res) => {
  const { studentId, academicYear, term, status, page, pageSize } = req.query
  const where: Prisma.InvoiceWhereInput = {}
  if (studentId) where.studentId = String(studentId)
  if (academicYear) where.academicYear = String(academicYear)
  if (term) where.term = Number(term)
  // Cast to InvoiceStatus enum directly — NOT InvoiceWhereInput['status']
  // because that indexed type includes undefined which violates exactOptionalPropertyTypes
  if (status) where.status = String(status) as InvoiceStatus

  // [Issue 6] An oversized pageSize is rejected (400) before the query runs, not silently clamped.
  const { page: safePage, pageSize: safePageSize } = parsePageParams({ page, pageSize }, { defaultSize: 50, maxSize: 200 })

  const [invoices, total] = await Promise.all([
    prisma.invoice.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (safePage - 1) * safePageSize,
      take: safePageSize,
      // [R9] Joined student name — the frontend never resolves a raw
      // studentId to a name itself (InvoicesTab.tsx's "Student" column).
      // [PRODUCTION FIX] lineItems included — the payment modal needs each
      // fee type's own balance to build the allocation table.
      include: {
        student: { select: { firstName: true, lastName: true } },
        lineItems: true,
      },
    }),
    prisma.invoice.count({ where }),
  ])
  res.json({
    invoices: serializeDecimals(invoices),
    total,
    page:  safePage,
    pages: Math.max(Math.ceil(total / safePageSize), 1),
  })
})

// [2026-11-24] Invoice Entry & Allocation -- "who to bill" list. One row per
// ACTIVE student with what they owe across all terms/years and how long the
// oldest unpaid invoice has been overdue; academicYear/term (default: the
// current period) only decide the `billedThisTerm` flag. Read-only, and gated
// exactly like GET /invoices above, whose data it summarises.
financesRouter.get('/billing-standing', verifyAuth, requireFinancePermission('invoice.list'), async (req, res) => {
  try {
    const { academicYear, term } = await settingsService.resolvePeriod(req.query)
    res.json(await feeService.listStudentBillingStanding(academicYear, term))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'billing-standing' } })
  }
})

// [PRODUCTION FIX] Single-invoice fetch with line items — needed when
// opening the Record Payment modal for one specific invoice, rather than
// relying on whatever was in the already-loaded list (which may be a
// filtered/paged subset).
financesRouter.get('/invoices/:id', verifyAuth, requireFinancePermission('invoice.view'), async (req, res) => {
  try {
    const invoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: String(req.params.id) },
      include: { student: { select: { firstName: true, lastName: true } }, lineItems: true },
    })
    if (req.user!.role === 'student') {
      await studentService.assertStudentOwnership(req.user!.uid, invoice.studentId)
    }
    res.json(serializeDecimals(invoice))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'invoice-detail' } })
  }
})

financesRouter.post(
  '/invoices/generate',
  verifyAuth,
  requireFinancePermission('invoice.generate'),
  async (req, res) => {
    const parsed = GenerateInvoiceSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    // [PRODUCTION FIX] No try/catch — same systemic bug found and fixed
    // across every other route this session (announcements, gallery,
    // assignments, library, hr, exams): an error thrown by
    // generateInvoice() (e.g. "Invoice already exists for this term",
    // "Select at least one fee type") became an unhandled rejection with
    // no response ever sent, hanging the client's fetch indefinitely.
    try {
      const invoice = await feeService.generateInvoice(parsed.data, req.user!.uid, req.user!.role)
      return res.status(201).json(serializeDecimals(invoice))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'invoice-generate' } })
    }
  }
)

// [NEW] Invoice Entry & Allocation screen's "+ Add a line" affordance --
// append one more fee type to an EXISTING invoice (e.g. the student joins
// Transport partway through the term). Distinct from /invoices/generate,
// which only ever applies at an invoice's initial creation.
financesRouter.post(
  '/invoices/:id/line-items',
  verifyAuth,
  requireFinancePermission('invoice.edit'),
  async (req, res) => {
    const parsed = AddInvoiceLineItemSchema.safeParse({ ...req.body, invoiceId: req.params.id })
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const invoice = await feeService.addInvoiceLineItem(parsed.data, req.user!.uid, req.user!.role)
      return res.status(201).json(serializeDecimals(invoice))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'invoice-add-line-item' } })
    }
  }
)

// [P3-04] Pay one open invoice from the student's credit by hand (PR-04). Only with finance.v2.receivables on.
financesRouter.post(
  '/invoices/:id/apply-credit',
  verifyAuth,
  requireFinancePermission('credit.apply'),
  async (req, res) => {
    const parsed = ApplyCreditSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      if (!(await settingsService.isFinanceV2('receivables'))) {
        throw new FinancialError('STATE_CONFLICT', 409, 'Applying credit by hand is available once the new receivables rules are switched on.')
      }
      const idempotency = await financialIdempotency(req, 'invoice.applyCredit', serializeDecimals)
      if (!idempotency) {
        throw new FinancialError('IDEMPOTENCY_KEY_REQUIRED', 400, 'This request needs an Idempotency-Key header. Refresh the page and try again.')
      }
      const result = await applyCreditManually(
        { invoiceId: String(req.params.id), cap: parsed.data.amount },
        req.user!.uid, req.user!.role, { idempotency },
      )
      if (!idempotency.replayed) {
        void algolia.updateInvoice({ objectID: result.invoice.id, status: result.invoice.status, balance: Number(result.invoice.balance) })
      }
      return res.status(replayAwareStatus(res, idempotency, 200)).json(serializeDecimals(result))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'invoice-apply-credit' } })
    }
  }
)

// [P3-06] Asking to reverse a payment, void an invoice or reduce one fee on it. Only with finance.v2.receivables on.
// The decision is made in the Approvals hub by a different person (payment_reversal / invoice_adjustment).
// No Idempotency-Key: a second identical request is refused by the database (one open request per payment / void).
async function requireReceivablesV2(what: string) {
  if (!(await settingsService.isFinanceV2('receivables'))) {
    throw new FinancialError('STATE_CONFLICT', 409, `${what} is available once the new receivables rules are switched on.`)
  }
}

financesRouter.post(
  '/payments/:id/reversal-requests',
  verifyAuth,
  requireFinancePermission('paymentReversal.request'),
  async (req, res) => {
    const parsed = PaymentReversalRequestSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireReceivablesV2('Reversing a payment')
      const request = await reversals.requestPaymentReversal(
        { paymentId: String(req.params.id), reason: parsed.data.reason, refund: parsed.data.refund ?? null, evidence: parsed.data.evidence },
        req.user!.uid, req.user!.role,
      )
      return res.status(201).json(serializeDecimals(request))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'payment-reversal-request' } })
    }
  }
)

financesRouter.post(
  '/invoices/:id/void-requests',
  verifyAuth,
  requireFinancePermission('invoiceAdjustment.request'),
  async (req, res) => {
    const parsed = ReversalRequestSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireReceivablesV2('Voiding an invoice')
      const request = await reversals.requestInvoiceVoid(
        { invoiceId: String(req.params.id), reason: parsed.data.reason }, req.user!.uid, req.user!.role,
      )
      return res.status(201).json(serializeDecimals(request))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'invoice-void-request' } })
    }
  }
)

financesRouter.post(
  '/invoices/:id/credit-notes',
  verifyAuth,
  requireFinancePermission('invoiceAdjustment.request'),
  async (req, res) => {
    const parsed = CreditNoteRequestSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireReceivablesV2('A credit note')
      const request = await reversals.requestCreditNote(
        { invoiceId: String(req.params.id), lineItemId: parsed.data.lineItemId, amount: parsed.data.amount, reason: parsed.data.reason },
        req.user!.uid, req.user!.role,
      )
      return res.status(201).json(serializeDecimals(request))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'credit-note-request' } })
    }
  }
)

// [P3-07] Refunds of student credit. Only with finance.v2.receivables on.
// Request (Finance) -> approve (High Rank, not the requester) -> pay (not the approver). Approving can also be done in the Approvals hub.
async function refundIdempotency(req: Parameters<typeof financialIdempotency>[0], key: string) {
  const idempotency = await financialIdempotency(req, key, serializeDecimals)
  if (!idempotency) {
    throw new FinancialError('IDEMPOTENCY_KEY_REQUIRED', 400, 'This request needs an Idempotency-Key header. Refresh the page and try again.')
  }
  return idempotency
}

financesRouter.get(
  '/refunds',
  verifyAuth,
  requireFinancePermission('refund.view'),
  async (req, res) => {
    try {
      const studentId = typeof req.query.studentId === 'string' && req.query.studentId ? req.query.studentId : undefined
      const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined
      const rows = await refunds.listRefunds({ ...(studentId ? { studentId } : {}), ...(status ? { status } : {}) })
      return res.json(serializeDecimals(rows.map((r) => ({
        ...r,
        studentName: `${r.student.firstName} ${r.student.lastName}`.trim(),
        financialAccountName: r.financialAccount.displayName,
        student: undefined,
        financialAccount: undefined,
      }))))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'refund-list' } })
    }
  }
)

financesRouter.post(
  '/refunds',
  verifyAuth,
  requireFinancePermission('refund.request'),
  async (req, res) => {
    const parsed = RequestRefundSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireReceivablesV2('A refund')
      const idempotency = await refundIdempotency(req, 'refund.request')
      const refund = await refunds.requestRefund(parsed.data, req.user!.uid, req.user!.role, { idempotency })
      return res.status(replayAwareStatus(res, idempotency, 201)).json(serializeDecimals(refund))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'refund-request' } })
    }
  }
)

financesRouter.post(
  '/refunds/:id/approve',
  verifyAuth,
  requireFinancePermission('refund.approve'),
  async (req, res) => {
    const parsed = RefundDecisionSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireReceivablesV2('A refund')
      const idempotency = await refundIdempotency(req, 'refund.approve')
      const refund = await refunds.approveRefund(String(req.params.id), req.user!.uid, req.user!.role, parsed.data.notes, { idempotency })
      return res.status(replayAwareStatus(res, idempotency, 200)).json(serializeDecimals(refund))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'refund-approve' } })
    }
  }
)

financesRouter.post(
  '/refunds/:id/reject',
  verifyAuth,
  requireFinancePermission('refund.approve'),
  async (req, res) => {
    const parsed = RefundDecisionSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireReceivablesV2('A refund')
      const refund = await refunds.rejectRefund(String(req.params.id), req.user!.uid, req.user!.role, parsed.data.notes ?? '')
      return res.json(serializeDecimals(refund))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'refund-reject' } })
    }
  }
)

financesRouter.post(
  '/refunds/:id/cancel',
  verifyAuth,
  requireFinancePermission('refund.request'),
  async (req, res) => {
    try {
      await requireReceivablesV2('A refund')
      const refund = await refunds.cancelRefund(String(req.params.id), req.user!.uid, req.user!.role)
      return res.json(serializeDecimals(refund))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'refund-cancel' } })
    }
  }
)

financesRouter.post(
  '/refunds/:id/pay',
  verifyAuth,
  requireFinancePermission('refund.pay'),
  async (req, res) => {
    const parsed = PayRefundSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireReceivablesV2('A refund')
      const idempotency = await refundIdempotency(req, 'refund.pay')
      const refund = await refunds.payRefund(
        { refundId: String(req.params.id), ...parsed.data }, req.user!.uid, req.user!.role, { idempotency },
      )
      return res.status(replayAwareStatus(res, idempotency, 200)).json(serializeDecimals(refund))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'refund-pay' } })
    }
  }
)

financesRouter.get(
  '/refunds/:id/voucher',
  verifyAuth,
  requireFinancePermission('refund.view'),
  async (req, res) => {
    try {
      const { pdf, filename } = await generateRefundVoucher(String(req.params.id))
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`)
      return res.send(pdf)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'refund-voucher' } })
    }
  }
)

// GET /finances/expense-payments/:id/voucher: the paper for an approved expense payment.
financesRouter.get('/expense-payments/:id/voucher', verifyAuth, requireFinancePermission('expensePayment.view'), async (req, res) => {
  try {
    const { pdf, filename } = await generateFinanceDocument('payment-voucher', String(req.params.id))
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`)
    return res.send(pdf)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'payment-voucher' } })
  }
})

// GET /finances/library-fines/:id/waiver-note: the paper that closes a waived fine.
financesRouter.get('/library-fines/:id/waiver-note', verifyAuth, requireFinancePermission('libraryFine.list'), async (req, res) => {
  try {
    const { pdf, filename } = await generateFinanceDocument('fine-waiver', String(req.params.id))
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`)
    return res.send(pdf)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'fine-waiver' } })
  }
})

// ── STUDENT BALANCE
financesRouter.get(
  '/balance/:studentId',
  verifyAuth,
  requireFinancePermission('balance.view'),
  async (req, res) => {
    let id = String(req.params.studentId)
    if (req.user!.role === 'student') {
      // [R9] A student-role client only ever knows its own Firebase UID —
      // resolve it to the real Prisma Student.id before querying, since
      // Invoice.studentId is a Prisma FK, never a Firebase UID. This also
      // makes the check tamper-proof: the URL param is ignored entirely
      // for this role, so it cannot be swapped for another student's ID.
      const student = await studentService.resolveStudentFromUid(req.user!.uid)
      if (!student) {
        return res.status(403).json({ error: 'No student record linked to your account.' })
      }
      id = student.id
    }
    // [FINANCE PAYMENT HISTORY] Staff may pass academicYear=all to get the
    // student's invoices + payments across every year (the full fee payment
    // history). Students are always limited to one year, as before.
    // Positive check: `!== 'student'` would treat any role added to the
    // 'balance.view' access row (or any future role) as staff.
    const isStaff = isStaffRole(req.user!.role)
    const allYears = isStaff && req.query.academicYear === 'all'
    const result = await feeService.getStudentBalance(
      id,
      allYears ? undefined : await yearFrom(req.query.academicYear),
    )
    // [P7-05] A student or parent is never told a payment is disputed, or why: that is for staff.
    if (!isStaff) {
      return res.json(serializeDecimals({
        ...result,
        invoices: result.invoices.map((inv) => ({ ...inv, payments: inv.payments.map((p) => withoutVerification(p)) })),
      }))
    }

    // Staff also see WHO recorded each payment (Payment.recordedByUid is a
    // plain Firebase-UID string with no Prisma relation, so resolve manually).
    const uids = [...new Set(result.invoices.flatMap((inv) => inv.payments.map((p) => p.recordedByUid)))]
    const profiles = uids.length
      ? await prisma.staffProfile.findMany({
          where: { uid: { in: uids } },
          select: { uid: true, firstName: true, lastName: true },
        })
      : []
    const nameByUid = new Map(profiles.map((s) => [s.uid, `${s.firstName} ${s.lastName}`]))
    // [P3-06] Staff see which payments and invoices have a request waiting for approval.
    const paymentIds = result.invoices.flatMap((inv) => inv.payments.map((p) => p.id))
    const invoiceIds = result.invoices.map((inv) => inv.id)
    const [openReversals, openAdjustments] = await Promise.all([
      paymentIds.length
        ? prisma.paymentReversalRequest.findMany({
            where: { paymentId: { in: paymentIds }, status: 'REQUESTED' },
            select: { id: true, paymentId: true, requestedByUid: true, requestedAt: true, reason: true },
          })
        : [],
      invoiceIds.length
        ? prisma.invoiceAdjustmentRequest.findMany({
            where: { invoiceId: { in: invoiceIds }, status: 'REQUESTED' },
            select: { id: true, invoiceId: true, kind: true, amount: true, requestedByUid: true, requestedAt: true, reason: true },
          })
        : [],
    ])
    res.json(serializeDecimals({
      ...result,
      invoices: result.invoices.map((inv) => ({
        ...inv,
        pendingAdjustments: openAdjustments.filter((a) => a.invoiceId === inv.id),
        payments: inv.payments.map((p) => ({
          ...p,
          recordedByName: nameByUid.get(p.recordedByUid) ?? null,
          pendingReversal: openReversals.find((r) => r.paymentId === p.id) ?? null,
        })),
      })),
    }))
  }
)

// [PRODUCTION FIX] Read-only view of a student's unapplied overpayment
// credit — see StudentCredit in schema.prisma. Students can view their
// own; staff need finance role.
financesRouter.get('/credits/:studentId', verifyAuth, requireFinancePermission('credit.view'), async (req, res) => {
  const studentId = String(req.params.studentId)
  if (req.user!.role === 'student') {
    try {
      await studentService.assertStudentOwnership(req.user!.uid, studentId)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'credits' } })
    }
  }
  try {
    const credits = await prisma.studentCredit.findMany({
      where: { studentId },
      orderBy: { createdAt: 'desc' },
    })
    return res.json(serializeDecimals(credits))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'credits' } })
  }
})

// [P3-10] A student's own refunds, safe fields only (no account, reference, who approved or paid).
financesRouter.get('/credits/:studentId/refunds', verifyAuth, requireFinancePermission('credit.view'), async (req, res) => {
  const studentId = String(req.params.studentId)
  if (req.user!.role === 'student') {
    try {
      await studentService.assertStudentOwnership(req.user!.uid, studentId)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'credit-refunds' } })
    }
  }
  try {
    const refunds = await prisma.refund.findMany({
      where: { studentId },
      orderBy: { requestedAt: 'desc' },
      take: 20,
      select: {
        id: true, refundNumber: true, amount: true, method: true, status: true,
        requestedAt: true, approvedAt: true, paidAt: true,
      },
    })
    return res.json(serializeDecimals(refunds))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'credit-refunds' } })
  }
})

// [P3-F4] A printable statement of account for one term (I-165). A student gets their own; finance staff pick the student.
// Same access as the balance it prints (balance.view). Read only; nothing is stored.
// [HC-4.1] ?asAt=YYYY-MM-DD prints it as it stood at the end of that day.
financesRouter.get('/statements/:studentId', verifyAuth, requireFinancePermission('balance.view'), async (req, res) => {
  try {
    await requireReceivablesV2('The statement of account')
    let studentId = String(req.params.studentId)
    if (req.user!.role === 'student') {
      // The URL is ignored for a student: they can only ever print their own.
      const own = await studentService.resolveStudentFromUid(req.user!.uid)
      if (!own) return res.status(403).json({ error: 'No student record linked to your account.' })
      studentId = own.id
    }
    const termRaw = Number(req.query.term)
    if (!Number.isInteger(termRaw) || termRaw < 1 || termRaw > 3) return res.status(400).json({ error: 'Choose term 1, 2 or 3.' })
    const asAt = req.query.asAt === undefined ? null : StatementAsAtSchema.safeParse(req.query.asAt)
    if (asAt && !asAt.success) return res.status(400).json({ error: asAt.error.issues[0]!.message })
    const year = await yearFrom(req.query.academicYear)
    const { pdf, filename } = asAt
      ? await generateStatementAsAt(studentId, year, termRaw, asAt.data)
      : await generateStatement(studentId, year, termRaw)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`)
    return res.send(pdf)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'statement-pdf' } })
  }
})

// ── RECORD PAYMENT
financesRouter.post(
  '/payments',
  verifyAuth,
  requireFinancePermission('payment.record'),
  // [P1-06] Redis front filter; the durable guarantee is the idempotency record written with the payment.
  idempotent(),
  async (req, res) => {
    // [P3-03] With finance.v2.receivables on, a payment names the account that received it, carries a reference that
    // can be used once, and needs an Idempotency-Key. The old body and the old path are untouched when it is off.
    if (await settingsService.isFinanceV2('receivables')) {
      const v2 = RecordPaymentV2Schema.safeParse(req.body)
      if (!v2.success) return res.status(400).json({ errors: v2.error.flatten() })
      try {
        const idempotency = await financialIdempotency(req, 'payment.record', serializeDecimals)
        if (!idempotency) {
          throw new FinancialError(
            'IDEMPOTENCY_KEY_REQUIRED', 400,
            'This request needs an Idempotency-Key header. Refresh the page and try again.',
          )
        }
        const result = await recordPaymentV2(v2.data, req.user!.uid, req.user!.role, { idempotency })
        let receiptKey: string | undefined
        if (!idempotency.replayed) {
          // A receipt that cannot be drawn now is drawn the first time someone opens it; it never undoes the payment.
          try {
            receiptKey = (await ensureReceiptV2(result.payment.id)) ?? undefined // [P3-10] RCT number, account line
          } catch (err) {
            logger.error({ event: 'receipt.generation_failed', paymentId: result.payment.id, err })
          }
        }
        return res
          .status(replayAwareStatus(res, idempotency, 201))
          .json(serializeDecimals(receiptKey ? { ...result, payment: { ...result.payment, receiptKey } } : result))
      } catch (err: unknown) {
        return sendError(res, err, { tags: { module: 'finances', route: 'record-payment-v2' } })
      }
    }
    const parsed = RecordPaymentSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const idempotency = await financialIdempotency(req, 'payment.record', serializeDecimals)
      const result = await feeService.recordPayment(parsed.data, req.user!.uid, req.user!.role, { idempotency })
      return res.status(replayAwareStatus(res, idempotency, 201)).json(serializeDecimals(result))
    } catch (err: unknown) {
      // [PRODUCTION FIX] Distinguish "needs a confirmation the client
      // hasn't given yet" (409 — a normal, expected step in the flow, not
      // a failure) from every other error (500/etc via sendError). The
      // client shows the overpayment breakdown from this response and
      // resubmits with confirmOverpayment: true once the person accepts it.
      if (err instanceof feeService.OverpaymentConfirmationRequiredError) {
        return res.status(409).json({ error: err.message, overpayments: err.overpayments })
      }
      // [FIXED 2026-10-22] Same invoice, amount, method and reference (or an
      // identical payment seconds ago) -- an accidental double-submit. 409, no
      // `overpayments` field, so the client shows it as an error message.
      if (err instanceof feeService.DuplicatePaymentError) {
        return res.status(409).json({ error: err.message, duplicate: true })
      }
      return sendError(res, err, { tags: { module: 'finances', route: 'record-payment' } })
    }
  }
)

// ── PAYMENT EVIDENCE ──
// Upload first, then name the file id in the payment or the reversal request.
financesRouter.post('/payment-evidence', verifyAuth, requireFinancePermission('payment.record'), rateLimit('upload-ticket'), upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Attach a file.' })
  try {
    return res.status(201).json(await financeEvidenceService.uploadEvidenceFile(req.file))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'payment-evidence-upload' } })
  }
})

financesRouter.get('/payments/:id/evidence', verifyAuth, requireFinancePermission('paymentEvidence.view'), async (req, res) => {
  res.json(await financeEvidenceService.listPaymentEvidence(String(req.params.id)))
})

financesRouter.get('/payment-evidence/:id', verifyAuth, requireFinancePermission('paymentEvidence.view'), async (req, res) => {
  const url = await financeEvidenceService.paymentEvidenceUrl(String(req.params.id))
  if (!url) return res.status(404).json({ error: 'That file does not exist.' })
  return res.json({ url })
})

// ── STAFF LISTS ──────────────────────────────────────────────────────────
financesRouter.get('/payments', verifyAuth, requireFinancePermission('payment.list'), async (req, res) => {
  const parsed = PaymentListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await financeListService.listPayments(parsed.data))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'finances', route: 'payment-list' } })
  }
})

financesRouter.get('/register', verifyAuth, requireFinancePermission('ledger.view'), async (req, res) => {
  const parsed = RegisterListQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await financeListService.listRegister(parsed.data))
  } catch (err) {
    return sendError(res, err, { tags: { module: 'finances', route: 'register-list' } })
  }
})

financesRouter.get('/accounts-overview', verifyAuth, requireFinancePermission('financialAccount.view'), async (_req, res) => {
  try {
    return res.json(await financeListService.accountsOverview())
  } catch (err) {
    return sendError(res, err, { tags: { module: 'finances', route: 'accounts-overview' } })
  }
})

// ── RECEIPT DOWNLOAD
financesRouter.get(
  '/payments/:id/receipt',
  verifyAuth,
  // The staff who may see payments, plus the owning student.
  // high_rank was missing here, so they could list payments but never open one.
  requireFinancePermission('receipt.view'),
  async (req, res) => {
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: String(req.params.id) },
      include: { invoice: { select: { studentId: true } } },
    })
    // [R9] Ownership check — a student-role user may only fetch a receipt
    // for a payment belonging to their own invoice. Prior to this fix, the
    // role list alone let any student-role user fetch any other student's
    // receipt by iterating payment IDs.
    if (req.user!.role === 'student') {
      await studentService.assertStudentOwnership(req.user!.uid, payment.invoice.studentId)
    }
    // Self-heal: if generation failed when the payment was recorded (it is
    // deliberately non-fatal there), build the receipt now instead of
    // answering 404 for the rest of the payment's life.
    // [P3-10] A payment recorded under the new rules (it has a PMT number), or any payment while they are on, gets the RCT
    // receipt, and a reversed one a stamped copy. Everything else is as before.
    const v2Receipt = !!payment.paymentNumber || (await settingsService.isFinanceV2('receivables'))
    let receiptKey = v2Receipt && payment.status === 'REVERSED' ? payment.reversedReceiptKey : payment.receiptKey
    if (!receiptKey) {
      try {
        receiptKey = v2Receipt
          ? await ensureReceiptV2(payment.id)
          : await feeService.ensurePaymentReceipt(payment.id)
      } catch (err) {
        return sendError(res, err, { tags: { module: 'finances', route: 'receipt-regenerate' } })
      }
    }
    if (!receiptKey) return res.status(404).json({ error: 'Receipt not yet generated' })
    const url = await getSignedViewUrl(receiptKey)
    res.json({ url })
  }
)

// ── EXPENSES
financesRouter.get('/expenses', verifyAuth, requireFinancePermission('expense.view'), async (req, res) => {
  const { term } = req.query
  const where: Prisma.ExpenseWhereInput = { academicYear: await yearFrom(req.query.academicYear) }
  if (term) where.term = Number(term)
  const expenses = await prisma.expense.findMany({ where, orderBy: { incurredAt: 'desc' } })
  res.json(expenses)
})

// [P4-02] The row is built from named fields only (it used to be the whole request body); the rules are in expenseService.
financesRouter.post('/expenses', verifyAuth, requireFinancePermission('expense.create'), async (req, res) => {
  const parsed = CreateExpenseV2Schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const expense = await expenseService.createExpense(parsed.data, req.user!.uid, req.user!.role)
    return res.status(201).json(expense)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'expense-create' } })
  }
})

// [R9] Receipt upload — the stored file's id (R2 object key) is saved on
// Expense.receiptKey. Multer receives the (<=10MB) file and uploadFile()
// writes it to the expense-receipts bucket.
financesRouter.post(
  '/expenses/:id/receipt',
  verifyAuth,
  requireFinancePermission('expense.create'),
  upload.single('file'),
  async (req, res) => {
    // [PRODUCTION FIX] No try/catch — same systemic bug as the other
    // upload.single() handlers across this codebase (announcements.ts,
    // gallery.ts, assignments.ts, hr.ts, library.ts): an error from
    // uploadFile() became an unhandled rejection with no response sent,
    // hanging the client's fetch indefinitely.
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' })
      // [P4-02] The file becomes a new evidence row; the current one is marked superseded, never overwritten (X-08).
      const kindParsed = ExpenseEvidenceKindSchema.safeParse(req.body?.kind ?? 'RECEIPT')
      if (!kindParsed.success) return res.status(400).json({ error: 'kind must be RECEIPT, SUPPLIER_INVOICE, DELIVERY_NOTE, APPROVAL_DOC or OTHER.' })
      const saved = await expenseService.attachExpenseEvidence(
        String(req.params.id),
        { buffer: req.file.buffer, originalname: req.file.originalname, mimetype: req.file.mimetype },
        kindParsed.data, req.user!.uid, req.user!.role,
      )
      res.status(201).json({ receiptKey: saved.receiptKey, evidenceId: saved.id, supersededCount: saved.supersededCount })
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'receipt-upload' } })
    }
  }
)

// [R9] Receipt view — mirrors GET /payments/:id/receipt's signed-proxy-URL
// pattern; expense receipts are staff-only (no student ownership concept
// applies here), matching READ_ROLES['expense_receipt'] = ['admin','finance'].
financesRouter.get(
  '/expenses/:id/receipt',
  verifyAuth,
  requireFinancePermission('expenseReceipt.view'),
  async (req, res) => {
    // [P4-02] The current evidence file (or an older receipt uploaded before evidence rows existed); ?evidenceId= names another.
    const evidenceId = typeof req.query.evidenceId === 'string' ? req.query.evidenceId : undefined
    const url = await expenseService.getExpenseEvidenceUrl(String(req.params.id), evidenceId)
    if (!url) return res.status(404).json({ error: 'Receipt not yet uploaded' })
    res.json({ url })
  }
)

// ── EXPENSE PAYMENT VOUCHERS [P4-03] (replaces PATCH /expenses/:id/mark-paid while finance.v2.expenses is on)
// multipart: the form fields (amount, method, financialAccountId, reference, paidAt, payeeName?, evidenceKind?) and the file `evidence`.
financesRouter.post(
  '/expenses/:id/payments',
  verifyAuth,
  requireFinancePermission('expensePayment.record'),
  upload.single('evidence'),
  idempotent(),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Attach the proof of payment (transfer slip, wallet message or signed cash voucher).' })
      const parsed = RecordExpensePaymentSchema.safeParse(req.body ?? {})
      if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
      const idempotency = await financialIdempotency(req, 'expensePayment.record')
      const payment = await expensePaymentService.recordExpensePayment(
        String(req.params.id), parsed.data,
        { buffer: req.file.buffer, originalname: req.file.originalname, mimetype: req.file.mimetype },
        req.user!.uid, req.user!.role, { idempotency },
      )
      return res.status(replayAwareStatus(res, idempotency, 201)).json(payment)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'expense-payment-record' } })
    }
  },
)

financesRouter.get('/expenses/:id/payments', verifyAuth, requireFinancePermission('expensePayment.view'), async (req, res) => {
  res.json(await expensePaymentService.listExpensePayments(String(req.params.id)))
})

financesRouter.get('/expense-payments', verifyAuth, requireFinancePermission('expensePayment.view'), async (req, res) => {
  const status = String(req.query.status ?? 'PENDING_APPROVAL')
  if (!['PENDING_APPROVAL', 'RECORDED', 'REJECTED', 'REVERSED'].includes(status)) {
    return res.status(400).json({ error: 'status must be PENDING_APPROVAL, RECORDED, REJECTED or REVERSED.' })
  }
  return res.json(await expensePaymentService.listPaymentsByStatus(status as 'PENDING_APPROVAL' | 'RECORDED' | 'REJECTED' | 'REVERSED'))
})

financesRouter.post('/expense-payments/:id/approve', verifyAuth, requireFinancePermission('expensePayment.approve'), idempotent(), async (req, res) => {
  try {
    const idempotency = await financialIdempotency(req, 'expensePayment.approve')
    const payment = await expensePaymentService.approveExpensePayment(String(req.params.id), req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency)).json(payment)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'expense-payment-approve' } })
  }
})

financesRouter.post('/expense-payments/:id/reject', verifyAuth, requireFinancePermission('expensePayment.approve'), idempotent(), async (req, res) => {
  const parsed = DecideExpensePaymentSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const idempotency = await financialIdempotency(req, 'expensePayment.reject')
    const payment = await expensePaymentService.rejectExpensePayment(
      String(req.params.id), parsed.data.reason ?? '', req.user!.uid, req.user!.role, { idempotency },
    )
    return res.status(replayAwareStatus(res, idempotency)).json(payment)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'expense-payment-reject' } })
  }
})

// [P4-02] Every evidence file of an expense, current and superseded.
financesRouter.get(
  '/expenses/:id/evidence',
  verifyAuth,
  requireFinancePermission('expenseReceipt.view'),
  async (req, res) => {
    res.json(await expenseService.listExpenseEvidence(String(req.params.id)))
  }
)

// [Approvals Hub] The approve/reject logic now lives in
// expenseApprovalService so this route and the Approvals page share one
// implementation — and both now refuse a non-PENDING expense (the inline
// version could be approved twice, posting the journal entry and the budget
// spend twice).
financesRouter.patch(
  '/expenses/:id/approve',
  verifyAuth,
  requireFinancePermission('expense.approve'),
  idempotent(),
  async (req, res) => {
    const parsed = ApproveExpenseWithAllocationsSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    // paidImmediately decides which ledger account the approval posts
    // against: Cash (already paid) or Accounts Payable (owed). Defaults to
    // true so callers that don't send it keep approval = paid.
    const { paidImmediately = true, budgetOverrideReason, allocations } = parsed.data
    try {
      const idempotency = await financialIdempotency(req, 'expense.approve')
      const expense = await expenseApprovalService.approveExpense(
        String(req.params.id), req.user!.uid, req.user!.role, paidImmediately,
        { budgetOverrideReason, superUser: req.user!.superUser === true, idempotency, ...(allocations ? { allocations } : {}) },
      )
      return res.status(replayAwareStatus(res, idempotency)).json(expense)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'expense-approve' } })
    }
  }
)

// [PRODUCTION FIX 2026-07-27] Clears a vendor/company debt — an expense
// that was approved with paidImmediately=false (posted to 2000 Accounts
// Payable, still unpaid). Posts the offsetting entry (DR 2000 / CR 1000)
// and stamps paidAt so it drops out of the debts list.
// [P1-08] Claim and posting are one transaction (expenseApprovalService).
financesRouter.patch(
  '/expenses/:id/mark-paid',
  verifyAuth,
  requireFinancePermission('expense.markPaid'),
  idempotent(),
  async (req, res) => {
    try {
      const idempotency = await financialIdempotency(req, 'expense.mark_paid')
      const expense = await expenseApprovalService.markExpensePaid(
        String(req.params.id), req.user!.uid, req.user!.role, { idempotency },
      )
      return res.status(replayAwareStatus(res, idempotency)).json(expense)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'expense-mark-paid' } })
    }
  }
)

// [PRODUCTION FIX 2026-07-27] Debts overview — approved-but-unpaid expenses
// (vendor/company debts, mirrors ledger account 2000's balance) alongside
// a staff-loan summary. Staff loan MANAGEMENT stays on the HR page's Loans
// tab (already fully built) — this only reads a summary so Finance has
// visibility without duplicating that UI.
financesRouter.get('/debts', verifyAuth, requireFinancePermission('expense.view'), async (_req, res) => {
  const [vendorDebts, staffLoans] = await Promise.all([
    prisma.expense.findMany({
      // Both: a voucher booked before `paidAt` was written is PAID by its totals.
      where: { status: 'APPROVED', paidAt: null, paymentStatus: { not: 'PAID' } },
      orderBy: { approvedAt: 'asc' },
    }),
    prisma.staffLoan.findMany({
      where: { status: { in: ['DISBURSED', 'REPAYING'] } },
      orderBy: { createdAt: 'desc' },
      include: { staff: { select: { firstName: true, lastName: true, employeeNo: true } } },
    }),
  ])
  // What is still owed, not the face value: a part-paid expense counts only its remainder.
  const totalVendorDebt = toNumber(sum(vendorDebts.map((e) => money(e.amount).minus(money(e.paidTotal)))))
  const totalStaffLoanBalance = staffLoans.reduce((sum, l) => sum + Number(l.balance), 0)
  res.json({ vendorDebts, totalVendorDebt, staffLoans, totalStaffLoanBalance })
})

// [R9] NEW — expense rejection, the workflow's second outcome. Gated on
// the now-real finance.rejectExpense permission (previously granted to
// zero roles) — see S/types/permissions.ts's header comment for why
// high_rank is the exact mirror of finance.approveExpense.
// No ledger posting — only an APPROVED expense reaches accountingService.
financesRouter.patch(
  '/expenses/:id/reject',
  verifyAuth,
  requireFinancePermission('expense.reject'),
  async (req, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : undefined
    try {
      const expense = await expenseApprovalService.rejectExpense(
        String(req.params.id), req.user!.uid, req.user!.role, reason,
      )
      res.json(expense)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'expense-reject' } })
    }
  }
)

// ── SCHOLARSHIPS
financesRouter.get('/scholarships', verifyAuth, requireFinancePermission('scholarship.view'), async (_req, res) => {
  // [P3-08] Same list as before plus approval status, funding, sponsor and agreement file name. Awards from before are APPROVED / school-funded.
  // The student name is joined in the service (Scholarship.studentId is a relation now).
  try {
    return res.json(serializeDecimals(await scholarshipsV2.listScholarships()))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'scholarship-list' } })
  }
})

financesRouter.post('/scholarships', verifyAuth, requireFinancePermission('scholarship.manage'), async (req, res) => {
  // [P3-08] With finance.v2.receivables on, an award starts as a draft that a different person approves (D-16: one active award per student per year).
  if (await settingsService.isFinanceV2('receivables')) {
    const v2 = CreateScholarshipV2Schema.safeParse(req.body)
    if (!v2.success) return res.status(400).json({ errors: v2.error.flatten() })
    try {
      const created = await scholarshipsV2.createScholarship(v2.data, req.user!.uid, req.user!.role)
      return res.status(201).json(serializeDecimals(created))
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'scholarship-create' } })
    }
  }
  const parsed = CreateScholarshipSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  // [P3-08] A percentage above 100 is refused here as well as by the database (CHK-13).
  if (parsed.data.discountType === 'PERCENTAGE' && parsed.data.value > 100) {
    return res.status(400).json({ error: 'A percentage discount cannot be more than 100.' })
  }
  const s = await prisma.$transaction(async (tx) => {
    const created = await tx.scholarship.create({
      data: parsed.data as Prisma.ScholarshipUncheckedCreateInput,
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.scholarship_created', entityType: 'Scholarship', entityId: created.id,
      actorUid: req.user!.uid, actorRole: req.user!.role, after: created,
    })
    return created
  })
  res.status(201).json(s)
})

// [P3-08] Scholarship approval, the sponsor's agreement file, and sponsors. Only with finance.v2.receivables on.
// Draft -> (Finance) submit -> (High Rank, not the preparer) approve or reject. Approving can also be done in the Approvals hub.
const AGREEMENT_MAX_BYTES = 4 * 1024 * 1024
const agreementUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: AGREEMENT_MAX_BYTES, files: 1 } })
function agreementFile(req: Request, res: Response, next: NextFunction): void {
  agreementUpload.single('file')(req, res, (err: unknown) => {
    if (!err) return next()
    const tooLarge = (err as { code?: string }).code === 'LIMIT_FILE_SIZE'
    res.status(400).json({ error: tooLarge ? 'The file is larger than 4 MB.' : 'The upload could not be read.' })
  })
}

const awardTag = (route: string) => ({ tags: { module: 'finances', route } })

financesRouter.post('/scholarships/:id/submit', verifyAuth, requireFinancePermission('scholarship.submit'), async (req, res) => {
  try {
    await requireReceivablesV2('Sending an award for approval')
    return res.json(serializeDecimals(await scholarshipsV2.submitScholarship(String(req.params.id), req.user!.uid, req.user!.role)))
  } catch (err: unknown) { return sendError(res, err, awardTag('scholarship-submit')) }
})

financesRouter.post('/scholarships/:id/approve', verifyAuth, requireFinancePermission('scholarship.approve'), async (req, res) => {
  const parsed = ScholarshipDecisionSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('Approving an award')
    return res.json(serializeDecimals(await scholarshipsV2.approveScholarship(String(req.params.id), req.user!.uid, req.user!.role, parsed.data.notes)))
  } catch (err: unknown) { return sendError(res, err, awardTag('scholarship-approve')) }
})

financesRouter.post('/scholarships/:id/reject', verifyAuth, requireFinancePermission('scholarship.approve'), async (req, res) => {
  const parsed = ScholarshipDecisionSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('Rejecting an award')
    return res.json(serializeDecimals(await scholarshipsV2.rejectScholarship(String(req.params.id), req.user!.uid, req.user!.role, parsed.data.notes ?? '')))
  } catch (err: unknown) { return sendError(res, err, awardTag('scholarship-reject')) }
})

financesRouter.post('/scholarships/:id/withdraw', verifyAuth, requireFinancePermission('scholarship.submit'), async (req, res) => {
  try {
    await requireReceivablesV2('Withdrawing an award')
    return res.json(serializeDecimals(await scholarshipsV2.withdrawScholarship(String(req.params.id), req.user!.uid, req.user!.role)))
  } catch (err: unknown) { return sendError(res, err, awardTag('scholarship-withdraw')) }
})

financesRouter.post('/scholarships/:id/end', verifyAuth, requireFinancePermission('scholarship.manage'), async (req, res) => {
  const parsed = EndScholarshipSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('Ending an award')
    return res.json(serializeDecimals(await scholarshipsV2.endScholarship(String(req.params.id), req.user!.uid, req.user!.role, parsed.data.reason)))
  } catch (err: unknown) { return sendError(res, err, awardTag('scholarship-end')) }
})

financesRouter.post('/scholarships/:id/agreement', verifyAuth, requireFinancePermission('scholarship.manage'), rateLimit('upload-ticket'), agreementFile, async (req, res) => {
  const file = req.file
  if (!file) return res.status(400).json({ error: 'Attach the sponsor\'s agreement as a file.' })
  try {
    await requireReceivablesV2('The sponsor agreement')
    const saved = await scholarshipsV2.attachAgreement(
      String(req.params.id), { buffer: file.buffer, originalname: file.originalname, mimetype: file.mimetype }, req.user!.uid, req.user!.role,
    )
    return res.status(201).json(saved)
  } catch (err: unknown) { return sendError(res, err, awardTag('scholarship-agreement-upload')) }
})

financesRouter.get('/scholarships/:id/agreement', verifyAuth, requireFinancePermission('scholarship.view'), async (req, res) => {
  try {
    const view = await scholarshipsV2.agreementView(String(req.params.id))
    if (!view) return res.status(404).json({ error: 'No agreement has been added to this award.' })
    return res.json(view)
  } catch (err: unknown) { return sendError(res, err, awardTag('scholarship-agreement-view')) }
})

financesRouter.get('/sponsors', verifyAuth, requireFinancePermission('sponsor.view'), async (_req, res) => {
  try { return res.json(serializeDecimals(await sponsors.listSponsors())) }
  catch (err: unknown) { return sendError(res, err, awardTag('sponsor-list')) }
})

financesRouter.post('/sponsors', verifyAuth, requireFinancePermission('sponsor.manage'), async (req, res) => {
  const parsed = SponsorSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('Adding a sponsor')
    return res.status(201).json(serializeDecimals(await sponsors.createSponsor(parsed.data, req.user!.uid, req.user!.role)))
  } catch (err: unknown) { return sendError(res, err, awardTag('sponsor-create')) }
})

financesRouter.patch('/sponsors/:id', verifyAuth, requireFinancePermission('sponsor.manage'), async (req, res) => {
  const parsed = UpdateSponsorSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('Changing a sponsor')
    return res.json(serializeDecimals(await sponsors.updateSponsor(String(req.params.id), parsed.data, req.user!.uid, req.user!.role)))
  } catch (err: unknown) { return sendError(res, err, awardTag('sponsor-update')) }
})

financesRouter.get('/sponsors/:id', verifyAuth, requireFinancePermission('sponsor.view'), async (req, res) => {
  try { return res.json(serializeDecimals(await sponsors.sponsorStatement(String(req.params.id)))) }
  catch (err: unknown) { return sendError(res, err, awardTag('sponsor-statement')) }
})

financesRouter.post('/sponsors/:id/payments', verifyAuth, requireFinancePermission('sponsor.payment'), async (req, res) => {
  const parsed = RecordSponsorPaymentSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('A sponsor payment')
    const idempotency = await refundIdempotency(req, 'sponsor.payment')
    const saved = await sponsors.recordSponsorPayment(String(req.params.id), parsed.data, req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency, 201)).json(serializeDecimals(saved))
  } catch (err: unknown) { return sendError(res, err, awardTag('sponsor-payment')) }
})

// [P3-F3] Giving a sponsor's advance back. Request (Finance) -> approve (High Rank, not the requester) -> pay (not the approver).
financesRouter.get('/sponsor-refunds', verifyAuth, requireFinancePermission('sponsorRefund.view'), async (req, res) => {
  try {
    const sponsorId = typeof req.query.sponsorId === 'string' && req.query.sponsorId ? req.query.sponsorId : undefined
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined
    const rows = await sponsorRefunds.listSponsorRefunds({ ...(sponsorId ? { sponsorId } : {}), ...(status ? { status } : {}) })
    return res.json(serializeDecimals(rows.map((r) => ({
      ...r,
      sponsorName: r.sponsor.name,
      paymentNumber: r.sponsorPayment.paymentNumber,
      financialAccountName: r.financialAccount.displayName,
      sponsor: undefined, sponsorPayment: undefined, financialAccount: undefined,
    }))))
  } catch (err: unknown) { return sendError(res, err, awardTag('sponsor-refund-list')) }
})

financesRouter.post('/sponsor-refunds', verifyAuth, requireFinancePermission('sponsorRefund.request'), async (req, res) => {
  const parsed = RequestSponsorRefundSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('A sponsor refund')
    const idempotency = await refundIdempotency(req, 'sponsorRefund.request')
    const refund = await sponsorRefunds.requestSponsorRefund(parsed.data, req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency, 201)).json(serializeDecimals(refund))
  } catch (err: unknown) { return sendError(res, err, awardTag('sponsor-refund-request')) }
})

financesRouter.post('/sponsor-refunds/:id/approve', verifyAuth, requireFinancePermission('sponsorRefund.approve'), async (req, res) => {
  const parsed = RefundDecisionSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('A sponsor refund')
    const idempotency = await refundIdempotency(req, 'sponsorRefund.approve')
    const refund = await sponsorRefunds.approveSponsorRefund(String(req.params.id), req.user!.uid, req.user!.role, parsed.data.notes, { idempotency })
    return res.status(replayAwareStatus(res, idempotency, 200)).json(serializeDecimals(refund))
  } catch (err: unknown) { return sendError(res, err, awardTag('sponsor-refund-approve')) }
})

financesRouter.post('/sponsor-refunds/:id/reject', verifyAuth, requireFinancePermission('sponsorRefund.approve'), async (req, res) => {
  const parsed = RefundDecisionSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('A sponsor refund')
    return res.json(serializeDecimals(await sponsorRefunds.rejectSponsorRefund(String(req.params.id), req.user!.uid, req.user!.role, parsed.data.notes ?? '')))
  } catch (err: unknown) { return sendError(res, err, awardTag('sponsor-refund-reject')) }
})

financesRouter.post('/sponsor-refunds/:id/cancel', verifyAuth, requireFinancePermission('sponsorRefund.request'), async (req, res) => {
  try {
    await requireReceivablesV2('A sponsor refund')
    return res.json(serializeDecimals(await sponsorRefunds.cancelSponsorRefund(String(req.params.id), req.user!.uid, req.user!.role)))
  } catch (err: unknown) { return sendError(res, err, awardTag('sponsor-refund-cancel')) }
})

financesRouter.post('/sponsor-refunds/:id/pay', verifyAuth, requireFinancePermission('sponsorRefund.pay'), async (req, res) => {
  const parsed = PayRefundSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('A sponsor refund')
    const idempotency = await refundIdempotency(req, 'sponsorRefund.pay')
    const refund = await sponsorRefunds.paySponsorRefund({ refundId: String(req.params.id), ...parsed.data }, req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency, 200)).json(serializeDecimals(refund))
  } catch (err: unknown) { return sendError(res, err, awardTag('sponsor-refund-pay')) }
})

financesRouter.post('/sponsor-payments/:id/allocate', verifyAuth, requireFinancePermission('sponsor.payment'), async (req, res) => {
  const parsed = AllocateSponsorPaymentSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    await requireReceivablesV2('Allocating a sponsor payment')
    const idempotency = await refundIdempotency(req, 'sponsor.allocate')
    const saved = await sponsors.allocateSponsorPayment(String(req.params.id), parsed.data.allocations, req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency, 200)).json(serializeDecimals(saved))
  } catch (err: unknown) { return sendError(res, err, awardTag('sponsor-allocate')) }
})

// ── BUDGET
financesRouter.get('/budget', verifyAuth, requireFinancePermission('budget.view'), async (req, res) => {
  const { term } = req.query
  const data = await budgetService.getBudgetVsActual(
    await yearFrom(req.query.academicYear),
    term ? Number(term) : undefined
  )
  res.json(data)
})

// [PRODUCTION FIX 2026-07-28] budgetService.createBudget() already existed
// and worked — there was simply no route calling it, so the Budget tab had
// no way to create a budget at all (confirmed: CreateBudgetSchema and the
// service function had zero callers anywhere).
financesRouter.post('/budget', verifyAuth, requireFinancePermission('budget.manage'), async (req, res) => {
  const parsed = CreateBudgetSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.errors[0]?.message ?? 'Invalid budget data.' })
  }
  try {
    const budget = await budgetService.createBudget(parsed.data, req.user!.uid, req.user!.role)
    res.status(201).json(budget)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'budget-create' } })
  }
})

// Change a line. A new amount for an approved line waits for High Rank (`/budget/:id/change/...`).
financesRouter.patch('/budget/:id', verifyAuth, requireFinancePermission('budget.manage'), idempotent(), async (req, res) => {
  const parsed = UpdateBudgetSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const idempotency = await financialIdempotency(req, 'budget.change')
    const budget = await budgetService.changeBudget(String(req.params.id), parsed.data, req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency)).json(budget)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'budget-change' } })
  }
})

financesRouter.post('/budget/:id/change/approve', verifyAuth, requireFinancePermission('budget.approve'), idempotent(), async (req, res) => {
  try {
    const idempotency = await financialIdempotency(req, 'budget.change.approve')
    const budget = await budgetService.decideBudgetChange(
      String(req.params.id), 'APPROVE', req.user!.uid, req.user!.role, undefined, { idempotency },
    )
    return res.status(replayAwareStatus(res, idempotency)).json(budget)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'budget-change-approve' } })
  }
})

financesRouter.post('/budget/:id/change/reject', verifyAuth, requireFinancePermission('budget.approve'), idempotent(), async (req, res) => {
  const parsed = RejectBudgetSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const idempotency = await financialIdempotency(req, 'budget.change.reject')
    const budget = await budgetService.decideBudgetChange(
      String(req.params.id), 'REJECT', req.user!.uid, req.user!.role, parsed.data.reason, { idempotency },
    )
    return res.status(replayAwareStatus(res, idempotency)).json(budget)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'budget-change-reject' } })
  }
})

// [P4-01] The single position (allocated, committed, spent, available for every line) and one line's drill-down.
// `GET /budget` answers with the same function; this path is the name the plan gives it.
financesRouter.get('/budget/position', verifyAuth, requireFinancePermission('budget.view'), async (req, res) => {
  const { term } = req.query
  const academicYear = await yearFrom(req.query.academicYear)
  const rows = await budgetService.budgetPosition(academicYear, term ? { term: Number(term) } : {})
  res.json({ academicYear, term: term ? Number(term) : null, rows })
})

financesRouter.get('/budget/:id/detail', verifyAuth, requireFinancePermission('budget.view'), async (req, res) => {
  try {
    res.json(await budgetService.getBudgetDetail(String(req.params.id)))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'budget-detail' } })
  }
})

// [P4-01] SM-22: DRAFT → SUBMITTED (Finance), SUBMITTED → APPROVED or REJECTED (High Rank, not the creator or submitter).
financesRouter.post('/budget/:id/submit', verifyAuth, requireFinancePermission('budget.submit'), idempotent(), async (req, res) => {
  try {
    const idempotency = await financialIdempotency(req, 'budget.submit')
    const budget = await budgetService.submitBudget(String(req.params.id), req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency)).json(budget)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'budget-submit' } })
  }
})

financesRouter.post('/budget/:id/approve', verifyAuth, requireFinancePermission('budget.approve'), idempotent(), async (req, res) => {
  try {
    const idempotency = await financialIdempotency(req, 'budget.approve')
    const budget = await budgetService.approveBudget(String(req.params.id), req.user!.uid, req.user!.role, { idempotency })
    return res.status(replayAwareStatus(res, idempotency)).json(budget)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'budget-approve' } })
  }
})

financesRouter.post('/budget/:id/reject', verifyAuth, requireFinancePermission('budget.approve'), idempotent(), async (req, res) => {
  const parsed = RejectBudgetSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    const idempotency = await financialIdempotency(req, 'budget.reject')
    const budget = await budgetService.rejectBudget(
      String(req.params.id), req.user!.uid, req.user!.role, parsed.data.reason, { idempotency },
    )
    return res.status(replayAwareStatus(res, idempotency)).json(budget)
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'finances', route: 'budget-reject' } })
  }
})

// ── ACCOUNTING LEDGER
// [R9] NEW — AccountingLedgerTab.tsx (Phase D6, confirmed already
// correctly built) has always called these three paths, and
// accountingService.getIncomeStatement()/getTrialBalance()/
// getAccountLedger() have always been correct — but no route ever backed
// any of the three, and the component's own import (`apiClient` — no such
// export exists in api-client.ts, only `apiFetch`) was independently
// build-breaking. Both gaps are hotfixed here: this phase's own headline
// acceptance criterion ("a tuition payment produces a posting visible in
// AccountingLedgerTab.tsx... within the same request cycle") is otherwise
// unsatisfiable no matter how correct the write-side reconnection is.
financesRouter.get(
  '/accounting/income-statement',
  verifyAuth,
  requireFinancePermission('ledger.view'),
  async (req, res) => {
    // [Issue 6] Bounded span, validated before any ledger query is issued.
    const range = parseDateRange(req.query)!
    const statement = await accountingService.getIncomeStatement(range.from, range.to)
    res.json(statement)
  }
)

financesRouter.get(
  '/accounting/trial-balance',
  verifyAuth,
  requireFinancePermission('ledger.view'),
  async (_req, res) => {
    res.json(await accountingService.getTrialBalance())
  }
)

financesRouter.get(
  '/accounting/ledger/:code',
  verifyAuth,
  requireFinancePermission('ledger.view'),
  async (req, res) => {
    // [Issue 6] A ledger with no range was an all-time scan; from/to are now required and bounded.
    const range = parseDateRange(req.query)!
    const lines = await accountingService.getAccountLedger(String(req.params.code), range.from, range.to)
    res.json(lines)
  }
)

// ── FORECAST
// [R10] NEW — ForecastPanel.tsx has been calling this exact path since
// its own phase with no matching route anywhere in the Express app.
financesRouter.get(
  '/forecast',
  verifyAuth,
  requireFinancePermission('forecast.view'),
  async (req, res) => {
    const { forwardMonths } = req.query as {
      forwardMonths?: string
    }
    const report = await forecastService.getCashFlowForecast(
      await yearFrom(req.query.academicYear),
      forwardMonths ? Number(forwardMonths) : undefined
    )
    res.json(report)
  }
)

// ── INSTALLMENTS
financesRouter.post(
  '/invoices/:id/installments',
  verifyAuth,
  requireFinancePermission('installment.manage'),
  async (req, res) => {
    const parsed = CreateInstallmentPlanSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    const planId = await installmentService.createInstallmentPlan(
      String(req.params.id),
      parsed.data.frequency,
      parsed.data.count,
      new Date(parsed.data.startDate),
      req.user!.uid,
    )
    res.status(201).json({ planId })
  }
)

financesRouter.get(
  '/invoices/:id/installments',
  verifyAuth,
  requireFinancePermission('installment.view'),
  async (req, res) => {
    const invoiceId = String(req.params.id)
    // [R9] Ownership check — same pattern as GET /payments/:id/receipt.
    if (req.user!.role === 'student') {
      const invoice = await prisma.invoice.findUniqueOrThrow({
        where: { id: invoiceId },
        select: { studentId: true },
      })
      await studentService.assertStudentOwnership(req.user!.uid, invoice.studentId)
    }
    const plan = await installmentService.getInstallmentPlan(invoiceId)
    if (!plan) return res.status(404).json({ error: 'No installment plan for this invoice' })
    res.json(plan)
  }
)

// ── INVOICE NOTES
financesRouter.get(
  '/invoices/:id/notes',
  verifyAuth,
  requireFinancePermission('invoiceNote.view'),
  async (req, res) => {
    const notes = await prisma.invoiceNote.findMany({
      where: { invoiceId: String(req.params.id) },
      orderBy: { createdAt: 'desc' },
    })
    // [R9] Joined author name — authorUid is a Firebase UID plain string
    // (no Prisma relation exists for it, per this schema's convention of
    // unenforced-string references to a person's Firebase identity), so
    // resolving a display name is a manual StaffProfile lookup rather than
    // a Prisma `include`. InvoiceNotes.tsx no longer shows a raw
    // truncated authorUid.
    const authorUids = [...new Set(notes.map((n) => n.authorUid))]
    const authors = await prisma.staffProfile.findMany({
      where: { uid: { in: authorUids } },
      select: { uid: true, firstName: true, lastName: true },
    })
    const authorByUid = new Map(authors.map((a) => [a.uid, a]))
    res.json(
      notes.map((note) => ({
        ...note,
        author: authorByUid.get(note.authorUid) ?? undefined,
      }))
    )
  }
)

financesRouter.post(
  '/invoices/:id/notes',
  verifyAuth,
  requireFinancePermission('invoiceNote.add'),
  async (req, res) => {
    const { body } = req.body as { body: string }
    if (!body?.trim()) return res.status(400).json({ error: 'Note body is required' })
    const note = await prisma.invoiceNote.create({
      data: { invoiceId: String(req.params.id), body: body.trim(), authorUid: req.user!.uid },
    })
    res.status(201).json(note)
  }
)

// ── POST /finances/invoices/bulk-generate (admin | finance) ──────────────
// [PRODUCTION FIX 2026-09-05] Was completely unvalidated (`req.body as
// {...}` type assertion, no runtime check at all) and called a version of
// bulkGenerateInvoices() with a confirmed bug -- see
// bulkInvoiceService.ts's header comment. Now validates with
// BulkGenerateInvoicesSchema and passes the whole parsed body straight
// through -- `dryRun: true` returns the Bulk Invoice Generator's
// pre-execution roster preview without creating anything; `dryRun: false`
// (the schema's default) actually commits.
financesRouter.post(
  '/invoices/bulk-generate',
  verifyAuth,
  requireFinancePermission('invoice.bulkGenerate'),
  // [Issue 6] Many writes per request. Rate limited per user (dry runs too — the
  // roster preview is itself heavy) and idempotent for REAL runs, so a client retrying
  // after a timeout gets the original result instead of a second concurrent run whose
  // response would report everything as EXISTING.
  rateLimit('bulk-mutation'),
  idempotent({ applies: (req) => (req.body as { dryRun?: unknown } | undefined)?.dryRun !== true }),
  async (req, res) => {
    const parsed = BulkGenerateInvoicesSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const result = await bulkGenerateInvoices(parsed.data, req.user!.uid, req.user!.role)
      return res.status(parsed.data.dryRun ? 200 : 201).json(result)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'invoices-bulk-generate' } })
    }
  },
)

// ── LIBRARY FINES
// [R10] Prisma is now the sole system of record for library fines — see
// header comment for the full rationale (POST never created the
// Firestore document its siblings assumed existed; consistent with R6's
// identical Attendance system-of-record decision).
financesRouter.get(
  '/library-fines',
  verifyAuth,
  requireFinancePermission('libraryFine.list'),
  async (req, res) => {
    // [P6-02] Filters of the Finance tab (spec Part 5 §4.9): status (a value, OPEN for owed, ALL), payer type, kind,
    // date raised, and the account a payment went into. The old default, PENDING, is kept.
    const { status = 'PENDING', payerType, kind, accountId, from, to } = req.query as Record<string, string | undefined>
    const where: Prisma.LibraryFineWhereInput = {}
    if (status === 'OPEN') where.status = { in: ['PENDING', 'PARTIALLY_PAID'] }
    else if (status !== 'ALL') where.status = String(status) as FineStatus
    if (payerType === 'STUDENT') where.studentId = { not: null }
    if (payerType === 'STAFF') where.staffId = { not: null }
    if (kind) where.kind = kind as Prisma.LibraryFineWhereInput['kind']
    if (accountId) where.payments = { some: { financialAccountId: accountId, status: 'RECORDED' } }
    if (from || to) {
      try {
        const range = parseDateRange(req.query)
        if (range) where.createdAt = { gte: range.from, lte: new Date(range.to.getTime() + 24 * 60 * 60 * 1000 - 1) }
      } catch (err: unknown) {
        return res.status(400).json({ error: err instanceof Error ? err.message : 'The date range is not valid.' })
      }
    }
    const fines = await prisma.libraryFine.findMany({ where, orderBy: { createdAt: 'desc' }, take: 500 })
    // Student and staff names are looked up beside the fines (one query each).
    const studentIds = [...new Set(fines.map((f) => f.studentId).filter((id): id is string => id !== null))]
    const staffIds = [...new Set(fines.map((f) => f.staffId).filter((id): id is string => id !== null))]
    const [students, staff] = await Promise.all([
      prisma.student.findMany({ where: { id: { in: studentIds } }, select: { id: true, firstName: true, lastName: true } }),
      prisma.staffProfile.findMany({ where: { id: { in: staffIds } }, select: { id: true, uid: true, firstName: true, lastName: true } }),
    ])
    type Named = { id: string; firstName: string; lastName: string }
    const studentById = new Map<string, Named>(students.map((s: Named) => [s.id, s]))
    const staffById = new Map<string, Named & { uid: string }>(staff.map((s: Named & { uid: string }) => [s.id, s]))
    res.json(
      fines.map((fine) => {
        const person = fine.studentId ? studentById.get(fine.studentId) : fine.staffId ? staffById.get(fine.staffId) : undefined
        return {
          ...fine,
          // Decimals leave as numbers: ApiLibraryFine.amount is typed `number`.
          amount: Number(fine.amount),
          amountPaid: Number(fine.amountPaid),
          payerType: fine.studentId ? 'STUDENT' : 'STAFF',
          borrowerName: person ? `${person.firstName} ${person.lastName}` : null,
          // SoD-07: the screen hides "Receive payment" on the signed-in user's own fine; the server refuses it anyway.
          isOwnFine: !!fine.staffId && staffById.get(fine.staffId)?.uid === req.user!.uid,
          student: fine.studentId && person ? { firstName: person.firstName, lastName: person.lastName } : undefined,
        }
      })
    )
  }
)

financesRouter.post(
  '/library-fines',
  verifyAuth,
  requireFinancePermission('libraryFine.assess'),
  async (req, res) => {
    const parsed = CreateLibraryFineSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    // [P6-01] Numbered and, with finance.v2.fines on, booked as owed (PR-23) in one transaction.
    try {
      const idempotency = await financialIdempotency(req, 'library.fine_assess')
      const fine = await libraryWorkflowService.assessFine(
        parsed.data, req.user!.uid, req.user!.role, { idempotency },
      )
      return res.status(replayAwareStatus(res, idempotency, 201)).json(fine)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'library-fine-assess' } })
    }
  }
)

// [P1-08] Claim and posting (DR 1000 Cash / CR 4300 Library Fine Revenue) are one transaction; a fine is paid once.
// [P6-02] With finance.v2.fines on this route is closed (410): a payment names the account it went into and a method,
// which this route has no way to say. POST /library-fines/:id/payments replaces it.
financesRouter.patch(
  '/library-fines/:id/pay',
  verifyAuth,
  requireFinancePermission('libraryFine.receive'),
  idempotent(),
  async (req, res) => {
    try {
      if (await settingsService.isFinanceV2('fines')) {
        throw new FinancialError(
          'GONE', 410,
          'A fine is now paid with the Receive payment form, which records the account and method.',
          { replacement: 'POST /finances/library-fines/:id/payments' },
        )
      }
      const idempotency = await financialIdempotency(req, 'library.fine_pay')
      const fine = await libraryWorkflowService.payLibraryFine(
        String(req.params.id), req.user!.uid, req.user!.role, { idempotency },
      )
      return res.status(replayAwareStatus(res, idempotency)).json(fine)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'finances', route: 'library-fine-pay' } })
    }
  }
)

// ── [P6-02] LIBRARY FINE PAYMENTS AT THE FINANCE COUNTER (Part 4 §9.3, §14.5; D-07) ──
// Only with finance.v2.fines on: until then the fine is paid and booked the old way.
async function requireFinesV2(): Promise<void> {
  if (!(await settingsService.isFinanceV2('fines'))) {
    throw new FinancialError(
      'NOT_CONFIGURED', 409,
      'Library fine payments with an account are not switched on yet (finance.v2.fines).',
    )
  }
}
const finePaymentTags = (route: string) => ({ tags: { module: 'finances', route } })

// [P6-04] HR's exit and contract-end check. It informs: nothing is deducted, cleared or blocked here (spec Part 4 §9.4).
financesRouter.get('/library-fines/staff-clearance/:staffId', verifyAuth, requireFinancePermission('libraryFine.staffClearance'), async (req, res) => {
  try {
    return res.json(await libraryFinePaymentService.getStaffClearance(String(req.params.staffId)))
  } catch (err: unknown) {
    return sendError(res, err, finePaymentTags('library-fine-staff-clearance'))
  }
})

// [P6-04] The fine reports (spec Part 4 §9.6): ageing tied to account 1110, collected, waived, owed by staff, oversight.
financesRouter.get('/library-fines/reports', verifyAuth, requireFinancePermission('libraryFine.fineReports'), async (req, res) => {
  try {
    const range = parseDateRange(req.query, { optional: true })
    return res.json(await libraryFinePaymentService.getFineReports(
      range ? { from: range.from, to: new Date(range.to.getTime() + 24 * 60 * 60 * 1000 - 1) } : {},
    ))
  } catch (err: unknown) {
    if (err instanceof RequestCostError) return res.status(400).json({ error: err.message })
    return sendError(res, err, finePaymentTags('library-fine-reports'))
  }
})

financesRouter.get('/library-fines/payment-options', verifyAuth, requireFinancePermission('libraryFine.list'), async (_req, res) => {
  try {
    const [allowPartial, payInstructions] = await Promise.all([
      settingsService.get(SETTING_KEYS.LIBRARY_FINES_ALLOW_PARTIAL),
      settingsService.get(SETTING_KEYS.LIBRARY_FINES_PAY_INSTRUCTIONS),
    ])
    return res.json({ finesV2: await settingsService.isFinanceV2('fines'), allowPartial: allowPartial === true, payInstructions: payInstructions ?? '' })
  } catch (err: unknown) {
    return sendError(res, err, finePaymentTags('library-fine-payment-options'))
  }
})

financesRouter.post(
  '/library-fines/:id/payments',
  verifyAuth,
  requireFinancePermission('libraryFine.receivePayment'),
  async (req, res) => {
    const parsed = ReceiveLibraryFinePaymentSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireFinesV2()
      const idempotency = await financialIdempotency(req, 'library.fine_receive')
      const { payment, fine } = await libraryFinePaymentService.receiveFinePayment(
        { fineId: String(req.params.id), ...parsed.data }, req.user!.uid, req.user!.role, { idempotency },
      )
      return res.status(replayAwareStatus(res, idempotency, 201)).json({ payment, fine })
    } catch (err: unknown) {
      return sendError(res, err, finePaymentTags('library-fine-payment-receive'))
    }
  }
)

// [P6-03] Ask for a fine raised in error to be cancelled. High Rank decides it in the same inbox as waivers
// (PATCH /api/library/fine-waivers/:id/approve|reject: one table, one decision path).
financesRouter.post(
  '/library-fines/:id/cancel-requests',
  verifyAuth,
  requireFinancePermission('libraryFine.requestCancel'),
  async (req, res) => {
    const parsed = CancelFineRequestSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireFinesV2()
      const id = await libraryWorkflowService.createFineWaiverRequest({
        fineId: String(req.params.id), requestedByUid: req.user!.uid, reason: parsed.data.reason, requestKind: 'CANCEL',
      })
      return res.status(201).json({ id })
    } catch (err: unknown) {
      return sendError(res, err, finePaymentTags('library-fine-cancel-request'))
    }
  }
)

financesRouter.get('/library-fines/:id/payments', verifyAuth, requireFinancePermission('libraryFine.list'), async (req, res) => {
  try {
    return res.json(await libraryFinePaymentService.listFinePayments(String(req.params.id)))
  } catch (err: unknown) {
    return sendError(res, err, finePaymentTags('library-fine-payments'))
  }
})

financesRouter.get('/library-fines/payments/:id/receipt', verifyAuth, requireFinancePermission('libraryFine.list'), async (req, res) => {
  try {
    return res.json(await libraryFinePaymentService.getPaymentReceipt(String(req.params.id)))
  } catch (err: unknown) {
    return sendError(res, err, finePaymentTags('library-fine-payment-receipt'))
  }
})

financesRouter.post(
  '/library-fines/payments/:id/reversal-requests',
  verifyAuth,
  requireFinancePermission('libraryFine.reversePayment'),
  async (req, res) => {
    const parsed = FinePaymentReversalReasonSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireFinesV2()
      const idempotency = await financialIdempotency(req, 'library.fine_reversal_request')
      await libraryFinePaymentService.requestPaymentReversal(String(req.params.id), parsed.data.reason, req.user!.uid, { idempotency })
      return res.status(replayAwareStatus(res, idempotency, 201)).json({ ok: true })
    } catch (err: unknown) {
      return sendError(res, err, finePaymentTags('library-fine-reversal-request'))
    }
  }
)

financesRouter.post(
  '/library-fines/payments/:id/reversal-requests/approve',
  verifyAuth,
  requireFinancePermission('libraryFine.decideReversal'),
  async (req, res) => {
    try {
      await requireFinesV2()
      const idempotency = await financialIdempotency(req, 'library.fine_reversal_approve')
      await libraryFinePaymentService.approvePaymentReversal(String(req.params.id), req.user!.uid, { idempotency })
      return res.status(replayAwareStatus(res, idempotency)).json({ ok: true })
    } catch (err: unknown) {
      return sendError(res, err, finePaymentTags('library-fine-reversal-approve'))
    }
  }
)

financesRouter.post(
  '/library-fines/payments/:id/reversal-requests/reject',
  verifyAuth,
  requireFinancePermission('libraryFine.decideReversal'),
  async (req, res) => {
    const parsed = FinePaymentReversalReasonSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      await requireFinesV2()
      const idempotency = await financialIdempotency(req, 'library.fine_reversal_reject')
      await libraryFinePaymentService.rejectPaymentReversal(String(req.params.id), parsed.data.reason, req.user!.uid, { idempotency })
      return res.status(replayAwareStatus(res, idempotency)).json({ ok: true })
    } catch (err: unknown) {
      return sendError(res, err, finePaymentTags('library-fine-reversal-reject'))
    }
  }
)

// [P1-09] Closed (A1-F11, X-03, X-05): this route set any fine to WAIVED, paid ones included, on one person's click.
// A fine is waived only by an approved waiver request (POST /library/fine-waivers).
financesRouter.patch(
  '/library-fines/:id/waive',
  verifyAuth,
  requireFinancePermission('libraryFine.waiveClosed'),
  (_req, res) => sendError(res, new FinancialError(
    'GONE', 410,
    'Fines are no longer waived directly. Request a waiver for this fine; another person approves it.',
    { replacement: 'POST /library/fine-waivers' },
  ), { tags: { module: 'finances', route: 'library-fine-waive' } })
)

// ── POSTING EXCEPTIONS (Finance Hardening Plan P1-07; Part 4 §13.2 and §14.1) ──
// Admin may look, Finance and High Rank act (plan Part 5 §1.3; FINANCE_GATES).
const exceptionTags = (route: string) => ({ tags: { module: 'finances', route } })

financesRouter.get('/exceptions', verifyAuth, requireFinancePermission('controlCentre.view'), async (req, res) => {
  const query = PostingExceptionQuerySchema.safeParse(req.query)
  if (!query.success) return res.status(400).json({ errors: query.error.flatten() })
  try {
    return res.json(await postingRecoveryService.listExceptions(query.data))
  } catch (err: unknown) {
    return sendError(res, err, exceptionTags('exceptions'))
  }
})

financesRouter.post('/exceptions/:id/acknowledge', verifyAuth, requireFinancePermission('exception.resolve'), async (req, res) => {
  try {
    return res.json(await postingRecoveryService.acknowledgeException(
      String(req.params.id), req.user!.uid, req.user!.role,
    ))
  } catch (err: unknown) {
    return sendError(res, err, exceptionTags('exception-acknowledge'))
  }
})

financesRouter.post('/exceptions/:id/resolve', verifyAuth, requireFinancePermission('exception.resolve'), async (req, res) => {
  const parsed = ResolvePostingExceptionSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await postingRecoveryService.resolveException(
      String(req.params.id), req.user!.uid, req.user!.role, parsed.data,
    ))
  } catch (err: unknown) {
    return sendError(res, err, exceptionTags('exception-resolve'))
  }
})

// "Retry now". A posting that fails again is a 200 with posted: false, because the failure was recorded.
financesRouter.post(
  '/transactions/:id/retry-posting',
  verifyAuth,
  requireFinancePermission('exception.resolve'),
  idempotent(),
  async (req, res) => {
    try {
      const idempotency = await financialIdempotency(req, 'register.retry_posting')
      const result = await postingRecoveryService.retryPosting(String(req.params.id), {
        actorUid: req.user!.uid, actorRole: req.user!.role, idempotency,
      })
      return res.status(replayAwareStatus(res, idempotency, 200)).json(result)
    } catch (err: unknown) {
      return sendError(res, err, exceptionTags('retry-posting'))
    }
  },
)

// ── REPORTS EXPORT
financesRouter.post(
  '/reports/export',
  verifyAuth,
  requireFinancePermission('financeReport.view'),
  async (req, res) => {
    const { type } = req.body as { type: string }
    const { academicYear, term } = await settingsService.resolvePeriod(req.body)
    if (!EXPORT_REPORT_TYPES.includes(type)) {
      return res.status(400).json({ error: `type must be one of: ${EXPORT_REPORT_TYPES.join(', ')}` })
    }
    const downloadUrl = await generateFinancialReport(type as ExportReportType, academicYear, Number(term))
    res.json({ downloadUrl })
  }
)

// ── REPORTS — IN-SYSTEM VIEW
// [PRODUCTION FIX 2026-07-28] ReportsExportPanel.tsx only ever offered
// .xlsx export — no way to actually look at the data without downloading
// and opening a spreadsheet. Mirrors the exact same Prisma queries
// reportExportService.ts's four build*Sheet() functions already use, just
// returning JSON instead of writing into a workbook — same source of
// truth, two presentations.
financesRouter.get(
  '/reports/data',
  verifyAuth,
  requireFinancePermission('financeReport.view'),
  async (req, res) => {
    const { type } = req.query as { type: string }
    const { academicYear, term } = await settingsService.resolvePeriod(req.query)
    if (!VALID_REPORT_TYPES.includes(type as ReportType)) {
      return res.status(400).json({ error: `type must be one of: ${VALID_REPORT_TYPES.join(', ')}` })
    }
    const yearNum = term

    if (type === 'fee_collection') {
      const invoices = await prisma.invoice.findMany({
        where: { academicYear, term: yearNum },
        orderBy: { status: 'asc' },
      })
      return res.json(invoices.map((inv) => ({
        studentId: inv.studentId, academicYear: inv.academicYear, term: inv.term,
        total: Number(inv.totalAmount), paid: Number(inv.paidAmount), balance: Number(inv.balance),
        status: inv.status, dueDate: inv.dueDate,
      })))
    }
    if (type === 'outstanding_balances') {
      const overdue = await prisma.invoice.findMany({
        where: { academicYear, term: yearNum, status: { in: ['UNPAID', 'PARTIAL', 'OVERDUE'] } },
        orderBy: { balance: 'desc' },
      })
      return res.json(overdue.map((inv) => ({
        studentId: inv.studentId, term: inv.term, balance: Number(inv.balance),
        status: inv.status, dueDate: inv.dueDate,
      })))
    }
    if (type === 'expense_breakdown') {
      const expenses = await prisma.expense.findMany({
        where: { academicYear, term: yearNum },
        orderBy: [{ category: 'asc' }, { incurredAt: 'desc' }],
      })
      return res.json(expenses.map((e) => ({
        category: e.category, description: e.description, amount: Number(e.amount),
        date: e.incurredAt, status: e.status,
      })))
    }
    if (type === 'budget_vs_actual') return res.json(await budgetReportRows(academicYear, term))
    if (type === 'statutory_remittances') return res.json(await remittanceReportRows(academicYear))
    // payroll_summary — uses calendar year, not academicYear/term
    const runs = await prisma.payrollRun.findMany({
      where: { year: Number(academicYear.slice(0, 4)) },
      orderBy: { month: 'asc' },
    })
    return res.json(runs.map((r) => ({
      month: new Date(r.year, r.month - 1).toLocaleString('en', { month: 'long' }),
      totalGross: Number(r.totalGross), totalNet: Number(r.totalNet),
      status: r.status, runDate: r.completedAt,
    })))
  }
)
// ── BUDGET WINDOWS (R22 — additive; does not touch existing Budget/Expense routes above) ──
// finance.manageBudgetWindows — POST/status-change. Viewing a window's status feeds
// procurementService.createPurchaseRequisition's budgetWindowId flow; kept here rather
// than a new router since it's a Finance-owned concept the UI already expects at
// /finances/budget-windows.

// Readable by anyone who can view budgets OR raise a requisition: requesters
// (academic/hr) need to see which windows are open to raise one under.
financesRouter.get('/budget-windows', verifyAuth, requireFinancePermission('budgetWindow.view'),
  async (req, res) => {
    const { academicYear, status } = req.query as { academicYear?: string; status?: string }
    return res.json(await budgetWindowService.listBudgetWindows({ academicYear, status }))
  })

financesRouter.post('/budget-windows', verifyAuth, requireFinancePermission('budgetWindow.manage'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const parsed = CreateBudgetWindowSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.status(201).json(await budgetWindowService.createBudgetWindow(parsed.data, req.user.uid, req.user.role))
  })

// Generic transition (DRAFT/OPEN/REVIEW/CLOSED/ARCHIVED). /open and /close stay for compatibility.
financesRouter.post('/budget-windows/:id/status', verifyAuth, requireFinancePermission('budgetWindow.manage'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id
    if (!id) return res.status(400).json({ error: 'Budget window id is required.' })
    const parsed = SetBudgetWindowStatusSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.json(await budgetWindowService.setBudgetWindowStatus(id, parsed.data.status, req.user.uid, req.user.role))
  })

financesRouter.post('/budget-windows/:id/open', verifyAuth, requireFinancePermission('budgetWindow.manage'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id
    if (!id) return res.status(400).json({ error: 'Budget window id is required.' })
    return res.json(await budgetWindowService.setBudgetWindowStatus(id, 'OPEN', req.user.uid, req.user.role))
  })

financesRouter.post('/budget-windows/:id/close', verifyAuth, requireFinancePermission('budgetWindow.manage'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id
    if (!id) return res.status(400).json({ error: 'Budget window id is required.' })
    return res.json(await budgetWindowService.setBudgetWindowStatus(id, 'CLOSED', req.user.uid, req.user.role))
  })
