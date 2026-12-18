// @vitest-environment node
/**
 * cashbookService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-04 (Part 4 §11.5; A2-MC-02).
 *
 * The SQL itself (running balance, school-day edges, drafts left out) is proven on a real database by
 * __integration__/cashCounts.itest.ts; here the database answers are given and the service's own work is checked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  on: true,
  account: null as null | Record<string, unknown>,
  queryRaw: vi.fn(),
  findMany: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {} }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: h.queryRaw,
    financialAccount: { findUnique: vi.fn(async () => h.account), findMany: h.findMany },
  },
}))
vi.mock('@/server/lib/fieldCrypto', () => ({ maskAccountNumber: (last4: string | null) => (last4 ? `••••${last4}` : null) }))
vi.mock('@/server/services/accountTransferService', () => ({
  assertCashControlOn: vi.fn(async () => {
    if (!h.on) throw Object.assign(new Error('off'), { code: 'NOT_CONFIGURED', status: 409 })
  }),
}))

import {
  cashbook, cashbookAccounts, cashbookExport, CASHBOOK_EXPORT_MAX_ROWS, endOfSchoolDay, ledgerBalanceAt, startOfSchoolDay,
} from '../cashbookService'
import { CashbookQuerySchema, CashbookExportQuerySchema } from '@shared/schemas/finance'
import { prisma } from '@/lib/prisma'

const account = { id: 'box', displayName: 'Bursar cash box', category: 'CASH', status: 'ACTIVE', accountNumberLast4: null, ledgerAccountId: 'coa-box' }
const line = (over: Record<string, unknown> = {}) => ({
  id: 'l1', entryDate: new Date('2026-11-30T22:30:00Z'), entryNumber: 'JE-2026-000010', transactionNumber: 'TXN-2026-000007', reference: 'RCT-2026-000003',
  description: 'School fees', debit: '250.5', credit: '0', balance: '1250.5', status: 'POSTED', reversalOfId: null, ...over,
})
const period = { from: '2026-12-01', to: '2026-12-31' }
const query = { ...period, page: 1, pageSize: 50 }

beforeEach(() => {
  vi.clearAllMocks()
  h.on = true
  h.account = { ...account }
  h.queryRaw.mockReset()
})

describe('school days', () => {
  it('a day runs from 22:00 UTC the evening before to 22:00 UTC', () => {
    expect(startOfSchoolDay('2026-12-01').toISOString()).toBe('2026-11-30T22:00:00.000Z')
    expect(endOfSchoolDay('2026-12-01').toISOString()).toBe('2026-12-01T22:00:00.000Z')
  })
})

describe('ledgerBalanceAt', () => {
  it('returns the sum as money text, up to the end of the school day', async () => {
    h.queryRaw.mockResolvedValue([{ balance: '1234.5' }])
    expect(await ledgerBalanceAt(prisma, 'coa-box', '2026-12-16')).toBe('1234.50')
    expect(h.queryRaw.mock.calls[0]!.slice(1)).toEqual(['coa-box', new Date('2026-12-16T22:00:00.000Z')])
  })

  it('is zero for an account nothing was ever posted to', async () => {
    h.queryRaw.mockResolvedValue([{ balance: null }])
    expect(await ledgerBalanceAt(prisma, 'coa-box', '2026-12-16')).toBe('0.00')
  })
})

describe('cashbook', () => {
  it('gives the balance brought forward, both totals, the balance carried forward and the page of lines', async () => {
    h.queryRaw
      .mockResolvedValueOnce([{ opening: '1000', in: '325.50', out: '400', lines: 3n }])
      .mockResolvedValueOnce([line()])
    expect(await cashbook('box', query)).toEqual({
      account: { id: 'box', displayName: 'Bursar cash box', category: 'CASH', status: 'ACTIVE', accountNumberMasked: null },
      from: '2026-12-01', to: '2026-12-31',
      openingBalance: '1000.00', moneyIn: '325.50', moneyOut: '400.00', closingBalance: '925.50', total: 3, page: 1, pageSize: 50,
      rows: [{
        id: 'l1', date: '2026-12-01', entryNumber: 'JE-2026-000010', transactionNumber: 'TXN-2026-000007', reference: 'RCT-2026-000003',
        description: 'School fees', moneyIn: '250.50', moneyOut: '0.00', balance: '1250.50', reversed: false, reversal: false,
      }],
    })
  })

  it('asks the database for the right page', async () => {
    h.queryRaw.mockResolvedValueOnce([{ opening: null, in: null, out: null, lines: 0 }]).mockResolvedValueOnce([])
    await cashbook('box', { ...period, page: 3, pageSize: 25 })
    expect(h.queryRaw.mock.calls[1]!.slice(-2)).toEqual([25, 50])
  })

  it('marks a line that was reversed later, and the line that reverses it', async () => {
    h.queryRaw
      .mockResolvedValueOnce([{ opening: null, in: '1', out: '1', lines: 2 }])
      .mockResolvedValueOnce([line({ status: 'REVERSED' }), line({ id: 'l2', reversalOfId: 'je-1' })])
    const rows = (await cashbook('box', query)).rows
    expect(rows.map((r) => [r.reversed, r.reversal])).toEqual([[true, false], [false, true]])
  })

  it('shows a balance below zero as it is', async () => {
    h.queryRaw.mockResolvedValueOnce([{ opening: '100', in: '0', out: '350', lines: 1 }]).mockResolvedValueOnce([])
    expect((await cashbook('box', query)).closingBalance).toBe('-250.00')
  })

  it.each([[null], [{ ...account, status: 'DRAFT' }]])('answers not found for a missing or draft account', async (value) => {
    h.account = value
    await expect(cashbook('box', query)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })

  it('is refused while cash control is off', async () => {
    h.on = false
    await expect(cashbook('box', query)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    expect(h.queryRaw).not.toHaveBeenCalled()
  })

  it('lists accounts that have been in use, archived ones included and drafts not', async () => {
    h.findMany.mockResolvedValue([account])
    await cashbookAccounts()
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ status: { in: ['ACTIVE', 'INACTIVE', 'ARCHIVED'] } })
  })
})

describe('cashbookExport', () => {
  it('returns every line of the period', async () => {
    h.queryRaw.mockResolvedValueOnce([{ opening: '0', in: '501', out: '0', lines: 2 }]).mockResolvedValueOnce([line(), line({ id: 'l2' })])
    expect((await cashbookExport('box', period)).rows).toHaveLength(2)
  })

  it('refuses a period too long for one file before reading its lines', async () => {
    h.queryRaw.mockResolvedValueOnce([{ opening: '0', in: '1', out: '0', lines: CASHBOOK_EXPORT_MAX_ROWS + 1 }])
    await expect(cashbookExport('box', period)).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 422 })
    expect(h.queryRaw).toHaveBeenCalledTimes(1)
  })
})

describe('query rules', () => {
  it.each([
    [{ from: '2026-12-31', to: '2026-12-01' }], [{ from: '2026-02-30', to: '2026-03-01' }], [{ from: 'yesterday', to: '2026-12-01' }], [{ to: '2026-12-01' }],
  ])('refuses %o', (input) => {
    expect(CashbookQuerySchema.safeParse(input).success).toBe(false)
    expect(CashbookExportQuerySchema.safeParse(input).success).toBe(false)
  })

  it('fills in the first page', () => {
    expect(CashbookQuerySchema.parse(period)).toEqual(query)
  })
})
