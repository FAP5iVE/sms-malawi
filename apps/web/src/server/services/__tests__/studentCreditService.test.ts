// @vitest-environment node
/**
 * studentCreditService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-04 (T-05 variants; X-18, X-19; PR-04; CHK-07).
 *
 * The transaction is run against an in-memory stand-in for the two tables that matter (credits and invoices) whose
 * `updateMany` behaves like the database's single-statement conditional update: it changes the row only if the condition
 * still holds and says how many rows it changed. That is what the claim relies on, so two invoices made "at the same
 * moment" for one student can be interleaved here and shown not to spend one credit twice. The real row locking and the
 * CHECK on student_credits.amount are proven in the integration suite and by the migration run, not here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({ recordAndPost: vi.fn(), audit: vi.fn(), runTx: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen: vi.fn() }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(), nextInvoiceNumber: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true), get: vi.fn(), getMany: vi.fn() }))
vi.mock('@/server/services/algoliaService', () => ({ updateInvoice: vi.fn() }))
vi.mock('@/lib/storage', () => ({ FILE_PREFIX: {}, getFileMetadata: vi.fn(), streamFile: vi.fn() }))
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

import { applyCreditManually, applyCreditToInvoice, creditApplicationPlan } from '../studentCreditService'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'

const dec = (v: string | number) => new Decimal(v)
const AR = defaultCodeFor('AR.STUDENT')
const CREDIT = defaultCodeFor('LIAB.STUDENT_CREDIT')
const REVENUE = defaultCodeFor('REVENUE.FEE.TUITION')

interface CreditRow { id: string; studentId: string; amount: Decimal; status: 'OPEN' | 'EXHAUSTED'; createdAt: Date; version: number }
interface LineRow { id: string; feeName: string; amount: Decimal; paidAmount: Decimal; balance: Decimal; createdAt: Date; version: number }
interface InvoiceRow {
  id: string; invoiceNumber: string; studentId: string; status: string; recognitionStatus: string
  totalAmount: Decimal; paidAmount: Decimal; balance: Decimal; creditApplied: Decimal; version: number; lineItems: LineRow[]
}

/** A transaction over shared credits and one invoice. */
function makeTx(credits: CreditRow[], invoice: InvoiceRow, applications: Array<Record<string, unknown>>, hook?: () => Promise<void>) {
  let nextApp = 1
  return {
    $queryRaw: vi.fn(async () => []),
    invoice: {
      findUnique: vi.fn(async () => ({ ...invoice, lineItems: invoice.lineItems.map((l) => ({ ...l })) })),
      findUniqueOrThrow: vi.fn(async () => ({ ...invoice, lineItems: invoice.lineItems })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        invoice.paidAmount = dec(data.paidAmount as string)
        invoice.balance = dec(data.balance as string)
        invoice.creditApplied = dec(data.creditApplied as string)
        invoice.status = data.status as string
        return invoice
      }),
    },
    invoiceLineItem: {
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const line = invoice.lineItems.find((l) => l.id === where.id)!
        line.paidAmount = dec(data.paidAmount as string)
        line.balance = dec(data.balance as string)
        return line
      }),
    },
    studentCredit: {
      findMany: vi.fn(async ({ where }: { where: { studentId: string } }) =>
        credits.filter((c) => c.studentId === where.studentId && c.status === 'OPEN' && c.amount.gt(0))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map((c) => ({ id: c.id, amount: c.amount }))),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const c = credits.find((x) => x.id === where.id)
        return c ? { amount: c.amount, status: c.status } : null
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        await Promise.resolve() // the statement is atomic, but it is one more place the other transaction can run before it
        const row = credits.find((c) => c.id === where.id)
        if (!row) return { count: 0 }
        if (where.status && row.status !== where.status) return { count: 0 }
        const gte = (where.amount as { gte?: string } | undefined)?.gte
        if (gte !== undefined && row.amount.lt(dec(gte))) return { count: 0 }
        if (typeof where.amount === 'number' && !row.amount.eq(where.amount)) return { count: 0 }
        const dd = (data.amount as { decrement?: string } | undefined)?.decrement
        if (dd !== undefined) {
          if (row.amount.minus(dd).lt(0)) throw new Error('CHK-07: amount would go negative')
          row.amount = row.amount.minus(dd)
          row.version += 1
        }
        if (data.status) row.status = data.status as 'EXHAUSTED'
        return { count: 1 }
      }),
    },
    creditApplication: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `ca-${invoice.id}-${nextApp++}`, ...data }
        applications.push(row)
        if (hook) await hook()
        return row
      }),
    },
    student: { findUnique: vi.fn(async () => ({ firstName: 'Ada', lastName: 'Banda' })) },
    installmentPlan: { findUnique: vi.fn(async () => null) }, // [P3-09] no plan on these invoices
  }
}

const credit = (id: string, amount: number, day: number, studentId = 'stu-1'): CreditRow =>
  ({ id, studentId, amount: dec(amount), status: 'OPEN', createdAt: new Date(2026, 8, day), version: 0 })
const line = (id: string, amount: number, day = 1): LineRow =>
  ({ id, feeName: `Fee ${id}`, amount: dec(amount), paidAmount: dec(0), balance: dec(amount), createdAt: new Date(2026, 11, day), version: 0 })
const invoiceOf = (id: string, lines: LineRow[], over: Partial<InvoiceRow> = {}): InvoiceRow => {
  const total = lines.reduce((a, l) => a.plus(l.amount), dec(0))
  return {
    id, invoiceNumber: `INV-2026-00000${id.slice(-1)}`, studentId: 'stu-1', status: 'UNPAID', recognitionStatus: 'POSTED',
    totalAmount: total, paidAmount: dec(0), balance: total, creditApplied: dec(0), version: 0, lineItems: lines, ...over,
  }
}
const sumLines = (inv: InvoiceRow, f: 'balance' | 'paidAmount') => inv.lineItems.reduce((a, l) => a.plus(l[f]), dec(0))
const actor = { appliedByUid: null, actorUid: 'uid-1', actorRole: 'finance' }

beforeEach(() => {
  vi.resetAllMocks()
  h.recordAndPost.mockResolvedValue({ transactionId: 'ft', transactionNumber: 'TXN-1', journalEntryId: 'je' })
  h.runTx.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(currentTx))
})
let currentTx: unknown

// ─────────────────────────────────────────────────────────────────────────────
describe('creditApplicationPlan (PR-04)', () => {
  it('Dr the credit liability, Cr the receivable, both for the student', () => {
    const p = creditApplicationPlan({
      creditCode: CREDIT, receivableCode: AR, amount: 50000, studentId: 'stu-1', reference: 'INV-1', description: 'x',
    })
    expect(p.lines.map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])).toEqual([[CREDIT, 50000, 0], [AR, 0, 50000]])
    expect(p.lines.every((l) => l.partyType === 'STUDENT')).toBe(true)
  })
})

describe('applyCreditToInvoice', () => {
  it('claims the credit, settles the fees oldest first, and leaves totalAmount alone (X-19)', async () => {
    const credits = [credit('c1', 50000, 1)]
    const inv = invoiceOf('inv-1', [line('l1', 100000), line('l2', 20000, 2)])
    const apps: Array<Record<string, unknown>> = []
    const tx = makeTx(credits, inv, apps)

    const r = await applyCreditToInvoice(tx as never, { invoiceId: 'inv-1', ...actor })

    expect(r).toMatchObject({ applied: 50000, balance: 70000 })
    expect(credits[0]!.amount.toString()).toBe('0')
    expect(credits[0]!.status).toBe('EXHAUSTED')
    expect(inv.totalAmount.toString()).toBe('120000')
    expect(inv.paidAmount.toString()).toBe('50000')
    expect(inv.balance.toString()).toBe('70000')
    expect(inv.creditApplied.toString()).toBe('50000')
    expect(inv.status).toBe('PARTIAL')
    // the fees carry the credit: l1 first
    expect(inv.lineItems.map((l) => [l.id, l.paidAmount.toString(), l.balance.toString()])).toEqual([['l1', '50000', '50000'], ['l2', '0', '20000']])
    // INV-02 for this invoice: the fees add up to the invoice
    expect(sumLines(inv, 'balance').toString()).toBe(inv.balance.toString())
    expect(sumLines(inv, 'paidAmount').toString()).toBe(inv.paidAmount.toString())
    // the record of the use
    expect(apps).toHaveLength(1)
    expect(apps[0]).toMatchObject({ creditId: 'c1', invoiceId: 'inv-1', amount: '50000.00', appliedByUid: null })
    expect((apps[0]!.lines as { create: unknown[] }).create).toEqual([{ lineItemId: 'l1', amount: '50000.00' }])
    // PR-04
    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({ type: 'CREDIT_APPLICATION', sourceType: 'CREDIT_APPLICATION', eventKey: 'APPLY', partyType: 'STUDENT' })
    expect(plan.lines.map((l: { accountCode: string; debit?: number; credit?: number }) => [l.accountCode, l.debit ?? 0, l.credit ?? 0]))
      .toEqual([[CREDIT, 50000, 0], [AR, 0, 50000]])
  })

  it('more credit than the invoice owes: only what it owes is taken; the rest stays open', async () => {
    const credits = [credit('c1', 300000, 1)]
    const inv = invoiceOf('inv-1', [line('l1', 120000)])
    await applyCreditToInvoice(makeTx(credits, inv, []) as never, { invoiceId: 'inv-1', ...actor })
    expect(credits[0]!.amount.toString()).toBe('180000')
    expect(credits[0]!.status).toBe('OPEN')
    expect(inv.status).toBe('PAID')
    expect(inv.balance.toString()).toBe('0')
  })

  it('several credits are used oldest first, one application and one entry each', async () => {
    const credits = [credit('c2', 30000, 5), credit('c1', 50000, 1)]
    const inv = invoiceOf('inv-1', [line('l1', 60000)])
    const apps: Array<Record<string, unknown>> = []
    const r = await applyCreditToInvoice(makeTx(credits, inv, apps) as never, { invoiceId: 'inv-1', ...actor })
    expect(r.applications.map((a) => [a.creditId, a.amount])).toEqual([['c1', 50000], ['c2', 10000]])
    expect(credits.map((c) => [c.id, c.amount.toString()])).toEqual([['c2', '20000'], ['c1', '0']])
    expect(h.recordAndPost).toHaveBeenCalledTimes(2)
    expect(inv.status).toBe('PAID')
  })

  it('a cap limits what is taken (the manual route can apply part of it)', async () => {
    const credits = [credit('c1', 50000, 1)]
    const inv = invoiceOf('inv-1', [line('l1', 100000)])
    const r = await applyCreditToInvoice(makeTx(credits, inv, []) as never, { invoiceId: 'inv-1', cap: 20000, ...actor })
    expect(r.applied).toBe(20000)
    expect(credits[0]!.amount.toString()).toBe('30000')
  })

  it('no credit, no balance, or a voided invoice: nothing is written; a voided invoice is refused', async () => {
    const inv = invoiceOf('inv-1', [line('l1', 100000)])
    const none = await applyCreditToInvoice(makeTx([], inv, []) as never, { invoiceId: 'inv-1', ...actor })
    expect(none.applied).toBe(0)
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(inv.paidAmount.toString()).toBe('0')

    const paid = invoiceOf('inv-2', [line('l9', 1000)], { balance: dec(0), paidAmount: dec(1000), status: 'PAID' })
    expect((await applyCreditToInvoice(makeTx([credit('c1', 5, 1)], paid, []) as never, { invoiceId: 'inv-2', ...actor })).applied).toBe(0)

    const voided = invoiceOf('inv-3', [line('l8', 1000)], { status: 'VOID' })
    await expect(applyCreditToInvoice(makeTx([credit('c1', 5, 1)], voided, []) as never, { invoiceId: 'inv-3', ...actor }))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
  })

  it('an invoice raised before accrual posting takes the credit to fee revenue, not a receivable it never had', async () => {
    const inv = invoiceOf('inv-1', [line('l1', 100000)], { recognitionStatus: 'NOT_POSTED' })
    await applyCreditToInvoice(makeTx([credit('c1', 10000, 1)], inv, []) as never, { invoiceId: 'inv-1', ...actor })
    const plan = h.recordAndPost.mock.calls[0]![2]
    expect(plan.lines.map((l: { accountCode: string }) => l.accountCode)).toEqual([CREDIT, REVENUE])
  })

  it('an overdue invoice stays overdue while it is only part paid by credit', async () => {
    const inv = invoiceOf('inv-1', [line('l1', 100000)], { status: 'OVERDUE' })
    await applyCreditToInvoice(makeTx([credit('c1', 10000, 1)], inv, []) as never, { invoiceId: 'inv-1', ...actor })
    expect(inv.status).toBe('OVERDUE')
  })

  it('lost claim: the row is re-read and what is left is taken; a row that is empty is skipped', async () => {
    const credits = [credit('c1', 50000, 1), credit('c2', 40000, 2)]
    const inv = invoiceOf('inv-1', [line('l1', 100000)])
    const tx = makeTx(credits, inv, [])
    // Between our read and our claim, someone else used 30,000 of c1.
    const realFindMany = tx.studentCredit.findMany
    tx.studentCredit.findMany = vi.fn(async (args: never) => {
      const rows = await realFindMany(args)
      credits[0]!.amount = dec(20000)
      return rows
    }) as never
    const r = await applyCreditToInvoice(tx as never, { invoiceId: 'inv-1', ...actor })
    expect(r.applications.map((a) => [a.creditId, a.amount])).toEqual([['c1', 20000], ['c2', 40000]])
    expect(inv.paidAmount.toString()).toBe('60000')
    expect(credits.every((c) => c.amount.gte(0))).toBe(true)
  })

  it('two invoices made at the same moment cannot both spend one credit (X-18)', async () => {
    const credits = [credit('c1', 50000, 1)]
    const invA = invoiceOf('inv-1', [line('a1', 80000)])
    const invB = invoiceOf('inv-2', [line('b1', 80000)])
    const yieldOnce = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
    const txA = makeTx(credits, invA, [], yieldOnce)
    const txB = makeTx(credits, invB, [], yieldOnce)

    const [ra, rb] = await Promise.all([
      applyCreditToInvoice(txA as never, { invoiceId: 'inv-1', ...actor }),
      applyCreditToInvoice(txB as never, { invoiceId: 'inv-2', ...actor }),
    ])

    expect(ra.applied + rb.applied).toBe(50000)
    expect(credits[0]!.amount.toString()).toBe('0')
    expect(invA.creditApplied.plus(invB.creditApplied).toString()).toBe('50000')
    for (const inv of [invA, invB]) {
      expect(sumLines(inv, 'balance').toString()).toBe(inv.balance.toString())
      expect(inv.totalAmount.toString()).toBe('80000')
    }
  })

  it('INV-02: fee balances always add up to the invoice balance, over 200 random invoices and credits', async () => {
    let seed = 11
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
    for (let i = 0; i < 200; i += 1) {
      vi.clearAllMocks()
      h.recordAndPost.mockResolvedValue({ transactionId: 'ft', transactionNumber: 'TXN-1', journalEntryId: 'je' })
      const lines = Array.from({ length: 1 + Math.floor(rnd() * 4) }, (_, k) => line(`l${k}`, Math.round(rnd() * 90000 * 100) / 100 + 1, k + 1))
      const inv = invoiceOf('inv-1', lines)
      const credits = Array.from({ length: Math.floor(rnd() * 4) }, (_, k) => credit(`c${k}`, Math.round(rnd() * 70000 * 100) / 100 + 1, k + 1))
      const before = credits.reduce((a, c) => a.plus(c.amount), dec(0))
      await applyCreditToInvoice(makeTx(credits, inv, []) as never, { invoiceId: 'inv-1', ...actor })
      const after = credits.reduce((a, c) => a.plus(c.amount), dec(0))
      expect(sumLines(inv, 'balance').toString()).toBe(inv.balance.toString())
      expect(before.minus(after).toString()).toBe(inv.creditApplied.toString())
      expect(inv.paidAmount.lte(inv.totalAmount)).toBe(true)
      expect(credits.every((c) => c.amount.gte(0))).toBe(true)
    }
  })
})

describe('applyCreditManually', () => {
  it('records the person who applied it', async () => {
    const credits = [credit('c1', 50000, 1)]
    const inv = invoiceOf('inv-1', [line('l1', 100000)])
    const apps: Array<Record<string, unknown>> = []
    currentTx = makeTx(credits, inv, apps)
    const r = await applyCreditManually({ invoiceId: 'inv-1' }, 'uid-9', 'finance')
    expect(r.applied).toBe(50000)
    expect(apps[0]).toMatchObject({ appliedByUid: 'uid-9' })
  })

  it('nothing to apply is a 409, so a screen never reports success for an unchanged invoice', async () => {
    currentTx = makeTx([], invoiceOf('inv-1', [line('l1', 100000)]), [])
    await expect(applyCreditManually({ invoiceId: 'inv-1' }, 'uid-9', 'finance'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
  })
})
