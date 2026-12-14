// @vitest-environment node
/**
 * accountTransferService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-01 (SM-16; PR-26; CHK-16, INV-19; SoD-10).
 *
 * In-memory rows. The database rules behind the service (CHECKs, the status trigger, the unique reference index) are proven
 * by the migration run and by __integration__/accountTransfers.itest.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({
  flags: { accountsRegistry: true, reconciliation: true } as Record<string, boolean>,
  threshold: 0,
  accounts: new Map<string, Record<string, unknown>>(),
  transfers: new Map<string, Record<string, unknown>>(),
  register: new Map<string, Record<string, unknown>>(),
  tx: {} as Record<string, unknown>,
  recordAndPost: vi.fn(),
  reverseAndPost: vi.fn(),
  audit: vi.fn(),
  assertDateOpen: vi.fn(),
  sequence: 0,
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost, reverseAndPost: h.reverseAndPost }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen: h.assertDateOpen }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(async () => ++h.sequence) }))
vi.mock('@/server/services/paymentV2Service', () => ({
  normaliseReference: (r: string | null | undefined) => (r ? r.toUpperCase().replace(/[^A-Z0-9]/g, '') || null : null),
}))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (m: string) => h.flags[m] === true),
  get: vi.fn(async () => h.threshold),
}))
vi.mock('@/server/services/approvals/helpers', () => ({ lookupNames: vi.fn(async () => new Map([['finance-1', 'Grace Banda']])) }))
vi.mock('@/server/lib/fieldCrypto', () => ({ maskAccountNumber: (last4: string | null) => (last4 ? `••••${last4}` : null) }))
vi.mock('@/server/lib/financialUnitOfWork', async () => {
  const actual = await vi.importActual<typeof import('../../lib/financialUnitOfWork')>('../../lib/financialUnitOfWork')
  return { ...actual, runFinancialTransaction: (_o: unknown, fn: (tx: unknown) => unknown) => fn(h.tx) }
})
vi.mock('@/server/services/accountMappingService', async () => {
  const { defaultCodeFor } = await import('@shared/constants/chartOfAccounts')
  return {
    assertRegistryOn: vi.fn(async () => {
      if (!h.flags.accountsRegistry) throw Object.assign(new Error('registry off'), { code: 'NOT_CONFIGURED' })
    }),
    createMappingResolver: () => ({ code: async (k: string) => defaultCodeFor(k as never) }),
  }
})

import {
  approveTransfer, cancelTransfer, createTransfer, directTransferPlan, expectedFeeOf, formatTransferNumber, receiveTransfer,
  receiveTransferPlan, rejectTransfer, reverseTransfer, sendTransfer, sendTransferPlan, transferKindFor,
} from '../accountTransferService'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'

const IN_TRANSIT = defaultCodeFor('ASSET.IN_TRANSIT')
const CHARGES = defaultCodeFor('EXPENSE.BANK_CHARGES')
const NOW = new Date('2026-12-14T08:00:00.000Z')
const TODAY = '2026-12-14'

const account = (id: string, over: Row = {}): Row => ({
  id, displayName: `Account ${id}`, category: 'BANK', status: 'ACTIVE', currency: 'MWK', allowedUses: ['TRANSFERS'],
  supportedMethods: ['BANK_TRANSFER'], expectedFeeRule: null, accountNumberLast4: '1234', ledgerAccount: { code: `L-${id}` }, ...over,
})

function installDb() {
  h.accounts.clear(); h.transfers.clear(); h.register.clear()
  h.sequence = 0; h.threshold = 0
  h.flags.accountsRegistry = true; h.flags.reconciliation = true
  h.accounts.set('airtel', account('airtel', { category: 'MOBILE_MONEY', expectedFeeRule: { percent: 1, flatAmount: 100 } }))
  h.accounts.set('bank', account('bank'))
  h.accounts.set('cash', account('cash', { category: 'CASH', supportedMethods: ['CASH'] }))
  h.accounts.set('safe', account('safe', { category: 'CASH', supportedMethods: ['CASH'] }))
  h.accounts.set('cheques', account('cheques', { category: 'CLEARING', supportedMethods: ['CHEQUE'] }))

  const withAccounts = (row: Row) => ({ ...row, fromAccount: h.accounts.get(row.fromAccountId), toAccount: h.accounts.get(row.toAccountId) })
  Object.assign(h.tx, {
    $queryRaw: vi.fn(async () => []),
    staffProfile: { findUnique: vi.fn(async () => null) },
    financialAccount: { findMany: vi.fn(async ({ where }: Row) => where.id.in.map((id: string) => h.accounts.get(id)).filter(Boolean)) },
    accountTransfer: {
      findUnique: vi.fn(async ({ where, include }: Row) => {
        const row = h.transfers.get(where.id)
        return row ? (include ? withAccounts(row) : { ...row }) : null
      }),
      findFirst: vi.fn(async ({ where }: Row) => [...h.transfers.values()].find((t: Row) =>
        t.fromAccountId === where.fromAccountId && t.sentReferenceNormalized === where.sentReferenceNormalized
        && !where.status.notIn.includes(t.status) && t.id !== where.id?.not) ?? null),
      create: vi.fn(async ({ data }: Row) => {
        const row: Row = {
          id: `t-${h.transfers.size + 1}`, valueDate: null, receivedDate: null, feeAmount: null, amountReceived: null,
          sentReference: null, receivedReference: null, sendTransactionId: null, receiveTransactionId: null, approvedByUid: null,
          approvedAt: null, closedByUid: null, closedAt: null, closedReason: null, reversedByUid: null, reversedAt: null,
          reversalReason: null, note: null, version: 1, ...data,
        }
        row.amountSent = new Decimal(data.amountSent)
        row.expectedFeeAmount = new Decimal(data.expectedFeeAmount)
        h.transfers.set(row.id, row)
        return { ...row }
      }),
      updateMany: vi.fn(async ({ where, data }: Row) => {
        const row = h.transfers.get(where.id) as Row | undefined
        if (!row || row.status !== where.status) return { count: 0 }
        const { version, ...rest } = data
        Object.assign(row, rest, { version: row.version + (version ? 1 : 0) })
        return { count: 1 }
      }),
    },
    financialTransaction: { findUniqueOrThrow: vi.fn(async ({ where }: Row) => h.register.get(where.id)) },
  })

  h.recordAndPost.mockReset().mockImplementation(async (_tx: unknown, event: Row) => {
    const transactionId = `ft-${h.register.size + 1}`
    h.register.set(transactionId, { eventKey: event.eventKey, journalEntryId: `je-${transactionId}`, financialAccountId: event.financialAccountId })
    return { transactionId }
  })
  h.reverseAndPost.mockReset().mockImplementation(async () => ({ transactionId: `rev-${h.reverseAndPost.mock.calls.length}` }))
  h.audit.mockReset()
  h.assertDateOpen.mockReset()
}

beforeEach(installDb)

const start = (over: Row = {}, uid = 'finance-1') => createTransfer(
  { fromAccountId: 'airtel', toAccountId: 'bank', amountSent: 10_000, inTransit: false, ...over } as never, uid, 'finance', { now: NOW })
const approve = (id: string, uid = 'head-1') => approveTransfer(id, uid, 'high_rank', undefined, { now: NOW })
const lines = (call: number) => (h.recordAndPost.mock.calls[call]![2] as Row).lines as Row[]
const balanced = (plan: { lines: Array<{ debit?: number; credit?: number }> }) =>
  Math.round(plan.lines.reduce((sum, l) => sum + (l.debit ?? 0) - (l.credit ?? 0), 0) * 100)

describe('the rules that need no database', () => {
  it('numbers transfers TRF-YYYY-00000', () => {
    expect(formatTransferNumber(2026, 7)).toBe('TRF-2026-00007')
  })

  it('reads the kind from the two accounts', () => {
    const of = (from: string, to: string) => transferKindFor(h.accounts.get(from) as never, h.accounts.get(to) as never)
    expect(of('airtel', 'bank')).toBe('SETTLEMENT')
    expect(of('cheques', 'bank')).toBe('CHEQUE_CLEARING')
    expect(of('cash', 'bank')).toBe('CASH_DEPOSIT')
    expect(of('bank', 'cash')).toBe('CASH_WITHDRAWAL')
    expect(of('bank', 'airtel')).toBe('FUNDING')
    expect(of('cash', 'safe')).toBe('FUNDING')
  })

  it('expects the fee the source account’s own rule gives', () => {
    expect(expectedFeeOf({ percent: 1.5 }, 10_000).toFixed(2)).toBe('150.00')
    expect(expectedFeeOf({ percent: 1, flatAmount: 100 }, 10_000).toFixed(2)).toBe('200.00')
    expect(expectedFeeOf(null, 10_000).toFixed(2)).toBe('0.00')
  })

  it('every posting plan balances, and a charge of zero adds no line', () => {
    const leg = {
      reference: 'TRF-2026-00001', description: 'x', fromCode: 'A', toCode: 'B', transitCode: 'T', chargesCode: 'C',
      fromAccountId: 'a', toAccountId: 'b', amountSent: 1000,
    }
    for (const plan of [directTransferPlan({ ...leg, amountReceived: 985.5 }), sendTransferPlan(leg), receiveTransferPlan({ ...leg, amountReceived: 985.5 })]) {
      expect(balanced(plan)).toBe(0)
    }
    expect(directTransferPlan({ ...leg, amountReceived: 1000 }).lines).toHaveLength(2)
    expect(receiveTransferPlan({ ...leg, amountReceived: 990 }).lines.find((l) => l.accountCode === 'C')).toMatchObject({ debit: 10 })
  })
})

describe('starting a transfer', () => {
  it('waits for approval above the threshold, and needs none at or below it', async () => {
    await expect(start()).resolves.toMatchObject({ status: 'PENDING_APPROVAL', expectedFeeAmount: '200.00', transferNumber: 'TRF-2026-00001' })
    h.threshold = 10_000
    await expect(start()).resolves.toMatchObject({ status: 'APPROVED' })
    await expect(start({ amountSent: 10_000.01 })).resolves.toMatchObject({ status: 'PENDING_APPROVAL' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('is refused while cash control is off', async () => {
    h.flags.reconciliation = false
    await expect(start()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    expect(h.transfers.size).toBe(0)
  })

  it.each([
    ['the same account twice', { toAccountId: 'airtel' }, 'VALIDATION_ERROR'],
    ['a clearing account as destination', { toAccountId: 'cheques' }, 'ACCOUNT_INCOMPATIBLE'],
    ['a fee as large as the amount', { expectedFeeAmount: 10_000 }, 'VALIDATION_ERROR'],
    ['an account that does not exist', { toAccountId: 'nowhere' }, 'NOT_FOUND'],
  ])('refuses %s', async (_name, over, code) => {
    await expect(start(over)).rejects.toMatchObject({ code })
    expect(h.transfers.size).toBe(0)
  })

  it.each([
    ['inactive', { status: 'INACTIVE' }, 'ACCOUNT_INACTIVE'],
    ['not set up for transfers', { allowedUses: ['PAY_EXPENSES'] }, 'ACCOUNT_INCOMPATIBLE'],
    ['in another currency', { currency: 'USD' }, 'ACCOUNT_INCOMPATIBLE'],
  ])('refuses an account that is %s', async (_name, over, code) => {
    h.accounts.set('bank', account('bank', over))
    await expect(start()).rejects.toMatchObject({ code })
  })

  it('refuses a reference already used by a live transfer of the same source account', async () => {
    await start({ sentReference: 'MP-55/1' })
    await expect(start({ sentReference: 'mp 55 1' })).rejects.toMatchObject({ code: 'DUPLICATE_REFERENCE' })
  })

  it('says which rule it broke when two requests race past the reference check', async () => {
    const raced = Object.assign(new Error('unique'), { code: 'P2002', meta: { target: ['fromAccountId', 'sentReferenceNormalized'] } })
    ;(h.tx.accountTransfer as Row).create.mockRejectedValueOnce(raced)
    await expect(start({ sentReference: 'MP 77' })).rejects.toMatchObject({ code: 'DUPLICATE_REFERENCE' })
    // Any other unique violation is not a reference problem and is passed on untouched.
    const other = Object.assign(new Error('unique'), { code: 'P2002', meta: { target: ['transferNumber'] } })
    ;(h.tx.accountTransfer as Row).create.mockRejectedValueOnce(other)
    await expect(start({ sentReference: 'MP 78' })).rejects.toBe(other)
  })
})

describe('deciding (SoD-10)', () => {
  it('never lets the person who started it approve it', async () => {
    const t = await start()
    await expect(approve(t.id, 'finance-1')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await expect(approve(t.id)).resolves.toMatchObject({ status: 'APPROVED' })
    await expect(approve(t.id)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('rejects with a reason before approval; withdraws before money moves; nothing after', async () => {
    const a = await start()
    await expect(rejectTransfer(a.id, 'no', 'head-1', 'high_rank')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(rejectTransfer(a.id, 'Wrong account', 'finance-1', 'finance')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await expect(rejectTransfer(a.id, 'Wrong account', 'head-1', 'high_rank')).resolves.toMatchObject({ status: 'REJECTED', closedReason: 'Wrong account' })

    const b = await start()
    await approve(b.id)
    await expect(rejectTransfer(b.id, 'Too late', 'head-1', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    await expect(cancelTransfer(b.id, 'Not needed', 'finance-2', 'finance')).resolves.toMatchObject({ status: 'CANCELLED' })
    await expect(sendTransfer(b.id, { sentDate: TODAY, sentReference: 'X1' }, 'finance-1', 'finance', { now: NOW }))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('moving the money', () => {
  const approved = async (over: Row = {}) => {
    const t = await start(over)
    await approve(t.id)
    return t
  }
  const send = (id: string, over: Row = {}) => sendTransfer(id, { sentDate: TODAY, sentReference: 'MP55', ...over } as never, 'finance-1', 'finance', { now: NOW })

  it('cannot be sent before it is approved', async () => {
    const t = await start()
    await expect(send(t.id)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('a transfer that arrives at once is posted once, with the charge', async () => {
    const t = await approved()
    await expect(send(t.id)).resolves.toMatchObject({ status: 'COMPLETED', amountReceived: '9800.00', feeAmount: '200.00', sentDate: TODAY })
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
    expect(h.recordAndPost.mock.calls[0]![1]).toMatchObject({ type: 'ACCOUNT_TRANSFER', sourceType: 'ACCOUNT_TRANSFER', eventKey: 'TRANSFER', direction: 'INTERNAL' })
    expect(lines(0)).toEqual([
      expect.objectContaining({ accountCode: 'L-bank', debit: 9800, financialAccountId: 'bank' }),
      expect.objectContaining({ accountCode: CHARGES, debit: 200 }),
      expect.objectContaining({ accountCode: 'L-airtel', credit: 10_000, financialAccountId: 'airtel' }),
    ])
    await expect(send(t.id)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('money in transit is booked out on sending and in on arrival', async () => {
    const t = await approved({ inTransit: true })
    await expect(send(t.id, { amountReceived: 9800 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(send(t.id)).resolves.toMatchObject({ status: 'IN_TRANSIT', amountReceived: null })
    expect(lines(0)).toEqual([
      expect.objectContaining({ accountCode: IN_TRANSIT, debit: 10_000 }),
      expect.objectContaining({ accountCode: 'L-airtel', credit: 10_000 }),
    ])

    const arrive = (amountReceived: string, receivedDate = TODAY) =>
      receiveTransfer(t.id, { receivedDate, amountReceived }, 'finance-1', 'finance', { now: NOW })
    await expect(arrive('10000.01')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(arrive('9750', '2026-12-13')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(arrive('9750', '2026-12-15')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(arrive('9750')).resolves.toMatchObject({ status: 'COMPLETED', amountReceived: '9750.00', feeAmount: '250.00' })
    expect(h.recordAndPost.mock.calls[1]![1]).toMatchObject({ eventKey: 'RECEIVE', financialAccountId: 'bank' })
    expect(lines(1)).toEqual([
      expect.objectContaining({ accountCode: 'L-bank', debit: 9750 }),
      expect.objectContaining({ accountCode: CHARGES, debit: 250 }),
      expect.objectContaining({ accountCode: IN_TRANSIT, credit: 10_000 }),
    ])
  })

  it('needs a reference, except between two cash boxes', async () => {
    const t = await approved()
    await expect(sendTransfer(t.id, { sentDate: TODAY }, 'finance-1', 'finance', { now: NOW })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const cash = await approved({ fromAccountId: 'cash', toAccountId: 'safe' })
    await expect(sendTransfer(cash.id, { sentDate: TODAY }, 'finance-1', 'finance', { now: NOW })).resolves.toMatchObject({ status: 'COMPLETED' })
  })

  it('checks that the period of the movement date takes postings', async () => {
    const t = await approved()
    h.assertDateOpen.mockRejectedValueOnce(Object.assign(new Error('closed'), { code: 'PERIOD_CLOSED' }))
    await expect(send(t.id)).rejects.toMatchObject({ code: 'PERIOD_CLOSED' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('a reversal undoes the arrival and then the sending, by someone else', async () => {
    const t = await approved({ inTransit: true })
    await send(t.id)
    await receiveTransfer(t.id, { receivedDate: TODAY, amountReceived: '9800' }, 'finance-1', 'finance', { now: NOW })
    await expect(reverseTransfer(t.id, 'Sent to the wrong bank', 'finance-1', 'finance')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await expect(reverseTransfer(t.id, 'Sent to the wrong bank', 'head-1', 'high_rank', { now: NOW })).resolves.toMatchObject({ status: 'REVERSED' })
    expect(h.reverseAndPost.mock.calls.map((c) => (c[1] as Row).event.eventKey)).toEqual(['REVERSAL:RECEIVE', 'REVERSAL:SEND'])
    await expect(reverseTransfer(t.id, 'Again', 'head-1', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('writes the financial audit row after the postings', async () => {
    const t = await approved()
    h.audit.mockClear()
    await send(t.id)
    expect(h.audit).toHaveBeenCalledTimes(1)
    expect(h.audit.mock.invocationCallOrder[0]!).toBeGreaterThan(h.recordAndPost.mock.invocationCallOrder[0]!)
  })
})
