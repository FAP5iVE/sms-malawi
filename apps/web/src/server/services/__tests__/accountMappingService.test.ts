/**
 * accountMappingService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-02.
 *
 * The resolver (flag off = the old codes and no database read; flag on = the ACTIVE mapping, checked each time, never a
 * guess), and the propose / decide workflow (SoD-13, claim-then-act, one audit row per decision).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  recordFinancial: vi.fn(),
  isFinanceV2: vi.fn(),
  tx: {
    accountMapping: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    chartOfAccount: { findUnique: vi.fn(), findMany: vi.fn() },
    staffProfile: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/lib/financialUnitOfWork', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/lib/financialUnitOfWork')>()
  return { ...real, runFinancialTransaction: async (_o: unknown, work: (tx: unknown) => unknown) => work(h.tx) }
})
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.recordFinancial }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: h.isFinanceV2 }))

import {
  createMappingResolver, decideMapping, expenseKeyForCategory, listCandidates, listMappings, proposeMapping, revenueKeyForFee,
} from '../accountMappingService'
import { ACCOUNT_MAPPING_KEYS, ACCOUNT_MAPPING_RULES } from '@shared/constants/chartOfAccounts'

const t = h.tx
const account = (over: Record<string, unknown> = {}) => ({
  id: 'acc-1', code: '4000', name: 'Tuition Fee Revenue', type: 'REVENUE', statementSection: 'OPERATING_REVENUE',
  isActive: true, isPostable: true, ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  h.isFinanceV2.mockResolvedValue(true)
  t.accountMapping.findFirst.mockResolvedValue(null)
  t.accountMapping.updateMany.mockResolvedValue({ count: 1 })
  t.staffProfile.findUnique.mockResolvedValue(null)
  t.staffProfile.findMany.mockResolvedValue([])
})

describe('resolver, registry flag off', () => {
  beforeEach(() => h.isFinanceV2.mockResolvedValue(false))

  it('returns the code the application always used and reads no table', async () => {
    const r = createMappingResolver(t as never)
    await expect(r.code('REVENUE.FEE.TUITION')).resolves.toBe('4000')
    await expect(r.code('ASSET.LEGACY_CASH')).resolves.toBe('1000')
    await expect(r.code('LIAB.AP')).resolves.toBe('2000')
    await expect(r.code('EXPENSE.CATEGORY.LIBRARY')).resolves.toBe('5900')
    expect(t.accountMapping.findFirst).not.toHaveBeenCalled()
    expect(h.isFinanceV2).toHaveBeenCalledWith('accountsRegistry')
  })

  it('asks the flag once for the whole operation', async () => {
    const r = createMappingResolver(t as never)
    await r.codes(['AR.STUDENT', 'REVENUE.FEE.TUITION', 'LIAB.SALARIES'])
    expect(h.isFinanceV2).toHaveBeenCalledTimes(1)
  })
})

describe('resolver, registry flag on', () => {
  it('returns the account the ACTIVE mapping points to, and reads each key once', async () => {
    t.accountMapping.findFirst.mockResolvedValue({ account: account({ code: '4010' }) })
    const r = createMappingResolver(t as never)
    expect(await r.code('REVENUE.FEE.TUITION')).toBe('4010')
    expect(await r.code('REVENUE.FEE.TUITION')).toBe('4010')
    expect(t.accountMapping.findFirst).toHaveBeenCalledTimes(1)
    expect(t.accountMapping.findFirst.mock.calls[0]![0].where).toEqual({ key: 'REVENUE.FEE.TUITION', status: 'ACTIVE' })
  })

  it('refuses the posting when the key has no account, instead of using a default', async () => {
    await expect(createMappingResolver(t as never).code('REVENUE.FEE.TUITION')).rejects.toMatchObject({
      code: 'NOT_CONFIGURED', status: 409, message: expect.stringContaining('Tuition fee revenue'),
    })
  })

  it('refuses when the mapped account has since become unusable, and says why', async () => {
    t.accountMapping.findFirst.mockResolvedValue({ account: account({ isActive: false }) })
    await expect(createMappingResolver(t as never).code('REVENUE.FEE.TUITION')).rejects.toMatchObject({
      code: 'NOT_CONFIGURED', message: expect.stringContaining('not active'),
    })
    t.accountMapping.findFirst.mockResolvedValue({ account: account({ type: 'EXPENSE', statementSection: 'OPERATING_EXPENSE' }) })
    await expect(createMappingResolver(t as never).code('REVENUE.FEE.TUITION')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
  })

  it('does not remember a failure: the next ask reads again', async () => {
    const r = createMappingResolver(t as never)
    await expect(r.code('LIAB.AP')).rejects.toBeDefined()
    t.accountMapping.findFirst.mockResolvedValue({ account: account({ code: '2000', type: 'LIABILITY', statementSection: 'CURRENT_LIABILITY' }) })
    await expect(r.code('LIAB.AP')).resolves.toBe('2000')
  })
})

describe('keys for categories', () => {
  it('maps an expense category to its key, with salaries going to payroll as before and unknown ones to miscellaneous', () => {
    expect(expenseKeyForCategory('UTILITIES')).toBe('EXPENSE.CATEGORY.UTILITIES')
    expect(expenseKeyForCategory('SALARIES')).toBe('EXPENSE.PAYROLL')
    expect(expenseKeyForCategory('SOMETHING_NEW')).toBe('EXPENSE.CATEGORY.MISCELLANEOUS')
  })

  it('every expense category the application has resolves to a key, and that key points where the old table did', () => {
    const old: Record<string, string> = { SALARIES: '5000', UTILITIES: '5100', MAINTENANCE: '5200', PROCUREMENT: '5300', LIBRARY: '5900', TRANSPORT: '5900', MISCELLANEOUS: '5900' }
    for (const [category, code] of Object.entries(old)) {
      expect(ACCOUNT_MAPPING_RULES[expenseKeyForCategory(category)].defaultCode, category).toBe(code)
    }
  })

  it('a fee posts to the key it names, otherwise to the key of its category', () => {
    expect(revenueKeyForFee({ category: 'TRANSPORT' })).toBe('REVENUE.FEE.TRANSPORT')
    expect(revenueKeyForFee({ category: 'TRANSPORT', revenueMappingKey: 'REVENUE.FEE.LEVY' })).toBe('REVENUE.FEE.LEVY')
    expect(revenueKeyForFee({ category: 'OTHER', revenueMappingKey: 'NOT.A.KEY' })).toBe('REVENUE.FEE.OTHER')
    expect(revenueKeyForFee({ category: 'BOARDING' })).toBe('REVENUE.FEE.BOARDING')
  })

  it('has a key for every posting the application used to hard-code', () => {
    for (const key of ['ASSET.LEGACY_CASH', 'LIAB.AP', 'LIAB.SALARIES', 'EXPENSE.PAYROLL', 'REVENUE.FEE.TUITION', 'REVENUE.LIBRARY_FINE'] as const) {
      expect(ACCOUNT_MAPPING_KEYS).toContain(key)
    }
  })
})

describe('proposeMapping', () => {
  const input = { key: 'REVENUE.FEE.TUITION', accountId: 'acc-2', reason: ' Separate tuition ' }
  const target = account({ id: 'acc-2', code: '4010' })

  it('stores a PENDING proposal with a cleaned reason and one audit row', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(target)
    t.accountMapping.findFirst.mockResolvedValueOnce({ accountId: 'acc-1' }).mockResolvedValueOnce(null)
    t.accountMapping.create.mockResolvedValue({ id: 'm1' })
    await expect(proposeMapping(input, 'u1')).resolves.toEqual({ id: 'm1' })
    expect(t.accountMapping.create.mock.calls[0]![0].data).toMatchObject({
      key: 'REVENUE.FEE.TUITION', accountId: 'acc-2', status: 'PENDING', proposedByUid: 'u1', proposalReason: 'Separate tuition',
    })
    expect(h.recordFinancial).toHaveBeenCalledWith(t, expect.objectContaining({ action: 'mapping.proposed', entityId: 'm1', actorUid: 'u1' }))
  })

  it('refuses a key that does not exist and a missing reason', async () => {
    await expect(proposeMapping({ ...input, key: 'NOPE.KEY' }, 'u1')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(proposeMapping({ ...input, reason: '  ' }, 'u1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(t.accountMapping.create).not.toHaveBeenCalled()
  })

  it.each([
    ['an account of the wrong type', { type: 'EXPENSE', statementSection: 'OPERATING_EXPENSE' }],
    ['a contra-revenue account for a revenue key', { statementSection: 'CONTRA_REVENUE' }],
    ['a heading', { isPostable: false }],
    ['an account that is switched off', { isActive: false }],
  ])('refuses %s', async (_name, over) => {
    t.chartOfAccount.findUnique.mockResolvedValue({ ...target, ...over })
    await expect(proposeMapping(input, 'u1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 422 })
    expect(t.accountMapping.create).not.toHaveBeenCalled()
    expect(h.recordFinancial).not.toHaveBeenCalled()
  })

  it('refuses an account that does not exist, the account it already points to, and a second waiting proposal', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(null)
    await expect(proposeMapping(input, 'u1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

    t.chartOfAccount.findUnique.mockResolvedValue(target)
    t.accountMapping.findFirst.mockResolvedValueOnce({ accountId: 'acc-2' })
    await expect(proposeMapping(input, 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })

    t.accountMapping.findFirst.mockResolvedValueOnce({ accountId: 'acc-1' }).mockResolvedValueOnce({ id: 'old' })
    await expect(proposeMapping(input, 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('also turns the unique-index refusal into a conflict', async () => {
    t.chartOfAccount.findUnique.mockResolvedValue(target)
    t.accountMapping.findFirst.mockResolvedValue(null)
    t.accountMapping.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }))
    await expect(proposeMapping(input, 'u1')).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(h.recordFinancial).not.toHaveBeenCalled()
  })
})

describe('decideMapping', () => {
  const pending = (over: Record<string, unknown> = {}) => ({
    id: 'm1', key: 'REVENUE.FEE.TUITION', status: 'PENDING', proposedByUid: 'proposer', account: account({ id: 'acc-2', code: '4010' }), ...over,
  })

  it('approves: the live mapping is superseded first, then the proposal becomes ACTIVE, with one audit row', async () => {
    t.accountMapping.findUnique.mockResolvedValue(pending())
    t.accountMapping.findFirst.mockResolvedValue({ id: 'm0', account: { code: '4000' } })
    await expect(decideMapping('m1', 'APPROVE', ' ok ', 'approver')).resolves.toEqual({ id: 'm1', status: 'ACTIVE' })
    const calls = t.accountMapping.updateMany.mock.calls.map((c) => [c[0].where, c[0].data.status])
    expect(calls).toEqual([[{ id: 'm0', status: 'ACTIVE' }, 'SUPERSEDED'], [{ id: 'm1', status: 'PENDING' }, 'ACTIVE']])
    expect(t.accountMapping.updateMany.mock.calls[1]![0].data).toMatchObject({ decidedByUid: 'approver', decisionNote: 'ok' })
    expect(h.recordFinancial).toHaveBeenCalledWith(t, expect.objectContaining({
      action: 'mapping.approved', before: { key: 'REVENUE.FEE.TUITION', accountCode: '4000' }, after: { key: 'REVENUE.FEE.TUITION', accountCode: '4010' },
    }))
  })

  it('the proposer cannot decide their own proposal, by uid or by staff profile (SoD-13)', async () => {
    t.accountMapping.findUnique.mockResolvedValue(pending())
    await expect(decideMapping('m1', 'APPROVE', null, 'proposer')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION', details: { rule: 'SoD-13' } })

    t.staffProfile.findUnique.mockResolvedValue({ id: 'staff-1' })
    await expect(decideMapping('m1', 'REJECT', 'no', 'other-uid-same-person')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(t.accountMapping.updateMany).not.toHaveBeenCalled()
    expect(h.recordFinancial).not.toHaveBeenCalled()
  })

  it('rejects with a reason, and without touching the live mapping', async () => {
    t.accountMapping.findUnique.mockResolvedValue(pending())
    await expect(decideMapping('m1', 'REJECT', 'Not now', 'approver')).resolves.toEqual({ id: 'm1', status: 'REJECTED' })
    expect(t.accountMapping.updateMany).toHaveBeenCalledTimes(1)
    expect(t.accountMapping.updateMany.mock.calls[0]![0].data.status).toBe('REJECTED')
    expect(h.recordFinancial).toHaveBeenCalledWith(t, expect.objectContaining({ action: 'mapping.rejected', reason: 'Not now' }))
    await expect(decideMapping('m1', 'REJECT', '  ', 'approver')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('refuses a proposal that is gone or already decided', async () => {
    t.accountMapping.findUnique.mockResolvedValue(null)
    await expect(decideMapping('m1', 'APPROVE', null, 'approver')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    t.accountMapping.findUnique.mockResolvedValue(pending({ status: 'ACTIVE' }))
    await expect(decideMapping('m1', 'APPROVE', null, 'approver')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('checks the account again at approval: a proposal whose account was switched off cannot be approved', async () => {
    t.accountMapping.findUnique.mockResolvedValue(pending({ account: account({ id: 'acc-2', code: '4010', isActive: false }) }))
    await expect(decideMapping('m1', 'APPROVE', null, 'approver')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 422 })
    expect(t.accountMapping.updateMany).not.toHaveBeenCalled()
  })

  it('losing the race throws, so the supersede above it is rolled back with the transaction', async () => {
    t.accountMapping.findUnique.mockResolvedValue(pending())
    t.accountMapping.findFirst.mockResolvedValue({ id: 'm0', account: { code: '4000' } })
    t.accountMapping.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    await expect(decideMapping('m1', 'APPROVE', null, 'approver')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordFinancial).not.toHaveBeenCalled()
  })
})

describe('reads', () => {
  it('lists every key, with the current account, the waiting proposal and the proposer by name', async () => {
    t.accountMapping.findMany.mockResolvedValue([
      { id: 'a1', key: 'REVENUE.FEE.TUITION', status: 'ACTIVE', decidedAt: new Date('2026-12-01'), account: account() },
      { id: 'p1', key: 'REVENUE.FEE.TUITION', status: 'PENDING', proposedByUid: 'u9', proposedAt: new Date('2026-12-02'), proposalReason: 'why', account: account({ id: 'acc-2', code: '4010', name: 'Tuition 2' }) },
    ])
    t.staffProfile.findMany.mockResolvedValue([{ uid: 'u9', firstName: 'Ada', lastName: 'Banda' }])
    const rows = await listMappings()
    expect(rows).toHaveLength(ACCOUNT_MAPPING_KEYS.length)
    const tuition = rows.find((r) => r.key === 'REVENUE.FEE.TUITION')!
    expect(tuition.current).toMatchObject({ code: '4000' })
    expect(tuition.currentProblem).toBeNull()
    expect(tuition.pending).toMatchObject({ code: '4010', proposedByName: 'Ada Banda', reason: 'why' })
    const unset = rows.find((r) => r.key === 'LIAB.AP')!
    expect(unset.current).toBeNull()
    expect(unset.currentProblem).toMatch(/No account/)
  })

  it('offers only accounts the key accepts', async () => {
    t.chartOfAccount.findMany.mockResolvedValue([])
    await listCandidates('CONTRA.SCHOLARSHIP')
    expect(t.chartOfAccount.findMany.mock.calls[0]![0].where).toEqual({
      type: 'REVENUE', isActive: true, isPostable: true, statementSection: { in: ['CONTRA_REVENUE'] },
    })
    await expect(listCandidates('NOT.A.KEY')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
