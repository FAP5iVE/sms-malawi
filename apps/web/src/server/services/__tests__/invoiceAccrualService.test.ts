// @vitest-environment node
/**
 * invoiceAccrualService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-01 / P3-02 (T-01 variants; PR-01, PR-02; INV-24, INV-25).
 *
 * The arithmetic and the posting plans are tested as pure functions (no database). The transaction around them is
 * tested with Prisma and the register mocked: what is written, what is booked, and that a release is claimed once.
 * That two connections cannot both release a line is proven in the integration suite, which is not run here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(),
    create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    $queryRaw: vi.fn(),
    invoice: model(), invoiceLineItem: model(), feeStructure: model(), scholarship: model(), sponsorCharge: model(),
    idempotencyRecord: model(), jobRun: { createMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  }
  prisma.$transaction = vi.fn()
  return {
    prisma, recordAndPost: vi.fn(), audit: vi.fn(), assertDateOpen: vi.fn(), nextInvoiceNumber: vi.fn(),
    isFinanceV2: vi.fn(), get: vi.fn(), getTermDates: vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen: h.assertDateOpen }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextInvoiceNumber: h.nextInvoiceNumber }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: h.isFinanceV2, get: h.get, getTermDates: h.getTermDates, getMany: vi.fn(),
}))
// The resolver answers with the default codes, as it does while the registry flag is off.
vi.mock('@/server/services/accountMappingService', async () => {
  const actual = await vi.importActual<typeof import('../accountMappingService')>('../accountMappingService')
  const { defaultCodeFor } = await import('@shared/constants/chartOfAccounts')
  return {
    ...actual,
    createMappingResolver: () => ({
      code: async (k: string) => defaultCodeFor(k as never),
      codes: async (keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, defaultCodeFor(k as never)])),
    }),
  }
})

import {
  computeInvoiceLines, dayToDate, generateInvoiceV2, journalLinesFrom, recognitionDayFor, recognitionPlan, releaseDeferredRevenue,
  releaseInvoiceDeferred, releasePlan, type PlanContext,
} from '../invoiceAccrualService'
import { FinancialError } from '../../lib/financialUnitOfWork'

const dec = (v: string | number) => new Decimal(v)
const fee = (id: string, amount: string, category = 'TUITION', revenueMappingKey: string | null = null) =>
  ({ id, name: `Fee ${id}`, amount, category, revenueMappingKey })

const codes: PlanContext['codes'] = {
  ar: '1100', arSponsor: '1120', deferred: '2210',
  revenue: (key) => ({ 'REVENUE.FEE.TUITION': '4000', 'REVENUE.FEE.TRANSPORT': '4400', 'REVENUE.FEE.OTHER': '4800' } as Record<string, string>)[key] ?? '4999',
}
const ctx: PlanContext = { codes, studentId: 'stu-1', sponsorId: 'sp-1', postingDay: '2026-12-07' }
const totals = (lines: Array<{ debit?: number; credit?: number }>) => ({
  debit: lines.reduce((a, l) => a + (l.debit ?? 0), 0),
  credit: lines.reduce((a, l) => a + (l.credit ?? 0), 0),
})

// ─────────────────────────────────────────────────────────────────────────────
describe('computeInvoiceLines', () => {
  it('no discount: every line is its fee, the total is the subtotal', () => {
    const r = computeInvoiceLines({ fees: [fee('a', '100000'), fee('b', '25000.50', 'TRANSPORT')] })
    expect(r.subtotal.toString()).toBe('125000.5')
    expect(r.discount.toString()).toBe('0')
    expect(r.totalAmount.toString()).toBe('125000.5')
    expect(r.lines.map((l) => l.revenueMappingKey)).toEqual(['REVENUE.FEE.TUITION', 'REVENUE.FEE.TRANSPORT'])
    expect(r.lines.every((l) => l.discountShare.isZero() && l.sponsorFundedShare.isZero())).toBe(true)
  })

  it('a percentage award is shared across the lines to the cent', () => {
    const r = computeInvoiceLines({
      fees: [fee('a', '33.33'), fee('b', '33.33'), fee('c', '33.34')],
      award: { id: 's', discountType: 'PERCENTAGE', value: 10 },
    })
    expect(r.discount.toString()).toBe('10')
    expect(r.lines.reduce((a, l) => a.plus(l.discountShare), dec(0)).toString()).toBe('10')
    expect(r.totalAmount.toString()).toBe('90')
    expect(r.lines.reduce((a, l) => a.plus(l.amount), dec(0)).toString()).toBe('90')
  })

  it('a fixed award larger than the subtotal never makes a negative invoice', () => {
    const r = computeInvoiceLines({ fees: [fee('a', '100')], award: { id: 's', discountType: 'FIXED', value: 500 } })
    expect(r.totalAmount.toString()).toBe('0')
    expect(r.lines[0]!.amount.toString()).toBe('0')
  })

  it('a manual discount stacks on the award but never exceeds what is left', () => {
    const r = computeInvoiceLines({
      fees: [fee('a', '100')], award: { id: 's', discountType: 'FIXED', value: 80 }, manualDiscount: 50,
    })
    expect(r.discount.toString()).toBe('100')
    expect(r.totalAmount.toString()).toBe('0')
  })

  it('a sponsor-funded award marks its share on the lines (INV-25) and never more than the discount of a line', () => {
    const r = computeInvoiceLines({
      fees: [fee('a', '70000'), fee('b', '30000', 'TRANSPORT')],
      award: { id: 's', discountType: 'PERCENTAGE', value: 50, fundedBy: 'SPONSOR', sponsorId: 'sp-1' },
      manualDiscount: 1000,
    })
    expect(r.discount.toString()).toBe('51000')
    expect(r.sponsorFundedDiscount.toString()).toBe('50000')
    for (const l of r.lines) expect(l.sponsorFundedShare.lte(l.discountShare)).toBe(true)
    expect(r.totalAmount.toString()).toBe('49000')
  })

  it('a line snapshots the revenue key the fee names, otherwise the key of its category', () => {
    const r = computeInvoiceLines({ fees: [fee('a', '10', 'TUITION', 'REVENUE.FEE.LEVY'), fee('b', '10', 'UNIFORM')] })
    expect(r.lines.map((l) => l.revenueMappingKey)).toEqual(['REVENUE.FEE.LEVY', 'REVENUE.FEE.UNIFORM'])
  })

  it('refuses no fees and a negative manual discount', () => {
    expect(() => computeInvoiceLines({ fees: [] })).toThrow(FinancialError)
    expect(() => computeInvoiceLines({ fees: [fee('a', '10')], manualDiscount: -1 })).toThrow(/negative/)
  })

  it('holds for many awkward combinations: the lines always add up to the cent', () => {
    let seed = 12345
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    for (let n = 0; n < 300; n++) {
      const count = 1 + Math.floor(next() * 6)
      const fees = Array.from({ length: count }, (_, i) => fee(`f${i}`, (Math.round(next() * 10_000_000) / 100).toFixed(2)))
      const pct = Math.round(next() * 10000) / 100
      const sponsor = next() > 0.5
      const r = computeInvoiceLines({
        fees,
        award: { id: 'a', discountType: next() > 0.5 ? 'PERCENTAGE' : 'FIXED', value: pct, fundedBy: sponsor ? 'SPONSOR' : 'SCHOOL' },
        manualDiscount: next() > 0.7 ? Math.round(next() * 100000) / 100 : null,
      })
      const grossSum = r.lines.reduce((a, l) => a.plus(l.grossAmount), dec(0))
      const shareSum = r.lines.reduce((a, l) => a.plus(l.discountShare), dec(0))
      const amountSum = r.lines.reduce((a, l) => a.plus(l.amount), dec(0))
      const sponsorSum = r.lines.reduce((a, l) => a.plus(l.sponsorFundedShare), dec(0))
      expect(amountSum.equals(grossSum.minus(shareSum))).toBe(true)
      expect(shareSum.equals(r.discount)).toBe(true)
      expect(amountSum.equals(r.totalAmount)).toBe(true)
      expect(sponsorSum.equals(r.sponsorFundedDiscount)).toBe(true)
      for (const l of r.lines) {
        expect(l.amount.gte(0)).toBe(true)
        expect(l.sponsorFundedShare.lte(l.discountShare)).toBe(true)
      }
    }
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('recognitionDayFor (D-01b, OQ-08)', () => {
  const termDates = {
    term1: { start: '2026-09-07', end: '2026-12-18' },
    term2: { start: '2027-01-11', end: '2027-04-02' },
    term3: { start: '2027-04-26', end: '2027-07-23' },
  }
  const base = { currentAcademicYear: '2026/2027', termDates, today: '2026-12-07' }

  it('ON_INVOICE: the day it is raised', () => {
    expect(recognitionDayFor({ ...base, mode: 'ON_INVOICE', academicYear: '2026/2027', term: 2 })).toBe('2026-12-07')
  })
  it('TERM_START: the first day of the invoice term, from the settings', () => {
    expect(recognitionDayFor({ ...base, mode: 'TERM_START', academicYear: '2026/2027', term: 2 })).toBe('2027-01-11')
    expect(recognitionDayFor({ ...base, mode: 'TERM_START', academicYear: '2026/2027', term: 1 })).toBe('2026-09-07')
  })
  it('another academic year uses the same dates shifted by the years between', () => {
    expect(recognitionDayFor({ ...base, mode: 'TERM_START', academicYear: '2027/2028', term: 1 })).toBe('2027-09-07')
    expect(recognitionDayFor({ ...base, mode: 'TERM_START', academicYear: '2025/2026', term: 3 })).toBe('2026-04-26')
  })
  it('no usable date: recognised now rather than deferred for ever', () => {
    const none = { ...termDates, term2: { start: 'soon', end: '' } }
    expect(recognitionDayFor({ ...base, termDates: none, mode: 'TERM_START', academicYear: '2026/2027', term: 2 })).toBe('2026-12-07')
    expect(recognitionDayFor({ ...base, mode: 'TERM_START', academicYear: 'next year', term: 1 })).toBe('2026-12-07')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('recognitionPlan (PR-01, PR-09)', () => {
  const line = (amount: string, key: string, day: string | null, sponsor = '0') =>
    ({ amount, sponsorFundedShare: sponsor, revenueMappingKey: key, recognitionDay: day })

  it('a deferred invoice: receivable against deferred income, nothing in revenue yet', () => {
    const plan = recognitionPlan([line('100000', 'REVENUE.FEE.TUITION', '2027-01-11'), line('20000', 'REVENUE.FEE.TRANSPORT', '2027-01-11')], ctx, 'INV-1', 'Invoice')!
    expect(plan.lines).toEqual([
      expect.objectContaining({ accountCode: '1100', debit: 120000, partyType: 'STUDENT', partyId: 'stu-1' }),
      expect.objectContaining({ accountCode: '2210', credit: 120000 }),
    ])
  })

  it('a term that has started: the receivable against each line revenue key', () => {
    const plan = recognitionPlan([line('100000', 'REVENUE.FEE.TUITION', '2026-09-07'), line('20000', 'REVENUE.FEE.TRANSPORT', '2026-09-07')], ctx, 'INV-1', 'Invoice')!
    expect(plan.lines.map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])).toEqual([
      ['1100', 120000, 0], ['4000', 0, 100000], ['4400', 0, 20000],
    ])
  })

  it('a sponsor-funded part is a receivable from the sponsor and the revenue is the gross less the school-funded discount', () => {
    // fee 100000, award 50000 paid by the sponsor: the family owes 50000, the sponsor owes 50000, revenue is 100000
    const plan = recognitionPlan([line('50000', 'REVENUE.FEE.TUITION', '2026-09-07', '50000')], ctx, 'INV-1', 'Invoice')!
    expect(plan.lines.map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])).toEqual([
      ['1100', 50000, 0], ['1120', 50000, 0], ['4000', 0, 100000],
    ])
    expect(plan.lines.find((l) => l.accountCode === '1120')).toMatchObject({ partyType: 'SPONSOR', partyId: 'sp-1' })
  })

  it('mixed dates: some lines to revenue, some to deferred income, and it balances', () => {
    const plan = recognitionPlan([line('100', 'REVENUE.FEE.TUITION', '2026-09-07'), line('40', 'REVENUE.FEE.TRANSPORT', '2027-01-11')], ctx, 'INV-1', 'Invoice')!
    const t = totals(plan.lines)
    expect(t.debit).toBe(140)
    expect(t.credit).toBe(140)
    expect(plan.lines.map((l) => l.accountCode).sort()).toEqual(['1100', '2210', '4000'])
  })

  it('a credit note (negative line) turns the entry round: revenue or deferred income is debited, the receivable credited', () => {
    const deferred = recognitionPlan([line('-3000', 'REVENUE.FEE.TUITION', '2027-01-11')], ctx, 'INV-1', 'Credit note')!
    expect(deferred.lines.map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])).toEqual([['2210', 3000, 0], ['1100', 0, 3000]])
    const earned = recognitionPlan([line('-3000', 'REVENUE.FEE.TUITION', '2026-09-07')], ctx, 'INV-1', 'Credit note')!
    expect(earned.lines.map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])).toEqual([['4000', 3000, 0], ['1100', 0, 3000]])
  })

  it('a fully discounted invoice posts nothing', () => {
    expect(recognitionPlan([line('0', 'REVENUE.FEE.TUITION', '2026-09-07')], ctx, 'INV-1', 'Invoice')).toBeNull()
  })

  it('always balances, whatever the lines', () => {
    const lines = [
      line('33.33', 'REVENUE.FEE.TUITION', '2026-09-07', '10.01'), line('66.67', 'REVENUE.FEE.TRANSPORT', '2027-01-11', '0.5'),
      line('-5.55', 'REVENUE.FEE.OTHER', null), line('12.34', 'REVENUE.FEE.OTHER', '2027-03-01', '3'),
    ]
    const t = totals(recognitionPlan(lines, ctx, 'INV-1', 'Invoice')!.lines)
    expect(t.debit).toBeCloseTo(t.credit, 2)
  })
})

describe('releasePlan (PR-02)', () => {
  const base = { codes, reference: 'INV-1', description: 'Release' }
  it('Dr deferred income / Cr revenue', () => {
    const plan = releasePlan({ ...base, release: '100000', revenueMappingKey: 'REVENUE.FEE.TUITION' })!
    expect(plan.lines.map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])).toEqual([['2210', 100000, 0], ['4000', 0, 100000]])
  })
  it('a negative release (a credit note line) turns round', () => {
    const plan = releasePlan({ ...base, release: '-3000', revenueMappingKey: 'REVENUE.FEE.TUITION' })!
    expect(plan.lines.map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])).toEqual([['4000', 3000, 0], ['2210', 0, 3000]])
  })
  it('nothing to release, nothing to post', () => {
    expect(releasePlan({ ...base, release: '0', revenueMappingKey: 'REVENUE.FEE.TUITION' })).toBeNull()
  })
})

describe('journalLinesFrom', () => {
  it('nets entries to one line per account and drops zero nets', () => {
    const lines = journalLinesFrom([
      { code: '1100', signed: dec(10) }, { code: '1100', signed: dec(5) }, { code: '4000', signed: dec(-15) }, { code: '2210', signed: dec(0) },
    ], 's', null, 'memo')
    expect(lines.map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])).toEqual([['1100', 15, 0], ['4000', 0, 15]])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('generateInvoiceV2', () => {
  const now = new Date('2026-12-07T08:00:00.000Z')
  const termDates = {
    term1: { start: '2026-09-07', end: '2026-12-18' },
    term2: { start: '2027-01-11', end: '2027-04-02' },
    term3: { start: '2027-04-26', end: '2027-07-23' },
  }
  const feeRows = [
    { id: 'f1', name: 'Tuition', amount: dec('100000'), category: 'TUITION', revenueMappingKey: null, isActive: true },
    { id: 'f2', name: 'Transport', amount: dec('20000'), category: 'TRANSPORT', revenueMappingKey: null, isActive: true },
  ]
  let settings: Record<string, unknown>

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(now)
    settings = { 'finance.revenueRecognitionMode': 'TERM_START', current_academic_year: '2026/2027' }
    h.get.mockImplementation(async (k: string) => settings[k])
    h.getTermDates.mockResolvedValue(termDates)
    h.isFinanceV2.mockResolvedValue(true)
    h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
    h.prisma.$queryRaw.mockResolvedValue([])
    h.prisma.invoice.findUnique.mockResolvedValue(null)
    h.prisma.feeStructure.findMany.mockResolvedValue(feeRows)
    h.prisma.scholarship.findFirst.mockResolvedValue(null)
    h.nextInvoiceNumber.mockResolvedValue('INV-2026-000001')
    h.prisma.invoice.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'inv-1', ...data }))
    h.recordAndPost.mockResolvedValue({ transactionId: 'ft1', transactionNumber: 'TXN-1', journalEntryId: 'je1' })
  })

  const data = { studentId: 'stu-1', academicYear: '2026/2027', term: 2, feeStructureIds: ['f1', 'f2'] }
  const created = () => h.prisma.invoice.create.mock.calls[0]![0].data
  const plan = () => h.recordAndPost.mock.calls[0]![2]

  it('a next-term invoice is deferred: posted against deferred income, the lines carry their snapshot and date', async () => {
    await generateInvoiceV2(data, 'uid-1', 'finance', {})
    const inv = created()
    expect(inv.recognitionStatus).toBe('DEFERRED')
    expect(inv.recognitionDate).toEqual(dayToDate('2027-01-11'))
    expect(inv.totalAmount.toString()).toBe('120000')
    const lines = inv.lineItems.create
    expect(lines.map((l: { revenueMappingKey: string }) => l.revenueMappingKey)).toEqual(['REVENUE.FEE.TUITION', 'REVENUE.FEE.TRANSPORT'])
    expect(lines.every((l: { recognisedAmount: Decimal }) => l.recognisedAmount.isZero())).toBe(true)
    expect(lines.every((l: { kind: string; grossAmount: Decimal }) => l.kind === 'FEE' && l.grossAmount.gt(0))).toBe(true)

    const event = h.recordAndPost.mock.calls[0]![1]
    expect(event).toMatchObject({
      type: 'STUDENT_INVOICE_RECOGNITION', sourceType: 'INVOICE', sourceId: 'inv-1', eventKey: 'RECOGNITION:v1',
      partyType: 'STUDENT', partyId: 'stu-1',
    })
    expect(plan().lines.map((l: { accountCode: string; debit?: number; credit?: number }) => [l.accountCode, l.debit ?? 0, l.credit ?? 0]))
      .toEqual([['1100', 120000, 0], ['2210', 0, 120000]])
  })

  it('a term that has already started is recognised at once, per revenue key', async () => {
    await generateInvoiceV2({ ...data, term: 1 }, 'uid-1', 'finance', {})
    expect(created().recognitionStatus).toBe('POSTED')
    expect(created().lineItems.create.every((l: { recognisedAmount: Decimal; amount: Decimal }) => l.recognisedAmount.equals(l.amount))).toBe(true)
    expect(plan().lines.map((l: { accountCode: string }) => l.accountCode).sort()).toEqual(['1100', '4000', '4400'])
  })

  it('ON_INVOICE recognises at once whatever the term', async () => {
    settings['finance.revenueRecognitionMode'] = 'ON_INVOICE'
    await generateInvoiceV2(data, 'uid-1', 'finance', {})
    expect(created().recognitionStatus).toBe('POSTED')
  })

  it('an approved scholarship reduces the invoice; one not yet approved gives nothing', async () => {
    h.prisma.scholarship.findFirst.mockResolvedValue({ id: 'sch-1', discountType: 'PERCENTAGE', value: dec(10), approvalStatus: 'APPROVED' })
    await generateInvoiceV2(data, 'uid-1', 'finance', {})
    expect(created().discount.toString()).toBe('12000')
    expect(created().scholarshipId).toBe('sch-1')

    // The lookup asks for APPROVED awards only; a store holding just a pending one answers nothing.
    h.prisma.invoice.create.mockClear()
    const stored = { id: 'sch-2', discountType: 'PERCENTAGE', value: dec(10), approvalStatus: 'PENDING' }
    h.prisma.scholarship.findFirst.mockImplementation(async (q: { where: { approvalStatus?: string } }) =>
      (q.where.approvalStatus ? (q.where.approvalStatus === stored.approvalStatus ? stored : null) : stored))
    await generateInvoiceV2(data, 'uid-1', 'finance', {})
    expect(h.prisma.scholarship.findFirst).toHaveBeenLastCalledWith({ where: expect.objectContaining({ approvalStatus: 'APPROVED', isActive: true }) })
    expect(created().discount.toString()).toBe('0')
    expect(created().scholarshipId).toBeNull()
  })

  it('a sponsor-funded award creates one sponsor charge equal to the sponsor part of the discount (INV-25)', async () => {
    h.prisma.scholarship.findFirst.mockResolvedValue({
      id: 'sch-3', discountType: 'PERCENTAGE', value: dec(50), approvalStatus: 'APPROVED', fundingType: 'SPONSOR', sponsorId: 'sp-1',
    })
    h.prisma.invoice.create.mockImplementation(async ({ data: d }: { data: Record<string, unknown> }) => ({ id: 'inv-9', ...d, lineItems: [] }))
    await generateInvoiceV2(data, 'uid-1', 'finance', {})
    expect(h.prisma.sponsorCharge.create).toHaveBeenCalledTimes(1)
    const charge = h.prisma.sponsorCharge.create.mock.calls[0]![0].data
    expect(charge).toMatchObject({ sponsorId: 'sp-1', scholarshipId: 'sch-3', invoiceId: 'inv-9', studentId: 'stu-1' })
    expect(charge.amount).toBe('60000.00')
    // the invoice's own amount is what the student owes after the sponsor's half
    expect(created().totalAmount.toString()).toBe('60000')
  })

  it('a school-funded award creates no sponsor charge', async () => {
    h.prisma.scholarship.findFirst.mockResolvedValue({
      id: 'sch-4', discountType: 'PERCENTAGE', value: dec(50), approvalStatus: 'APPROVED', fundingType: 'SCHOOL', sponsorId: null,
    })
    await generateInvoiceV2(data, 'uid-1', 'finance', {})
    expect(h.prisma.sponsorCharge.create).not.toHaveBeenCalled()
  })

  it('refuses a second invoice for the same term, before and at the database', async () => {
    h.prisma.invoice.findUnique.mockResolvedValue({ id: 'old' })
    await expect(generateInvoiceV2(data, 'uid-1', 'finance', {})).rejects.toThrow('Invoice already exists for this term')
    h.prisma.invoice.findUnique.mockResolvedValue(null)
    h.prisma.invoice.create.mockRejectedValue({ code: 'P2002', meta: { target: ['studentId', 'academicYear', 'term'] } })
    await expect(generateInvoiceV2(data, 'uid-1', 'finance', {})).rejects.toThrow('Invoice already exists for this term')
  })

  it('a posting that fails takes the invoice with it (one transaction)', async () => {
    h.recordAndPost.mockRejectedValue(new FinancialError('PERIOD_CLOSED', 422, 'closed'))
    await expect(generateInvoiceV2(data, 'uid-1', 'finance', {})).rejects.toMatchObject({ code: 'PERIOD_CLOSED' })
    // Both the create and the posting ran inside the callback given to $transaction, so the rollback covers both.
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('refuses the same fee twice and fee types that are missing', async () => {
    await expect(generateInvoiceV2({ ...data, feeStructureIds: ['f1', 'f1'] }, 'u', 'finance', {})).rejects.toThrow(/twice/)
    h.prisma.feeStructure.findMany.mockResolvedValue([feeRows[0]])
    await expect(generateInvoiceV2(data, 'u', 'finance', {})).rejects.toThrow(/could not be found/)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('release of deferred income (PR-02, INV-24)', () => {
  const now = new Date('2027-01-11T06:00:00.000Z')
  const line = (over: Record<string, unknown> = {}) => ({
    id: 'l1', feeName: 'Tuition', amount: dec('100000'), sponsorFundedShare: dec(0), recognisedAmount: dec(0), version: 0,
    grossAmount: dec('100000'), revenueMappingKey: 'REVENUE.FEE.TUITION', recognitionDate: dayToDate('2027-01-11'), ...over,
  })
  const invoice = (lines: unknown[], over: Record<string, unknown> = {}) => ({
    id: 'inv-1', invoiceNumber: 'INV-2026-000001', status: 'UNPAID', studentId: 'stu-1', recognitionStatus: 'DEFERRED', lineItems: lines, ...over,
  })

  beforeEach(() => {
    vi.resetAllMocks()
    h.isFinanceV2.mockResolvedValue(true)
    h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
    h.prisma.$queryRaw.mockResolvedValue([])
    h.prisma.invoiceLineItem.updateMany.mockResolvedValue({ count: 1 })
    h.recordAndPost.mockResolvedValue({ transactionId: 'ft1', transactionNumber: 'TXN-1', journalEntryId: 'je1' })
    h.assertDateOpen.mockResolvedValue(undefined)
  })

  it('a line whose day has come is claimed once and released: Dr deferred / Cr revenue, dated the recognition day', async () => {
    h.prisma.invoice.findUnique.mockResolvedValue(invoice([line()]))
    h.prisma.invoiceLineItem.findMany.mockResolvedValue([{ amount: dec('100000'), sponsorFundedShare: dec(0), recognisedAmount: dec('100000') }])
    const r = await releaseInvoiceDeferred('inv-1', now)
    expect(r.lines).toBe(1)
    expect(r.amount.toString()).toBe('100000')
    expect(h.prisma.invoiceLineItem.updateMany).toHaveBeenCalledWith({
      where: { id: 'l1', recognisedAmount: dec(0), version: 0 },
      data: { recognisedAmount: dec('100000'), version: { increment: 1 } },
    })
    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({ type: 'DEFERRED_INCOME_RELEASE', sourceId: 'inv-1', eventKey: 'RELEASE:l1', occurredAt: dayToDate('2027-01-11') })
    expect(plan.lines.map((l: { accountCode: string; debit?: number; credit?: number }) => [l.accountCode, l.debit ?? 0, l.credit ?? 0]))
      .toEqual([['2210', 100000, 0], ['4000', 0, 100000]])
    expect(h.prisma.invoice.update).toHaveBeenCalledWith({ where: { id: 'inv-1' }, data: { recognitionStatus: 'POSTED' } })
  })

  it('a line another run released first is skipped: nothing is booked twice', async () => {
    h.prisma.invoice.findUnique.mockResolvedValue(invoice([line()]))
    h.prisma.invoiceLineItem.updateMany.mockResolvedValue({ count: 0 })
    h.prisma.invoiceLineItem.findMany.mockResolvedValue([{ amount: dec('100000'), sponsorFundedShare: dec(0), recognisedAmount: dec(0) }])
    const r = await releaseInvoiceDeferred('inv-1', now)
    expect(r.lines).toBe(0)
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('a line already fully recognised, a line whose day has not come, and a voided invoice are left alone', async () => {
    h.prisma.invoice.findUnique.mockResolvedValue(invoice([
      line({ id: 'done', recognisedAmount: dec('100000') }),
      line({ id: 'later', recognitionDate: dayToDate('2027-04-26') }),
    ]))
    h.prisma.invoiceLineItem.findMany.mockResolvedValue([{ amount: dec('100000'), sponsorFundedShare: dec(0), recognisedAmount: dec(0) }])
    expect((await releaseInvoiceDeferred('inv-1', now)).lines).toBe(0)
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(h.prisma.invoice.update).not.toHaveBeenCalled() // still deferred: one line is yet to come

    h.prisma.invoice.findUnique.mockResolvedValue(invoice([line()], { status: 'VOID' }))
    expect((await releaseInvoiceDeferred('inv-1', now)).lines).toBe(0)
  })

  it('a recognition day that is now in a closed period is dated today instead', async () => {
    h.prisma.invoice.findUnique.mockResolvedValue(invoice([line({ recognitionDate: dayToDate('2027-01-05') })]))
    h.prisma.invoiceLineItem.findMany.mockResolvedValue([{ amount: dec('100000'), sponsorFundedShare: dec(0), recognisedAmount: dec('100000') }])
    h.assertDateOpen.mockRejectedValue(new FinancialError('PERIOD_CLOSED', 422, 'closed'))
    await releaseInvoiceDeferred('inv-1', now)
    expect(h.recordAndPost.mock.calls[0]![1].occurredAt).toEqual(now)
  })

  it('a line with a sponsor share releases amount plus the share (INV-25), a credit-note line releases a negative', async () => {
    h.prisma.invoice.findUnique.mockResolvedValue(invoice([
      line({ amount: dec('50000'), sponsorFundedShare: dec('50000') }),
      line({ id: 'cn', amount: dec('-3000'), grossAmount: dec('-3000') }),
    ]))
    h.prisma.invoiceLineItem.findMany.mockResolvedValue([])
    const r = await releaseInvoiceDeferred('inv-1', now)
    expect(r.amount.toString()).toBe('97000')
    const plans = h.recordAndPost.mock.calls.map((c) => c[2].lines)
    // Lines are released in id order: "cn" before "l1".
    expect(plans[0].map((l: { accountCode: string; debit?: number }) => [l.accountCode, l.debit ?? 0])).toEqual([['4000', 3000], ['2210', 0]])
    expect(plans[1].map((l: { accountCode: string; debit?: number }) => [l.accountCode, l.debit ?? 0])).toEqual([['2210', 100000], ['4000', 0]])
  })

  it('does nothing while receivables v2 is off', async () => {
    h.isFinanceV2.mockResolvedValue(false)
    expect(await releaseDeferredRevenue(now)).toMatchObject({ skipped: 'off', invoices: 0 })
    expect(h.prisma.invoice.findMany).not.toHaveBeenCalled()
  })

  it('one invoice that fails does not stop the others, and the run says so', async () => {
    h.prisma.invoice.findMany.mockResolvedValue([{ id: 'bad' }, { id: 'good' }])
    h.prisma.invoice.findUnique
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(invoice([line()], { id: 'good' }))
    h.prisma.invoiceLineItem.findMany.mockResolvedValue([{ amount: dec('100000'), sponsorFundedShare: dec(0), recognisedAmount: dec('100000') }])
    await expect(releaseDeferredRevenue(now)).rejects.toThrow(/1 of 2 invoices/)
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
  })
})
