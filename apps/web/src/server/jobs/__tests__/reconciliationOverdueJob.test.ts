/**
 * reconciliationOverdueJob.test.ts
 * [CHANGE TYPE]: NEW FILE. P7 closing item: the "reconciliation overdue" note to Finance and High Rank.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  prisma: {
    financialAccount: { findMany: vi.fn() },
    reconciliation: { groupBy: vi.fn() },
    staffProfile: { findMany: vi.fn() },
  },
  isFinanceV2: vi.fn(),
  pushToManyFeedsOnce: vi.fn(),
  sendToUser: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/push', () => ({ sendToUser: h.sendToUser }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: h.isFinanceV2 }))
vi.mock('@/server/services/notificationFeedService', () => ({ pushToManyFeedsOnce: h.pushToManyFeedsOnce }))

import { findOverdueAccounts, mondayOf, reconciliationOverdueJob } from '../reconciliationOverdueJob'

const NOW = new Date('2026-12-18T08:00:00.000Z') // Friday
const acct = (id: string, extra: Record<string, unknown> = {}) => ({
  id, displayName: `Account ${id}`, approvedAt: new Date('2026-01-05T08:00:00Z'), createdAt: new Date('2026-01-01T08:00:00Z'), ...extra,
})

beforeEach(() => {
  vi.clearAllMocks()
  h.isFinanceV2.mockResolvedValue(true)
  h.prisma.financialAccount.findMany.mockResolvedValue([])
  h.prisma.reconciliation.groupBy.mockResolvedValue([])
  h.prisma.staffProfile.findMany.mockResolvedValue([{ uid: 'fin-1' }, { uid: 'hr-1' }])
  h.pushToManyFeedsOnce.mockImplementation(async (uids: string[]) => uids)
  h.sendToUser.mockResolvedValue({ ok: true })
})

describe('mondayOf', () => {
  it('gives the Monday of the school week', () => {
    expect(mondayOf('2026-12-18')).toBe('2026-12-14') // Friday
    expect(mondayOf('2026-12-14')).toBe('2026-12-14') // Monday
    expect(mondayOf('2026-12-20')).toBe('2026-12-14') // Sunday belongs to the week before the next Monday
  })
})

describe('findOverdueAccounts', () => {
  it('lists an account whose last locked reconciliation ended more than 35 days ago, and one never reconciled', async () => {
    h.prisma.financialAccount.findMany.mockResolvedValue([acct('a'), acct('b'), acct('c', { approvedAt: new Date('2026-12-01T08:00:00Z') })])
    h.prisma.reconciliation.groupBy.mockResolvedValue([
      { financialAccountId: 'a', _max: { periodEnd: new Date('2026-10-31T00:00:00Z') } }, // 48 days: overdue
      { financialAccountId: 'b', _max: { periodEnd: new Date('2026-11-30T00:00:00Z') } }, // 18 days: fine
    ])
    const found = await findOverdueAccounts(NOW)
    expect(found.map((f) => [f.accountId, f.lastReconciledTo])).toEqual([['a', '2026-10-31']]) // c went live 17 days ago
    const never = await (async () => {
      h.prisma.reconciliation.groupBy.mockResolvedValue([])
      return findOverdueAccounts(NOW)
    })()
    expect(never.map((f) => f.accountId)).toEqual(['a', 'b']) // live since January, never reconciled
    expect(never[0]).toMatchObject({ lastReconciledTo: null })
  })

  it('reads only live bank and mobile money accounts and only locked reconciliations', async () => {
    await findOverdueAccounts(NOW)
    expect(h.prisma.financialAccount.findMany.mock.calls[0]![0].where).toEqual({ status: 'ACTIVE', category: { in: ['BANK', 'MOBILE_MONEY'] } })
    h.prisma.financialAccount.findMany.mockResolvedValue([acct('a')])
    await findOverdueAccounts(NOW)
    expect(h.prisma.reconciliation.groupBy.mock.calls[0]![0].where.status).toBe('LOCKED')
  })
})

describe('reconciliationOverdueJob', () => {
  it('does nothing while cash control is off', async () => {
    h.isFinanceV2.mockImplementation(async (flag: string) => flag !== 'reconciliation')
    expect(await reconciliationOverdueJob(NOW)).toEqual({ overdue: 0, notified: 0, skipped: 'cash-control-off' })
    expect(h.prisma.financialAccount.findMany).not.toHaveBeenCalled()
  })

  it('tells Finance and High Rank once per account per week, and pushes only to people who got the in-app note', async () => {
    h.prisma.financialAccount.findMany.mockResolvedValue([acct('a')])
    const summary = await reconciliationOverdueJob(NOW)
    expect(summary).toEqual({ overdue: 1, notified: 2 })
    expect(h.prisma.staffProfile.findMany.mock.calls[0]![0].where).toEqual({ role: { in: ['finance', 'high_rank'] }, status: 'ACTIVE' })
    const [uids, item, key] = h.pushToManyFeedsOnce.mock.calls[0]!
    expect(uids).toEqual(['fin-1', 'hr-1'])
    expect(item).toMatchObject({ title: 'Reconciliation overdue', type: 'WARNING' })
    expect(item.body).toContain('has never been reconciled')
    expect(key).toBe('recon_overdue_a_2026-12-14')
    expect(h.sendToUser).toHaveBeenCalledTimes(2)

    // A second run in the same week creates nothing new, so nobody is pushed again.
    h.pushToManyFeedsOnce.mockResolvedValue([])
    h.sendToUser.mockClear()
    expect(await reconciliationOverdueJob(new Date('2026-12-19T08:00:00Z'))).toEqual({ overdue: 1, notified: 0 })
    expect(h.sendToUser).not.toHaveBeenCalled()
  })

  it('says nothing when every account is up to date, and when nobody can be told', async () => {
    expect(await reconciliationOverdueJob(NOW)).toEqual({ overdue: 0, notified: 0 })
    h.prisma.financialAccount.findMany.mockResolvedValue([acct('a')])
    h.prisma.staffProfile.findMany.mockResolvedValue([])
    expect(await reconciliationOverdueJob(NOW)).toEqual({ overdue: 1, notified: 0, skipped: 'nobody-to-tell' })
  })

  it('keeps going when one account cannot be notified', async () => {
    h.prisma.financialAccount.findMany.mockResolvedValue([acct('a'), acct('b')])
    h.pushToManyFeedsOnce.mockRejectedValueOnce(new Error('feed down'))
    expect(await reconciliationOverdueJob(NOW)).toEqual({ overdue: 2, notified: 2 })
  })
})
