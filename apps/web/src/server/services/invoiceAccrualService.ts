/**
 * apps/web/src/server/services/invoiceAccrualService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-01 / P3-02 (D-01, D-01b, X-19, X-21, X-23; posting rules PR-01, PR-02; Part 4 §2.1).
 * [PURPOSE]: Invoices that post to the ledger as receivables, and revenue that is recognised when it is earned.
 *
 *   generate   One transaction: the invoice, its lines (each a snapshot of what the fee was and which revenue account it
 *              posts to), the register row and the journal entry. PR-01:
 *                Dr Student fees receivable   what the family owes (sum of the lines)
 *                Dr Sponsors receivable       what a sponsor owes of the discount (P3-08; nil until a sponsor-funded award)
 *                Cr Revenue (per line key)    the line, when its recognition date has come
 *                Cr Deferred fee income       the line, until then
 *   release    PR-02, once a day: for every line whose recognition date has come, Dr Deferred fee income / Cr Revenue.
 *
 * Only runs while `finance.v2.receivables` is ON. With it OFF feeService keeps its previous behaviour (nothing posts when an
 * invoice is raised; the payment posts cash against revenue). Moving the invoices already raised to accrual is P9.
 *
 * Money is Decimal throughout (lib/money). A credit note, later, is a line with a negative amount that goes through the
 * same posting (Part 4 §2.6), which is why every figure here may be negative.
 */

import 'server-only'
import type { FeeCategory, FinancialTransactionType, InvoiceLineKind, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import {
  add, allocate, eq, gt, lt, lte, min, money, percentOf, round2, sub, sum, toNumber, ZERO, type MoneyLike,
} from '@/lib/money'
import { FinancialError, runFinancialTransaction, runJobOnce, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import type { PostingPlan } from '@/server/services/financialRegisterService'
import { createMappingResolver, revenueKeyForFee, type MappingResolver } from '@/server/services/accountMappingService'
import { assertDateOpen } from '@/server/services/financialPeriodService'
import { nextInvoiceNumber } from '@/server/services/invoiceNumberService'
import * as settingsService from '@/server/services/settingsService'
import * as auditService from '@/server/services/auditService'
import { SETTING_KEYS, type RevenueRecognitionMode } from '@shared/types/settings'
import type { AccountMappingKey } from '@shared/constants/chartOfAccounts'
import { schoolDayOf, todayInSchool } from '@shared/utils/assignment'
import type { JournalLineInput } from '@/server/services/accountingService'

// ─────────────────────────────────────────────────────────────────────────────
// PURE: dates
// ─────────────────────────────────────────────────────────────────────────────

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/

/** A calendar day (YYYY-MM-DD) as the instant the ledger stores it: that day at UTC midnight. */
export function dayToDate(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`)
}

export interface TermDates {
  term1: { start: string; end: string }
  term2: { start: string; end: string }
  term3: { start: string; end: string }
}

/** "2026/2027" → 2026. null when the text is not an academic year. */
export function openingYearOf(academicYear: string): number | null {
  const m = /^(\d{4})\/(\d{4})$/.exec(academicYear)
  return m && m[1] ? Number(m[1]) : null
}

/**
 * The day an invoice's fees become revenue (D-01b, OQ-08).
 *
 *   ON_INVOICE   the day it is raised.
 *   TERM_START   the first day of the invoice's term, from the term dates in the settings. Those dates describe the
 *                CURRENT academic year; for another year the same dates are shifted by the number of years between
 *                (a later year is deferred to the shifted date, an earlier year is simply recognised now).
 *                A term with no usable start date is recognised now rather than left deferred for ever.
 *
 * Returns the calendar day (YYYY-MM-DD). A day on or before today means "recognise now".
 */
export function recognitionDayFor(input: {
  mode: RevenueRecognitionMode
  academicYear: string
  term: number
  currentAcademicYear: string
  termDates: TermDates
  today: string
}): string {
  if (input.mode === 'ON_INVOICE') return input.today
  const termKey = (['term1', 'term2', 'term3'] as const)[input.term - 1]
  const start = termKey ? input.termDates[termKey]?.start : undefined
  const m = start ? YMD.exec(start) : null
  const invoiceYear = openingYearOf(input.academicYear)
  const currentYear = openingYearOf(input.currentAcademicYear)
  if (!m || !m[1] || invoiceYear === null || currentYear === null) return input.today
  const shifted = `${String(Number(m[1]) + (invoiceYear - currentYear)).padStart(4, '0')}-${m[2]}-${m[3]}`
  return YMD.test(shifted) ? shifted : input.today
}

// ─────────────────────────────────────────────────────────────────────────────
// PURE: the lines of an invoice
// ─────────────────────────────────────────────────────────────────────────────

export interface FeeForInvoice {
  id: string
  name: string
  amount: MoneyLike
  category: FeeCategory | string
  revenueMappingKey?: string | null
}

export interface AwardForInvoice {
  id: string
  discountType: 'PERCENTAGE' | 'FIXED' | string
  value: MoneyLike
  /** Who pays for the discount. Absent or SCHOOL: the school gives the revenue up. SPONSOR: a sponsor owes it (P3-08). */
  fundedBy?: 'SCHOOL' | 'SPONSOR' | null
  sponsorId?: string | null
}

export interface ComputedInvoiceLine {
  feeStructureId: string
  feeName: string
  feeCategory: FeeCategory
  /** The key of the revenue account this line posts to, fixed at the moment of invoicing. */
  revenueMappingKey: AccountMappingKey
  grossAmount: ReturnType<typeof money>
  discountShare: ReturnType<typeof money>
  sponsorFundedShare: ReturnType<typeof money>
  /** What the family owes for the line: gross less its discount share. */
  amount: ReturnType<typeof money>
}

export interface ComputedInvoice {
  lines: ComputedInvoiceLine[]
  subtotal: ReturnType<typeof money>
  discount: ReturnType<typeof money>
  sponsorFundedDiscount: ReturnType<typeof money>
  totalAmount: ReturnType<typeof money>
}

/**
 * Work out the lines of an invoice. Every figure is exact to the cent and adds up:
 *   sum(line.amount) = sum(gross) - discount          (what the family owes)
 *   sum(line.sponsorFundedShare) = the sponsor's part  (INV-25)
 * The discount is the award (a percentage of the subtotal, or a fixed amount) plus any one-off manual discount, never
 * more than the subtotal. It is shared across the lines in proportion to their gross amounts (largest remainder), so no
 * cent is lost. A manual discount is always paid by the school.
 */
export function computeInvoiceLines(input: {
  fees: readonly FeeForInvoice[]
  award?: AwardForInvoice | null
  manualDiscount?: MoneyLike | null
}): ComputedInvoice {
  const { fees } = input
  if (fees.length === 0) throw new FinancialError('VALIDATION_ERROR', 400, 'Select at least one fee type.')

  const grosses = fees.map((f) => {
    const g = round2(f.amount)
    if (lt(g, ZERO)) throw new FinancialError('VALIDATION_ERROR', 400, `The fee "${f.name}" has a negative amount.`)
    return g
  })
  const subtotal = sum(grosses)

  let awardDiscount = ZERO
  if (input.award) {
    awardDiscount = input.award.discountType === 'PERCENTAGE'
      ? percentOf(subtotal, input.award.value)
      : round2(input.award.value)
  }
  awardDiscount = min(awardDiscount, subtotal)
  const manual = input.manualDiscount ? round2(input.manualDiscount) : ZERO
  if (lt(manual, ZERO)) throw new FinancialError('VALIDATION_ERROR', 400, 'A manual discount cannot be negative.')
  const manualPart = min(manual, sub(subtotal, awardDiscount))
  const discount = add(awardDiscount, manualPart)
  const sponsorPart = input.award?.fundedBy === 'SPONSOR' ? awardDiscount : ZERO

  const shares = gt(discount, ZERO) ? allocate(discount, grosses) : grosses.map(() => ZERO)
  const sponsorShares = gt(sponsorPart, ZERO) ? allocate(sponsorPart, shares) : grosses.map(() => ZERO)

  const lines = fees.map((fee, i): ComputedInvoiceLine => {
    const gross = grosses[i] ?? ZERO
    const share = shares[i] ?? ZERO
    return {
      feeStructureId: fee.id,
      feeName: fee.name,
      feeCategory: fee.category as FeeCategory,
      revenueMappingKey: revenueKeyForFee({ category: String(fee.category), revenueMappingKey: fee.revenueMappingKey }),
      grossAmount: gross,
      discountShare: share,
      sponsorFundedShare: sponsorShares[i] ?? ZERO,
      amount: sub(gross, share),
    }
  })
  return {
    lines,
    subtotal,
    discount,
    sponsorFundedDiscount: sum(lines.map((l) => l.sponsorFundedShare)),
    totalAmount: sum(lines.map((l) => l.amount)),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// PURE: the posting
// ─────────────────────────────────────────────────────────────────────────────

/** A line as the posting sees it. Amounts may be negative (a credit note). */
export interface LineForPosting {
  amount: MoneyLike
  sponsorFundedShare: MoneyLike
  revenueMappingKey: string
  /** The day it becomes revenue. null or on or before the posting day: now. */
  recognitionDay: string | null
}

export interface PlanContext {
  codes: { ar: string; arSponsor: string; deferred: string; revenue(key: string): string }
  studentId: string
  sponsorId?: string | null
  postingDay: string
}

type Entry = { code: string; signed: ReturnType<typeof money>; party?: 'STUDENT' | 'SPONSOR' }

/** Collapse entries to one journal line per (account, party); a positive net is a debit, a negative a credit. Zero nets drop out. */
export function journalLinesFrom(entries: readonly Entry[], studentId: string, sponsorId: string | null | undefined, memo: string): JournalLineInput[] {
  const net = new Map<string, { code: string; party?: 'STUDENT' | 'SPONSOR'; signed: ReturnType<typeof money> }>()
  for (const e of entries) {
    const key = `${e.code}|${e.party ?? ''}`
    const prev = net.get(key)
    net.set(key, { code: e.code, party: e.party, signed: add(prev?.signed ?? ZERO, e.signed) })
  }
  const out: JournalLineInput[] = []
  for (const { code, party, signed } of net.values()) {
    if (eq(signed, ZERO)) continue
    const line: JournalLineInput = { accountCode: code, memo }
    if (gt(signed, ZERO)) line.debit = toNumber(signed)
    else line.credit = toNumber(signed.abs())
    if (party === 'STUDENT') { line.partyType = 'STUDENT'; line.partyId = studentId }
    if (party === 'SPONSOR' && sponsorId) { line.partyType = 'SPONSOR'; line.partyId = sponsorId }
    out.push(line)
  }
  // Debits first, as the ledger screens show them.
  return out.sort((a, b) => Number(Boolean(b.debit)) - Number(Boolean(a.debit)))
}

/**
 * PR-01 (and PR-09 for an added line or a credit note): the entry that records lines as receivable and, where their date
 * has come, as revenue.
 *   Dr AR.STUDENT   sum(line.amount)
 *   Dr AR.SPONSOR   sum(line.sponsorFundedShare)
 *   Cr revenue      line.amount + line.sponsorFundedShare, per snapshot key       } on or before the posting day
 *   Cr DEFERRED     the same, for a line whose day is still to come               }
 * A negative line turns its entries round (a credit note debits revenue or deferred income and credits the receivable).
 * The entry always balances: the debits are the sum of amount and sponsor share, and so are the credits.
 */
export function recognitionPlan(lines: readonly LineForPosting[], ctx: PlanContext, reference: string, description: string): PostingPlan | null {
  const entries: Entry[] = []
  for (const l of lines) {
    const amount = round2(l.amount)
    const sponsor = round2(l.sponsorFundedShare)
    const earned = add(amount, sponsor)
    entries.push({ code: ctx.codes.ar, signed: amount, party: 'STUDENT' })
    entries.push({ code: ctx.codes.arSponsor, signed: sponsor, party: 'SPONSOR' })
    const now = !l.recognitionDay || l.recognitionDay <= ctx.postingDay
    entries.push({ code: now ? ctx.codes.revenue(l.revenueMappingKey) : ctx.codes.deferred, signed: earned.negated() })
  }
  const jl = journalLinesFrom(entries, ctx.studentId, ctx.sponsorId, description)
  return jl.length === 0 ? null : { reference, description, lines: jl }
}

/** PR-02: Dr DEFERRED / Cr revenue, for the part of a line that has become revenue. A negative release turns round. */
export function releasePlan(input: {
  release: MoneyLike
  revenueMappingKey: string
  codes: { deferred: string; revenue(key: string): string }
  reference: string
  description: string
}): PostingPlan | null {
  const r = round2(input.release)
  if (eq(r, ZERO)) return null
  const entries: Entry[] = [
    { code: input.codes.deferred, signed: r },
    { code: input.codes.revenue(input.revenueMappingKey), signed: r.negated() },
  ]
  const jl = journalLinesFrom(entries, '', null, input.description)
  return { reference: input.reference, description: input.description, lines: jl }
}

/** Account codes for the receivables postings, read once per operation through the posting map (never hard-coded). */
export async function receivablesCodes(resolver: MappingResolver, revenueKeys: readonly string[] = []): Promise<PlanContext['codes']> {
  const base = await resolver.codes(['AR.STUDENT', 'AR.SPONSOR', 'LIAB.DEFERRED_INCOME'] as const)
  const revenue = new Map<string, string>()
  for (const key of new Set(revenueKeys)) revenue.set(key, await resolver.code(key as AccountMappingKey))
  return {
    ar: base['AR.STUDENT'],
    arSponsor: base['AR.SPONSOR'],
    deferred: base['LIAB.DEFERRED_INCOME'],
    revenue(key: string) {
      const code = revenue.get(key)
      if (!code) throw new FinancialError('NOT_CONFIGURED', 409, `No revenue account was resolved for "${key}".`)
      return code
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// GENERATE
// ─────────────────────────────────────────────────────────────────────────────

export interface GenerateInvoiceV2Input {
  studentId: string
  academicYear: string
  term: number
  feeStructureIds: string[]
  manualDiscount?: number
}

export interface GenerateInvoiceV2Options {
  applyScholarship?: boolean
  consumeCredit?: boolean
}

const INVOICE_INCLUDE = {
  lineItems: true,
  student: { select: { firstName: true, lastName: true, registrationNo: true, class: { select: { name: true } } } },
} satisfies Prisma.InvoiceInclude

async function readRecognitionSettings() {
  const [mode, current, termDates] = await Promise.all([
    settingsService.get(SETTING_KEYS.FINANCE_REVENUE_RECOGNITION_MODE),
    settingsService.get(SETTING_KEYS.CURRENT_ACADEMIC_YEAR),
    settingsService.getTermDates(),
  ])
  return { mode: mode as RevenueRecognitionMode, currentAcademicYear: current as string, termDates }
}

/** Hooks other tasks add to the end of invoice generation, inside the same transaction (credit in P3-04). */
export type AfterInvoiceCreated = (tx: FinancialTx, invoice: { id: string; studentId: string; totalAmount: MoneyLike }) => Promise<void>

export async function generateInvoiceV2(
  data: GenerateInvoiceV2Input,
  actorUid: string,
  actorRole: string,
  chargeOptions: GenerateInvoiceV2Options = {},
  hooks: { afterCreated?: AfterInvoiceCreated } = {},
) {
  const applyScholarship = chargeOptions.applyScholarship ?? true

  // A voided invoice does not hold the term (I-136): a corrected one may be raised.
  const existing = await prisma.invoice.findFirst({
    where: { studentId: data.studentId, academicYear: data.academicYear, term: data.term, status: { not: 'VOID' } },
    select: { id: true },
  })
  if (existing) throw new Error('Invoice already exists for this term')

  const uniqueIds = [...new Set(data.feeStructureIds)]
  if (uniqueIds.length !== data.feeStructureIds.length) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'The same fee type is selected twice.')
  }
  const fees = await prisma.feeStructure.findMany({ where: { id: { in: uniqueIds }, isActive: true } })
  if (fees.length === 0) throw new Error('Select at least one fee type.')
  if (fees.length !== uniqueIds.length) throw new Error('One or more selected fee types could not be found or are no longer active.')
  // Keep the order the caller chose.
  const ordered = uniqueIds.map((id) => fees.find((f) => f.id === id)).filter((f): f is (typeof fees)[number] => Boolean(f))

  const award = applyScholarship
    ? await prisma.scholarship.findFirst({ where: { studentId: data.studentId, academicYear: data.academicYear, isActive: true, approvalStatus: 'APPROVED' } })
    : null
  // Only an approved award gives a discount (SM-21): a draft or a pending one waits.
  const usableAward = award

  const computed = computeInvoiceLines({
    fees: ordered,
    award: usableAward
      ? {
          id: usableAward.id, discountType: usableAward.discountType, value: usableAward.value,
          fundedBy: usableAward.fundingType ?? 'SCHOOL', sponsorId: usableAward.sponsorId ?? null,
        }
      : null,
    manualDiscount: data.manualDiscount,
  })

  const settings = await readRecognitionSettings()
  const now = new Date()
  const today = todayInSchool(now)
  const recognitionDay = recognitionDayFor({
    mode: settings.mode, academicYear: data.academicYear, term: data.term,
    currentAcademicYear: settings.currentAcademicYear, termDates: settings.termDates, today,
  })
  const recognisedNow = recognitionDay <= today

  const dueDate = new Date(now)
  dueDate.setDate(dueDate.getDate() + 30) // net-30, not user-configurable per invoice

  const invoice = await runFinancialTransaction({ actorUid, maxWaitMs: 10_000, timeoutMs: 20_000 }, async (tx) => {
    const resolver = createMappingResolver(tx)
    const codes = await receivablesCodes(resolver, computed.lines.map((l) => l.revenueMappingKey))
    const invoiceNumber = await nextInvoiceNumber(tx, data.academicYear)

    let created
    try {
      created = await tx.invoice.create({
        data: {
          invoiceNumber,
          studentId: data.studentId,
          academicYear: data.academicYear,
          term: data.term,
          subtotal: computed.subtotal,
          discount: computed.discount,
          latePenalty: 0,
          totalAmount: computed.totalAmount,
          paidAmount: 0,
          balance: computed.totalAmount,
          status: lte(computed.totalAmount, ZERO) ? 'PAID' : 'UNPAID',
          dueDate,
          scholarshipId: usableAward?.id ?? null,
          recognitionDate: dayToDate(recognitionDay),
          recognitionStatus: recognisedNow ? 'POSTED' : 'DEFERRED',
          lineItems: {
            create: computed.lines.map((l) => ({
              kind: 'FEE' as InvoiceLineKind,
              feeStructureId: l.feeStructureId,
              feeName: l.feeName,
              feeCategory: l.feeCategory,
              revenueMappingKey: l.revenueMappingKey,
              grossAmount: l.grossAmount,
              discountShare: l.discountShare,
              sponsorFundedShare: l.sponsorFundedShare,
              amount: l.amount,
              paidAmount: 0,
              balance: l.amount,
              recognitionDate: dayToDate(recognitionDay),
              recognisedAmount: recognisedNow ? add(l.amount, l.sponsorFundedShare) : ZERO,
            })),
          },
        },
        include: INVOICE_INCLUDE,
      })
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002' && String((err as { meta?: { target?: unknown } }).meta?.target ?? '').match(/studentId|student_term/)) {
        throw new Error('Invoice already exists for this term')
      }
      throw err
    }

    const plan = recognitionPlan(
      computed.lines.map((l) => ({
        amount: l.amount, sponsorFundedShare: l.sponsorFundedShare,
        revenueMappingKey: l.revenueMappingKey, recognitionDay,
      })),
      { codes, studentId: data.studentId, sponsorId: usableAward?.sponsorId ?? null, postingDay: today },
      invoiceNumber,
      `Invoice ${invoiceNumber}, ${data.academicYear} term ${data.term}`,
    )
    if (plan) {
      await financialRegister.recordAndPost(tx, {
        type: 'STUDENT_INVOICE_RECOGNITION' as FinancialTransactionType,
        sourceType: 'INVOICE',
        sourceId: created.id,
        eventKey: 'RECOGNITION:v1',
        direction: 'NONE',
        amount: add(computed.totalAmount, computed.sponsorFundedDiscount),
        occurredAt: now,
        actorUid, actorRole,
        partyType: 'STUDENT',
        partyId: data.studentId,
      }, plan)
    }

    // INV-25: what the sponsor owes is exactly the sponsor-funded part of this invoice's discount.
    if (usableAward && usableAward.fundingType === 'SPONSOR' && usableAward.sponsorId && gt(computed.sponsorFundedDiscount, ZERO)) {
      await tx.sponsorCharge.create({
        data: {
          sponsorId: usableAward.sponsorId, scholarshipId: usableAward.id, invoiceId: created.id, studentId: data.studentId,
          amount: computed.sponsorFundedDiscount.toFixed(2),
        },
      })
    }

    await auditService.recordFinancial(tx, {
      action: 'finance.invoice_generated', entityType: 'Invoice', entityId: created.id, actorUid, actorRole,
      after: {
        invoiceNumber, studentId: data.studentId, academicYear: data.academicYear, term: data.term,
        subtotal: toNumber(computed.subtotal), discount: toNumber(computed.discount), totalAmount: toNumber(computed.totalAmount),
        scholarshipId: usableAward?.id ?? null, recognitionDate: recognitionDay,
        recognitionStatus: recognisedNow ? 'POSTED' : 'DEFERRED',
        feeStructureIds: uniqueIds,
      },
    })

    if (hooks.afterCreated) await hooks.afterCreated(tx, { id: created.id, studentId: data.studentId, totalAmount: computed.totalAmount })
    // Credit (and anything else a hook changes) shows in the invoice we hand back.
    return hooks.afterCreated
      ? tx.invoice.findUniqueOrThrow({ where: { id: created.id }, include: INVOICE_INCLUDE })
      : created
  })

  logger.info({
    event: 'invoice.generated', invoiceId: invoice.id, studentId: data.studentId, totalAmount: toNumber(computed.totalAmount),
    feeTypes: computed.lines.map((l) => l.feeName), recognition: recognisedNow ? 'POSTED' : 'DEFERRED', actorUid, actorRole,
  })
  return invoice
}

// ─────────────────────────────────────────────────────────────────────────────
// PREVIEW (bulk generator's dry run)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What an invoice would be, without writing anything: the same line arithmetic generateInvoiceV2 uses, so the bulk
 * generator's preview and the invoice it then creates agree to the cent. The shape follows feeService.computeInvoiceCharges
 * (which the preview used before), with the sponsor-funded part added. `totalAmount` is what the family would owe after any
 * credit on their account; `billed` is the fees before any discount.
 */
export async function previewInvoiceChargesV2(
  studentId: string,
  academicYear: string,
  feeStructureIds: string[],
  options: { applyScholarship?: boolean; consumeCredit?: boolean; manualDiscount?: number } = {},
) {
  const fees = await prisma.feeStructure.findMany({ where: { id: { in: feeStructureIds }, isActive: true } })
  if (fees.length === 0) throw new Error('Select at least one fee type.')
  if (fees.length !== feeStructureIds.length) throw new Error('One or more selected fee types could not be found or are no longer active.')
  const ordered = feeStructureIds.map((id) => fees.find((f) => f.id === id)).filter((f): f is (typeof fees)[number] => Boolean(f))

  const award = (options.applyScholarship ?? true)
    ? await prisma.scholarship.findFirst({ where: { studentId, academicYear, isActive: true, approvalStatus: 'APPROVED' } })
    : null
  const usable = award

  const computed = computeInvoiceLines({
    fees: ordered,
    award: usable
      ? { id: usable.id, discountType: usable.discountType, value: usable.value, fundedBy: usable.fundingType ?? 'SCHOOL', sponsorId: usable.sponsorId ?? null }
      : null,
    manualDiscount: options.manualDiscount,
  })

  const credits = (options.consumeCredit ?? true)
    ? await prisma.studentCredit.findMany({ where: { studentId, status: 'OPEN', amount: { gt: 0 } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    : []
  let left = computed.totalAmount
  const creditApplications: { id: string; amountUsed: number; remaining: number }[] = []
  for (const credit of credits) {
    if (lte(left, ZERO)) break
    const available = round2(credit.amount)
    const used = min(available, left)
    left = sub(left, used)
    creditApplications.push({ id: credit.id, amountUsed: toNumber(used), remaining: toNumber(sub(available, used)) })
  }
  const creditApplied = sum(creditApplications.map((c) => c.amountUsed))

  return {
    feeStructures: ordered,
    subtotal: toNumber(computed.subtotal),
    billed: toNumber(computed.subtotal),
    scholarship: usable,
    discount: toNumber(computed.discount),
    sponsorFunded: toNumber(computed.sponsorFundedDiscount),
    lineItemsData: computed.lines.map((l) => ({
      feeStructureId: l.feeStructureId, feeName: l.feeName, amount: toNumber(l.amount), paidAmount: 0, balance: toNumber(l.amount),
    })),
    totalAmount: toNumber(sub(computed.totalAmount, creditApplied)),
    creditApplications,
    creditApplied: toNumber(creditApplied),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// RELEASE (PR-02)
// ─────────────────────────────────────────────────────────────────────────────

export const RECOGNITION_ACTOR = 'system:revenue-recognition'

export interface RecognitionRunResult {
  skipped?: 'off'
  invoices: number
  lines: number
  amount: number
}

/**
 * Release deferred fee income for every line whose recognition date has come: Dr Deferred fee income / Cr revenue (the
 * line's snapshot key). Each invoice is its own transaction. Each line is claimed first (its recognisedAmount moves from
 * what it was to the full amount, once), so two runs at once, or a rerun, release it exactly once (INV-24).
 *
 * A release is dated the recognition date. If that date is now in a closed financial period, it is dated today instead
 * (the income is still recognised; the closed period is left as it was).
 */
export async function releaseDeferredRevenue(now: Date = new Date()): Promise<RecognitionRunResult> {
  if (!(await settingsService.isFinanceV2('receivables'))) return { skipped: 'off', invoices: 0, lines: 0, amount: 0 }

  const today = todayInSchool(now)
  const candidates = await prisma.invoice.findMany({
    where: {
      recognitionStatus: 'DEFERRED',
      status: { not: 'VOID' },
      lineItems: { some: { recognitionDate: { lte: dayToDate(today) } } },
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  })

  const result: RecognitionRunResult = { invoices: 0, lines: 0, amount: 0 }
  const failures: unknown[] = []
  for (const { id } of candidates) {
    try {
      const done = await releaseInvoiceDeferred(id, now)
      if (done.lines > 0) {
        result.invoices += 1
        result.lines += done.lines
        result.amount = toNumber(add(result.amount, done.amount))
      }
    } catch (err) {
      failures.push(err)
      logger.error({ event: 'revenue_recognition.invoice_failed', invoiceId: id, err })
    }
  }
  logger.info({ event: 'revenue_recognition.run', ...result, candidates: candidates.length })
  if (failures.length > 0) {
    throw new Error(
      `Revenue recognition: ${failures.length} of ${candidates.length} invoices could not be released (${result.invoices} were).`,
      { cause: failures[0] },
    )
  }
  return result
}

/** One invoice's due releases. Exported for tests and for the invoice screen's "recognise now" check. */
export async function releaseInvoiceDeferred(invoiceId: string, now: Date = new Date()): Promise<{ lines: number; amount: ReturnType<typeof money> }> {
  const today = todayInSchool(now)
  return runFinancialTransaction({ actorUid: RECOGNITION_ACTOR }, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${invoiceId} FOR UPDATE`
    const invoice = await tx.invoice.findUnique({
      where: { id: invoiceId },
      select: { id: true, invoiceNumber: true, status: true, studentId: true, recognitionStatus: true, lineItems: true },
    })
    if (!invoice || invoice.status === 'VOID' || invoice.recognitionStatus === 'NOT_POSTED') return { lines: 0, amount: ZERO }

    const resolver = createMappingResolver(tx)
    let released = 0
    let total: ReturnType<typeof money> = ZERO
    for (const line of [...invoice.lineItems].sort((a, b) => a.id.localeCompare(b.id))) {
      if (line.grossAmount === null || !line.recognitionDate || !line.revenueMappingKey) continue
      if (schoolDayOf(line.recognitionDate) > today) continue
      const target = add(line.amount, line.sponsorFundedShare)
      const release = sub(target, line.recognisedAmount)
      if (eq(release, ZERO)) continue

      const claim = await tx.invoiceLineItem.updateMany({
        where: { id: line.id, recognisedAmount: line.recognisedAmount, version: line.version },
        data: { recognisedAmount: target, version: { increment: 1 } },
      })
      if (claim.count !== 1) continue // someone else released it first

      let when = line.recognitionDate
      try {
        await assertDateOpen(tx, when)
      } catch (err) {
        if (err instanceof FinancialError && err.code === 'PERIOD_CLOSED') when = now
        else throw err
      }
      const codes = await receivablesCodes(resolver, [line.revenueMappingKey])
      const plan = releasePlan({
        release, revenueMappingKey: line.revenueMappingKey, codes,
        reference: invoice.invoiceNumber,
        description: `Fee income recognised: ${line.feeName}, invoice ${invoice.invoiceNumber}`,
      })
      if (plan) {
        await financialRegister.recordAndPost(tx, {
          type: 'DEFERRED_INCOME_RELEASE' as FinancialTransactionType,
          sourceType: 'INVOICE',
          sourceId: invoice.id,
          eventKey: `RELEASE:${line.id}`,
          direction: 'NONE',
          amount: release.abs(),
          occurredAt: when,
          actorUid: RECOGNITION_ACTOR, actorRole: 'system',
          partyType: 'STUDENT', partyId: invoice.studentId,
        }, plan)
      }
      released += 1
      total = add(total, release)
    }

    // Fully recognised once no line has anything left to release.
    const remaining = await tx.invoiceLineItem.findMany({
      where: { invoiceId: invoice.id, grossAmount: { not: null } },
      select: { amount: true, sponsorFundedShare: true, recognisedAmount: true },
    })
    const open = remaining.some((l) => !eq(add(l.amount, l.sponsorFundedShare), l.recognisedAmount))
    if (!open && invoice.recognitionStatus === 'DEFERRED') {
      await tx.invoice.update({ where: { id: invoice.id }, data: { recognitionStatus: 'POSTED' } })
    }
    if (released > 0) {
      await auditService.recordFinancial(tx, {
        action: 'finance.revenue_recognised', entityType: 'Invoice', entityId: invoice.id,
        actorUid: RECOGNITION_ACTOR, actorRole: 'system',
        after: { lines: released, amount: toNumber(total), fullyRecognised: !open },
      })
    }
    return { lines: released, amount: total }
  })
}

/** One run per school day, like the other scheduled jobs (Part 4 §1.7). */
export async function dailyRevenueRecognitionJob(): Promise<RecognitionRunResult & { alreadyRan?: boolean }> {
  const outcome = await runJobOnce('revenue-recognition', todayInSchool(), () => releaseDeferredRevenue())
  if (!outcome.ran) {
    logger.info({ event: 'revenue_recognition.skipped', reason: 'already run or running today' })
    return { invoices: 0, lines: 0, amount: 0, alreadyRan: true }
  }
  return outcome.result
}
