/**
 * chartOfAccountsService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-01.
 *
 * Prisma, the unit of work and the audit chain are mocked: these prove which rule refuses which change and that every
 * change ends with its audit row. The database rules (TRG-06, the self-parent and switch-off checks) are proven in
 * `__integration__/chartOfAccounts.itest.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => {
  const model = () => ({ findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() })
  return {
    recordFinancial: vi.fn(),
    tx: {
      chartOfAccount: model(),
      journalLine: { count: vi.fn(), groupBy: vi.fn() },
      accountMapping: { count: vi.fn(), findMany: vi.fn() },
      financialAccount: { count: vi.fn() },
    },
  }
})

vi.mock('@/lib/prisma', () => ({
  prisma: { chartOfAccount: h.tx.chartOfAccount, journalLine: h.tx.journalLine, accountMapping: h.tx.accountMapping },
}))
vi.mock('@/server/lib/financialUnitOfWork', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/lib/financialUnitOfWork')>()
  return { ...real, runFinancialTransaction: async (_o: unknown, work: (tx: unknown) => unknown) => work(h.tx) }
})
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.recordFinancial }))
vi.mock('@/server/services/settingsService', () => ({}))

import * as chart from '../chartOfAccountsService'

const t = h.tx
const row = (over: Record<string, unknown> = {}) => ({
  id: 'a1', code: '5600', name: 'Sports', type: 'EXPENSE', category: 'Operating Expense',
  statementSection: 'OPERATING_EXPENSE', isActive: true, isSystem: false, isPostable: true, parentId: null,
  parent: null, balance: '0', deactivatedAt: null, ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  t.chartOfAccount.findUnique.mockResolvedValue(null)
  t.chartOfAccount.count.mockResolvedValue(0)
  t.journalLine.count.mockResolvedValue(0)
  t.accountMapping.count.mockResolvedValue(0)
  t.accountMapping.findMany.mockResolvedValue([])
  t.financialAccount.count.mockResolvedValue(0)
  t.chartOfAccount.updateMany.mockResolvedValue({ count: 1 })
})

describe('createAccount', () => {
  const input = { code: '5600', name: ' Sports  equipment ', type: 'EXPENSE' as const, statementSection: 'OPERATING_EXPENSE' as const }

  /** The first findUnique (duplicate check) finds nothing; the view read afterwards finds the new row. */
  function created() {
    t.chartOfAccount.findUnique.mockResolvedValueOnce(null).mockResolvedValue(row())
    t.chartOfAccount.create.mockResolvedValue(row())
  }

  it('creates the account with a cleaned name and writes the audit row last', async () => {
    created()
    await chart.createAccount(input, 'u1')
    expect(t.chartOfAccount.create.mock.calls[0]![0].data).toMatchObject({ code: '5600', name: 'Sports equipment', isSystem: false, isPostable: true })
    expect(h.recordFinancial).toHaveBeenCalledWith(t, expect.objectContaining({ action: 'chart.account.created', entityId: 'a1', actorUid: 'u1' }))
  })

  it.each(['560', '56000', '6000', '0600', 'abcd'])('refuses the code %s', async (code) => {
    await expect(chart.createAccount({ ...input, code }, 'u1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(t.chartOfAccount.create).not.toHaveBeenCalled()
  })

  it('refuses a code whose first digit does not match the type', async () => {
    await expect(chart.createAccount({ ...input, code: '4600' }, 'u1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 422 })
  })

  it('refuses a code in the payment-account ranges unless a payment account is the caller', async () => {
    const asset = { code: '1060', name: 'Bank', type: 'ASSET' as const, statementSection: 'CURRENT_ASSET' as const }
    await expect(chart.createAccount(asset, 'u1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    t.chartOfAccount.create.mockResolvedValue(row({ id: 'a2', code: '1060' }))
    h.recordFinancial.mockClear()
    await expect(chart.createAccount(asset, 'u1', { viaRegistry: true }, t as never)).resolves.toEqual({ id: 'a2' })
    // Joined into the payment account's transaction: that service writes the one, last, audit row.
    expect(h.recordFinancial).not.toHaveBeenCalled()
  })

  it('refuses a section that does not belong to the type', async () => {
    await expect(chart.createAccount({ ...input, statementSection: 'OPERATING_REVENUE' }, 'u1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 422 })
  })

  it('refuses a code that exists, also when the unique index decides it', async () => {
    t.chartOfAccount.findUnique.mockResolvedValueOnce(row())
    await expect(chart.createAccount(input, 'u1')).rejects.toMatchObject({ code: 'DUPLICATE', status: 409 })

    t.chartOfAccount.findUnique.mockResolvedValueOnce(null)
    t.chartOfAccount.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    await expect(chart.createAccount(input, 'u1')).rejects.toMatchObject({ code: 'DUPLICATE', status: 409 })
    expect(h.recordFinancial).not.toHaveBeenCalled()
  })

  it('only a heading of the same type, without a parent of its own, can be a parent', async () => {
    const heading = { id: 'h1', code: '5500', type: 'EXPENSE', isPostable: false, parentId: null, isActive: true }
    const ask = (parent: Record<string, unknown>) => {
      t.chartOfAccount.findUnique.mockReset()
      t.chartOfAccount.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...heading, ...parent })
      return chart.createAccount({ ...input, parentId: 'h1' }, 'u1')
    }
    await expect(ask({ isPostable: true })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(ask({ type: 'ASSET' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(ask({ parentId: 'top' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(ask({ isActive: false })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(t.chartOfAccount.create).not.toHaveBeenCalled()
  })
})

describe('updateAccount', () => {
  it('needs something to change', async () => {
    await expect(chart.updateAccount('a1', {}, 'u1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('renames an account and records the before and after', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(row())
    t.chartOfAccount.update.mockResolvedValue(row({ name: 'Sports kit' }))
    await chart.updateAccount('a1', { name: 'Sports kit' }, 'u1')
    expect(t.chartOfAccount.update).toHaveBeenCalledWith({ where: { id: 'a1' }, data: { name: 'Sports kit' } })
    expect(h.recordFinancial).toHaveBeenCalledWith(t, expect.objectContaining({
      action: 'chart.account.updated', before: expect.objectContaining({ name: 'Sports' }), after: expect.objectContaining({ name: 'Sports kit' }),
    }))
  })

  it('does not rename an account the posting rules use', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(row({ isSystem: true, code: '4000' }))
    await expect(chart.updateAccount('a1', { name: 'Fees' }, 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(t.chartOfAccount.update).not.toHaveBeenCalled()
  })

  it('keeps the section of an account that already has postings', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(row({ type: 'REVENUE', statementSection: 'OPERATING_REVENUE' }))
    t.journalLine.count.mockResolvedValue(3)
    await expect(chart.updateAccount('a1', { statementSection: 'OTHER_REVENUE' }, 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('does not turn an account with postings or a balance into a heading', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(row())
    t.journalLine.count.mockResolvedValue(1)
    await expect(chart.updateAccount('a1', { isPostable: false }, 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    t.journalLine.count.mockResolvedValue(0)
    t.chartOfAccount.findUnique.mockResolvedValue(row({ balance: '12.50' }))
    await expect(chart.updateAccount('a1', { isPostable: false }, 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('does not let a heading with children take postings', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(row({ isPostable: false }))
    t.chartOfAccount.count.mockResolvedValue(2)
    await expect(chart.updateAccount('a1', { isPostable: true }, 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('writes nothing, and no audit row, when nothing actually changes', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(row())
    await chart.updateAccount('a1', { name: 'Sports' }, 'u1')
    expect(t.chartOfAccount.update).not.toHaveBeenCalled()
    expect(h.recordFinancial).not.toHaveBeenCalled()
  })
})

describe('deactivateAccount', () => {
  it('needs a reason', async () => {
    await expect(chart.deactivateAccount('a1', '  ', 'u1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('switches an unused account off and records why', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(row())
    await chart.deactivateAccount('a1', 'Not needed', 'u1')
    expect(t.chartOfAccount.updateMany).toHaveBeenCalledWith({
      where: { id: 'a1', isActive: true }, data: expect.objectContaining({ isActive: false, deactivatedAt: expect.any(Date) }),
    })
    expect(h.recordFinancial).toHaveBeenCalledWith(t, expect.objectContaining({ action: 'chart.account.deactivated', reason: 'Not needed' }))
  })

  it.each([
    ['a posting rule uses it', { isSystem: true }, () => {}],
    ['it has a balance', { balance: '5.00' }, () => {}],
    ['draft lines use it', {}, () => t.journalLine.count.mockResolvedValue(2)],
    ['an account sits under it', {}, () => t.chartOfAccount.count.mockResolvedValue(1)],
    ['a posting-map key points to it', {}, () => t.accountMapping.count.mockResolvedValue(1)],
    ['a payment account uses it', {}, () => t.financialAccount.count.mockResolvedValue(1)],
  ])('refuses and lists the blocker when %s', async (_why, over, arrange) => {
    t.chartOfAccount.findUnique.mockResolvedValue(row(over))
    arrange()
    await expect(chart.deactivateAccount('a1', 'Not needed', 'u1')).rejects.toMatchObject({
      code: 'ARCHIVE_BLOCKED', status: 409, details: { blockers: [expect.any(String)] },
    })
    expect(t.chartOfAccount.updateMany).not.toHaveBeenCalled()
    expect(h.recordFinancial).not.toHaveBeenCalled()
  })

  it('loses the race cleanly: a second switch-off gets a conflict, not a second audit row', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(row())
    t.chartOfAccount.updateMany.mockResolvedValue({ count: 0 })
    await expect(chart.deactivateAccount('a1', 'Not needed', 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordFinancial).not.toHaveBeenCalled()
  })

  it('says so when it is already off', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(row({ isActive: false }))
    await expect(chart.deactivateAccount('a1', 'again', 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('reactivateAccount', () => {
  it('switches an account back on and clears the switch-off time', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(row({ isActive: false }))
    await chart.reactivateAccount('a1', 'Needed again', 'u1')
    expect(t.chartOfAccount.updateMany).toHaveBeenCalledWith({ where: { id: 'a1', isActive: false }, data: { isActive: true, deactivatedAt: null } })
    expect(h.recordFinancial).toHaveBeenCalledWith(t, expect.objectContaining({ action: 'chart.account.reactivated' }))
  })

  it('wants the heading switched on first', async () => {
    t.chartOfAccount.findUnique
      .mockResolvedValueOnce(row({ isActive: false, parentId: 'h1' }))
      .mockResolvedValueOnce({ isActive: false, code: '5500' })
    await expect(chart.reactivateAccount('a1', 'Needed again', 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('listAccounts', () => {
  it('marks accounts that have postings and lists the keys that point to them', async () => {
    t.chartOfAccount.findMany.mockResolvedValue([row({ id: 'a1' }), row({ id: 'a2', code: '5700' })])
    t.journalLine.groupBy.mockResolvedValue([{ accountId: 'a1' }])
    t.accountMapping.findMany.mockResolvedValue([{ key: 'EXPENSE.PAYROLL', accountId: 'a2' }])
    const list = await chart.listAccounts()
    expect(list.map((a) => [a.id, a.hasPostings, a.mappedKeys])).toEqual([['a1', true, []], ['a2', false, ['EXPENSE.PAYROLL']]])
    expect(t.chartOfAccount.findMany.mock.calls[0]![0].where).toMatchObject({ isActive: true })
  })

  it('includes switched-off accounts only when asked', async () => {
    t.chartOfAccount.findMany.mockResolvedValue([])
    await chart.listAccounts({ includeInactive: true })
    expect(t.chartOfAccount.findMany.mock.calls[0]![0].where).not.toHaveProperty('isActive')
  })
})
