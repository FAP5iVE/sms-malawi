/**
 * packages/shared/schemas/finance.ts
 *
 * [CHANGE TYPE]: MAJOR REWRITE
 * [PURPOSE]: Foundation for the Invoice Entry & Allocation / Bulk Invoice
 *   Generator / Finance Fee Structure / Settings & Fee Catalog / Student
 *   Portal Statement redesign (see apps/web/prisma/schema.prisma's
 *   2026-09-05 schema extension for the matching data-model change):
 *     1. PaymentMethodSchema gains AIRTEL_MONEY / TNM_MPAMBA / POS_CARD.
 *     2. FeeCategorySchema / FeeScheduleSchema / FeeCommitmentStatusSchema
 *        — new enums matching the Prisma additions of the same name.
 *     3. CreateFeeStructureSchema now validates the full fee-catalog shape
 *        (code, category, mandatory, schedule, description) instead of
 *        just name/amount/classId/academicYear/term.
 *     4. UpdateFeeStructureSchema — partial update, used both for editing
 *        a catalog entry's rate/metadata and for the archive/restore
 *        toggle (isActive).
 *     5. CreateStudentFeeCommitmentSchema / UpdateStudentFeeCommitmentSchema
 *        — the Finance Fee Structure workstation's "Edit Add-on
 *        Commitments" action.
 *     6. BulkGenerateInvoicesSchema — formalises what the Bulk Invoice
 *        Generator actually submits (previously the route accepted raw,
 *        unvalidated req.body fields — see finances.ts's POST
 *        /invoices/bulk-generate). The four accounting-rule checkboxes on
 *        that screen (mandatory levies / enrolled optional services /
 *        scholarship & staff discounts / prior advance credit) map
 *        directly to boolean options here; "carry forward prior arrears"
 *        is a report-only figure (each term's Invoice is its own row —
 *        see bulkInvoiceService.ts) and is not one of these flags.
 *     7. AddInvoiceLineItemSchema — lets the bursar append one more fee
 *        type to an EXISTING invoice (the Invoice Entry screen's "+ Add a
 *        line" affordance when a student already has an invoice this
 *        term), distinct from GenerateInvoiceSchema which only applies to
 *        an invoice's initial creation.
 * [DEPENDS ON]: apps/web/prisma/schema.prisma (FeeCategory, FeeSchedule,
 *   FeeCommitmentStatus, PaymentMethod, FeeStructure.code/category/
 *   mandatory/schedule/description, StudentFeeCommitment)
 */
import { z } from 'zod'
import { SPONSOR_TYPES } from '../constants/malawi/demographics'
import { ACCOUNT_CODE_PATTERN, ACCOUNT_MAPPING_KEYS, LEDGER_ACCOUNT_TYPES, STATEMENT_SECTIONS } from '../constants/chartOfAccounts'

// ─── MONEY INPUT ──────────────────────────────────────────
// [CHANGE TYPE]: ADDITION. Finance Hardening Plan P1-01 (X-15, D-11).
// One validator for every amount a person or client can submit: a finite number
// with at most 2 decimal places and an upper bound. Before this, each schema used
// `z.number().positive()`, so 100.456 or 0.1 + 0.2 passed and was rounded later by
// whichever service touched it first. The check uses the number's own text, so it
// agrees with `money()` in apps/web/src/lib/money.ts (this package cannot import it).
// The upper bound defaults to the largest value a Decimal(12,2) column holds; the
// plan (Part 3 §2.1) wants it to come from settings, which a shared schema cannot
// read, so a caller with a lower business limit passes `max`.
export const MONEY_MAX = 9_999_999_999.99

const TWO_DECIMAL_PLACES = /^-?\d+(\.\d{1,2})?$/

export function hasAtMostTwoDecimals(n: number): boolean {
  return Number.isFinite(n) && TWO_DECIMAL_PLACES.test(String(n))
}

export function moneyInput(
  opts: { min?: number; max?: number; allowZero?: boolean; label?: string } = {},
) {
  const { min, max = MONEY_MAX, allowZero = false, label = 'Amount' } = opts
  let schema: z.ZodType<number, z.ZodTypeDef, number> = z
    .number({ invalid_type_error: `${label} must be a number` })
    .refine(Number.isFinite, `${label} must be a finite number`)
    .refine(hasAtMostTwoDecimals, `${label} cannot have more than 2 decimal places`)
  schema = allowZero
    ? schema.refine((n) => n >= 0, `${label} cannot be negative`)
    : schema.refine((n) => n > 0, `${label} must be positive`)
  if (min !== undefined) schema = schema.refine((n) => n >= min, `${label} must be at least ${min}`)
  return schema.refine((n) => n <= max, `${label} cannot be more than ${max.toLocaleString('en-US')}`)
}

export const PaymentMethodSchema = z.enum([
  'CASH',
  'BANK_TRANSFER',
  'MOBILE_MONEY',
  'CHEQUE',
  'AIRTEL_MONEY',
  'TNM_MPAMBA',
  'POS_CARD',
])

export const ExpenseCategorySchema = z.enum([
  'SALARIES',
  'UTILITIES',
  'MAINTENANCE',
  'PROCUREMENT',
  'LIBRARY',
  'TRANSPORT',
  'MISCELLANEOUS',
])

// ─── FEE CATALOG ──────────────────────────────────────────
export const FeeCategorySchema = z.enum([
  'TUITION',
  'TRANSPORT',
  'UNIFORM',
  'BOARDING',
  'LEVY',
  'ACTIVITY',
  'OTHER',
])

export const FeeScheduleSchema = z.enum(['PER_TERM', 'ANNUAL', 'ONE_TIME'])

export const FeeCommitmentStatusSchema = z.enum(['COMMITTED', 'WAIVED'])

// [PRODUCTION FIX] Full rewrite — previously just name/amount/classId/
// academicYear/term. The Settings & Fee Catalog screen needs the full
// accounting-metadata shape: a stable code, a category for grouping/
// badges, whether it's mandatory or an optional enrolled add-on, and its
// billing schedule. `code` is validated as uppercase-alnum-plus-hyphen so
// it reads consistently in tables ("TUI-01") regardless of how it was
// typed.
/** The revenue keys a fee item may name (P2-02: FeeStructure.revenueMappingKey). */
export const FeeRevenueMappingKeySchema = z.enum(
  ACCOUNT_MAPPING_KEYS.filter((k) => k.startsWith('REVENUE.FEE.')) as [string, ...string[]],
)

export const CreateFeeStructureSchema = z.object({
  name: z.string().min(1),
  code: z
    .string()
    .min(1)
    .max(20)
    .regex(/^[A-Za-z0-9-]+$/, 'Use letters, numbers, and hyphens only')
    .transform((v) => v.toUpperCase()),
  category: FeeCategorySchema,
  amount: moneyInput(),
  mandatory: z.boolean(),
  schedule: FeeScheduleSchema,
  description: z.string().max(500).optional(),
  classId: z.string().optional(),
  academicYear: z.string().regex(/^\d{4}\/\d{4}$/),
  term: z.number().int().min(1).max(3).optional(),
  // [P2-02] Empty = the revenue key of the category. Read by invoice generation since P3-02 (the line keeps a copy).
  revenueMappingKey: FeeRevenueMappingKeySchema.nullable().optional(),
})

// Partial update — every field optional, plus the archive/restore toggle.
// A fee's `code`/`academicYear` pairing is what invoices already reference
// by name at generation time (InvoiceLineItem.feeStructureId is kept for
// reference only — see schema.prisma), so archiving never touches
// existing invoices or line items; it only removes the entry from new
// line-item pickers (feeService's active-only queries).
export const UpdateFeeStructureSchema = z.object({
  name: z.string().min(1).optional(),
  code: z
    .string()
    .min(1)
    .max(20)
    .regex(/^[A-Za-z0-9-]+$/, 'Use letters, numbers, and hyphens only')
    .transform((v) => v.toUpperCase())
    .optional(),
  category: FeeCategorySchema.optional(),
  amount: moneyInput().optional(),
  mandatory: z.boolean().optional(),
  schedule: FeeScheduleSchema.optional(),
  description: z.string().max(500).optional(),
  classId: z.string().nullable().optional(),
  term: z.number().int().min(1).max(3).nullable().optional(),
  isActive: z.boolean().optional(),
  revenueMappingKey: FeeRevenueMappingKeySchema.nullable().optional(),
})

// ─── STUDENT FEE COMMITMENTS (enrolled add-ons) ──────────
// A student opting into (or being waived from) an OPTIONAL fee type for a
// given academic year — see StudentFeeCommitment in schema.prisma. Only
// meaningful for a `mandatory: false` FeeStructure; mandatory fees apply
// to every student in the relevant class/term automatically and never
// need a commitment row.
export const CreateStudentFeeCommitmentSchema = z.object({
  studentId: z.string().min(1),
  feeStructureId: z.string().min(1),
  academicYear: z.string().regex(/^\d{4}\/\d{4}$/),
  notes: z.string().max(300).optional(),
})

export const UpdateStudentFeeCommitmentSchema = z.object({
  status: FeeCommitmentStatusSchema,
  notes: z.string().max(300).optional(),
})

// ─── RECORD PAYMENT ──────────────────────────────────────
// [PRODUCTION FIX] A payment now allocates across the invoice's fee-type
// line items instead of being one undifferentiated amount against the
// whole invoice -- see InvoiceLineItem/PaymentAllocation/StudentCredit in
// schema.prisma and feeService.recordPayment() for the full accounting
// model this supports (per-fee-type balances, and overpayment on any one
// fee type becoming a credit rather than an invalid negative balance).
export const PaymentAllocationSchema = z.object({
  lineItemId: z.string().min(1),
  amount: moneyInput({ label: 'Allocation amount' }),
})

export const RecordPaymentSchema = z.object({
  invoiceId: z.string().min(1),
  amount: moneyInput(),
  method: PaymentMethodSchema,
  reference: z.string().optional(),
  notes: z.string().optional(),
  allocations: z.array(PaymentAllocationSchema).min(1, 'Allocate this payment to at least one fee.')
    // [P1-13 review] Two rows for one fee would each be checked against the same balance and then both applied.
    .refine((rows) => new Set(rows.map((r) => r.lineItemId)).size === rows.length, {
      message: 'Each fee can be allocated only once. Combine the amounts into one row.',
    }),
  // Set true only on a resubmission after the user has seen and confirmed
  // an overpayment warning (see feeService.recordPayment()'s
  // OverpaymentConfirmationRequired error) -- the first submission always
  // omits or leaves this false so the warning is never silently skipped.
  confirmOverpayment: z.boolean().optional().default(false),
})

// ─── GENERATE INVOICE ────────────────────────────────────
// [PRODUCTION FIX] Replaced the old single-lump-sum model -- an invoice now
// covers one or more specific fee types (School Fee, Transport, Uniform,
// ...), each sourced from an actual active FeeStructure row rather than
// blindly summing every fee structure that happens to apply to the
// student's class/term. dueDate removed entirely: it was a free-typed date
// with no real meaning in this system (no per-invoice payment terms are
// negotiated) -- feeService.generateInvoice() now sets it automatically
// (net-30 from generation) rather than asking for a manual, arbitrary value.
export const GenerateInvoiceSchema = z.object({
  studentId: z.string().min(1),
  academicYear: z.string().regex(/^\d{4}\/\d{4}$/),
  term: z.number().int().min(1).max(3),
  feeStructureIds: z.array(z.string().min(1)).min(1, 'Select at least one fee type.'),
  // Manual, additional discount on top of whatever an active scholarship
  // already applies -- for one-off cases (a hardship waiver, a goodwill
  // adjustment) that aren't modeled as a Scholarship record.
  // feeService.generateInvoice() adds it to the scholarship discount if
  // both are present, and distributes the total discount proportionally
  // across the selected fee types' line items.
  manualDiscount: z.number().min(0).optional(),
})

// [NEW] Append one more fee type to an EXISTING invoice — the Invoice
// Entry screen's "+ Add a line" affordance for a student who already has
// an invoice this term (e.g. they join Transport partway through the
// term). Distinct from GenerateInvoiceSchema, which only ever applies at
// an invoice's initial creation. See feeService.addInvoiceLineItem().
export const AddInvoiceLineItemSchema = z.object({
  invoiceId: z.string().min(1),
  feeStructureId: z.string().min(1),
})

// ─── BULK INVOICE GENERATOR ──────────────────────────────
// [NEW] Formalises the Bulk Invoice Generator's batch-run request — see
// bulkInvoiceService.bulkGenerateInvoices(). Each boolean option maps
// directly to one of the screen's "Accounting Rules & Fee Automation"
// checkboxes; `studentIds` narrows the run to the roster rows the person
// actually left checked in the dry-run preview (omit to run against every
// eligible student in the chosen cohort).
export const BulkGenerateInvoicesSchema = z.object({
  classId: z.union([z.literal('ALL'), z.string().min(1)]),
  academicYear: z.string().regex(/^\d{4}\/\d{4}$/),
  term: z.number().int().min(1).max(3),
  includeMandatory: z.boolean().default(true),
  includeEnrolledOptional: z.boolean().default(true),
  applyScholarships: z.boolean().default(true),
  consumeAdvanceCredit: z.boolean().default(true),
  // [Issue 6] Bounded: one request may not name an unlimited id list.
  studentIds: z.array(z.string().min(1)).max(2000, 'A single run may name at most 2000 students.').optional(),
  // true = compute and return the roster preview (projected totals,
  // scholarship/credit/arrears figures) without creating anything --
  // the "PRE-EXECUTION DRY RUN ROSTER" step. false = actually create the
  // invoices. See bulkInvoiceService.bulkGenerateInvoices().
  dryRun: z.boolean().default(false),
})

// ─── EXPENSE ─────────────────────────────────────────────
export const CreateExpenseSchema = z.object({
  category: ExpenseCategorySchema,
  description: z.string().min(1),
  amount: moneyInput(),
  academicYear: z.string().regex(/^\d{4}\/\d{4}$/),
  term: z.number().int().min(1).max(3),
  incurredAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})

// [P1-08] paidImmediately: already paid (Cash) or still owed (Accounts Payable). Omitted means paid.
// budgetOverrideReason: High Rank's reason for approving an expense that no budget covers.
export const ApproveExpenseSchema = z.object({
  paidImmediately: z.boolean().optional(),
  budgetOverrideReason: z.string().trim().min(1).max(500).optional(),
})

// ─── SCHOLARSHIP ─────────────────────────────────────────
export const CreateScholarshipSchema = z.object({
  name: z.string().min(1),
  studentId: z.string().min(1),
  discountType: z.enum(['PERCENTAGE', 'FIXED_AMOUNT']),
  value: z.number().positive(),
  academicYear: z.string().regex(/^\d{4}\/\d{4}$/),
  notes: z.string().optional(),
  // Who funds it. Optional: informational only, no effect on invoice maths.
  sponsorType: z.enum(SPONSOR_TYPES).optional(),
  sponsorName: z.string().trim().max(150).optional(),
})

// ─── INSTALLMENT PLAN ────────────────────────────────────
export const InstallmentFrequencySchema = z.enum(['MONTHLY', 'TERM_WISE'])

export const CreateInstallmentPlanSchema = z.object({
  frequency: InstallmentFrequencySchema,
  count: z.number().int().min(1, 'count must be at least 1'),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})

// ─── BUDGET ──────────────────────────────────────────────
export const CreateBudgetSchema = z.object({
  academicYear: z.string().regex(/^\d{4}\/\d{4}$/),
  term: z.number().int().min(1).max(3).optional(),
  department: z.string().min(1),
  // [R14] Was z.string().min(1) — free text, accepting any value at all.
  // Prisma's Budget.category is now the ExpenseCategory enum (the same one
  // Expense.category has always used), so this schema must validate against
  // it too: a budget whose category is not a real ExpenseCategory member can
  // never join to an expense, which is exactly the defect R14 fixes.
  category: ExpenseCategorySchema,
  allocated: z.number().positive(),
  description: z.string().optional(),
  /** Optional: the budget window this allocation was raised under (same academic year). */
  budgetWindowId: z.string().optional(),
})

/** A change to an existing budget line. `reason` is needed when the amount of an approved line changes. */
export const UpdateBudgetSchema = z.object({
  allocated: z.number().positive().optional(),
  description: z.string().max(500).optional(),
  reason: z.string().max(500).optional(),
})

// ─── LIBRARY FINE ────────────────────────────────────────
// [R21] studentId is now optional and staffId added alongside it — a
// manually-assessed fine (damage/loss, "+ Assess Fine" in the Library
// Reports & Fines ledger) needs to support a staff borrower exactly like
// library.ts's issueBorrowing()/returnBook() already do; the previous
// studentId-only shape made staff fines impossible to record here.
export const CreateLibraryFineSchema = z.object({
  // nullish, not optional: an API borrowing carries `studentId: null` for a staff
  // loan (and `staffId: null` for a student loan), and JSON keeps those nulls.
  studentId: z.string().min(1).nullish(),
  staffId:   z.string().min(1).nullish(),
  bookTitle: z.string().min(1),
  amount:    moneyInput(),
  reason:    z.string().min(1),
  kind:      z.enum(['LATE', 'DAMAGED', 'LOST', 'OTHER']).optional(),   // omitted → the column default, OTHER
}).refine((data) => !!data.studentId !== !!data.staffId, {
  // [P6-01] CHK-12: one fine is owed by one person.
  message: 'Name a student or a staff member, not both.',
  path: ['studentId'],
})

/** [P6-02] Finance takes a library fine at the counter (POST /finances/library-fines/:id/payments). */
export const ReceiveLibraryFinePaymentSchema = z.object({
  /** Left out: the whole outstanding amount. */
  amount:             moneyInput().optional(),
  method:             PaymentMethodSchema,
  financialAccountId: z.string().min(1),
  /** Required unless the method is CASH (the server says so). */
  reference:          z.string().trim().max(100).nullish(),
  /** A school day, YYYY-MM-DD. Left out: today. */
  paidAt:             z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD.').optional(),
  evidenceKey:        z.string().max(300).nullish(),
})
export type ReceiveLibraryFinePaymentInput = z.infer<typeof ReceiveLibraryFinePaymentSchema>

/** [P6-02] The reason given when asking for, or refusing, the reversal of a fine payment. */
export const FinePaymentReversalReasonSchema = z.object({ reason: z.string().trim().min(3).max(500) })

/** [P6-01] SM-12: the fine statuses on which money is still owed. */
export const OPEN_FINE_STATUSES = ['PENDING', 'PARTIALLY_PAID'] as const

/** What is still owed on a fine. Worked in tambala, so two decimals never drift. */
export function fineOutstanding(fine: { status: string; amount: unknown; amountPaid?: unknown }): number {
  if (!(OPEN_FINE_STATUSES as readonly string[]).includes(fine.status)) return 0
  return (Math.round(Number(fine.amount) * 100) - Math.round(Number(fine.amountPaid ?? 0) * 100)) / 100
}

// ─── POSTING EXCEPTIONS (Finance Hardening Plan P1-07) ───
export const PostingExceptionStatusSchema = z.enum(['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'ACCEPTED'])

export const PostingExceptionQuerySchema = z.object({
  /** Omit for the unresolved ones (open and acknowledged). */
  status: PostingExceptionStatusSchema.optional(),
  limit:  z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
})

export const ResolvePostingExceptionSchema = z.object({
  note:   z.string().trim().min(1, 'Say what was done about this item.').max(1000),
  /** Leave the problem as it is for good: later checks will not list it again. */
  accept: z.boolean().optional(),
})

// ─── CHART OF ACCOUNTS  [P2-01] ──────────────────────────
export const LedgerAccountTypeSchema = z.enum(LEDGER_ACCOUNT_TYPES)
export const StatementSectionSchema  = z.enum(STATEMENT_SECTIONS)

export const ChartAccountQuerySchema = z.object({
  type:            LedgerAccountTypeSchema.optional(),
  section:         StatementSectionSchema.optional(),
  includeInactive: z.enum(['true', 'false']).optional(),
  search:          z.string().trim().max(60).optional(),
})

export const CreateChartAccountSchema = z.object({
  code:             z.string().trim().regex(ACCOUNT_CODE_PATTERN, 'An account code is four digits, starting 1 to 5.'),
  name:             z.string().trim().min(1, 'Give the account a name.').max(120),
  type:             LedgerAccountTypeSchema,
  statementSection: StatementSectionSchema,
  category:         z.string().trim().max(80).nullable().optional(),
  isPostable:       z.boolean().optional(),
  parentId:         z.string().trim().min(1).nullable().optional(),
})

export const UpdateChartAccountSchema = z.object({
  name:             z.string().trim().min(1).max(120).optional(),
  category:         z.string().trim().max(80).nullable().optional(),
  statementSection: StatementSectionSchema.optional(),
  isPostable:       z.boolean().optional(),
  parentId:         z.string().trim().min(1).nullable().optional(),
})

export const ChartAccountReasonSchema = z.object({
  reason: z.string().trim().min(1, 'Say why.').max(500),
})

// ─── POSTING MAP  [P2-02] ────────────────────────────────
export const AccountMappingKeySchema = z.enum(ACCOUNT_MAPPING_KEYS as [string, ...string[]])

export const ProposeAccountMappingSchema = z.object({
  key:       AccountMappingKeySchema,
  accountId: z.string().trim().min(1, 'Choose an account.'),
  reason:    z.string().trim().min(1, 'Say why the map should change.').max(500),
})

export const DecideAccountMappingSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  note:     z.string().trim().max(500).optional(),
}).refine((v) => v.decision === 'APPROVE' || (v.note ?? '').length > 0, {
  message: 'Say why the change is rejected.',
  path: ['note'],
})

// ─── PAYMENT ACCOUNTS REGISTRY  [P2-03] ──────────────────
export const FINANCIAL_ACCOUNT_CATEGORIES = ['BANK', 'MOBILE_MONEY', 'CASH', 'CLEARING'] as const
export const FinancialAccountCategorySchema = z.enum(FINANCIAL_ACCOUNT_CATEGORIES)

export const FINANCIAL_ACCOUNT_STATUSES = ['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED'] as const
export const FinancialAccountStatusSchema = z.enum(FINANCIAL_ACCOUNT_STATUSES)

export const FINANCIAL_ACCOUNT_USES = [
  'RECEIVE_STUDENT_PAYMENTS', 'RECEIVE_FINES', 'RECEIVE_SPONSOR_FUNDS', 'PAY_EXPENSES', 'PAY_SUPPLIERS',
  'PAY_PAYROLL', 'PAY_STATUTORY', 'DISBURSE_LOANS', 'TRANSFERS', 'REFUNDS',
] as const
export const FinancialAccountUseSchema = z.enum(FINANCIAL_ACCOUNT_USES)

/** What each kind of account can take or pay out. A tick-box list on the form is limited to these. */
export const METHODS_BY_FINANCIAL_CATEGORY: Record<(typeof FINANCIAL_ACCOUNT_CATEGORIES)[number], readonly z.infer<typeof PaymentMethodSchema>[]> = {
  BANK:         ['BANK_TRANSFER', 'CHEQUE', 'POS_CARD'],
  MOBILE_MONEY: ['MOBILE_MONEY', 'AIRTEL_MONEY', 'TNM_MPAMBA'],
  CASH:         ['CASH'],
  CLEARING:     ['BANK_TRANSFER', 'CHEQUE', 'POS_CARD', 'MOBILE_MONEY', 'AIRTEL_MONEY', 'TNM_MPAMBA'], // [P7-01] cheques in clearing (OQ-13)
}

/** Uses that send money OUT of the account; the rest bring money in. */
export const OUTGOING_FINANCIAL_ACCOUNT_USES: readonly z.infer<typeof FinancialAccountUseSchema>[] = [
  'PAY_EXPENSES', 'PAY_SUPPLIERS', 'PAY_PAYROLL', 'PAY_STATUTORY', 'DISBURSE_LOANS', 'REFUNDS',
]

const OptionalText = (max: number) => z.string().trim().max(max).nullable().optional()

/** A fee the provider takes, e.g. 1.5% or a flat MWK 500. Only recorded now; reconciliation (P7) uses it. */
export const ExpectedFeeRuleSchema = z.object({
  percent:    z.number().min(0).max(100).optional(),
  flatAmount: z.number().min(0).max(1_000_000_000).optional(),
  note:       z.string().trim().max(200).optional(),
}).strict()

/** Where the ledger balance of the new account lives: a fresh ledger account in the right range, or one already on the chart. */
export const FinancialAccountLedgerChoiceSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('create') }),
  z.object({ mode: z.literal('existing'), ledgerAccountId: z.string().trim().min(1, 'Choose a ledger account.') }),
])

const FinancialAccountDetailFields = {
  displayName:            z.string().trim().min(1, 'Give the account a name.').max(120),
  providerName:           OptionalText(120),
  providerId:             z.string().trim().min(1).nullable().optional(),
  registeredName:         OptionalText(160),
  /** Write-only. Stored encrypted; reads give the last four digits only. */
  accountNumber:          z.string().trim().min(1).max(60).optional(),
  branch:                 OptionalText(120),
  custodianStaffId:       z.string().trim().min(1).nullable().optional(),
  location:               OptionalText(160),
  currency:               z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code, e.g. MWK.').optional(),
  purpose:                OptionalText(200),
  description:            OptionalText(1000),
  supportedMethods:       z.array(PaymentMethodSchema).max(8).optional(),
  allowedUses:            z.array(FinancialAccountUseSchema).max(FINANCIAL_ACCOUNT_USES.length).optional(),
  settlementAccountId:    z.string().trim().min(1).nullable().optional(),
  settlementDelayDays:    z.number().int().min(0).max(60).nullable().optional(),
  expectedFeeRule:        ExpectedFeeRuleSchema.nullable().optional(),
  requiresReconciliation: z.boolean().optional(),
  openingBalanceDate:     z.coerce.date().nullable().optional(),
}

export const CreateFinancialAccountSchema = z.object({
  category: FinancialAccountCategorySchema,
  ...FinancialAccountDetailFields,
  ledger:   FinancialAccountLedgerChoiceSchema.default({ mode: 'create' }),
})

/** Every field optional. `ledgerAccountId` moves the account to another ledger account (a sensitive change). */
export const UpdateFinancialAccountSchema = z.object({
  ...FinancialAccountDetailFields,
  displayName:     FinancialAccountDetailFields.displayName.optional(),
  ledgerAccountId: z.string().trim().min(1).optional(),
  reason:          z.string().trim().max(500).optional(),
})

export const FinancialAccountReasonSchema = z.object({
  reason: z.string().trim().min(1, 'Say why.').max(500),
})

export const FinancialAccountDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  note:     z.string().trim().max(500).optional(),
}).refine((v) => v.decision === 'APPROVE' || (v.note ?? '').length > 0, {
  message: 'Say why this is rejected.',
  path: ['note'],
})

export const FinancialAccountListQuerySchema = z.object({
  category: FinancialAccountCategorySchema.optional(),
  status:   FinancialAccountStatusSchema.optional(),
  q:        z.string().trim().max(80).optional(),
})

/** The pick-list a payment screen reads. `use` is the workflow ("RECEIVE_STUDENT_PAYMENTS"), `method` how the money moves. */
export const SelectableFinancialAccountsQuerySchema = z.object({
  use:      FinancialAccountUseSchema,
  method:   PaymentMethodSchema.optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('MWK'),
  /** [I-509] Money coming back on a use that normally pays out, so a cheque is offered the clearing account. */
  incoming: z.enum(['1']).transform(() => true).optional(),
})

export const CheckFinancialAccountDuplicateSchema = z.object({
  category:      z.enum(['BANK', 'MOBILE_MONEY']),
  providerName:  z.string().trim().max(120).nullable().optional(),
  accountNumber: z.string().trim().min(1).max(60),
  excludeId:     z.string().trim().min(1).optional(),
})

// ─── INFERRED TYPES ──────────────────────────────────────
export type RecordPaymentInput = z.infer<typeof RecordPaymentSchema>
export type PaymentAllocationInput = z.infer<typeof PaymentAllocationSchema>
export type GenerateInvoiceInput = z.infer<typeof GenerateInvoiceSchema>
export type AddInvoiceLineItemInput = z.infer<typeof AddInvoiceLineItemSchema>
export type BulkGenerateInvoicesInput = z.infer<typeof BulkGenerateInvoicesSchema>
export type CreateExpenseInput = z.infer<typeof CreateExpenseSchema>
export type CreateFeeStructureInput = z.infer<typeof CreateFeeStructureSchema>
export type UpdateFeeStructureInput = z.infer<typeof UpdateFeeStructureSchema>
export type CreateStudentFeeCommitmentInput = z.infer<typeof CreateStudentFeeCommitmentSchema>
export type UpdateStudentFeeCommitmentInput = z.infer<typeof UpdateStudentFeeCommitmentSchema>
export type CreateScholarshipInput = z.infer<typeof CreateScholarshipSchema>
export type CreateBudgetInput = z.infer<typeof CreateBudgetSchema>
export type UpdateBudgetInput = z.infer<typeof UpdateBudgetSchema>
export type CreateInstallmentPlanInput = z.infer<typeof CreateInstallmentPlanSchema>
export type CreateLibraryFineInput = z.infer<typeof CreateLibraryFineSchema>
export type CreateChartAccountInput = z.infer<typeof CreateChartAccountSchema>
export type UpdateChartAccountInput = z.infer<typeof UpdateChartAccountSchema>
export type CreateFinancialAccountInput = z.infer<typeof CreateFinancialAccountSchema>
export type UpdateFinancialAccountInput = z.infer<typeof UpdateFinancialAccountSchema>
export type FinancialAccountCategory = z.infer<typeof FinancialAccountCategorySchema>
export type FinancialAccountStatus = z.infer<typeof FinancialAccountStatusSchema>
export type FinancialAccountUse = z.infer<typeof FinancialAccountUseSchema>

// ─── [P2-05] Financial periods ───────────────────────────────────────────────

export const GeneratePeriodsSchema = z.object({
  /** The calendar year the fiscal year starts in. */
  fiscalYear: z.number().int().min(2000).max(2100),
  /** Only while no period exists. */
  startMonth: z.number().int().min(1).max(12).optional(),
})
export type GeneratePeriodsInput = z.infer<typeof GeneratePeriodsSchema>

/** [P8-03] Closing a month: payroll accepted as unpaid, and the reason when the closer prepared work in the month. */
export const ClosePeriodSchema = z.object({
  acceptUnpaidRuns: z.array(z.object({
    runId: z.string().min(1),
    note: z.string().trim().min(5, 'Say why this payroll is left unpaid (at least 5 characters).').max(500),
  }).strict()).max(20).optional(),
  overrideReason: z.string().trim().min(5, 'Give the reason (at least 5 characters).').max(500).optional(),
}).strict()

export const ReopenPeriodSchema = z.object({
  reason: z.string().trim().min(5, 'Give the reason for reopening this month (at least 5 characters).').max(500),
}).strict()

// ─── OPENING BALANCES [P2-06] ───────────────────────────────

/** An amount as typed: up to two decimals, negative for an overdrawn bank account, never zero. */
export const OpeningBalanceAmountSchema = z
  .string()
  .trim()
  .regex(/^-?\d{1,12}(\.\d{1,2})?$/, 'Enter the balance as a number with at most two decimals, without commas.')
  .refine((value) => Number(value) !== 0, 'An account with nothing in it needs no opening balance.')

/** The text fields of the multipart request; the evidence file travels beside them as `file`. */
export const PrepareOpeningBalanceSchema = z.object({
  financialAccountId: z.string().min(1),
  asOfDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date as YYYY-MM-DD.')
    .refine((day) => {
      const date = new Date(`${day}T00:00:00.000Z`)
      return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day
    }, 'That date does not exist.'),
  amount: OpeningBalanceAmountSchema,
  note: z.string().trim().max(500).optional(),
})
export type PrepareOpeningBalanceInput = z.infer<typeof PrepareOpeningBalanceSchema>

export const OpeningBalanceDecisionSchema = z.object({
  note: z.string().trim().max(500).optional(),
})

export const OpeningBalanceListQuerySchema = z.object({ accountId: z.string().min(1) })


// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// [P3] Receivables: accrual, payments v2, credits, refunds, sponsors (Finance Hardening Plan, phase P3).
// Everything P3 adds to this file is in this block, at the end.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════

// ─── [P3-03] Payment v2 ──────────────────────────────────────

/** Methods for which the reference field is not required (the cash-office receipt number is welcome but optional). */
export const METHODS_WITHOUT_REQUIRED_REFERENCE = ['CASH'] as const

export const PaymentEvidenceKindSchema = z.enum(['RECEIPT', 'BANK_SLIP', 'MOBILE_MONEY_SMS', 'OTHER'])

export const RecordPaymentV2Schema = z
  .object({
    invoiceId: z.string().min(1),
    amount: moneyInput(),
    method: PaymentMethodSchema.refine((m) => m !== 'MOBILE_MONEY', {
      message: 'Choose Airtel Money or TNM Mpamba. The general "Mobile money" method is no longer used for new payments.',
    }),
    /** The real account that received the money (a payment account from the registry). */
    financialAccountId: z.string().min(1, 'Choose the account that received the money.'),
    /** Bank slip number, provider transaction ID, RRN... Required unless the payment is cash. */
    reference: z.string().trim().max(100).optional(),
    /** The day the money arrived (YYYY-MM-DD). Not in the future. */
    paidAt: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date as YYYY-MM-DD.')
      .optional(),
    payerName: z.string().trim().max(120).optional(),
    /** Method-specific particulars, e.g. { drawerBank: "NBM" } for a cheque. Short text values only. */
    methodDetails: z.record(z.string().max(40), z.string().max(200)).optional(),
    notes: z.string().trim().max(500).optional(),
    /** Left out: the payment is spread over the invoice's fees in order, oldest first. */
    allocations: z
      .array(PaymentAllocationSchema)
      .min(1)
      .refine((rows) => new Set(rows.map((r) => r.lineItemId)).size === rows.length, {
        message: 'Each fee can be allocated only once. Combine the amounts into one row.',
      })
      .optional(),
    /** Set true only after the person has seen the overpayment warning. */
    confirmOverpayment: z.boolean().optional().default(false),
    /** Set true only after the person has seen the "looks like the payment just recorded" warning. */
    confirmPossibleDuplicate: z.boolean().optional().default(false),
    /** Files already uploaded to the finance evidence area. */
    evidence: z
      .array(z.object({ fileId: z.string().min(1), kind: PaymentEvidenceKindSchema }))
      .max(5)
      .optional(),
  })
  .superRefine((value, ctx) => {
    const needsReference = !(METHODS_WITHOUT_REQUIRED_REFERENCE as readonly string[]).includes(value.method)
    if (needsReference && !value.reference) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reference'],
        message: 'Enter the reference of this payment (slip number or transaction ID).',
      })
    }
  })

export type RecordPaymentV2Input = z.infer<typeof RecordPaymentV2Schema>

// ─── [P3-04] Student credit ──────────────────────────────────

/** Apply the student's open credit to one invoice. `amount` left out: as much as the invoice still owes. */
export const ApplyCreditSchema = z.object({
  amount: moneyInput().optional(),
})
export type ApplyCreditInput = z.infer<typeof ApplyCreditSchema>

// ─── [P3-06] Reversal, void, credit note ─────────────────────

/** Why a payment is being reversed or an invoice voided. The service trims it and checks the length. */
export const ReversalRequestSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  /** [P3-F1] Also pay the money back to the payer once the reversal is approved. */
  refund: z.object({
    method: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE', 'AIRTEL_MONEY', 'TNM_MPAMBA']),
    financialAccountId: z.string().min(1),
  }).optional(),
})
export type ReversalRequestInput = z.infer<typeof ReversalRequestSchema>

/** A payment reversal request may carry the files that back it (uploaded to the finance evidence area first). */
export const PaymentReversalRequestSchema = ReversalRequestSchema.extend({
  evidence: z.array(z.object({ fileId: z.string().min(1), kind: z.enum(['RECEIPT', 'BANK_SLIP', 'MOBILE_MONEY_SMS', 'OTHER']) })).max(5).optional(),
})

/** Reduce one fee on an invoice. `amount` is a positive number; the credit note itself is stored negative. */
export const CreditNoteRequestSchema = z.object({
  lineItemId: z.string().min(1),
  amount: moneyInput(),
  reason: z.string().trim().min(1).max(500),
})
export type CreditNoteRequestInput = z.infer<typeof CreditNoteRequestSchema>


// ─── [P3-07] Refunds ─────────────────────────────────────────

/** How a refund can be paid out. The old combined MOBILE_MONEY value is not offered for new records. */
export const REFUND_METHODS = ['CASH', 'BANK_TRANSFER', 'CHEQUE', 'AIRTEL_MONEY', 'TNM_MPAMBA'] as const

/** Ask to give some of a student's credit back. Which account pays and by what method is chosen now and confirmed when paying. */
export const RequestRefundSchema = z.object({
  studentCreditId: z.string().min(1),
  amount: moneyInput(),
  method: z.enum(REFUND_METHODS),
  financialAccountId: z.string().min(1),
  reason: z.string().trim().min(1).max(500),
})
export type RequestRefundInput = z.infer<typeof RequestRefundSchema>

export const RefundDecisionSchema = z.object({
  notes: z.string().trim().max(500).optional(),
})

/** Pay an approved refund. The account and method may be changed to what was actually used. */
export const PayRefundSchema = z.object({
  reference: z.string().trim().max(120).optional(),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  financialAccountId: z.string().min(1).optional(),
  method: z.enum(REFUND_METHODS).optional(),
})
export type PayRefundInput = z.infer<typeof PayRefundSchema>

// [P3-F3] Giving a sponsor's advance back.
export const RequestSponsorRefundSchema = z.object({
  sponsorPaymentId: z.string().min(1),
  amount: moneyInput(),
  method: z.enum(REFUND_METHODS),
  financialAccountId: z.string().min(1),
  reason: z.string().trim().min(1).max(500),
})
export type RequestSponsorRefundInput = z.infer<typeof RequestSponsorRefundSchema>

// ─── [P3-08] Scholarships with approval, and sponsors ────────────────────────

const DAY_STRING = /^\d{4}-\d{2}-\d{2}$/

/** A new award when finance.v2.receivables is on: starts as a draft. A sponsor-funded award names its sponsor. */
export const CreateScholarshipV2Schema = CreateScholarshipSchema
  .omit({ sponsorType: true, sponsorName: true })
  .extend({
    fundingType: z.enum(['SCHOOL', 'SPONSOR']).default('SCHOOL'),
    sponsorId: z.string().min(1).optional(),
    endsAt: z.string().regex(DAY_STRING).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.discountType === 'PERCENTAGE' && v.value > 100) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'A percentage award cannot be more than 100.' })
    }
    if (v.fundingType === 'SPONSOR' && !v.sponsorId) {
      ctx.addIssue({ code: 'custom', path: ['sponsorId'], message: 'Choose the sponsor who pays for this award.' })
    }
    if (v.fundingType === 'SCHOOL' && v.sponsorId) {
      ctx.addIssue({ code: 'custom', path: ['sponsorId'], message: 'A school-funded award has no sponsor.' })
    }
  })

export const ScholarshipDecisionSchema = z.object({ notes: z.string().trim().max(500).optional() })
export const EndScholarshipSchema = z.object({ reason: z.string().trim().min(5).max(500) })

export const SponsorSchema = z.object({
  name: z.string().trim().min(1).max(150),
  type: z.enum(SPONSOR_TYPES),
  contactName: z.string().trim().max(150).optional(),
  contactPhone: z.string().trim().max(40).optional(),
  contactEmail: z.string().trim().email().max(150).optional(),
  notes: z.string().trim().max(500).optional(),
})
export const UpdateSponsorSchema = SponsorSchema.partial().extend({ isActive: z.boolean().optional() })

export const SponsorAllocationSchema = z.object({ chargeId: z.string().min(1), amount: z.number().positive() })

/** Money a sponsor sent. Without `allocations` it settles the oldest open charges first; any rest waits as an advance. */
export const RecordSponsorPaymentSchema = z.object({
  amount: z.number().positive(),
  method: z.enum(REFUND_METHODS),
  financialAccountId: z.string().min(1),
  reference: z.string().trim().max(120).optional(),
  paidAt: z.string().regex(DAY_STRING).optional(),
  notes: z.string().trim().max(500).optional(),
  allocations: z.array(SponsorAllocationSchema).max(100).optional(),
})
/** Later use of money a sponsor sent in advance. */
export const AllocateSponsorPaymentSchema = z.object({ allocations: z.array(SponsorAllocationSchema).min(1).max(100) })

export type CreateScholarshipV2Input = z.infer<typeof CreateScholarshipV2Schema>
export type SponsorInput = z.infer<typeof SponsorSchema>
export type UpdateSponsorInput = z.infer<typeof UpdateSponsorSchema>
export type RecordSponsorPaymentInput = z.infer<typeof RecordSponsorPaymentSchema>

// ─── [P4] Spending, budgets, procurement. New schemas are appended in this one block. ───────────────────────

/** [P4-01] One budget line's share of an approved expense. */
export const ExpenseBudgetShareSchema = z.object({
  budgetId: z.string().min(1),
  amount: moneyInput(),
})

/**
 * [P4-01] Approving an expense: the old fields, plus the budget line(s) charged. The shares must add up to the expense
 * (the server checks). Without `allocations` the budget line named on the expense, or the one matching line, is used.
 */
export const ApproveExpenseWithAllocationsSchema = ApproveExpenseSchema.extend({
  allocations: z.array(ExpenseBudgetShareSchema).min(1).max(10).optional(),
})
export type ApproveExpenseWithAllocationsInput = z.infer<typeof ApproveExpenseWithAllocationsSchema>

/** [P4-01] Rejecting a submitted budget line needs a reason. */
export const RejectBudgetSchema = z.object({
  reason: z.string().trim().min(1, 'Give a reason.').max(500),
})

/**
 * [P4-02] Recording an expense: the old fields plus the budget line, who is owed and the no-purchase-order (emergency) route.
 * The server builds the row from these fields only; nothing else in the request body reaches the database.
 */
export const CreateExpenseV2Schema = CreateExpenseSchema.extend({
  budgetId: z.string().min(1).optional(),
  supplierId: z.string().min(1).optional(),
  payeeName: z.string().trim().min(1).max(200).optional(),
  purchaseOrderId: z.string().min(1).optional(),
  goodsReceiptId: z.string().min(1).optional(),
  supplierInvoiceNumber: z.string().trim().min(1).max(100).optional(),
  emergency: z.boolean().optional(),
  emergencyReason: z.string().trim().min(1).max(500).optional(),
}).refine((v) => !v.emergency || !!v.emergencyReason, {
  message: 'Give the reason this was bought without a purchase order.',
  path: ['emergencyReason'],
})
export type CreateExpenseV2Input = z.infer<typeof CreateExpenseV2Schema>

export const ExpenseEvidenceKindSchema = z.enum(['RECEIPT', 'SUPPLIER_INVOICE', 'DELIVERY_NOTE', 'APPROVAL_DOC', 'OTHER'])
export type ExpenseEvidenceKind = z.infer<typeof ExpenseEvidenceKindSchema>

/** [P4-03] The evidence of a payment: what proves the money left (transfer slip, wallet SMS, signed cash voucher). */
export const ExpensePaymentEvidenceKindSchema = z.enum(['BANK_SLIP', 'MOBILE_MONEY_SMS', 'RECEIPT', 'APPROVAL_DOC', 'OTHER'])

/** A multipart form sends numbers as text, so the amount is turned into a number before it is checked. */
const numberFromForm = (value: unknown) =>
  typeof value === 'string' && value.trim() !== '' ? Number(value) : value

/**
 * [P4-03] A payment voucher: what is paid, from which payment account, how, with which reference and when. The file that proves it
 * is sent with the form (field `evidence`). Cheques are handled in a later phase (P7), so CHEQUE is not offered here.
 */
export const RecordExpensePaymentSchema = z.object({
  amount: z.preprocess(numberFromForm, moneyInput()),
  method: PaymentMethodSchema.refine((m) => m !== 'CHEQUE', 'Cheque payments are not supported yet.'),
  financialAccountId: z.string().min(1, 'Choose the payment account the money leaves from.'),
  reference: z.string().trim().max(100).optional(),
  paidAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter the date of the payment.'),
  payeeName: z.string().trim().min(1).max(200).optional(),
  evidenceKind: ExpensePaymentEvidenceKindSchema.default('BANK_SLIP'),
})
export type RecordExpensePaymentInput = z.infer<typeof RecordExpensePaymentSchema>

export const DecideExpensePaymentSchema = z.object({
  reason: z.string().trim().max(500).optional(),
})

/** [P4-06] A line the supplier billed, against the purchase order line it belongs to. */
export const SupplierInvoiceLineSchema = z.object({
  purchaseOrderLineId: z.string().min(1).optional(),
  description: z.string().trim().min(1).max(300),
  quantity: z.number().positive(),
  unitPrice: z.number().min(0),
})

const jsonFromForm = (value: unknown) => {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) as unknown } catch { return value }
}

/**
 * [P4-06] Recording a supplier invoice. Sent as a form so the invoice file can travel with it (field `evidence`, optional):
 * `lines` is JSON text. The tax is the one amount the supplier billed (VAT is not modelled, OQ-07).
 */
export const RecordSupplierInvoiceSchema = z.object({
  supplierId: z.string().min(1),
  invoiceNumber: z.string().trim().min(1).max(100),
  invoiceDate: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter the invoice date.'),
  dueDate: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid due date.').optional(),
  purchaseOrderId: z.string().min(1),
  goodsReceiptId: z.string().min(1).optional(),
  tax: z.preprocess(numberFromForm, z.number().min(0).optional()),
  lines: z.preprocess(jsonFromForm, z.array(SupplierInvoiceLineSchema).min(1).max(100)),
})
export type RecordSupplierInvoiceFormInput = z.infer<typeof RecordSupplierInvoiceSchema>

export const SupplierInvoiceReasonSchema = z.object({ reason: z.string().trim().min(1, 'Give a reason.').max(500) })
export const ApproveSupplierInvoiceSchema = z.object({ acceptVarianceReason: z.string().trim().max(500).optional() })

export const SupplierPaymentDetailSchema = z.object({
  method: z.enum(['BANK_TRANSFER', 'AIRTEL_MONEY', 'TNM_MPAMBA']),
  providerName: z.string().trim().min(1).max(100),
  accountName: z.string().trim().min(1).max(200),
  accountNumber: z.string().trim().min(5).max(40),
})

/**
 * [P4-08] Paying an advance to a supplier (a form: the proof of payment travels with it as the file `evidence`, which is mandatory).
 * The payment account and method say where the money left from; the supplier is a real supplier record.
 */
export const RecordAdvanceV2Schema = z.object({
  supplierId: z.string().min(1, 'Choose the supplier.'),
  amount: z.preprocess(numberFromForm, moneyInput()),
  financialAccountId: z.string().min(1, 'Choose the payment account the money leaves from.'),
  method: PaymentMethodSchema.refine((m) => m !== 'CHEQUE', 'Cheque payments are not supported yet.'),
  paymentReference: z.string().trim().max(100).optional(),
  purchaseOrderId: z.string().min(1).optional(),
  evidenceKind: ExpensePaymentEvidenceKindSchema.default('BANK_SLIP'),
  notes: z.string().trim().max(500).optional(),
})
export type RecordAdvanceV2Input = z.infer<typeof RecordAdvanceV2Schema>

/**
 * [P4-08] One itemised closing step of an advance: what was spent (optionally against an approved expense), what came back and to
 * which payment account, and what is written off. A write-off needs High Rank and a reason.
 */
export const ReconcileAdvanceItemsSchema = z.object({
  actualExpenditure: moneyInput({ allowZero: true }).optional(),
  expenseId: z.string().min(1).optional(),
  returnedAmount: moneyInput({ allowZero: true }).optional(),
  returnAccountId: z.string().min(1).optional(),
  returnReference: z.string().trim().max(100).optional(),
  writtenOffAmount: moneyInput({ allowZero: true }).optional(),
  writeOffReason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(500).optional(),
}).refine((v) => (v.actualExpenditure ?? 0) + (v.returnedAmount ?? 0) + (v.writtenOffAmount ?? 0) > 0, {
  message: 'Enter an amount spent, returned or written off.',
})
export type ReconcileAdvanceItemsInput = z.infer<typeof ReconcileAdvanceItemsSchema>

// ─────────────────────────────────────────────────────────────────────────────
// [P5] Payroll payments, statutory remittances and staff loans
// ─────────────────────────────────────────────────────────────────────────────

/** An amount in kwacha with at most 2 decimal places, more than zero. Kept as text so no float touches it. */
export const P5AmountSchema = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, 'Enter an amount with at most 2 decimal places.')
  .refine((value) => Number(value) > 0, 'The amount must be more than zero.')

const P5DaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date as YYYY-MM-DD.')
  .refine((day) => {
    const date = new Date(`${day}T00:00:00.000Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day
  }, 'That date does not exist.')

export const PayrollVoidSchema = z.object({ reason: z.string().trim().min(1, 'A reason is required.').max(500) })

/** Multipart fields: `payslipIds` arrives as a JSON array in text, or is left out for every unpaid payslip. */
export const CreatePayrollDisbursementSchema = z.object({
  financialAccountId: z.string().min(1),
  method: PaymentMethodSchema,
  reference: z.string().trim().min(1, 'Enter the bank or mobile-money reference.').max(120),
  note: z.string().trim().max(500).optional(),
  payslipIds: z
    .string()
    .optional()
    .transform((text, ctx) => {
      if (!text) return undefined
      try {
        const parsed: unknown = JSON.parse(text)
        if (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string' && x.length > 0) && parsed.length <= 500) return parsed as string[]
      } catch { /* falls through to the issue below */ }
      ctx.addIssue({ code: 'custom', message: 'Choose the payslips from the list.' })
      return z.NEVER
    }),
})

export const ConfirmPayrollDisbursementSchema = z.object({
  items: z
    .array(z.object({
      paymentId: z.string().min(1),
      status: z.enum(['PAID', 'FAILED']),
      reference: z.string().trim().max(120).optional(),
    }))
    .min(1).max(500),
})

export const ReturnPayslipPaymentSchema = z.object({ reason: z.string().trim().min(1, 'A reason is required.').max(500) })

export const PayStatutoryRemittanceSchema = z.object({
  amount: P5AmountSchema,
  financialAccountId: z.string().min(1),
  method: PaymentMethodSchema,
  reference: z.string().trim().min(1, 'Enter the bank or mobile-money reference.').max(120),
  paidAt: P5DaySchema.optional(),
})

export const StatutoryRemittanceListQuerySchema = z.object({
  status: z.enum(['DUE', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED']).optional(),
  kind: z.enum(['PAYE', 'PENSION_EMPLOYEE', 'PENSION_EMPLOYER', 'OTHER']).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
})

export const DisburseStaffLoanSchema = z.object({
  financialAccountId: z.string().min(1),
  method: PaymentMethodSchema,
  reference: z.string().trim().min(1, 'Enter the bank or mobile-money reference.').max(120),
  paidAt: P5DaySchema.optional(),
})

export const RecordStaffLoanRepaymentSchema = DisburseStaffLoanSchema.extend({ amount: P5AmountSchema })

export const WriteOffStaffLoanSchema = z.object({ reason: z.string().trim().min(1, 'A reason is required.').max(500) })

export const EmployerCostsSchema = z.object({
  employerPensionPercent: z.number().min(0).max(100),
})

export const RecordFineDeductionConsentSchema = z.object({
  fineId: z.string().min(1),
  maxAmount: P5AmountSchema,
  consentedAt: P5DaySchema,
})

export const FineDeductionConsentListQuerySchema = z.object({
  status: z.enum(['REQUESTED', 'APPROVED', 'REVOKED', 'USED']).optional(),
})

// ─────────────────────────────────────────────────────────────────────────────
// [P7] Cash control: transfers between payment accounts (P7-01; Part 3 §13, PR-26)
// ─────────────────────────────────────────────────────────────────────────────

export const ACCOUNT_TRANSFER_KINDS = ['SETTLEMENT', 'CASH_DEPOSIT', 'CASH_WITHDRAWAL', 'FUNDING', 'CHEQUE_CLEARING'] as const
export type AccountTransferKind = (typeof ACCOUNT_TRANSFER_KINDS)[number]

export const ACCOUNT_TRANSFER_STATUSES = [
  'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'IN_TRANSIT', 'COMPLETED', 'REJECTED', 'CANCELLED', 'REVERSED',
] as const
export type AccountTransferStatus = (typeof ACCOUNT_TRANSFER_STATUSES)[number]

/** A fee: zero or more, at most 2 decimal places. */
const P7FeeSchema = z.string().trim().regex(/^\d{1,10}(\.\d{1,2})?$/, 'Enter a fee with at most 2 decimal places.')
const P7ReferenceSchema = z.string().trim().max(100).optional()
const P7ReasonSchema = z.string().trim().min(3, 'Give a reason of at least 3 characters.').max(500)

export const CreateAccountTransferSchema = z.object({
  fromAccountId: z.string().min(1, 'Choose the account the money leaves.'),
  toAccountId: z.string().min(1, 'Choose the account the money goes to.'),
  amountSent: P5AmountSchema,
  expectedFeeAmount: P7FeeSchema.optional(),
  inTransit: z.boolean().default(false),
  sentReference: P7ReferenceSchema,
  note: z.string().trim().max(500).optional(),
}).strict()
export type CreateAccountTransferInput = z.infer<typeof CreateAccountTransferSchema>

/** Money has left the source account. A transfer that arrives at once also says what arrived. */
export const SendAccountTransferSchema = z.object({
  sentDate: P5DaySchema,
  sentReference: P7ReferenceSchema,
  amountReceived: P5AmountSchema.optional(),
  receivedReference: P7ReferenceSchema,
}).strict()
export type SendAccountTransferInput = z.infer<typeof SendAccountTransferSchema>

export const ReceiveAccountTransferSchema = z.object({
  receivedDate: P5DaySchema,
  amountReceived: P5AmountSchema,
  receivedReference: P7ReferenceSchema,
}).strict()
export type ReceiveAccountTransferInput = z.infer<typeof ReceiveAccountTransferSchema>

export const DecideAccountTransferSchema = z.object({ notes: z.string().trim().max(500).optional() }).strict()
export const AccountTransferReasonSchema = z.object({ reason: P7ReasonSchema }).strict()

export const AccountTransferListQuerySchema = z.object({
  status: z.enum(ACCOUNT_TRANSFER_STATUSES).optional(),
  accountId: z.string().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
})

// ─────────────────────────────────────────────────────────────────────────────
// [P7] Cash control: statement import and matching (P7-02; Part 4 §11.2 and §11.3, Part 3 §13)
// ─────────────────────────────────────────────────────────────────────────────

export const STATEMENT_LINE_STATUSES = ['UNMATCHED', 'SUGGESTED', 'MATCHED', 'EXCLUDED', 'ADJUSTED'] as const
export type StatementLineStatus = (typeof STATEMENT_LINE_STATUSES)[number]

export const RECONCILIATION_ADJUSTMENT_KINDS = ['BANK_CHARGE', 'UNIDENTIFIED_RECEIPT'] as const
export type ReconciliationAdjustmentKind = (typeof RECONCILIATION_ADJUSTMENT_KINDS)[number]

export const STATEMENT_DATE_ORDERS = ['DMY', 'MDY', 'YMD'] as const
export type StatementDateOrder = (typeof STATEMENT_DATE_ORDERS)[number]

/** The column headings of a statement, by what each one holds. Saved per account. */
const P7ColumnSchema = z.string().trim().min(1).max(100)
export const StatementColumnMappingSchema = z.object({
  date: P7ColumnSchema,
  description: P7ColumnSchema,
  reference: P7ColumnSchema.optional(),
  moneyIn: P7ColumnSchema.optional(),
  moneyOut: P7ColumnSchema.optional(),
  amount: P7ColumnSchema.optional(),
  balance: P7ColumnSchema.optional(),
  dateOrder: z.enum(STATEMENT_DATE_ORDERS),
}).strict().superRefine((mapping, ctx) => {
  const separate = Boolean(mapping.moneyIn) && Boolean(mapping.moneyOut)
  const single = Boolean(mapping.amount)
  if (single ? Boolean(mapping.moneyIn || mapping.moneyOut) : !separate) {
    ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Choose one amount column, or both a money in and a money out column.' })
  }
})
export type StatementColumnMapping = z.infer<typeof StatementColumnMappingSchema>

/** A balance as printed on a statement: it can be below zero. */
const P7BalanceSchema = z.string().trim().regex(/^-?\d{1,10}(\.\d{1,2})?$/, 'Enter a balance with at most 2 decimal places.')

export const StatementPreviewSchema = z.object({ financialAccountId: z.string().min(1, 'Choose the account.') }).strict()

/** The fields that travel with the file (multipart), so the column mapping arrives as JSON text. */
export const StatementImportSchema = z.object({
  financialAccountId: z.string().min(1, 'Choose the account.'),
  periodStart: P5DaySchema,
  periodEnd: P5DaySchema,
  openingBalance: P7BalanceSchema,
  closingBalance: P7BalanceSchema,
  mapping: z.preprocess((value) => {
    if (typeof value !== 'string') return value
    try { return JSON.parse(value) as unknown } catch { return value }
  }, StatementColumnMappingSchema),
}).strict().refine((input) => input.periodStart <= input.periodEnd, {
  path: ['periodEnd'], message: 'The period must end on or after the day it starts.',
})
export type StatementImportInput = z.infer<typeof StatementImportSchema>

export const MatchStatementLineSchema = z.object({
  items: z.array(z.object({ transactionId: z.string().min(1), amount: P5AmountSchema }).strict()).min(1).max(50),
}).strict()
export type MatchStatementLineInput = z.infer<typeof MatchStatementLineSchema>

export const SplitStatementLineSchema = z.object({
  parts: z.array(z.object({ amount: P5AmountSchema, note: z.string().trim().max(200).optional() }).strict()).min(2).max(20),
}).strict()
export type SplitStatementLineInput = z.infer<typeof SplitStatementLineSchema>

export const StatementReasonSchema = z.object({ reason: P7ReasonSchema }).strict()

export const AdjustStatementLineSchema = z.object({
  kind: z.enum(RECONCILIATION_ADJUSTMENT_KINDS),
  reason: P7ReasonSchema,
}).strict()
export type AdjustStatementLineInput = z.infer<typeof AdjustStatementLineSchema>

export const StatementImportListQuerySchema = z.object({
  accountId: z.string().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
})

export const StatementLineListQuerySchema = z.object({
  status: z.enum(STATEMENT_LINE_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
})

/** Recorded movements on an account that no statement line accounts for yet. */
export const UnmatchedMovementQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  direction: z.enum(['IN', 'OUT']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
})

// [P7-03] Reconciliation sign-off (SM-17). Finance sends a statement for review, High Rank approves (which locks it).
export const RECONCILIATION_STATUSES = ['DRAFT', 'IN_REVIEW', 'APPROVED', 'LOCKED', 'REJECTED', 'CANCELLED', 'REOPENED'] as const
export type ReconciliationStatus = (typeof RECONCILIATION_STATUSES)[number]

/** A difference left after every line is dealt with is written off only with a reason (PR-30). */
export const SendReconciliationSchema = z.object({
  statementImportId: z.string().min(1),
  differenceReason: P7ReasonSchema.optional(),
}).strict()
export type SendReconciliationInput = z.infer<typeof SendReconciliationSchema>

export const DecideReconciliationSchema = z.object({ notes: z.string().trim().max(500).optional() }).strict()
export const ReconciliationReasonSchema = z.object({ reason: P7ReasonSchema }).strict()

export const ReconciliationListQuerySchema = z.object({
  status: z.enum(RECONCILIATION_STATUSES).optional(),
  accountId: z.string().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
})

/** Which accounts are reconciled up to a day (the period close checklist reads this). */
export const ReconciliationReadinessQuerySchema = z.object({
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-30.'),
})

// ─────────────────────────────────────────────────────────────────────────────
// [P7-04] Cashbook and cash counts (Part 4 §11.5; A2-MC-02).
// ─────────────────────────────────────────────────────────────────────────────

const P7DaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.')
  .refine((day) => !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day), 'Choose a real date.')

const periodInOrder = (value: { from: string; to: string }) => value.from <= value.to
const PERIOD_ORDER = { message: 'The first day cannot be after the last day.', path: ['to'] }

export const CashbookQuerySchema = z.object({
  from: P7DaySchema,
  to: P7DaySchema,
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
}).refine(periodInOrder, PERIOD_ORDER)
export type CashbookQuery = z.infer<typeof CashbookQuerySchema>

export const CashbookExportQuerySchema = z.object({ from: P7DaySchema, to: P7DaySchema }).refine(periodInOrder, PERIOD_ORDER)

export const CASH_COUNT_STATUSES = ['BALANCED', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED'] as const
export type CashCountStatus = (typeof CASH_COUNT_STATUSES)[number]

export const RecordCashCountSchema = z.object({
  financialAccountId: z.string().trim().min(1),
  countedAmount: z.string().trim().regex(/^\d{1,10}(\.\d{1,2})?$/, 'Enter what was counted, with at most 2 decimal places.'),
  witnessUid: z.string().trim().min(1, 'Choose who watched the count.'),
  varianceReason: P7ReasonSchema.optional(),
}).strict()
export type RecordCashCountInput = z.infer<typeof RecordCashCountSchema>

export const DecideCashCountSchema = z.object({ notes: z.string().trim().max(500).optional() }).strict()
export const CashCountReasonSchema = z.object({ reason: P7ReasonSchema }).strict()

export const CashCountListQuerySchema = z.object({
  status: z.enum(CASH_COUNT_STATUSES).optional(),
  accountId: z.string().trim().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
})

// [P7-05] Payment verification: a dispute needs a reason; clearing one says why it was cleared. The report covers days of payment.
export const PaymentDisputeSchema = z.object({ reason: P7ReasonSchema }).strict()
export const PaymentVerificationReportQuerySchema = z.object({ from: P7DaySchema, to: P7DaySchema }).refine(periodInOrder, PERIOD_ORDER)
export type PaymentVerificationReportQuery = z.infer<typeof PaymentVerificationReportQuerySchema>

// [P8-01] Statements. A period statement is asked for by a financial period (periodId) or by two days (from, to), never both.
// A balance sheet is asked for as at a day (asAt, default today) or as at the end of a period.
const P8DaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.')
export const StatementPeriodQuerySchema = z.object({
  periodId: z.string().trim().min(1).optional(),
  from: P8DaySchema.optional(),
  to: P8DaySchema.optional(),
}).superRefine((value, ctx) => {
  const days = value.from !== undefined || value.to !== undefined
  if (value.periodId && days) ctx.addIssue({ code: 'custom', message: 'Choose a period or two dates, not both.', path: ['periodId'] })
  else if (!value.periodId && (value.from === undefined || value.to === undefined)) ctx.addIssue({ code: 'custom', message: 'Choose a period or both dates.', path: ['periodId'] })
  else if (value.from !== undefined && value.to !== undefined && value.from > value.to) ctx.addIssue({ code: 'custom', message: 'The first day cannot be after the last day.', path: ['to'] })
})
export type StatementPeriodQuery = z.infer<typeof StatementPeriodQuerySchema>

export const StatementAsAtQuerySchema = z.object({
  asAt: P8DaySchema.optional(),
  periodId: z.string().trim().min(1).optional(),
}).refine((value) => !(value.asAt && value.periodId), { message: 'Choose a date or a period, not both.', path: ['asAt'] })
export type StatementAsAtQuery = z.infer<typeof StatementAsAtQuerySchema>

// ─── AUDIT TRAIL  [P8-04] ────────────────────────────────
export const AuditTrailQuerySchema = z.object({
  entityType: z.string().trim().min(1).max(60).optional(),
  entityId:   z.string().trim().min(1).max(100).optional(),
  actorUid:   z.string().trim().min(1).max(100).optional(),
  /** Matches the start of the action name, such as `finance.period`. */
  action:     z.string().trim().min(1).max(100).optional(),
  /** A receipt, invoice, voucher, transfer or other document number, as printed. */
  documentNumber: z.string().trim().min(1).max(60).optional(),
  from:       z.coerce.date().optional(),
  to:         z.coerce.date().optional(),
  beforeSeq:  z.coerce.number().int().min(1).optional(),
}).strict()

// ─── GO-LIVE SIGN-OFF  [P9-06] ───────────────────────────
export const GoLiveSignSchema = z.object({
  /** The UAT scripts the signer ran and passed: every one for their role. */
  scripts: z.array(z.string().trim().min(1).max(40)).min(1).max(20),
  /** Where the backup made before go-live is: a Neon branch name or an export file. */
  backupReference: z.string().trim().min(3).max(200),
  note: z.string().trim().max(1000).optional(),
}).strict()
export type GoLiveSignInput = z.infer<typeof GoLiveSignSchema>

export const GoLiveWithdrawSchema = z.object({ reason: z.string().trim().min(5).max(1000) }).strict()

// ─── CORRECTIONS  [P9-07] ────────────────────────────────
const correctionReason = z.string().trim().min(5, 'Say why, in a few words.').max(500)
const journalAmount = z.number().min(0).max(999_999_999.99).multipleOf(0.01)

export const CorrectionRequestSchema = z.object({ reason: correctionReason }).strict()

export const ManualJournalSchema = z.object({
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Give the date as YYYY-MM-DD.'),
  description: z.string().trim().min(3).max(200),
  reason: correctionReason,
  lines: z.array(z.object({
    accountCode: z.string().trim().min(1).max(20),
    debit: journalAmount,
    credit: journalAmount,
    memo: z.string().trim().max(200).optional(),
  }).strict()).min(2).max(20),
}).strict().superRefine((journal, ctx) => {
  const refuse = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message })
  if (journal.lines.some((l) => (l.debit > 0) === (l.credit > 0))) refuse('Each line is either a debit or a credit.')
  const cents = (side: 'debit' | 'credit') => journal.lines.reduce((sum, l) => sum + Math.round(l[side] * 100), 0)
  if (cents('debit') !== cents('credit')) refuse('Debits and credits must be equal.')
})
export type ManualJournalInput = z.infer<typeof ManualJournalSchema>

export const CorrectionDecisionSchema = z.object({
  notes: z.string().trim().max(500).optional(),
  /** High Rank's reason for posting into a month that is being closed. */
  periodOverrideReason: z.string().trim().max(500).optional(),
}).strict()

// ── STAFF LISTS: every payment, every money transaction ──────────────────────

const ListDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-30.')

const listRange = {
  from: ListDaySchema.optional(),
  to: ListDaySchema.optional(),
  q: z.string().trim().max(100).optional(),
  accountId: z.string().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
}

export const PaymentListQuerySchema = z.object({
  ...listRange,
  method: PaymentMethodSchema.optional(),
  status: z.enum(['RECORDED', 'REVERSED']).optional(),
})
export type PaymentListQuery = z.infer<typeof PaymentListQuerySchema>

export const REGISTER_STATUSES = ['PENDING_POSTING', 'POSTED', 'POSTING_FAILED', 'REVERSED'] as const
export const REGISTER_DIRECTIONS = ['IN', 'OUT', 'INTERNAL', 'NONE'] as const

export const RegisterListQuerySchema = z.object({
  ...listRange,
  type: z.string().regex(/^[A-Z_]{1,60}$/).optional(),
  status: z.enum(REGISTER_STATUSES).optional(),
  direction: z.enum(REGISTER_DIRECTIONS).optional(),
})
export type RegisterListQuery = z.infer<typeof RegisterListQuerySchema>
