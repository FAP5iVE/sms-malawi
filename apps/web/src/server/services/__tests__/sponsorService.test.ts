// @vitest-environment node
/**
 * sponsorService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-08 (INV-09, INV-25, PR-10; Part 4 §4.4).
 *
 * In-memory rows. The conditional UPDATEs on charges and payments are raw SQL in the service; the fake `$executeRaw` applies
 * the same conditions, so "cannot take more than is owed" and "cannot spend an advance twice" are exercised. The statements
 * themselves, the CHECKs and the unique index are proven by the migration run.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({ recordAndPost: vi.fn(), audit: vi.fn(), runTx: vi.fn(), assertDateOpen: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen: h.assertDateOpen }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(async () => 3), nextInvoiceNumber: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true), get: vi.fn(), getMany: vi.fn() }))
vi.mock('@/server/lib/financialUnitOfWork', async () => {
  const actual = await vi.importActual<typeof import('../../lib/financialUnitOfWork')>('../../lib/financialUnitOfWork')
  return { ...actual, runFinancialTransaction: (_o: unknown, fn: (tx: unknown) => unknown) => h.runTx(fn) }
})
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
  allocateSponsorPayment, chargeStatusFor, formatSponsorPaymentNumber, planAllocations, recordSponsorPayment, sponsorPaymentPlan,
  voidChargeForInvoice,
} from '../sponsorService'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'

const dec = (v: string | number) => new Decimal(v)
const AR_SPONSOR = defaultCodeFor('AR.SPONSOR')
const ADVANCE = defaultCodeFor('LIAB.SPONSOR_ADVANCE')
const NOW = new Date('2026-12-08T10:00:00.000Z')

interface Charge { id: string; sponsorId: string; amount: Decimal; paidAmount: Decimal; status: string; createdAt: Date }
interface Pay { id: string; sponsorId: string; paymentNumber: string; amount: Decimal; allocatedAmount: Decimal; refundedAmount: Decimal; transactionId?: string }
interface Account {
  id: string; displayName: string; status: string; currency: string; allowedUses: string[]; supportedMethods: string[]; ledgerAccount: { code: string } | null
}
interface World { charges: Charge[]; payments: Pay[]; allocations: Array<{ id: string; paymentId: string; chargeId: string; amount: Decimal }>; account: Account; dupRef?: boolean }

const charge = (id: string, amount: number, paid = 0, day = 1): Charge => ({
  id, sponsorId: 'sp-1', amount: dec(amount), paidAmount: dec(paid), status: paid === 0 ? 'OPEN' : paid < amount ? 'PARTIAL' : 'PAID',
  createdAt: new Date(`2026-09-0${day}T00:00:00Z`),
})
const account = (over: Partial<Account> = {}): Account => ({
  id: 'acc-1', displayName: 'Standard Bank', status: 'ACTIVE', currency: 'MWK', allowedUses: ['RECEIVE_SPONSOR_FUNDS'],
  supportedMethods: ['BANK_TRANSFER', 'CASH'], ledgerAccount: { code: '1120X' }, ...over,
})

function makeTx(w: World) {
  return {
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...v: unknown[]) => {
      const sql = strings.join('?')
      if (sql.includes('"sponsor_charges"')) {
        const x = dec(String(v[0]))
        const c = w.charges.find((r) => r.id === v[2] && r.sponsorId === v[3])
        if (!c || !['OPEN', 'PARTIAL'].includes(c.status) || c.paidAmount.plus(x).gt(c.amount)) return 0
        c.paidAmount = c.paidAmount.plus(x)
        c.status = c.paidAmount.gte(c.amount) ? 'PAID' : 'PARTIAL'
        return 1
      }
      const t = dec(String(v[0]))
      const p = w.payments.find((r) => r.id === v[1])
      if (!p || p.allocatedAmount.plus(p.refundedAmount).plus(t).gt(p.amount)) return 0
      p.allocatedAmount = p.allocatedAmount.plus(t)
      return 1
    }),
    $queryRaw: vi.fn(async () => []),
    sponsor: { findUnique: vi.fn(async () => ({ id: 'sp-1', name: 'CDSS Bursary', isActive: true })) },
    financialAccount: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === w.account.id ? w.account : null)) },
    financialTransaction: { count: vi.fn(async () => 1) },
    sponsorCharge: {
      findMany: vi.fn(async () => w.charges.filter((c) => ['OPEN', 'PARTIAL'].includes(c.status)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())),
      findUnique: vi.fn(async ({ where }: { where: { invoiceId: string } }) => w.charges.find((c) => (c as unknown as { invoiceId: string }).invoiceId === where.invoiceId) ?? null),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: Record<string, unknown> }) => {
        const c = w.charges.find((r) => r.id === where.id && r.status === where.status)
        if (!c) return { count: 0 }
        Object.assign(c, { status: data.status })
        return { count: 1 }
      }),
    },
    sponsorPayment: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (w.dupRef) throw Object.assign(new Error('dup'), { code: 'P2002' })
        const p: Pay = { id: `pay-${w.payments.length + 1}`, sponsorId: 'sp-1', paymentNumber: String(data.paymentNumber), amount: dec(String(data.amount)), allocatedAmount: dec(0), refundedAmount: dec(0) }
        w.payments.push(p)
        return p
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => w.payments.find((p) => p.id === where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => w.payments.find((p) => p.id === where.id)!),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        Object.assign(w.payments.find((p) => p.id === where.id)!, data)
        return {}
      }),
    },
    sponsorPaymentAllocation: {
      findUnique: vi.fn(async ({ where }: { where: { paymentId_chargeId: { paymentId: string; chargeId: string } } }) =>
        w.allocations.find((a) => a.paymentId === where.paymentId_chargeId.paymentId && a.chargeId === where.paymentId_chargeId.chargeId) ?? null),
      create: vi.fn(async ({ data }: { data: { paymentId: string; chargeId: string; amount: string } }) => {
        w.allocations.push({ id: `al-${w.allocations.length + 1}`, paymentId: data.paymentId, chargeId: data.chargeId, amount: dec(data.amount) })
        return {}
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: { amount: string } }) => {
        w.allocations.find((a) => a.id === where.id)!.amount = dec(data.amount)
        return {}
      }),
    },
  }
}

let w: World
beforeEach(() => {
  vi.clearAllMocks()
  w = { charges: [charge('c1', 1000, 0, 1), charge('c2', 500, 0, 2)], payments: [], allocations: [], account: account() }
  h.runTx.mockImplementation((fn: (tx: unknown) => unknown) => fn(makeTx(w)))
  h.recordAndPost.mockResolvedValue({ transactionId: 'ft-1', transactionNumber: 'TXN-1', journalEntryId: 'je-1' })
  h.assertDateOpen.mockResolvedValue(undefined)
})

const sumOf = (lines: Array<{ debit?: number; credit?: number }>) => ({
  debit: lines.reduce((a, l) => a + (l.debit ?? 0), 0), credit: lines.reduce((a, l) => a + (l.credit ?? 0), 0),
})

describe('planAllocations', () => {
  const open = [{ id: 'c1', amount: 1000, paidAmount: 0 }, { id: 'c2', amount: 500, paidAmount: 200 }]
  it('settles the oldest first and returns the rest', () => {
    const r = planAllocations(1100, open)
    expect(r.allocations.map((a) => [a.chargeId, a.amount.toNumber()])).toEqual([['c1', 1000], ['c2', 100]])
    expect(r.rest.toNumber()).toBe(0)
    // c2 has only 300 left to pay, so 2000 leaves 700
    expect(planAllocations(2000, open).rest.toNumber()).toBe(700)
  })
  it('honours an explicit list within what is owed and what is available', () => {
    const r = planAllocations(400, open, [{ chargeId: 'c2', amount: 300 }])
    expect(r.allocations).toHaveLength(1)
    expect(r.rest.toNumber()).toBe(100)
  })
  it.each([
    [[{ chargeId: 'c2', amount: 301 }], /more .* than is still owed/],
    [[{ chargeId: 'zz', amount: 1 }], /does not belong/],
    [[{ chargeId: 'c1', amount: 300 }, { chargeId: 'c1', amount: 1 }], /twice/],
    [[{ chargeId: 'c1', amount: 500 }], /more than the money available/],
  ])('refuses %j', (list, text) => {
    expect(() => planAllocations(400, open, list)).toThrow(text)
  })
})

describe('sponsorPaymentPlan (PR-10)', () => {
  it('Dr account, Cr sponsors receivable for what settles, Cr advance for the rest; balanced', () => {
    const plan = sponsorPaymentPlan({ debitCode: '1020', arSponsorCode: AR_SPONSOR, advanceCode: ADVANCE, settled: 1500, advance: 250, sponsorId: 'sp-1', reference: 'SPN', description: 'd' })
    expect(plan.lines.find((l) => l.accountCode === '1020')?.debit).toBe(1750)
    expect(plan.lines.find((l) => l.accountCode === AR_SPONSOR)).toMatchObject({ credit: 1500, partyType: 'SPONSOR', partyId: 'sp-1' })
    expect(plan.lines.find((l) => l.accountCode === ADVANCE)).toMatchObject({ credit: 250, partyType: 'SPONSOR' })
    const t = sumOf(plan.lines as never)
    expect(t.debit).toBe(t.credit)
  })
  it('allocating money already held moves it from advance to receivable', () => {
    const plan = sponsorPaymentPlan({ debitCode: ADVANCE, debitParty: 'SPONSOR', arSponsorCode: AR_SPONSOR, advanceCode: ADVANCE, settled: 400, advance: 0, sponsorId: 'sp-1', reference: 'SPN', description: 'd' })
    expect(plan.lines).toHaveLength(2)
    expect(plan.lines.find((l) => l.accountCode === ADVANCE)).toMatchObject({ debit: 400, partyType: 'SPONSOR' })
    expect(plan.lines.find((l) => l.accountCode === AR_SPONSOR)).toMatchObject({ credit: 400 })
  })
  it('status follows what has been paid', () => {
    expect(chargeStatusFor(100, 0)).toBe('OPEN')
    expect(chargeStatusFor(100, 40)).toBe('PARTIAL')
    expect(chargeStatusFor(100, 100)).toBe('PAID')
    expect(formatSponsorPaymentNumber(2026, 3)).toBe('SPN-2026-00003')
  })
})

describe('recordSponsorPayment', () => {
  const rec = (over: Record<string, unknown> = {}) =>
    recordSponsorPayment('sp-1', { amount: 1200, method: 'BANK_TRANSFER', financialAccountId: 'acc-1', reference: 'TRF-1', ...over } as never, 'fin-1', 'finance', { now: NOW })

  it('settles the oldest charges first and posts once', async () => {
    const p = await rec()
    expect(w.charges.map((c) => [c.status, c.paidAmount.toNumber()])).toEqual([['PAID', 1000], ['PARTIAL', 200]])
    expect(p.allocatedAmount.toNumber()).toBe(1200)
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
    const event = (h.recordAndPost.mock.calls[0] as unknown[])[1] as Record<string, unknown>
    expect(event).toMatchObject({ type: 'SPONSOR_PAYMENT', sourceType: 'SPONSOR_PAYMENT', eventKey: 'RECEIPT', direction: 'IN', partyType: 'SPONSOR', financialAccountId: 'acc-1' })
  })
  it('holds what no charge needs as an advance', async () => {
    const p = await rec({ amount: 2000 })
    expect(p.allocatedAmount.toNumber()).toBe(1500)
    const plan = (h.recordAndPost.mock.calls[0] as unknown[])[2] as { lines: Array<{ accountCode: string; credit?: number }> }
    expect(plan.lines.find((l) => l.accountCode === ADVANCE)?.credit).toBe(500)
  })
  it('needs a reference unless cash', async () => {
    await expect(rec({ reference: undefined })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(rec({ method: 'CASH', reference: undefined })).resolves.toBeTruthy()
  })
  it.each([
    ['inactive', { status: 'SUSPENDED' }, 'ACCOUNT_INACTIVE'],
    ['not for sponsor funds', { allowedUses: ['RECEIVE_STUDENT_PAYMENTS'] }, 'ACCOUNT_INCOMPATIBLE'],
    ['wrong method', { supportedMethods: ['CASH'] }, 'ACCOUNT_INCOMPATIBLE'],
  ])('refuses an account that is %s', async (_n, over, code) => {
    w.account = account(over as Partial<Account>)
    await expect(rec()).rejects.toMatchObject({ code })
  })
  it('refuses a reference already used on the account', async () => {
    w.dupRef = true
    await expect(rec()).rejects.toMatchObject({ code: 'DUPLICATE_REFERENCE' })
  })
  it('refuses a future date and a closed period', async () => {
    await expect(rec({ paidAt: '2026-12-20' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    h.assertDateOpen.mockRejectedValueOnce(new Error('closed'))
    await expect(rec()).rejects.toThrow('closed')
  })
  it('an explicit allocation is refused when a charge no longer owes that much', async () => {
    w.charges[0]!.paidAmount = dec(900); w.charges[0]!.status = 'PARTIAL'
    await expect(rec({ amount: 1000, allocations: [{ chargeId: 'c1', amount: 500 }] })).rejects.toMatchObject({ code: 'OVER_LIMIT' })
  })
})

describe('allocateSponsorPayment (money held in advance)', () => {
  beforeEach(() => { w.payments.push({ id: 'pay-1', sponsorId: 'sp-1', paymentNumber: 'SPN-2026-00001', amount: dec(2000), allocatedAmount: dec(1500), refundedAmount: dec(0) }) })
  it('uses what is left of the payment and posts advance → receivable', async () => {
    w.charges = [charge('c3', 800, 0, 3)]
    await allocateSponsorPayment('pay-1', [{ chargeId: 'c3', amount: 500 }], 'fin-1', 'finance', { now: NOW })
    expect(w.payments[0]!.allocatedAmount.toNumber()).toBe(2000)
    expect(w.charges[0]!.paidAmount.toNumber()).toBe(500)
    const event = (h.recordAndPost.mock.calls[0] as unknown[])[1] as Record<string, unknown>
    expect(event).toMatchObject({ eventKey: 'ALLOCATE:1', direction: 'NONE' })
  })
  it('cannot spend more than the payment has left', async () => {
    w.charges = [charge('c3', 800, 0, 3)]
    await expect(allocateSponsorPayment('pay-1', [{ chargeId: 'c3', amount: 600 }], 'fin-1', 'finance')).rejects.toMatchObject({ code: 'OVER_LIMIT' })
  })
  it('refuses a payment with nothing left', async () => {
    w.payments[0]!.allocatedAmount = dec(2000)
    await expect(allocateSponsorPayment('pay-1', [{ chargeId: 'c1', amount: 1 }], 'fin-1', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
  it('cannot spend money that is being given back to the sponsor', async () => {
    w.payments[0]!.refundedAmount = dec(300) // 2000 paid, 1500 allocated, 300 given back: 200 left
    w.charges = [charge('c3', 800, 0, 3)]
    await expect(allocateSponsorPayment('pay-1', [{ chargeId: 'c3', amount: 300 }], 'fin-1', 'finance')).rejects.toMatchObject({ code: 'OVER_LIMIT' })
    await allocateSponsorPayment('pay-1', [{ chargeId: 'c3', amount: 200 }], 'fin-1', 'finance', { now: NOW })
    expect(w.payments[0]!.allocatedAmount.toNumber()).toBe(1700)
  })
  it('adds to an earlier allocation to the same charge instead of failing the unique pair', async () => {
    w.charges = [charge('c3', 800, 100, 3)]
    w.allocations.push({ id: 'al-0', paymentId: 'pay-1', chargeId: 'c3', amount: dec(100) })
    await allocateSponsorPayment('pay-1', [{ chargeId: 'c3', amount: 200 }], 'fin-1', 'finance', { now: NOW })
    expect(w.allocations[0]!.amount.toNumber()).toBe(300)
  })
})

describe('voidChargeForInvoice', () => {
  it('voids an unpaid charge, refuses a paid one, ignores an invoice without one', async () => {
    const c = { ...charge('c9', 300), invoiceId: 'inv-9' }
    w.charges = [c as Charge]
    const tx = makeTx(w) as never
    expect(await voidChargeForInvoice(tx, 'none', NOW)).toBeNull()
    await voidChargeForInvoice(tx, 'inv-9', NOW)
    expect(c.status).toBe('VOID')
    const paid = { ...charge('c8', 300, 100), invoiceId: 'inv-8' }
    w.charges = [paid as Charge]
    await expect(voidChargeForInvoice(makeTx(w) as never, 'inv-8', NOW)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})
