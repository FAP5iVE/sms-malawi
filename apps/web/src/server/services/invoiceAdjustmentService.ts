/**
 * apps/web/src/server/services/invoiceAdjustmentService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-05 (A1-OP-03, A1-F14, OP-04; X-20, X-21; Part 4 §2.3, §2.4; PR-08, PR-09; INV-02; UQ-10).
 * [PURPOSE]: Changing an invoice after it was made, version 2 (behind finance.v2.receivables).
 *
 *   ADD A LINE (§2.3). One transaction: the invoice row is locked, the fee is checked against the lines already there
 *   (UQ-10 is the last word: a second FEE line for one fee is a 409 DUPLICATE_LINE), the invoice totals move by
 *   INCREMENT on the locked row (never an absolute value read earlier), the new line posts as receivable and revenue or
 *   deferred income (PR-09) and the fee lines are re-added against the invoice before the transaction ends (INV-02).
 *
 *   LATE PENALTY (§2.4). Per invoice, one transaction: lock, then CLAIM
 *       UPDATE invoices SET latePenalty = p ... WHERE id = ? AND latePenalty = 0 AND balance > 0 AND status IN (UNPAID, PARTIAL)
 *   with p worked out from the balance under the lock. A claim that changes no row means a payment or another run got
 *   there first and nothing is written. The penalty is a LATE_PENALTY line (account key REVENUE.PENALTY) and posts at once
 *   (PR-08). OVERDUE is no longer stored: a late invoice stays UNPAID or PARTIAL and is shown as overdue because its due
 *   date has passed and a balance remains (derivedInvoiceStatus), so a payment can never erase it (X-21).
 *
 * An invoice raised before accrual posting existed (recognitionStatus NOT_POSTED) stays on the cash basis it was made
 * under until the P9 cutover: a line or a penalty on it changes its amounts and posts nothing (decision I-123).
 */

import 'server-only'
import type { FinancialTransactionType } from '@prisma/client'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { add, eq, gt, mul, round2, sum, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import { FinancialError, runFinancialTransaction } from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import { createMappingResolver, revenueKeyForFee } from '@/server/services/accountMappingService'
import { dayToDate, receivablesCodes, recognitionPlan } from '@/server/services/invoiceAccrualService'
import * as auditService from '@/server/services/auditService'
import { resyncInstallmentPlan } from '@/server/services/installmentReconciliationService' // [P3-F2]
import * as algolia from '@/server/services/algoliaService'
import { schoolDayOf } from '@shared/utils/assignment'
import { derivedInvoiceStatus } from '@/lib/invoiceStatus'

export const LATE_PENALTY_ACTOR_V2 = 'system:late-penalties'
export const PENALTY_FEE_NAME = 'Late Payment Penalty'
export const PENALTY_MAPPING_KEY = 'REVENUE.PENALTY'

// ─────────────────────────────────────────────────────────────────────────────
// PURE
// ─────────────────────────────────────────────────────────────────────────────

export { derivedInvoiceStatus }

/** The stored status after the amounts moved. OVERDUE that an older run stored stays until the invoice is paid. */
export function storedStatusAfter(input: { current: string; paid: MoneyLike; balance: MoneyLike }): 'UNPAID' | 'PARTIAL' | 'PAID' | 'OVERDUE' {
  if (!gt(input.balance, ZERO)) return 'PAID'
  if (input.current === 'OVERDUE') return 'OVERDUE'
  return gt(input.paid, ZERO) ? 'PARTIAL' : 'UNPAID'
}

/** The penalty on a balance, rounded to the cent. Zero or less: no penalty. */
export function penaltyOn(balance: MoneyLike, rate: number): ReturnType<typeof round2> {
  return round2(mul(balance, rate))
}

// ─────────────────────────────────────────────────────────────────────────────
// ADD A LINE
// ─────────────────────────────────────────────────────────────────────────────

const LINES_INCLUDE = { lineItems: true } as const

/** INV-02 for one invoice, read back inside the transaction that changed it. */
export async function assertFeeLinesAddUp(
  tx: Pick<Parameters<Parameters<typeof runFinancialTransaction>[1]>[0], 'invoiceLineItem' | 'invoice'>,
  invoiceId: string,
) {
  const [invoice, lines] = await Promise.all([
    tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { totalAmount: true, paidAmount: true, balance: true } }),
    tx.invoiceLineItem.findMany({ where: { invoiceId }, select: { amount: true, paidAmount: true, balance: true } }),
  ])
  const ok =
    eq(sum(lines.map((l) => l.amount)), invoice.totalAmount) &&
    eq(sum(lines.map((l) => l.paidAmount)), invoice.paidAmount) &&
    eq(sum(lines.map((l) => l.balance)), invoice.balance)
  if (!ok) {
    throw new FinancialError(
      'UNBALANCED', 422,
      'The fees on this invoice no longer add up to its total. Nothing was changed; ask Finance to check the invoice.',
    )
  }
}

export async function addInvoiceLineV2(
  data: { invoiceId: string; feeStructureId: string },
  actorUid: string,
  actorRole: string,
  now: Date = new Date(),
) {
  const today = schoolDayOf(now)
  const result = await runFinancialTransaction({ actorUid }, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${data.invoiceId} FOR UPDATE`
    const invoice = await tx.invoice.findUnique({ where: { id: data.invoiceId }, include: LINES_INCLUDE })
    if (!invoice) throw new FinancialError('NOT_FOUND', 404, 'That invoice does not exist.')
    if (invoice.status === 'VOID') {
      throw new FinancialError('STATE_CONFLICT', 409, 'This invoice has been voided. A fee cannot be added to it.')
    }
    if (invoice.lineItems.some((l) => l.feeStructureId === data.feeStructureId && l.kind === 'FEE')) {
      throw new FinancialError('DUPLICATE_LINE', 409, 'This fee type is already on this invoice.')
    }
    const fee = await tx.feeStructure.findUnique({ where: { id: data.feeStructureId } })
    if (!fee || !fee.isActive) {
      throw new FinancialError('NOT_FOUND', 404, 'This fee type could not be found or is no longer active.')
    }

    const amount = round2(fee.amount)
    const posts = invoice.recognitionStatus !== 'NOT_POSTED'
    const key = revenueKeyForFee({ category: String(fee.category), revenueMappingKey: fee.revenueMappingKey })
    // The line follows the invoice: due revenue now if its day has come, otherwise deferred to the same day.
    const recognitionDay = invoice.recognitionDate ? schoolDayOf(invoice.recognitionDate) : today
    const recognisedNow = recognitionDay <= today

    let line
    try {
      line = await tx.invoiceLineItem.create({
        data: {
          invoiceId: invoice.id,
          kind: 'FEE',
          feeStructureId: fee.id,
          feeName: fee.name,
          feeCategory: fee.category,
          revenueMappingKey: key,
          grossAmount: posts ? amount : null,
          discountShare: 0,
          sponsorFundedShare: 0,
          amount,
          paidAmount: 0,
          balance: amount,
          recognitionDate: posts ? dayToDate(recognitionDay) : null,
          recognisedAmount: posts && recognisedNow ? amount : 0,
        },
      })
    } catch (err) {
      // UQ-10: two requests that both passed the check above.
      if ((err as { code?: string }).code === 'P2002') {
        throw new FinancialError('DUPLICATE_LINE', 409, 'This fee type is already on this invoice.')
      }
      throw err
    }

    const newBalance = add(invoice.balance, amount)
    const status = storedStatusAfter({ current: invoice.status, paid: invoice.paidAmount, balance: newBalance })
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        subtotal: { increment: amount.toFixed(2) },
        totalAmount: { increment: amount.toFixed(2) },
        balance: { increment: amount.toFixed(2) },
        status,
        version: { increment: 1 },
      },
    })

    // [P3-F2, I-159] An instalment plan on this invoice grows with it.
    await resyncInstallmentPlan(tx, invoice.id, newBalance, { actorUid, actorRole, now })

    if (posts) {
      const resolver = createMappingResolver(tx)
      const codes = await receivablesCodes(resolver, [key])
      const description = `Fee added to invoice ${invoice.invoiceNumber}: ${fee.name}`
      const plan = recognitionPlan(
        [{ amount, sponsorFundedShare: 0, revenueMappingKey: key, recognitionDay }],
        { codes, studentId: invoice.studentId, sponsorId: null, postingDay: today },
        invoice.invoiceNumber,
        description,
      )
      if (plan) {
        await financialRegister.recordAndPost(tx, {
          type: 'STUDENT_INVOICE_RECOGNITION' as FinancialTransactionType,
          sourceType: 'INVOICE',
          sourceId: invoice.id,
          eventKey: `LINE:${line.id}`,
          direction: 'NONE',
          amount,
          occurredAt: now,
          actorUid, actorRole,
          partyType: 'STUDENT',
          partyId: invoice.studentId,
        }, plan)
      }
      await assertFeeLinesAddUp(tx, invoice.id)
    }

    await auditService.recordFinancial(tx, {
      action: 'finance.invoice_edited', entityType: 'Invoice', entityId: invoice.id, actorUid, actorRole,
      before: { subtotal: invoice.subtotal, totalAmount: invoice.totalAmount, balance: invoice.balance, status: invoice.status },
      after: {
        addedLineId: line.id, addedFeeStructureId: fee.id, addedAmount: toNumber(amount),
        totalAmount: toNumber(add(invoice.totalAmount, amount)), balance: toNumber(newBalance), status,
        posted: posts,
      },
    })

    return tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: LINES_INCLUDE })
  })

  logger.info({ event: 'invoice.line_item_added', invoiceId: data.invoiceId, feeStructureId: data.feeStructureId, actorUid, actorRole })
  void algolia.updateInvoice({ objectID: result.id, status: result.status, balance: Number(result.balance) })
  return result
}

// ─────────────────────────────────────────────────────────────────────────────
// LATE PENALTY
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Add the late-payment penalty, once, to every unpaid or part-paid invoice past its due date. Returns how many invoices
 * were penalised by this call. An invoice that fails does not stop the others; the run reports the failures at the end.
 */
export async function applyLatePenaltiesV2(rate: number, now: Date = new Date()): Promise<number> {
  const today = schoolDayOf(now)
  const stillLate = {
    status: { in: ['UNPAID', 'PARTIAL'] as ('UNPAID' | 'PARTIAL')[] },
    dueDate: { lt: now },
    latePenalty: { equals: 0 },
    balance: { gt: 0 },
  }
  const candidates = await prisma.invoice.findMany({ where: stillLate, select: { id: true }, orderBy: { id: 'asc' } })

  let applied = 0
  const failures: unknown[] = []
  for (const { id } of candidates) {
    try {
      const done = await runFinancialTransaction({ actorUid: LATE_PENALTY_ACTOR_V2 }, async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${id} FOR UPDATE`
        const invoice = await tx.invoice.findFirst({ where: { id, ...stillLate } })
        if (!invoice) return null
        const penalty = penaltyOn(invoice.balance, rate)
        if (!gt(penalty, ZERO)) return null

        const claim = await tx.invoice.updateMany({
          where: { id, ...stillLate },
          data: {
            latePenalty: penalty.toFixed(2),
            totalAmount: { increment: penalty.toFixed(2) },
            balance: { increment: penalty.toFixed(2) },
            version: { increment: 1 },
          },
        })
        if (claim.count !== 1) return null
        // [P3-F2, I-159] An instalment plan on this invoice grows with the penalty.
        await resyncInstallmentPlan(tx, id, add(invoice.balance, penalty), { actorUid: LATE_PENALTY_ACTOR_V2, actorRole: 'system', now })

        const posts = invoice.recognitionStatus !== 'NOT_POSTED'
        const line = await tx.invoiceLineItem.create({
          data: {
            invoiceId: id,
            kind: 'LATE_PENALTY',
            feeStructureId: null,
            feeName: PENALTY_FEE_NAME,
            feeCategory: null,
            revenueMappingKey: PENALTY_MAPPING_KEY,
            grossAmount: posts ? penalty : null,
            discountShare: 0,
            sponsorFundedShare: 0,
            amount: penalty,
            paidAmount: 0,
            balance: penalty,
            recognitionDate: posts ? dayToDate(today) : null,
            recognisedAmount: posts ? penalty : 0,
          },
        })

        if (posts) {
          const resolver = createMappingResolver(tx)
          const codes = await receivablesCodes(resolver, [PENALTY_MAPPING_KEY])
          const description = `Late payment penalty on invoice ${invoice.invoiceNumber}`
          const plan = recognitionPlan(
            [{ amount: penalty, sponsorFundedShare: 0, revenueMappingKey: PENALTY_MAPPING_KEY, recognitionDay: null }],
            { codes, studentId: invoice.studentId, sponsorId: null, postingDay: today },
            invoice.invoiceNumber,
            description,
          )
          if (plan) {
            await financialRegister.recordAndPost(tx, {
              type: 'LATE_PENALTY' as FinancialTransactionType,
              sourceType: 'INVOICE',
              sourceId: id,
              eventKey: `LINE:${line.id}`,
              direction: 'NONE',
              amount: penalty,
              occurredAt: now,
              actorUid: LATE_PENALTY_ACTOR_V2, actorRole: 'system',
              partyType: 'STUDENT',
              partyId: invoice.studentId,
            }, plan)
          }
          await assertFeeLinesAddUp(tx, id)
        }

        await auditService.recordFinancial(tx, {
          action: 'finance.late_penalty_applied', entityType: 'Invoice', entityId: id,
          actorUid: LATE_PENALTY_ACTOR_V2, actorRole: 'system',
          before: { totalAmount: invoice.totalAmount, balance: invoice.balance, status: invoice.status },
          after: { penalty: toNumber(penalty), rate, lineId: line.id, posted: posts },
        })
        return tx.invoice.findUniqueOrThrow({ where: { id }, select: { id: true, status: true, balance: true } })
      })
      if (!done) continue
      applied += 1
      void algolia.updateInvoice({ objectID: done.id, status: done.status, balance: Number(done.balance) })
    } catch (err) {
      failures.push(err)
      logger.error({ event: 'late_penalties.invoice_failed', invoiceId: id, err })
    }
  }
  logger.info({ event: 'late_penalties.applied', count: applied, candidates: candidates.length, rate, version: 2 })
  if (failures.length > 0) {
    throw new Error(
      `Late penalties: ${failures.length} of ${candidates.length} invoices could not be updated (${applied} were).`,
      { cause: failures[0] },
    )
  }
  return applied
}
