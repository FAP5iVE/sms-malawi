/**
 * apps/web/src/server/services/studentCreditService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-04 (A1-F4; X-18, X-19; Part 4 §2.1 step 4, §4.1; PR-04; CHK-07).
 * [PURPOSE]: Using a student's credit (money paid in advance or in excess, held as a liability) to pay an invoice.
 *
 *   CLAIM, NEVER OVERWRITE (X-18). Each credit row is taken from with
 *       UPDATE student_credits SET amount = amount - x WHERE id = ? AND amount >= x AND status = 'OPEN'
 *   and the number of rows changed decides: 1 means the claim holds, 0 means someone else used the money first, and this
 *   request re-reads and takes what is left (or moves on). Nothing here writes an absolute amount that was read earlier,
 *   so two invoices made at the same moment for one student cannot both spend the same credit.
 *
 *   SETTLEMENT, NOT DISCOUNT (X-19). The invoice's totalAmount stays the sum of its lines. The credit used raises the
 *   invoice's and the lines' paidAmount (and creditApplied), the way a payment does, and each use is a CreditApplication
 *   with a line per fee, so the record says which credit paid which fee.
 *
 *   PR-04. Dr LIAB.STUDENT_CREDIT / Cr AR.STUDENT, one entry per credit used, dated today. On an invoice from before accrual
 *   posting (recognitionStatus NOT_POSTED) that never debited the receivable, the credit part goes to fee revenue instead
 *   (decision I-108), as for a payment.
 *
 * Runs inside the caller's transaction (invoice creation, or the manual route's own), after the invoice row is locked.
 */

import 'server-only'
import type { FinancialTransactionType } from '@prisma/client'
import { add, gt, lte, min, nonNegative, round2, sub, sum, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import { FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import type { PostingPlan } from '@/server/services/financialRegisterService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { journalLinesFrom } from '@/server/services/invoiceAccrualService'
import { allocateToInstallments } from '@/server/services/installmentReconciliationService' // [P3-09]
import { planAllocations } from '@/server/services/paymentV2Service'
import * as auditService from '@/server/services/auditService'

/** How many times one credit row is re-read after a lost claim before it is given up on. */
const CLAIM_ATTEMPTS = 3

/** PR-04. Dr the credit liability / Cr the receivable (or fee revenue for an invoice that never posted a receivable). */
export function creditApplicationPlan(input: {
  creditCode: string
  receivableCode: string
  amount: MoneyLike
  studentId: string
  reference: string
  description: string
}): PostingPlan {
  const amount = round2(input.amount)
  return {
    reference: input.reference,
    description: input.description,
    lines: journalLinesFrom(
      [
        { code: input.creditCode, signed: amount, party: 'STUDENT' as const },
        { code: input.receivableCode, signed: amount.negated(), party: 'STUDENT' as const },
      ],
      input.studentId, null, input.description,
    ),
  }
}

export interface AppliedCredit {
  applicationId: string
  creditId: string
  amount: number
}

export interface ApplyCreditResult {
  applied: number
  applications: AppliedCredit[]
  /** The invoice's balance after the credit. */
  balance: number
}

/**
 * Pay `invoiceId` from the student's open credits, oldest first, up to `cap` (default: the whole balance).
 * `appliedByUid` is null when the system does it as the invoice is made.
 */
export async function applyCreditToInvoice(
  tx: FinancialTx,
  input: { invoiceId: string; cap?: MoneyLike; appliedByUid: string | null; actorUid: string; actorRole: string; now?: Date },
): Promise<ApplyCreditResult> {
  const now = input.now ?? new Date()
  await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${input.invoiceId} FOR UPDATE`
  const invoice = await tx.invoice.findUnique({
    where: { id: input.invoiceId },
    include: { lineItems: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
  })
  if (!invoice) throw new FinancialError('NOT_FOUND', 404, 'That invoice does not exist.')
  if (invoice.status === 'VOID') {
    throw new FinancialError('STATE_CONFLICT', 409, 'This invoice has been voided. Credit cannot be applied to it.')
  }
  const none: ApplyCreditResult = { applied: 0, applications: [], balance: toNumber(invoice.balance) }
  if (!gt(invoice.balance, ZERO)) return none

  let remaining = input.cap === undefined ? round2(invoice.balance) : min(round2(invoice.balance), round2(input.cap))
  if (!gt(remaining, ZERO)) return none

  // Candidates only: which rows to try, in a fixed order. What each row really holds is decided by its claim.
  const candidates = await tx.studentCredit.findMany({
    where: { studentId: invoice.studentId, status: 'OPEN', amount: { gt: 0 } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, amount: true },
  })

  const resolver = createMappingResolver(tx)
  const codes = await resolver.codes(['AR.STUDENT', 'LIAB.STUDENT_CREDIT'] as const)
  const receivableCode = invoice.recognitionStatus === 'NOT_POSTED' ? await resolver.code('REVENUE.FEE.TUITION') : codes['AR.STUDENT']

  // The fees as they stand while credits are spread over them.
  const lineState = invoice.lineItems.map((l) => ({ id: l.id, feeName: l.feeName, paidAmount: round2(l.paidAmount), balance: round2(l.balance), touched: false }))
  const applications: AppliedCredit[] = []
  let totalUsed = ZERO

  for (const candidate of candidates) {
    if (!gt(remaining, ZERO)) break

    // Claim.
    let held = round2(candidate.amount)
    let taken = ZERO
    for (let attempt = 0; attempt < CLAIM_ATTEMPTS && !gt(taken, ZERO); attempt += 1) {
      const want = min(held, remaining)
      if (!gt(want, ZERO)) break
      const claim = await tx.studentCredit.updateMany({
        where: { id: candidate.id, status: 'OPEN', amount: { gte: want.toFixed(2) } },
        data: { amount: { decrement: want.toFixed(2) }, version: { increment: 1 }, lastAppliedAt: now },
      })
      if (claim.count === 1) {
        taken = want
        break
      }
      // Lost: someone used some of it first. See what is left.
      const fresh = await tx.studentCredit.findUnique({ where: { id: candidate.id }, select: { amount: true, status: true } })
      if (!fresh || fresh.status !== 'OPEN') break
      held = round2(fresh.amount)
    }
    if (!gt(taken, ZERO)) continue

    // A credit used up is exhausted (claimed too: only if it is still at zero).
    await tx.studentCredit.updateMany({ where: { id: candidate.id, status: 'OPEN', amount: 0 }, data: { status: 'EXHAUSTED' } })

    // Spread over the fees: oldest first, each up to its balance and the invoice's.
    const plan = planAllocations({
      amount: taken,
      invoiceBalance: remaining,
      lines: lineState.map((l) => ({ id: l.id, feeName: l.feeName, balance: l.balance })),
    })
    if (gt(plan.creditAmount, ZERO)) {
      // Cannot happen while the cap is the invoice balance; if it does the claim must not stand.
      throw new FinancialError('STATE_CONFLICT', 409, 'The credit could not be spread over the invoice. Nothing was applied.')
    }

    const application = await tx.creditApplication.create({
      data: {
        creditId: candidate.id,
        invoiceId: invoice.id,
        amount: taken.toFixed(2),
        appliedByUid: input.appliedByUid,
        appliedAt: now,
        lines: {
          create: plan.rows
            .filter((r) => gt(r.applied, ZERO))
            .map((r) => ({ lineItemId: r.lineItemId, amount: r.applied.toFixed(2) })),
        },
      },
    })
    for (const row of plan.rows) {
      const line = lineState.find((l) => l.id === row.lineItemId)
      if (!line || !gt(row.applied, ZERO)) continue
      line.paidAmount = add(line.paidAmount, row.applied)
      line.balance = sub(line.balance, row.applied)
      line.touched = true
    }
    remaining = sub(remaining, taken)
    totalUsed = add(totalUsed, taken)
    // [P3-09] Credit used on the invoice pays its instalments the same way a payment does.
    await allocateToInstallments(tx, invoice.id, taken, { creditApplicationId: application.id }, now)
    applications.push({ applicationId: application.id, creditId: candidate.id, amount: toNumber(taken) })

    const student = await tx.student.findUnique({ where: { id: invoice.studentId }, select: { firstName: true, lastName: true } })
    const who = student ? `${student.firstName} ${student.lastName}` : invoice.studentId
    const description = `Credit applied to invoice ${invoice.invoiceNumber} — ${who}`
    await financialRegister.recordAndPost(
      tx,
      {
        type: 'CREDIT_APPLICATION' as FinancialTransactionType,
        sourceType: 'CREDIT_APPLICATION',
        sourceId: application.id,
        eventKey: 'APPLY',
        direction: 'NONE',
        amount: taken,
        occurredAt: now,
        actorUid: input.actorUid,
        actorRole: input.actorRole,
        partyType: 'STUDENT',
        partyId: invoice.studentId,
      },
      creditApplicationPlan({
        creditCode: codes['LIAB.STUDENT_CREDIT'], receivableCode, amount: taken, studentId: invoice.studentId,
        reference: invoice.invoiceNumber, description,
      }),
    )
  }

  if (!gt(totalUsed, ZERO)) return none

  for (const line of lineState.filter((l) => l.touched)) {
    await tx.invoiceLineItem.update({
      where: { id: line.id },
      data: { paidAmount: line.paidAmount.toFixed(2), balance: line.balance.toFixed(2), version: { increment: 1 } },
    })
  }
  const paid = add(invoice.paidAmount, totalUsed)
  const balance = sub(invoice.totalAmount, paid)
  await tx.invoice.update({
    where: { id: invoice.id },
    data: {
      paidAmount: paid.toFixed(2),
      balance: balance.toFixed(2),
      creditApplied: add(invoice.creditApplied, totalUsed).toFixed(2),
      status: lte(balance, ZERO) ? 'PAID' : invoice.status === 'OVERDUE' ? 'OVERDUE' : 'PARTIAL',
      version: { increment: 1 },
    },
  })

  await auditService.recordFinancial(tx, {
    action: 'finance.credit_applied', entityType: 'Invoice', entityId: invoice.id, actorUid: input.actorUid, actorRole: input.actorRole,
    before: { paidAmount: invoice.paidAmount, balance: invoice.balance, status: invoice.status },
    after: {
      invoiceNumber: invoice.invoiceNumber, studentId: invoice.studentId, applied: toNumber(totalUsed),
      paidAmount: paid.toFixed(2), balance: balance.toFixed(2), automatic: input.appliedByUid === null,
      applications: applications.map((a) => ({ applicationId: a.applicationId, creditId: a.creditId, amount: a.amount })),
    },
  })

  return { applied: toNumber(totalUsed), applications, balance: toNumber(nonNegative(balance)) }
}

/** What a student has to spend: the sum of their open credits. */
export async function openCreditTotal(tx: Pick<FinancialTx, 'studentCredit'>, studentId: string): Promise<number> {
  const rows = await tx.studentCredit.findMany({ where: { studentId, status: 'OPEN', amount: { gt: 0 } }, select: { amount: true } })
  return toNumber(sum(rows.map((r) => round2(r.amount))))
}

/**
 * The manual route (`finance.applyCredit`): pay one open invoice from the student's credit by hand, up to `cap`.
 * Refused with 409 when there is nothing to apply, so a screen never reports success for an unchanged invoice.
 */
export async function applyCreditManually(
  input: { invoiceId: string; cap?: MoneyLike },
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext } = {},
) {
  return runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const result = await applyCreditToInvoice(tx, { ...input, appliedByUid: actorUid, actorUid, actorRole })
    if (result.applied <= 0) {
      throw new FinancialError('STATE_CONFLICT', 409, 'There is no open credit to apply, or this invoice has nothing left to pay.')
    }
    const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: input.invoiceId }, include: { lineItems: true } })
    return { ...result, invoice }
  })
}
