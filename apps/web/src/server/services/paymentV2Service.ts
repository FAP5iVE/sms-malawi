/**
 * apps/web/src/server/services/paymentV2Service.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-03 (A1-F4, A1-F6; D-02, D-04; Part 4 §3.1; PR-03; INV-03; UQ-07, UQ-08).
 * [PURPOSE]: Recording a student payment, version 2 (behind finance.v2.receivables; the old path stays in feeService).
 *
 *   - the money lands in a real, ACTIVE payment account that accepts student payments, in this method and in MWK
 *   - a payment gets its number (PMT-YYYY-000000) inside the transaction that writes it, so numbers never repeat
 *   - a provider reference (bank slip, Airtel/TNM transaction ID, RRN) is normalised and can be used once: a second
 *     payment with the same reference, on ANY invoice, is refused and names the first receipt (UQ-08)
 *   - what was asked for each fee is split into what reduced the fee (applied) and what did not (excess); the excess and
 *     whatever was not allocated at all become the payment's credit, so  amount = Σ applied + credit  (INV-03)
 *   - paidAt is the day the money arrived (not in the future, not further back than the setting allows without High Rank);
 *     the ledger entry is dated by it and refused if its financial period is closed
 *   - PR-03: Dr the account's ledger account / Cr AR.STUDENT (applied) / Cr LIAB.STUDENT_CREDIT (credit)
 *     An invoice raised before accrual posting existed (recognitionStatus NOT_POSTED) never debited the receivable: its
 *     applied part credits fee revenue instead, as the old path did, until the P9 cutover moves it (decision I-108).
 *
 * The invoice row is locked first (the only aggregate here), then its lines, so two cashiers on one invoice take turns
 * and the second is checked against what the first left.
 */

import 'server-only'
import crypto from 'node:crypto'
import type { FinancialEvidenceKind, PaymentMethod } from '@prisma/client'
import { logger } from '@/lib/logger'
import {
  add, eq, gt, lte, min, money, nonNegative, round2, sub, sum, toNumber, ZERO, type MoneyLike,
} from '@/lib/money'
import { FinancialError, runFinancialTransaction, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import type { PostingPlan } from '@/server/services/financialRegisterService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { assertDateOpen } from '@/server/services/financialPeriodService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { journalLinesFrom } from '@/server/services/invoiceAccrualService'
import { allocateToInstallments } from '@/server/services/installmentReconciliationService' // [P3-09]
import * as settingsService from '@/server/services/settingsService'
import * as auditService from '@/server/services/auditService'
import * as storage from '@/lib/storage'
import * as algolia from '@/server/services/algoliaService'
import { assertChequeAccount, chequeNeedsClearing } from '@/server/lib/chequeClearing' // [P7-01]
import { SETTING_KEYS } from '@shared/types/settings'
import { schoolDayOf } from '@shared/utils/assignment'
import { paidAtInstant, daysBefore } from '@/lib/businessDay'
import { formatReceiptNumber, RECEIPT_COUNTER_KEY } from '@/lib/receiptNumber' // [P3-10]
import type { RecordPaymentV2Input } from '@shared/schemas/finance'

export const PAYMENT_COUNTER_KEY = 'PMT'
/** Same invoice, amount and method, no reference, inside this window: probably the same payment keyed twice. */
export const POSSIBLE_DUPLICATE_WINDOW_MS = 10 * 60 * 1000
/** Roles that may record a payment further back than finance.payment.maxBackdateDays. */
export const BACKDATE_OVERRIDE_ROLES: readonly string[] = ['admin', 'high_rank']

// ─────────────────────────────────────────────────────────────────────────────
// PURE: numbers, references, dates
// ─────────────────────────────────────────────────────────────────────────────

/** "PMT-2026-000042". */
export function formatPaymentNumber(year: number, value: number): string {
  return `PMT-${year}-${String(value).padStart(6, '0')}`
}

/** A reference as it is compared: trimmed, upper-case, with spaces and separators (- _ . / \ :) removed. Empty is null. */
export function normaliseReference(raw: string | null | undefined): string | null {
  const text = (raw ?? '').trim().toUpperCase().replace(/[\s\-_./\\:]+/g, '')
  return text === '' ? null : text
}

/**
 * Where a reference must be unique (UQ-08; Part 3 §6.3):
 *   bank transfer  per bank account           mobile money   per provider (Airtel, TNM)
 *   cheque         per drawer bank            POS / cash     per account
 */
export function referenceNamespaceFor(input: {
  method: PaymentMethod | string
  financialAccountId: string
  methodDetails?: Record<string, string> | null
}): string {
  switch (input.method) {
    case 'BANK_TRANSFER': return `BANK:${input.financialAccountId}`
    case 'AIRTEL_MONEY': return 'MOBILE:AIRTEL'
    case 'TNM_MPAMBA': return 'MOBILE:TNM'
    case 'CHEQUE': return `CHEQUE:${normaliseReference(input.methodDetails?.drawerBank) ?? 'UNKNOWN'}`
    case 'POS_CARD': return `POS:${input.financialAccountId}`
    case 'CASH': return `CASH:${input.financialAccountId}`
    default: return `OTHER:${String(input.method)}`
  }
}

export { paidAtInstant, daysBefore } from '@/lib/businessDay'

// ─────────────────────────────────────────────────────────────────────────────
// PURE: splitting a payment over the fees
// ─────────────────────────────────────────────────────────────────────────────

export interface LineForAllocation {
  id: string
  feeName: string
  balance: MoneyLike
}

export interface PlannedAllocation {
  lineItemId: string
  feeName: string
  /** What was asked for this fee. */
  requested: ReturnType<typeof money>
  /** What reduced it. */
  applied: ReturnType<typeof money>
  /** What did not (more than the fee's balance, or more than the invoice still owed). */
  excess: ReturnType<typeof money>
}

export interface AllocationPlan {
  rows: PlannedAllocation[]
  applied: ReturnType<typeof money>
  /** Excess on the fees plus whatever was not allocated at all. */
  creditAmount: ReturnType<typeof money>
  overpayments: Array<{ lineItemId: string; feeName: string; excess: number }>
}

/**
 * Split `amount` over the invoice's fees.
 *   requests   what the cashier asked, per fee. Left out: fees in the order given, each up to its balance, until the
 *              money is used up.
 *   applied    min(requested, the fee's balance, what the invoice still owes). A fee with a negative balance (a credit
 *              note) takes nothing: it already lowered what the invoice owes.
 * The result always satisfies  amount = Σ applied + creditAmount  (INV-03). Throws FinancialError on a request for a fee
 * that is not on the invoice, a fee twice, or more than the amount.
 */
export function planAllocations(input: {
  amount: MoneyLike
  invoiceBalance: MoneyLike
  lines: readonly LineForAllocation[]
  requests?: ReadonlyArray<{ lineItemId: string; amount: MoneyLike }>
}): AllocationPlan {
  const amount = round2(input.amount)
  const byId = new Map(input.lines.map((l) => [l.id, l]))
  let requests: Array<{ lineItemId: string; amount: ReturnType<typeof money> }>

  if (input.requests && input.requests.length > 0) {
    const seen = new Set<string>()
    requests = input.requests.map((r) => {
      if (!byId.has(r.lineItemId)) {
        throw new FinancialError('VALIDATION_ERROR', 422, 'One or more allocated fees do not belong to this invoice.')
      }
      if (seen.has(r.lineItemId)) {
        throw new FinancialError('VALIDATION_ERROR', 422, 'Each fee can be allocated only once. Combine the amounts into one row.')
      }
      seen.add(r.lineItemId)
      return { lineItemId: r.lineItemId, amount: round2(r.amount) }
    })
    if (gt(sum(requests.map((r) => r.amount)), amount)) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'The amounts allocated to the fees add up to more than the payment.')
    }
  } else {
    let left = amount
    requests = []
    for (const line of input.lines) {
      if (!gt(left, ZERO)) break
      const room = nonNegative(line.balance)
      if (!gt(room, ZERO)) continue
      const take = min(left, room)
      requests.push({ lineItemId: line.id, amount: take })
      left = sub(left, take)
    }
  }

  let invoiceRoom = nonNegative(input.invoiceBalance)
  const rows: PlannedAllocation[] = []
  for (const r of requests) {
    const line = byId.get(r.lineItemId)
    if (!line) continue
    const applied = min(min(r.amount, nonNegative(line.balance)), invoiceRoom)
    invoiceRoom = sub(invoiceRoom, applied)
    rows.push({ lineItemId: r.lineItemId, feeName: line.feeName, requested: r.amount, applied, excess: sub(r.amount, applied) })
  }

  const applied = sum(rows.map((r) => r.applied))
  const creditAmount = sub(amount, applied)
  const overpayments = rows
    .filter((r) => gt(r.excess, ZERO))
    .map((r) => ({ lineItemId: r.lineItemId, feeName: r.feeName, excess: toNumber(r.excess) }))
  const unallocated = sub(amount, sum(rows.map((r) => r.requested)))
  if (gt(unallocated, ZERO)) overpayments.push({ lineItemId: '', feeName: 'Unallocated', excess: toNumber(unallocated) })

  // INV-03, by construction; checked because a ledger entry is built from these figures.
  if (!eq(add(applied, creditAmount), amount)) {
    throw new FinancialError('VALIDATION_ERROR', 422, 'The payment does not split into what it pays and what is left over.')
  }
  return { rows, applied, creditAmount, overpayments }
}

/** PR-03. Dr the receiving account / Cr the receivable (applied) / Cr student credit (the rest). */
export function paymentPlan(input: {
  accountLedgerCode: string
  /** Where the applied part is credited: the receivable, or fee revenue for an invoice that never posted a receivable. */
  appliedCreditCode: string
  studentCreditCode: string
  amount: MoneyLike
  applied: MoneyLike
  creditAmount: MoneyLike
  studentId: string
  reference: string
  description: string
}): PostingPlan {
  const entries = [
    { code: input.accountLedgerCode, signed: round2(input.amount) },
    { code: input.appliedCreditCode, signed: round2(input.applied).negated(), party: 'STUDENT' as const },
    { code: input.studentCreditCode, signed: round2(input.creditAmount).negated(), party: 'STUDENT' as const },
  ]
  return {
    reference: input.reference,
    description: input.description,
    lines: journalLinesFrom(entries, input.studentId, null, input.description),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// RECORD
// ─────────────────────────────────────────────────────────────────────────────

interface PreparedEvidence { fileId: string; kind: FinancialEvidenceKind; fileName: string; mimeType: string; sizeBytes: number; sha256: string }

/** Read the uploaded files once, before the transaction: the checksum needs the bytes, and the transaction must stay short. */
async function prepareEvidence(items: RecordPaymentV2Input['evidence']): Promise<PreparedEvidence[]> {
  const out: PreparedEvidence[] = []
  for (const item of items ?? []) {
    if (!item.fileId.startsWith(`${storage.FILE_PREFIX.FINANCE_EVIDENCE}_`)) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'Evidence must be a file uploaded to the finance evidence area.')
    }
    let meta: storage.FileMetadata
    let bytes: ArrayBuffer
    try {
      meta = await storage.getFileMetadata(item.fileId)
      bytes = (await storage.streamFile(item.fileId)).buffer
    } catch {
      throw new FinancialError('VALIDATION_ERROR', 422, 'An evidence file could not be found. Upload it again.')
    }
    out.push({
      fileId: item.fileId,
      kind: item.kind as FinancialEvidenceKind,
      fileName: meta.name,
      mimeType: meta.mimeType,
      sizeBytes: meta.sizeBytes,
      sha256: crypto.createHash('sha256').update(Buffer.from(bytes)).digest('hex'),
    })
  }
  return out
}

function duplicateReference(existing: { id: string; paymentNumber: string | null } | null): FinancialError {
  return new FinancialError(
    'DUPLICATE_REFERENCE', 409,
    existing?.paymentNumber
      ? `This reference was already recorded on receipt ${existing.paymentNumber}. A bank or mobile-money reference can pay only once.`
      : 'This reference was already recorded on another payment. A bank or mobile-money reference can pay only once.',
    existing ? { paymentId: existing.id, paymentNumber: existing.paymentNumber } : undefined,
  )
}

export async function recordPaymentV2(
  data: RecordPaymentV2Input,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
) {
  const now = opts.now ?? new Date()
  const today = schoolDayOf(now)

  // ── Checks that need no database ────────────────────────────────────────────
  const [maxAmount, maxBackdateDays] = await Promise.all([
    settingsService.get(SETTING_KEYS.FINANCE_PAYMENT_MAX_AMOUNT),
    settingsService.get(SETTING_KEYS.FINANCE_PAYMENT_MAX_BACKDATE_DAYS),
  ])
  const amount = round2(data.amount)
  if (gt(amount, maxAmount)) {
    throw new FinancialError(
      'OVER_LIMIT', 422,
      `A single payment can be at most MWK ${Number(maxAmount).toLocaleString('en-US')}. Split it, or ask the administrator to raise the limit.`,
    )
  }
  const day = data.paidAt ?? today
  if (day > today) throw new FinancialError('VALIDATION_ERROR', 422, 'The payment date cannot be in the future.')
  if (daysBefore(today, day) > maxBackdateDays && !BACKDATE_OVERRIDE_ROLES.includes(actorRole)) {
    throw new FinancialError(
      'FORBIDDEN', 403,
      `A payment can be dated at most ${maxBackdateDays} days back. A High Rank approver must record an older one.`,
    )
  }
  const paidAt = paidAtInstant(day, now)
  const referenceNormalized = normaliseReference(data.reference)
  const referenceNamespace = referenceNormalized
    ? referenceNamespaceFor({ method: data.method, financialAccountId: data.financialAccountId, methodDetails: data.methodDetails })
    : null
  const chequeClearing = await chequeNeedsClearing(data.method) // [P7-01]
  const evidence = await prepareEvidence(data.evidence)

  const result = await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    // The invoice first: everything below is decided against the state this lock waits for.
    await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${data.invoiceId} FOR UPDATE`
    const invoice = await tx.invoice.findUnique({
      where: { id: data.invoiceId },
      include: { lineItems: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
    })
    if (!invoice) throw new FinancialError('NOT_FOUND', 404, 'That invoice does not exist.')
    if (invoice.status === 'VOID') {
      throw new FinancialError('STATE_CONFLICT', 409, 'This invoice has been voided. A payment cannot be recorded against it.')
    }

    // The receiving account.
    const account = await tx.financialAccount.findUnique({
      where: { id: data.financialAccountId },
      select: {
        id: true, accountCode: true, displayName: true, accountNumberLast4: true, status: true, currency: true, allowedUses: true,
        supportedMethods: true, category: true, ledgerAccount: { select: { code: true } },
      },
    })
    if (!account) throw new FinancialError('NOT_FOUND', 404, 'That payment account does not exist.')
    if (account.status !== 'ACTIVE') {
      throw new FinancialError('ACCOUNT_INACTIVE', 422, `${account.displayName} is not active, so it cannot receive payments.`)
    }
    if (!account.allowedUses.includes('RECEIVE_STUDENT_PAYMENTS')) {
      throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} is not set up to receive student payments.`)
    }
    if (account.currency !== 'MWK') {
      throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} holds ${account.currency}. Student fees are paid in MWK.`)
    }
    if (!account.supportedMethods.includes(data.method as PaymentMethod)) {
      throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} does not take payments by this method.`)
    }
    assertChequeAccount(chequeClearing, account) // [P7-01]

    // The financial period of the payment date must take postings.
    await assertDateOpen(tx, paidAt)

    // Duplicates. A reference identifies one real payment, on any invoice (UQ-08).
    if (referenceNormalized && referenceNamespace) {
      const existing = await tx.payment.findFirst({
        where: { referenceNamespace, referenceNormalized, status: 'RECORDED' },
        select: { id: true, paymentNumber: true },
      })
      if (existing) throw duplicateReference(existing)
    } else if (!data.confirmPossibleDuplicate) {
      const recent = await tx.payment.findFirst({
        where: {
          invoiceId: invoice.id,
          method: data.method as PaymentMethod,
          amount: amount.toFixed(2),
          status: 'RECORDED',
          referenceNormalized: null,
          recordedAt: { gte: new Date(now.getTime() - POSSIBLE_DUPLICATE_WINDOW_MS) },
        },
        select: { id: true, paymentNumber: true },
      })
      if (recent) {
        throw new FinancialError(
          'POSSIBLE_DUPLICATE', 409,
          `A payment of the same amount by the same method was recorded on this invoice a moment ago${recent.paymentNumber ? ` (${recent.paymentNumber})` : ''}. Record this one only if it is a second payment.`,
          { possibleDuplicate: true, paymentId: recent.id, paymentNumber: recent.paymentNumber },
        )
      }
    }

    // The split.
    const plan = planAllocations({
      amount,
      invoiceBalance: invoice.balance,
      lines: invoice.lineItems.map((l) => ({ id: l.id, feeName: l.feeName, balance: l.balance })),
      requests: data.allocations,
    })
    if (gt(plan.creditAmount, ZERO) && !data.confirmOverpayment) {
      throw new FinancialError(
        'OVERPAYMENT_CONFIRMATION_REQUIRED', 409,
        `MWK ${toNumber(plan.creditAmount).toLocaleString('en-US')} of this payment is more than the invoice needs and would be kept as the student's credit. Confirm to record it.`,
        { overpayments: plan.overpayments },
      )
    }

    // The number, as late as possible: whoever asks for the same counter waits from here to the commit.
    const year = Number(today.slice(0, 4))
    const paymentNumber = formatPaymentNumber(year, await nextNumber(tx, PAYMENT_COUNTER_KEY, year))
    // [P3-10] The receipt's own number, taken with the payment's so a rolled-back payment returns both.
    const receiptNumber = formatReceiptNumber(year, await nextNumber(tx, RECEIPT_COUNTER_KEY, year))

    let payment
    try {
      payment = await tx.payment.create({
        data: {
          invoiceId: invoice.id,
          amount: amount.toFixed(2),
          method: data.method as PaymentMethod,
          reference: data.reference?.trim() || null,
          referenceNormalized,
          referenceNamespace,
          notes: data.notes ?? null,
          recordedByUid: actorUid,
          paidAt,
          paymentNumber,
          receiptNumber,
          receiptAccountName: account.displayName,
          receiptAccountLast4: account.accountNumberLast4 ?? null,
          financialAccountId: account.id,
          creditAmount: plan.creditAmount.toFixed(2),
          methodDetails: data.methodDetails ?? undefined,
          payerName: data.payerName || null,
          idempotencyKey: opts.idempotency?.key ?? null,
        },
      })
    } catch (err) {
      // The unique index is the last word when two requests raced past the check above.
      if ((err as { code?: string }).code === 'P2002' && referenceNormalized && referenceNamespace) {
        const existing = await tx.payment.findFirst({
          where: { referenceNamespace, referenceNormalized, status: 'RECORDED' },
          select: { id: true, paymentNumber: true },
        })
        throw duplicateReference(existing)
      }
      throw err
    }

    // Fees: lock order is invoice, then its lines in id order (the invoice lock already serialises writers).
    for (const row of plan.rows) {
      await tx.paymentAllocation.create({
        data: {
          paymentId: payment.id,
          lineItemId: row.lineItemId,
          amount: row.requested.toFixed(2),
          appliedAmount: row.applied.toFixed(2),
          excessAmount: row.excess.toFixed(2),
        },
      })
      if (gt(row.applied, ZERO)) {
        const line = invoice.lineItems.find((l) => l.id === row.lineItemId)
        if (!line) continue
        await tx.invoiceLineItem.update({
          where: { id: line.id },
          data: {
            paidAmount: add(line.paidAmount, row.applied).toFixed(2),
            balance: sub(line.balance, row.applied).toFixed(2),
            version: { increment: 1 },
          },
        })
      }
    }

    if (gt(plan.creditAmount, ZERO)) {
      await tx.studentCredit.create({
        data: {
          studentId: invoice.studentId,
          amount: plan.creditAmount.toFixed(2),
          originalAmount: plan.creditAmount.toFixed(2),
          sourcePaymentId: payment.id,
          paymentId: payment.id,
          reason: `Overpayment ${paymentNumber} on invoice ${invoice.invoiceNumber}`,
        },
      })
    }

    const newPaid = add(invoice.paidAmount, plan.applied)
    const newBalance = sub(invoice.totalAmount, newPaid)
    const newStatus = lte(newBalance, ZERO) ? 'PAID' : gt(newPaid, ZERO) ? (invoice.status === 'OVERDUE' ? 'OVERDUE' : 'PARTIAL') : invoice.status
    const updated = await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        paidAmount: newPaid.toFixed(2),
        balance: newBalance.toFixed(2),
        status: newStatus,
        version: { increment: 1 },
      },
    })

    // The ledger entry.
    const student = await tx.student.findUnique({
      where: { id: invoice.studentId },
      select: { firstName: true, lastName: true },
    })
    const studentName = student ? `${student.firstName} ${student.lastName}` : invoice.studentId
    const resolver = createMappingResolver(tx)
    const codes = await resolver.codes(['AR.STUDENT', 'LIAB.STUDENT_CREDIT'] as const)
    const appliedCreditCode = invoice.recognitionStatus === 'NOT_POSTED'
      ? await resolver.code('REVENUE.FEE.TUITION')
      : codes['AR.STUDENT']
    const registered = await financialRegister.recordAndPost(
      tx,
      {
        type: 'STUDENT_PAYMENT',
        sourceType: 'PAYMENT',
        sourceId: payment.id,
        eventKey: 'RECEIPT',
        direction: 'IN',
        amount,
        occurredAt: paidAt,
        actorUid,
        actorRole,
        partyType: 'STUDENT',
        partyId: invoice.studentId,
        idempotency: opts.idempotency,
      },
      paymentPlan({
        accountLedgerCode: account.ledgerAccount.code,
        appliedCreditCode,
        studentCreditCode: codes['LIAB.STUDENT_CREDIT'],
        amount,
        applied: plan.applied,
        creditAmount: plan.creditAmount,
        studentId: invoice.studentId,
        reference: paymentNumber,
        description: `Fee payment ${paymentNumber} — ${studentName}, invoice ${invoice.invoiceNumber} (${account.displayName})`,
      }),
    )

    // [P3-09] What went to the fees also pays the invoice's instalments, earliest due date first.
    await allocateToInstallments(tx, invoice.id, plan.applied, { paymentId: payment.id }, paidAt)

    for (const file of evidence) {
      await tx.financialEvidence.create({
        data: {
          ownerType: 'PAYMENT',
          ownerId: payment.id,
          kind: file.kind,
          fileKey: file.fileId,
          fileName: file.fileName,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          sha256: file.sha256,
          uploadedByUid: actorUid,
        },
      })
    }

    await auditService.recordFinancial(tx, {
      action: 'finance.payment_recorded', entityType: 'Payment', entityId: payment.id, actorUid, actorRole,
      financialTransactionId: registered.transactionId,
      before: { invoiceId: invoice.id, paidAmount: invoice.paidAmount, balance: invoice.balance, status: invoice.status },
      after: {
        paymentNumber, invoiceId: invoice.id, studentId: invoice.studentId, amount: amount.toFixed(2), method: data.method,
        financialAccountId: account.id, reference: payment.reference, paidAt: day, paidAmount: newPaid.toFixed(2),
        balance: newBalance.toFixed(2), status: newStatus, creditAmount: plan.creditAmount.toFixed(2),
        allocations: plan.rows.map((r) => ({
          lineItemId: r.lineItemId, requested: r.requested.toFixed(2), applied: r.applied.toFixed(2), excess: r.excess.toFixed(2),
        })),
        evidenceSha256: evidence.map((e) => e.sha256),
      },
    })

    return {
      payment,
      invoice: updated,
      allocations: plan.rows.map((r) => ({
        lineItemId: r.lineItemId, requested: toNumber(r.requested), applied: toNumber(r.applied), excess: toNumber(r.excess),
      })),
      creditAmount: toNumber(plan.creditAmount),
      account: { id: account.id, accountCode: account.accountCode, displayName: account.displayName },
    }
  })

  // A repeat of a request that already succeeded: the first answer, with no second receipt or log.
  if (opts.idempotency?.replayed) return result

  logger.info({
    event: 'payment.recorded', paymentId: result.payment.id, paymentNumber: result.payment.paymentNumber,
    invoiceId: data.invoiceId, amount: data.amount, method: data.method, actorUid, actorRole,
  })
  void algolia.updateInvoice({
    objectID: result.invoice.id,
    status: result.invoice.status,
    balance: Number(result.invoice.balance),
  })
  return result
}
