// @vitest-environment node
/**
 * invoiceAdjustmentService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-05 (A1-OP-03, A1-F14, OP-04; X-20, X-21; PR-08, PR-09; INV-02; UQ-10).
 *
 * The transaction runs against an in-memory invoice with its lines. `updateMany` behaves like the database's one-statement
 * conditional update (changes the row only if the condition still holds, says how many it changed), which is what the
 * penalty claim relies on, so a payment landing between "pick the invoice" and "claim it" can be shown to stop the penalty.
 * The row lock, UQ-10 and the real SQL are proven by the migration run and the integration suite, not here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({ recordAndPost: vi.fn(), audit: vi.fn(), runTx: vi.fn(), findMany: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: { invoice: { findMany: h.findMany } } }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/algoliaService', () => ({ updateInvoice: vi.fn() }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen: vi.fn() }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(), nextInvoiceNumber: vi.fn() }))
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
  addInvoiceLineV2, applyLatePenaltiesV2, derivedInvoiceStatus, penaltyOn, storedStatusAfter,
} from '../invoiceAdjustmentService'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'

const dec = (v: string | number) => new Decimal(v)
const AR = defaultCodeFor('AR.STUDENT')
const DEFERRED = defaultCodeFor('LIAB.DEFERRED_INCOME')
const PENALTY = defaultCodeFor('REVENUE.PENALTY')

const NOW = new Date('2026-12-08T10:00:00.000Z')

interface LineRow {
  id: string; invoiceId: string; kind: string; feeStructureId: string | null; feeName: string
  amount: Decimal; paidAmount: Decimal; balance: Decimal; grossAmount: Decimal | null
  recognisedAmount: Decimal; revenueMappingKey: string
}
interface InvoiceRow {
  id: string; invoiceNumber: string; studentId: string; status: string; recognitionStatus: string
  recognitionDate: Date | null; dueDate: Date
  subtotal: Decimal; totalAmount: Decimal; paidAmount: Decimal; balance: Decimal; latePenalty: Decimal; version: number
}

interface PlanRow { id: string; totalAmount: Decimal; installments: Array<{ id: string; dueDate: Date; amount: Decimal; paidAmount: Decimal; status: string }> }
interface Store { invoices: InvoiceRow[]; lines: LineRow[]; fee: Record<string, unknown> | null; failCreate?: { code: string }; plan?: PlanRow }

function inv(id: string, over: Partial<InvoiceRow> = {}): InvoiceRow {
  return {
    id, invoiceNumber: `INV-2026-${id}`, studentId: `stu-${id}`, status: 'UNPAID', recognitionStatus: 'POSTED',
    recognitionDate: new Date('2026-09-01T00:00:00.000Z'), dueDate: new Date('2026-11-30T00:00:00.000Z'),
    subtotal: dec(1000), totalAmount: dec(1000), paidAmount: dec(0), balance: dec(1000), latePenalty: dec(0), version: 1, ...over,
  }
}
function baseLine(invoiceId: string, over: Partial<LineRow> = {}): LineRow {
  return {
    id: `l-${invoiceId}-1`, invoiceId, kind: 'FEE', feeStructureId: 'fee-tuition', feeName: 'Tuition',
    amount: dec(1000), paidAmount: dec(0), balance: dec(1000), grossAmount: dec(1000), recognisedAmount: dec(1000),
    revenueMappingKey: 'REVENUE.FEE.TUITION', ...over,
  }
}

const applyInc = (cur: Decimal, v: unknown): Decimal => {
  if (v && typeof v === 'object' && 'increment' in (v as object)) return cur.plus(dec((v as { increment: string }).increment))
  return dec(v as string)
}

function makeTx(store: Store, hook?: () => void) {
  let seq = 1
  const find = (id: string) => store.invoices.find((i) => i.id === id)
  const snap = (i: InvoiceRow) => ({ ...i })
  const matches = (i: InvoiceRow, where: Record<string, unknown>) => {
    if (where.id && i.id !== where.id) return false
    const st = where.status as { in?: string[] } | undefined
    if (st?.in && !st.in.includes(i.status)) return false
    if (where.latePenalty && !i.latePenalty.eq(0)) return false
    const bal = where.balance as { gt?: number } | undefined
    if (bal?.gt !== undefined && !i.balance.gt(bal.gt)) return false
    return true
  }
  return {
    $queryRaw: vi.fn(async () => []),
    feeStructure: { findUnique: vi.fn(async () => store.fee) },
    // [P3-F2] An instalment plan, when the test gives the invoice one.
    installmentPlan: {
      findUnique: vi.fn(async () => (store.plan ? { ...store.plan, installments: store.plan.installments.map((i) => ({ ...i })) } : null)),
      update: vi.fn(async ({ data }: { data: { totalAmount: string } }) => { store.plan!.totalAmount = dec(data.totalAmount); return {} }),
    },
    installment: {
      updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: { amount: string; status?: string } }) => {
        const i = store.plan?.installments.find((x) => x.id === where.id)
        if (!i) return { count: 0 }
        i.amount = dec(data.amount); if (data.status) i.status = data.status
        return { count: 1 }
      }),
      deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => {
        const n = store.plan?.installments.length ?? 0
        if (store.plan) store.plan.installments = store.plan.installments.filter((x) => x.id !== where.id)
        return { count: n - (store.plan?.installments.length ?? 0) }
      }),
      create: vi.fn(async ({ data }: { data: { amount: string; dueDate: Date } }) => {
        const row = { id: `new-${store.plan!.installments.length}`, dueDate: data.dueDate, amount: dec(data.amount), paidAmount: dec(0), status: 'PENDING' }
        store.plan!.installments.push(row)
        return row
      }),
    },
    installmentAllocation: { count: vi.fn(async () => 0) },
    invoice: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const i = find(where.id)
        return i ? { ...snap(i), lineItems: store.lines.filter((l) => l.invoiceId === i.id) } : null
      }),
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const i = store.invoices.find((x) => matches(x, where))
        return i ? snap(i) : null
      }),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => {
        const i = find(where.id)!
        return { ...snap(i), lineItems: store.lines.filter((l) => l.invoiceId === i.id) }
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const i = find(where.id)!
        i.subtotal = applyInc(i.subtotal, data.subtotal)
        i.totalAmount = applyInc(i.totalAmount, data.totalAmount)
        i.balance = applyInc(i.balance, data.balance)
        if (data.status) i.status = data.status as string
        i.version += 1
        return i
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        await Promise.resolve()
        hook?.()
        const i = store.invoices.find((x) => matches(x, where))
        if (!i) return { count: 0 }
        i.latePenalty = dec(data.latePenalty as string)
        i.totalAmount = applyInc(i.totalAmount, data.totalAmount)
        i.balance = applyInc(i.balance, data.balance)
        i.version += 1
        return { count: 1 }
      }),
    },
    invoiceLineItem: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (store.failCreate) throw Object.assign(new Error('unique'), store.failCreate)
        const row = { id: `new-${seq++}`, ...data } as unknown as LineRow
        row.amount = dec(row.amount as unknown as string)
        row.paidAmount = dec(0)
        row.balance = dec(row.balance as unknown as string)
        row.recognisedAmount = dec(row.recognisedAmount as unknown as string)
        store.lines.push(row)
        return row
      }),
      findMany: vi.fn(async ({ where }: { where: { invoiceId: string } }) => store.lines.filter((l) => l.invoiceId === where.invoiceId)),
    },
  }
}

const planOf = () => h.recordAndPost.mock.calls[0]![2] as { lines: Array<{ accountCode: string; debit?: unknown; credit?: unknown }> }

beforeEach(() => {
  vi.clearAllMocks()
  h.recordAndPost.mockResolvedValue({ id: 'ft-1' })
})

describe('pure helpers', () => {
  it('shows OVERDUE only for an unpaid or part-paid invoice past its due date with a balance (X-21)', () => {
    const past = new Date('2026-11-30T00:00:00Z')
    expect(derivedInvoiceStatus({ status: 'UNPAID', balance: 5, dueDate: past }, NOW)).toBe('OVERDUE')
    expect(derivedInvoiceStatus({ status: 'PARTIAL', balance: '0.01', dueDate: past }, NOW)).toBe('OVERDUE')
    expect(derivedInvoiceStatus({ status: 'UNPAID', balance: 5, dueDate: new Date('2026-12-31T00:00:00Z') }, NOW)).toBe('UNPAID')
    expect(derivedInvoiceStatus({ status: 'UNPAID', balance: 0, dueDate: past }, NOW)).toBe('UNPAID')
    expect(derivedInvoiceStatus({ status: 'PAID', balance: 0, dueDate: past }, NOW)).toBe('PAID')
    expect(derivedInvoiceStatus({ status: 'VOID', balance: 5, dueDate: past }, NOW)).toBe('VOID')
    expect(derivedInvoiceStatus({ status: 'UNPAID', balance: 5, dueDate: null }, NOW)).toBe('UNPAID')
  })

  it('works out the stored status from what was paid and what is left', () => {
    expect(storedStatusAfter({ current: 'UNPAID', paid: 0, balance: 10 })).toBe('UNPAID')
    expect(storedStatusAfter({ current: 'UNPAID', paid: 4, balance: 6 })).toBe('PARTIAL')
    expect(storedStatusAfter({ current: 'PARTIAL', paid: 10, balance: 0 })).toBe('PAID')
    expect(storedStatusAfter({ current: 'OVERDUE', paid: 0, balance: 10 })).toBe('OVERDUE')
    expect(storedStatusAfter({ current: 'PAID', paid: 10, balance: 5 })).toBe('PARTIAL')
  })

  it('rounds the penalty to the cent', () => {
    expect(penaltyOn('333.33', 0.1).toFixed(2)).toBe('33.33')
    expect(penaltyOn('1000', 0.05).toFixed(2)).toBe('50.00')
    expect(penaltyOn(0, 0.05).toFixed(2)).toBe('0.00')
  })
})

describe('addInvoiceLineV2 (§2.3, PR-09)', () => {
  const fee = (over: Record<string, unknown> = {}) => ({
    id: 'fee-lab', name: 'Lab fee', category: 'TUITION', amount: dec('250.50'), isActive: true, revenueMappingKey: null, ...over,
  })
  const setup = (over: Partial<Store> = {}, invOver: Partial<InvoiceRow> = {}) => {
    const store: Store = { invoices: [inv('1', invOver)], lines: [baseLine('1')], fee: fee(), ...over }
    h.runTx.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(makeTx(store)))
    return store
  }

  it('adds the fee, moves the totals by increment and posts receivable against revenue', async () => {
    const store = setup()
    const out = await addInvoiceLineV2({ invoiceId: '1', feeStructureId: 'fee-lab' }, 'u1', 'admin', NOW)
    const i = store.invoices[0]!
    expect(i.totalAmount.toFixed(2)).toBe('1250.50')
    expect(i.subtotal.toFixed(2)).toBe('1250.50')
    expect(i.balance.toFixed(2)).toBe('1250.50')
    expect(store.lines).toHaveLength(2)
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
    const event = h.recordAndPost.mock.calls[0]![1] as { eventKey: string; sourceType: string }
    expect(event.sourceType).toBe('INVOICE')
    expect(event.eventKey).toBe(`LINE:${store.lines[1]!.id}`)
    const codes = planOf().lines.map((l) => l.accountCode)
    expect(codes).toContain(AR)
    expect(codes).toContain(defaultCodeFor('REVENUE.FEE.TUITION'))
    expect(out.id).toBe('1')
    expect(h.audit).toHaveBeenCalledTimes(1)
  })

  it('an instalment plan on the invoice grows with the added fee, in proportion, and still adds up (I-159)', async () => {
    const store = setup({
      plan: {
        id: 'pl1', totalAmount: dec(1000),
        installments: [
          { id: 'i1', dueDate: new Date('2026-12-15'), amount: dec(500), paidAmount: dec(0), status: 'PENDING' },
          { id: 'i2', dueDate: new Date('2027-01-15'), amount: dec(500), paidAmount: dec(0), status: 'PENDING' },
        ],
      },
    })
    await addInvoiceLineV2({ invoiceId: '1', feeStructureId: 'fee-lab' }, 'u1', 'admin', NOW)
    const amounts = store.plan!.installments.map((i) => i.amount.toFixed(2))
    expect(amounts).toEqual(['625.25', '625.25'])
    expect(store.plan!.totalAmount.toFixed(2)).toBe('1250.50')
    expect(h.audit).toHaveBeenCalledTimes(2) // the plan change and the invoice edit
  })

  it('defers the revenue when the invoice recognition day has not come', async () => {
    setup({}, { recognitionDate: new Date('2027-01-10T00:00:00.000Z') })
    await addInvoiceLineV2({ invoiceId: '1', feeStructureId: 'fee-lab' }, 'u1', 'admin', NOW)
    const codes = planOf().lines.map((l) => l.accountCode)
    expect(codes).toContain(DEFERRED)
    expect(codes).not.toContain(defaultCodeFor('REVENUE.FEE.TUITION'))
  })

  it('keeps a part-paid invoice PARTIAL and an unpaid one UNPAID', async () => {
    const a = setup({}, { status: 'PARTIAL', paidAmount: dec(100), balance: dec(900) })
    store0(a)
    await addInvoiceLineV2({ invoiceId: '1', feeStructureId: 'fee-lab' }, 'u1', 'admin', NOW)
    expect(a.invoices[0]!.status).toBe('PARTIAL')
  })
  function store0(_s: Store) { /* the line paid amounts must add up for INV-02 */ _s.lines[0]!.paidAmount = dec(100); _s.lines[0]!.balance = dec(900) }

  it('refuses a fee that is already on the invoice and changes nothing (UQ-10)', async () => {
    const store = setup({ fee: fee({ id: 'fee-tuition' }) })
    await expect(addInvoiceLineV2({ invoiceId: '1', feeStructureId: 'fee-tuition' }, 'u1', 'admin', NOW))
      .rejects.toMatchObject({ code: 'DUPLICATE_LINE', status: 409 })
    expect(store.invoices[0]!.totalAmount.toFixed(2)).toBe('1000.00')
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('turns the unique-index error of a racing request into the same 409', async () => {
    setup({ failCreate: { code: 'P2002' } })
    await expect(addInvoiceLineV2({ invoiceId: '1', feeStructureId: 'fee-lab' }, 'u1', 'admin', NOW))
      .rejects.toMatchObject({ code: 'DUPLICATE_LINE' })
  })

  it('refuses a voided invoice, a missing invoice and an inactive fee', async () => {
    setup({}, { status: 'VOID' })
    await expect(addInvoiceLineV2({ invoiceId: '1', feeStructureId: 'fee-lab' }, 'u', 'admin', NOW)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    setup()
    await expect(addInvoiceLineV2({ invoiceId: 'nope', feeStructureId: 'fee-lab' }, 'u', 'admin', NOW)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    setup({ fee: fee({ isActive: false }) })
    await expect(addInvoiceLineV2({ invoiceId: '1', feeStructureId: 'fee-lab' }, 'u', 'admin', NOW)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('posts nothing for an invoice raised before accrual posting (NOT_POSTED stays on cash basis, I-123)', async () => {
    const store = setup({}, { recognitionStatus: 'NOT_POSTED', recognitionDate: null })
    await addInvoiceLineV2({ invoiceId: '1', feeStructureId: 'fee-lab' }, 'u1', 'admin', NOW)
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(store.invoices[0]!.totalAmount.toFixed(2)).toBe('1250.50')
    expect(store.lines[1]!.grossAmount).toBeNull()
  })

  it('fails the whole transaction when the lines no longer add up to the invoice (INV-02)', async () => {
    const store = setup()
    store.lines[0]!.amount = dec(900) // the stored invoice says 1000
    await expect(addInvoiceLineV2({ invoiceId: '1', feeStructureId: 'fee-lab' }, 'u1', 'admin', NOW))
      .rejects.toMatchObject({ code: 'UNBALANCED' })
  })
})

describe('applyLatePenaltiesV2 (§2.4, PR-08)', () => {
  const run = (store: Store, hook?: () => void) => {
    h.findMany.mockImplementation(async () => store.invoices.filter((i) => ['UNPAID', 'PARTIAL'].includes(i.status) && i.dueDate < NOW && i.latePenalty.eq(0) && i.balance.gt(0)).map((i) => ({ id: i.id })))
    h.runTx.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(makeTx(store, hook)))
  }

  it('adds the penalty once, as a line that posts receivable against penalty revenue', async () => {
    const store: Store = { invoices: [inv('1')], lines: [baseLine('1')], fee: null }
    run(store)
    expect(await applyLatePenaltiesV2(0.1, NOW)).toBe(1)
    const i = store.invoices[0]!
    expect(i.latePenalty.toFixed(2)).toBe('100.00')
    expect(i.totalAmount.toFixed(2)).toBe('1100.00')
    expect(i.balance.toFixed(2)).toBe('1100.00')
    expect(i.status).toBe('UNPAID') // OVERDUE is derived, never stored
    const penaltyLine = store.lines.find((l) => l.kind === 'LATE_PENALTY')!
    expect(penaltyLine.revenueMappingKey).toBe('REVENUE.PENALTY')
    expect(penaltyLine.feeStructureId).toBeNull()
    expect(planOf().lines.map((l) => l.accountCode).sort()).toEqual([AR, PENALTY].sort())
    // a second run finds nothing to penalise
    expect(await applyLatePenaltiesV2(0.1, NOW)).toBe(0)
    expect(store.lines.filter((l) => l.kind === 'LATE_PENALTY')).toHaveLength(1)
  })

  it('an instalment plan grows with the penalty (I-159)', async () => {
    const store: Store = {
      invoices: [inv('1')], lines: [baseLine('1')], fee: null,
      plan: { id: 'pl1', totalAmount: dec(1000), installments: [{ id: 'i1', dueDate: new Date('2026-10-01'), amount: dec(1000), paidAmount: dec(0), status: 'OVERDUE' }] },
    }
    run(store)
    await applyLatePenaltiesV2(0.1, NOW)
    expect(store.plan!.installments[0]!.amount.toFixed(2)).toBe('1100.00')
  })

  it('works the penalty out from the balance, so a part-paid invoice is charged on what is left', async () => {
    const store: Store = {
      invoices: [inv('1', { status: 'PARTIAL', paidAmount: dec(400), balance: dec(600) })],
      lines: [baseLine('1', { paidAmount: dec(400), balance: dec(600) })], fee: null,
    }
    run(store)
    await applyLatePenaltiesV2(0.1, NOW)
    expect(store.invoices[0]!.latePenalty.toFixed(2)).toBe('60.00')
    expect(store.invoices[0]!.status).toBe('PARTIAL')
  })

  it('writes nothing when a payment cleared the invoice between the pick and the claim (X-20)', async () => {
    const store: Store = { invoices: [inv('1')], lines: [baseLine('1')], fee: null }
    run(store, () => { // the payment lands just before the claim runs
      const i = store.invoices[0]!
      i.paidAmount = dec(1000); i.balance = dec(0); i.status = 'PAID'
    })
    // findFirst inside the transaction already saw it unpaid; the claim must still refuse
    expect(await applyLatePenaltiesV2(0.1, NOW)).toBe(0)
    expect(store.invoices[0]!.latePenalty.toFixed(2)).toBe('0.00')
    expect(store.lines.filter((l) => l.kind === 'LATE_PENALTY')).toHaveLength(0)
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('two runs at once penalise an invoice only once', async () => {
    const store: Store = { invoices: [inv('1')], lines: [baseLine('1')], fee: null }
    run(store)
    const [a, b] = await Promise.all([applyLatePenaltiesV2(0.1, NOW), applyLatePenaltiesV2(0.1, NOW)])
    expect(a + b).toBe(1)
    expect(store.invoices[0]!.latePenalty.toFixed(2)).toBe('100.00')
    expect(store.lines.filter((l) => l.kind === 'LATE_PENALTY')).toHaveLength(1)
  })

  it('leaves an invoice that is not yet late, already penalised or fully paid alone', async () => {
    const store: Store = {
      invoices: [
        inv('1', { dueDate: new Date('2027-01-31T00:00:00Z') }),
        inv('2', { latePenalty: dec(50) }),
        inv('3', { status: 'PAID', paidAmount: dec(1000), balance: dec(0) }),
        inv('4', { status: 'VOID' }),
      ],
      lines: [], fee: null,
    }
    run(store)
    expect(await applyLatePenaltiesV2(0.1, NOW)).toBe(0)
  })

  it('posts nothing for a NOT_POSTED invoice but still adds the penalty line and amounts (I-123)', async () => {
    const store: Store = { invoices: [inv('1', { recognitionStatus: 'NOT_POSTED', recognitionDate: null })], lines: [baseLine('1', { grossAmount: null })], fee: null }
    run(store)
    expect(await applyLatePenaltiesV2(0.1, NOW)).toBe(1)
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(store.invoices[0]!.balance.toFixed(2)).toBe('1100.00')
  })

  it('does not stop at a failing invoice, and reports the failure at the end', async () => {
    const store: Store = { invoices: [inv('1'), inv('2')], lines: [baseLine('1'), baseLine('2')], fee: null }
    run(store)
    h.recordAndPost.mockRejectedValueOnce(new Error('period closed'))
    // the failed invoice rolls back in a real transaction; the fake keeps its changes, so check the second one was reached
    await expect(applyLatePenaltiesV2(0.1, NOW)).rejects.toThrow(/1 of 2 invoices/)
    expect(h.recordAndPost).toHaveBeenCalledTimes(2)
  })

  it('adds nothing at a rate of zero', async () => {
    const store: Store = { invoices: [inv('1')], lines: [baseLine('1')], fee: null }
    run(store)
    expect(await applyLatePenaltiesV2(0, NOW)).toBe(0)
    expect(store.invoices[0]!.latePenalty.toFixed(2)).toBe('0.00')
  })
})
