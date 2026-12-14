/**
 * apps/web/src/server/services/sponsorService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-08 (INV-09, INV-25, PR-10; Part 4 §4.4; Part 5 §4.6).
 * [PURPOSE]: Sponsors, what they owe, and what they pay.
 *
 *   A sponsor-funded award makes a SPONSOR CHARGE for each invoice it reaches (created with the invoice, see
 *   invoiceAccrualService). A SPONSOR PAYMENT is money the sponsor sent, a different event from the award. Recording one posts
 *   Dr paying account / Cr Sponsors receivable for what it settles, and Cr Sponsor funds in advance for what it does not (PR-10).
 *   Money held in advance can be allocated to charges later: Dr Sponsor funds in advance / Cr Sponsors receivable.
 *   Account 1120 equals the open sponsor charges, and 2300 equals the money not yet allocated (INV-09).
 */

import 'server-only'
import type { FinancialTransactionType, PaymentMethod } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { add, gt, lte, round2, sub, sum, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import { paidAtInstant } from '@/lib/businessDay'
import {
  FinancialError, runFinancialTransaction, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import type { PostingPlan } from '@/server/services/financialRegisterService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { journalLinesFrom } from '@/server/services/invoiceAccrualService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { assertDateOpen } from '@/server/services/financialPeriodService'
import * as auditService from '@/server/services/auditService'
import { assertChequeAccount, chequeNeedsClearing } from '@/server/lib/chequeClearing' // [P7-01]
import { schoolDayOf } from '@shared/utils/assignment'
import type { RecordSponsorPaymentInput, SponsorInput, UpdateSponsorInput } from '@shared/schemas/finance'

export const SPONSOR_PAYMENT_COUNTER_KEY = 'SPN'
export const formatSponsorPaymentNumber = (year: number, value: number) => `SPN-${year}-${String(value).padStart(5, '0')}`

const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === 'P2002'

// ─── PURE ────────────────────────────────────────────────────────────────────

export interface OpenCharge { id: string; amount: MoneyLike; paidAmount: MoneyLike }
export interface Allocation { chargeId: string; amount: ReturnType<typeof round2> }

/**
 * Who a payment settles. With no explicit list the oldest charges are settled first (the list comes in oldest first).
 * An explicit list must name charges of this sponsor, each for no more than what is still owed, and in total no more than
 * `available`. Returns the allocations and what is left over.
 */
export function planAllocations(
  available: MoneyLike,
  charges: readonly OpenCharge[],
  requested?: ReadonlyArray<{ chargeId: string; amount: MoneyLike }>,
): { allocations: Allocation[]; rest: ReturnType<typeof round2> } {
  const owed = new Map(charges.map((c) => [c.id, sub(c.amount, c.paidAmount)]))
  let left = round2(available)
  const out: Allocation[] = []
  if (requested) {
    const seen = new Set<string>()
    for (const r of requested) {
      if (seen.has(r.chargeId)) throw new FinancialError('DUPLICATE_LINE', 422, 'The same charge is listed twice.')
      seen.add(r.chargeId)
      const amount = round2(r.amount)
      if (!gt(amount, ZERO)) throw new FinancialError('VALIDATION_ERROR', 422, 'Each allocation must be more than zero.')
      const open = owed.get(r.chargeId)
      if (open === undefined) throw new FinancialError('VALIDATION_ERROR', 422, 'A charge listed here does not belong to this sponsor or is already closed.')
      if (!lte(amount, open)) throw new FinancialError('OVER_LIMIT', 422, `A charge is allocated more (MWK ${amount.toFixed(2)}) than is still owed on it (MWK ${open.toFixed(2)}).`)
      out.push({ chargeId: r.chargeId, amount })
      left = sub(left, amount)
    }
    if (left.isNegative()) throw new FinancialError('OVER_LIMIT', 422, 'The allocations add up to more than the money available.')
    return { allocations: out, rest: round2(left) }
  }
  for (const c of charges) {
    if (!gt(left, ZERO)) break
    const open = owed.get(c.id) ?? ZERO
    if (!gt(open, ZERO)) continue
    const take = gt(open, left) ? left : open
    out.push({ chargeId: c.id, amount: round2(take) })
    left = sub(left, take)
  }
  return { allocations: out, rest: round2(left) }
}

/** PR-10. `fromAdvance` true when the money was already received: Dr sponsor advance instead of the paying account. */
export function sponsorPaymentPlan(input: {
  debitCode: string          // the paying account's ledger code, or the sponsor-advance code when allocating money held
  arSponsorCode: string
  advanceCode: string
  debitParty?: 'SPONSOR'     // set when the debit is the sponsor-advance account, so its sub-ledger by sponsor stays whole
  settled: MoneyLike         // what settles charges now
  advance: MoneyLike         // what is held in advance (only when the money is first received)
  studentId?: string
  sponsorId: string
  reference: string
  description: string
}): PostingPlan {
  const settled = round2(input.settled)
  const advance = round2(input.advance)
  const total = add(settled, advance)
  const lines = journalLinesFrom(
    [
      { code: input.debitCode, signed: total, ...(input.debitParty ? { party: input.debitParty } : {}) },
      { code: input.arSponsorCode, signed: settled.negated(), party: 'SPONSOR' as const },
      { code: input.advanceCode, signed: advance.negated(), party: 'SPONSOR' as const },
    ],
    input.studentId ?? '', input.sponsorId, input.description,
  )
  return { reference: input.reference, description: input.description, lines }
}

export const chargeStatusFor = (amount: MoneyLike, paid: MoneyLike): 'OPEN' | 'PARTIAL' | 'PAID' =>
  !gt(paid, ZERO) ? 'OPEN' : lte(amount, paid) ? 'PAID' : 'PARTIAL'

// ─── SPONSORS ────────────────────────────────────────────────────────────────

export async function createSponsor(data: SponsorInput, actorUid: string, actorRole: string) {
  return runFinancialTransaction({ actorUid }, async (tx) => {
    try {
      const created = await tx.sponsor.create({
        data: {
          name: data.name.trim(), type: data.type, contactName: data.contactName ?? null, contactPhone: data.contactPhone ?? null,
          contactEmail: data.contactEmail ?? null, notes: data.notes ?? null, createdByUid: actorUid,
        },
      })
      await auditService.recordFinancial(tx, {
        action: 'finance.sponsor_created', entityType: 'Sponsor', entityId: created.id, actorUid, actorRole, after: { name: created.name, type: created.type },
      })
      return created
    } catch (err) {
      if (isUniqueViolation(err)) throw new FinancialError('DUPLICATE', 409, 'A sponsor with this name already exists.')
      throw err
    }
  })
}

export async function updateSponsor(id: string, data: UpdateSponsorInput, actorUid: string, actorRole: string) {
  return runFinancialTransaction({ actorUid }, async (tx) => {
    const before = await tx.sponsor.findUnique({ where: { id } })
    if (!before) throw new FinancialError('NOT_FOUND', 404, 'That sponsor does not exist.')
    try {
      const updated = await tx.sponsor.update({
        where: { id },
        data: {
          ...(data.name !== undefined ? { name: data.name.trim() } : {}),
          ...(data.type !== undefined ? { type: data.type } : {}),
          ...(data.contactName !== undefined ? { contactName: data.contactName } : {}),
          ...(data.contactPhone !== undefined ? { contactPhone: data.contactPhone } : {}),
          ...(data.contactEmail !== undefined ? { contactEmail: data.contactEmail } : {}),
          ...(data.notes !== undefined ? { notes: data.notes } : {}),
          ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
          version: { increment: 1 },
        },
      })
      await auditService.recordFinancial(tx, {
        action: 'finance.sponsor_updated', entityType: 'Sponsor', entityId: id, actorUid, actorRole,
        before: { name: before.name, isActive: before.isActive }, after: { name: updated.name, isActive: updated.isActive },
      })
      return updated
    } catch (err) {
      if (isUniqueViolation(err)) throw new FinancialError('DUPLICATE', 409, 'A sponsor with this name already exists.')
      throw err
    }
  })
}

/** Sponsors with what each owes and holds in advance, for the Sponsors screen. */
export async function listSponsors() {
  const [sponsors, charges, payments] = await Promise.all([
    prisma.sponsor.findMany({ orderBy: { name: 'asc' } }),
    prisma.sponsorCharge.groupBy({ by: ['sponsorId'], where: { status: { in: ['OPEN', 'PARTIAL'] } }, _sum: { amount: true, paidAmount: true } }),
    prisma.sponsorPayment.groupBy({ by: ['sponsorId'], _sum: { amount: true, allocatedAmount: true, refundedAmount: true } }),
  ])
  const owed = new Map(charges.map((c) => [c.sponsorId, sub(c._sum.amount ?? 0, c._sum.paidAmount ?? 0)]))
  const held = new Map(payments.map((p) => [p.sponsorId, sub(sub(p._sum.amount ?? 0, p._sum.allocatedAmount ?? 0), p._sum.refundedAmount ?? 0)])) // [P3-F3]
  return sponsors.map((s) => ({
    ...s,
    outstanding: toNumber(owed.get(s.id) ?? ZERO),
    heldInAdvance: toNumber(held.get(s.id) ?? ZERO),
  }))
}

/** One sponsor: charges (newest first), payments, and the two balances that tie to accounts 1120 and 2300. */
export async function sponsorStatement(sponsorId: string) {
  const sponsor = await prisma.sponsor.findUnique({ where: { id: sponsorId } })
  if (!sponsor) throw new FinancialError('NOT_FOUND', 404, 'That sponsor does not exist.')
  const [charges, payments] = await Promise.all([
    prisma.sponsorCharge.findMany({
      where: { sponsorId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 500,
      include: {
        invoice: { select: { invoiceNumber: true, academicYear: true, term: true } },
        student: { select: { firstName: true, lastName: true, registrationNo: true } },
      },
    }),
    prisma.sponsorPayment.findMany({
      where: { sponsorId }, orderBy: [{ paidAt: 'desc' }, { id: 'desc' }], take: 500,
      include: { financialAccount: { select: { displayName: true } } },
    }),
  ])
  const live = charges.filter((c) => c.status !== 'VOID')
  const outstanding = sum(live.map((c) => sub(c.amount, c.paidAmount)))
  const held = sum(payments.map((p) => sub(sub(p.amount, p.allocatedAmount), p.refundedAmount))) // [P3-F3]
  return {
    sponsor,
    outstanding: toNumber(outstanding),
    heldInAdvance: toNumber(held),
    charges: charges.map((c) => ({
      id: c.id, invoiceId: c.invoiceId, invoiceNumber: c.invoice.invoiceNumber, academicYear: c.invoice.academicYear, term: c.invoice.term,
      studentName: `${c.student.firstName} ${c.student.lastName}`.trim(), registrationNo: c.student.registrationNo,
      amount: toNumber(c.amount), paidAmount: toNumber(c.paidAmount), status: c.status, createdAt: c.createdAt,
    })),
    payments: payments.map((p) => ({
      id: p.id, paymentNumber: p.paymentNumber, amount: toNumber(p.amount), allocatedAmount: toNumber(p.allocatedAmount), refundedAmount: toNumber(p.refundedAmount), method: p.method,
      accountName: p.financialAccount.displayName, reference: p.reference, paidAt: p.paidAt, notes: p.notes,
    })),
  }
}

// ─── PAYMENTS ────────────────────────────────────────────────────────────────

type AccountReader = {
  financialAccount: {
    findUnique(a: unknown): Promise<{
      id: string; displayName: string; status: string; currency: string; allowedUses: string[]; supportedMethods: string[]; category: string
      ledgerAccount: { code: string } | null
    } | null>
  }
}

async function receivingAccount(tx: AccountReader, id: string, method: string, chequeClearing: boolean) {
  const a = await tx.financialAccount.findUnique({
    where: { id },
    select: { id: true, displayName: true, status: true, currency: true, allowedUses: true, supportedMethods: true, category: true, ledgerAccount: { select: { code: true } } },
  })
  if (!a) throw new FinancialError('NOT_FOUND', 404, 'That payment account does not exist.')
  if (a.status !== 'ACTIVE') throw new FinancialError('ACCOUNT_INACTIVE', 422, `${a.displayName} is not active.`)
  if (!a.allowedUses.includes('RECEIVE_SPONSOR_FUNDS')) {
    throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${a.displayName} is not set up to receive sponsor funds.`)
  }
  if (a.currency !== 'MWK') throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${a.displayName} holds ${a.currency}. Sponsor payments are recorded in MWK.`)
  if (!a.supportedMethods.includes(method)) throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${a.displayName} does not receive money by this method.`)
  assertChequeAccount(chequeClearing, a) // [P7-01]
  if (!a.ledgerAccount) throw new FinancialError('NOT_CONFIGURED', 422, `${a.displayName} is not linked to a ledger account.`)
  return { ...a, ledgerCode: a.ledgerAccount.code }
}

/**
 * Apply allocations to charges inside the transaction. Each charge is claimed with one conditional statement (still owed
 * enough, still open), and the payment's allocated total with another, so two people cannot spend the same money twice.
 */
async function applyAllocations(
  tx: Parameters<Parameters<typeof runFinancialTransaction>[1]>[0],
  paymentId: string,
  sponsorId: string,
  allocations: readonly Allocation[],
) {
  let total = ZERO
  for (const a of allocations) {
    const x = a.amount.toFixed(2)
    const n = await tx.$executeRaw`
      UPDATE "sponsor_charges"
         SET "paidAmount" = "paidAmount" + ${x}::numeric,
             "status" = CASE WHEN "paidAmount" + ${x}::numeric >= "amount" THEN 'PAID'::"SponsorChargeStatus" ELSE 'PARTIAL'::"SponsorChargeStatus" END,
             "version" = "version" + 1
       WHERE "id" = ${a.chargeId} AND "sponsorId" = ${sponsorId} AND "status" IN ('OPEN', 'PARTIAL')
         AND "paidAmount" + ${x}::numeric <= "amount"`
    if (n !== 1) {
      throw new FinancialError('STATE_CONFLICT', 409, 'A charge no longer owes that much (it was paid or voided in the meantime). Refresh and try again.')
    }
    const existing = await tx.sponsorPaymentAllocation.findUnique({ where: { paymentId_chargeId: { paymentId, chargeId: a.chargeId } } })
    if (existing) {
      await tx.sponsorPaymentAllocation.update({ where: { id: existing.id }, data: { amount: add(existing.amount, a.amount).toFixed(2) } })
    } else {
      await tx.sponsorPaymentAllocation.create({ data: { paymentId, chargeId: a.chargeId, amount: x } })
    }
    total = add(total, a.amount)
  }
  if (gt(total, ZERO)) {
    const t = total.toFixed(2)
    const n = await tx.$executeRaw`
      UPDATE "sponsor_payments" SET "allocatedAmount" = "allocatedAmount" + ${t}::numeric
       WHERE "id" = ${paymentId} AND "allocatedAmount" + "refundedAmount" + ${t}::numeric <= "amount"`
    if (n !== 1) throw new FinancialError('OVER_LIMIT', 409, 'This payment has less money left to allocate than that.')
  }
  return total
}

export async function recordSponsorPayment(
  sponsorId: string,
  data: RecordSponsorPaymentInput,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
) {
  const now = opts.now ?? new Date()
  const today = schoolDayOf(now)
  const amount = round2(data.amount)
  if (!gt(amount, ZERO)) throw new FinancialError('VALIDATION_ERROR', 422, 'The amount must be more than zero.')
  if (data.paidAt && data.paidAt > today) throw new FinancialError('VALIDATION_ERROR', 422, 'The payment date cannot be in the future.')
  const reference = data.reference?.trim() || null
  if (data.method !== 'CASH' && !reference) {
    throw new FinancialError('VALIDATION_ERROR', 422, 'Enter the bank, mobile money or cheque reference of this payment.')
  }
  const paidAt = paidAtInstant(data.paidAt, now)

  const chequeClearing = await chequeNeedsClearing(data.method) // [P7-01]

  return runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const sponsor = await tx.sponsor.findUnique({ where: { id: sponsorId } })
    if (!sponsor) throw new FinancialError('NOT_FOUND', 404, 'That sponsor does not exist.')
    const account = await receivingAccount(tx as unknown as AccountReader, data.financialAccountId, data.method, chequeClearing)
    await assertDateOpen(tx, paidAt)

    const open = await tx.sponsorCharge.findMany({
      where: { sponsorId, status: { in: ['OPEN', 'PARTIAL'] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, amount: true, paidAmount: true },
    })
    const { allocations, rest } = planAllocations(amount, open, data.allocations)

    const year = Number(today.slice(0, 4))
    const paymentNumber = formatSponsorPaymentNumber(year, await nextNumber(tx, SPONSOR_PAYMENT_COUNTER_KEY, year))
    let payment
    try {
      payment = await tx.sponsorPayment.create({
        data: {
          paymentNumber, sponsorId, amount: amount.toFixed(2), method: data.method as PaymentMethod, financialAccountId: account.id,
          reference, paidAt, receivedByUid: actorUid, notes: data.notes ?? null,
        },
      })
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new FinancialError('DUPLICATE_REFERENCE', 409, 'This reference was already recorded on a sponsor payment into this account.')
      }
      throw err
    }
    const settled = await applyAllocations(tx, payment.id, sponsorId, allocations)

    const resolver = createMappingResolver(tx)
    const [arSponsorCode, advanceCode] = await Promise.all([resolver.code('AR.SPONSOR'), resolver.code('LIAB.SPONSOR_ADVANCE')])
    const description = `Sponsor payment ${paymentNumber} from ${sponsor.name}`
    const posted = await financialRegister.recordAndPost(tx, {
      type: 'SPONSOR_PAYMENT' as FinancialTransactionType,
      sourceType: 'SPONSOR_PAYMENT', sourceId: payment.id, eventKey: 'RECEIPT', direction: 'IN',
      amount, occurredAt: paidAt, actorUid, actorRole,
      partyType: 'SPONSOR', partyId: sponsorId, financialAccountId: account.id,
    }, sponsorPaymentPlan({
      debitCode: account.ledgerCode, arSponsorCode, advanceCode, settled, advance: rest, sponsorId, reference: paymentNumber, description,
    }))
    await tx.sponsorPayment.update({ where: { id: payment.id }, data: { transactionId: posted.transactionId } })
    await auditService.recordFinancial(tx, {
      action: 'finance.sponsor_payment_recorded', entityType: 'SponsorPayment', entityId: payment.id, actorUid, actorRole,
      financialTransactionId: posted.transactionId,
      after: { paymentNumber, sponsorId, amount: toNumber(amount), settled: toNumber(settled), heldInAdvance: toNumber(rest), method: data.method, accountId: account.id, reference },
    })
    return tx.sponsorPayment.findUniqueOrThrow({ where: { id: payment.id } })
  })
}

/** Use money a sponsor sent in advance to settle charges that arose later. */
export async function allocateSponsorPayment(
  paymentId: string,
  requested: ReadonlyArray<{ chargeId: string; amount: MoneyLike }>,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
) {
  const now = opts.now ?? new Date()
  return runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    // The payment row is locked so two people cannot spend the same advance at once.
    await tx.$queryRaw`SELECT "id" FROM "sponsor_payments" WHERE "id" = ${paymentId} FOR UPDATE`
    const payment = await tx.sponsorPayment.findUnique({ where: { id: paymentId } })
    if (!payment) throw new FinancialError('NOT_FOUND', 404, 'That sponsor payment does not exist.')
    const left = sub(sub(payment.amount, payment.allocatedAmount), payment.refundedAmount) // [P3-F3] less what is being given back
    if (!gt(left, ZERO)) throw new FinancialError('STATE_CONFLICT', 409, 'This payment has no money left to allocate.')
    const open = await tx.sponsorCharge.findMany({
      where: { sponsorId: payment.sponsorId, status: { in: ['OPEN', 'PARTIAL'] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, amount: true, paidAmount: true },
    })
    const { allocations } = planAllocations(left, open, requested)
    if (allocations.length === 0) throw new FinancialError('STATE_CONFLICT', 409, 'There is no open charge to allocate this money to.')
    const settled = await applyAllocations(tx, paymentId, payment.sponsorId, allocations)

    const resolver = createMappingResolver(tx)
    const [arSponsorCode, advanceCode] = await Promise.all([resolver.code('AR.SPONSOR'), resolver.code('LIAB.SPONSOR_ADVANCE')])
    const occurredAt = now
    await assertDateOpen(tx, occurredAt)
    const count = await tx.financialTransaction.count({ where: { sourceType: 'SPONSOR_PAYMENT', sourceId: paymentId } })
    const description = `Sponsor payment ${payment.paymentNumber}: money held in advance allocated`
    const posted = await financialRegister.recordAndPost(tx, {
      type: 'SPONSOR_PAYMENT' as FinancialTransactionType,
      sourceType: 'SPONSOR_PAYMENT', sourceId: paymentId, eventKey: `ALLOCATE:${count}`, direction: 'NONE',
      amount: settled, occurredAt, actorUid, actorRole, partyType: 'SPONSOR', partyId: payment.sponsorId,
    }, sponsorPaymentPlan({
      debitCode: advanceCode, debitParty: 'SPONSOR', arSponsorCode, advanceCode, settled, advance: ZERO, sponsorId: payment.sponsorId,
      reference: payment.paymentNumber, description,
    }))
    await auditService.recordFinancial(tx, {
      action: 'finance.sponsor_advance_allocated', entityType: 'SponsorPayment', entityId: paymentId, actorUid, actorRole,
      financialTransactionId: posted.transactionId, after: { paymentNumber: payment.paymentNumber, allocated: toNumber(settled) },
    })
    return tx.sponsorPayment.findUniqueOrThrow({ where: { id: paymentId } })
  })
}

/** Called when an invoice is voided: its charge is voided with it, unless the sponsor already paid on it. */
export async function voidChargeForInvoice(
  tx: Parameters<Parameters<typeof runFinancialTransaction>[1]>[0],
  invoiceId: string,
  now: Date,
) {
  const charge = await tx.sponsorCharge.findUnique({ where: { invoiceId } })
  if (!charge || charge.status === 'VOID') return null
  if (gt(charge.paidAmount, ZERO)) {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      'The sponsor has already paid MWK ' + round2(charge.paidAmount).toFixed(2) + ' on this invoice, so it cannot be voided. Credit note the invoice instead.',
    )
  }
  const claim = await tx.sponsorCharge.updateMany({
    where: { id: charge.id, status: 'OPEN', paidAmount: 0 }, data: { status: 'VOID', voidedAt: now, version: { increment: 1 } },
  })
  if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'The sponsor charge on this invoice changed while it was being voided. Try again.')
  return charge
}
