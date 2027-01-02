/**
 * apps/web/src/server/services/__tests__/controlCentreService.test.ts
 *
 * [PLAN]: Finance Hardening Plan P8-04 (Part 5 §4.14, §4.15). The Control Centre numbers, the chain verdict and the
 *   audit trail paging, against stand-ins for the database and the reports.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({
  prisma: {
    jobRun: { findFirst: vi.fn() },
    financialPeriod: { findFirst: vi.fn(), count: vi.fn() },
    financialAuditLog: { findMany: vi.fn() },
    staffProfile: { findMany: vi.fn() },
  },
  queue: vi.fn(), tb: vi.fn(), bs: vi.fn(), controls: vi.fn(), chain: vi.fn(), waiting: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: s.prisma }))
vi.mock('@/server/services/integrityMonitorService', () => ({ INTEGRITY_JOB: 'integrity-monitor' }))
vi.mock('@/server/services/auditService', () => ({ verifyFinancialAuditChain: s.chain }))
vi.mock('@/server/services/controlAccountService', () => ({ controlAccountReport: s.controls }))
vi.mock('@/server/services/ledgerStatementService', () => ({ trialBalance: s.tb, balanceSheet: s.bs }))
vi.mock('@/server/services/postingRecoveryService', () => ({ listExceptions: s.queue }))
vi.mock('@/server/services/controlCentreWorkService', () => ({ waitingWork: s.waiting }))

import { auditChainVerdict, auditTrail, controlCentreSummary } from '../controlCentreService'

const NOW = new Date('2026-12-10T08:00:00Z')

beforeEach(() => {
  vi.clearAllMocks()
  s.queue.mockResolvedValue({ attention: { total: 3, bySeverity: { ERROR: 2, WARNING: 1 } } })
  s.prisma.jobRun.findFirst.mockResolvedValue({ finishedAt: new Date('2026-12-10T04:00:10Z'), summary: { found: { 'INV-01.unbalanced': 0, 'INV-08.balance': 2, 'INV-02.invoice': 1 } } })
  s.tb.mockResolvedValue({ balanced: true, difference: '0.00' })
  s.bs.mockResolvedValue({ balanced: false, difference: '5.00' })
  s.controls.mockResolvedValue({ accruing: false, ties: [{ status: 'AGREES' }, { status: 'DIFFERS' }, { status: 'DIFFERS' }, { status: 'NOT_CHECKED' }] })
  s.prisma.financialPeriod.findFirst.mockResolvedValue({ id: 'p12', startDate: new Date('2026-12-01T00:00:00Z'), status: 'OPEN' })
  s.prisma.financialPeriod.count.mockResolvedValue(2)
  s.waiting.mockResolvedValue({ postings: 1 })
})

describe('controlCentreSummary', () => {
  it('gathers the queue, the last integrity run, both balance checks, the control ties and the periods', async () => {
    expect(await controlCentreSummary(NOW)).toEqual({
      generatedAt: NOW.toISOString(),
      exceptions: { total: 3, bySeverity: { ERROR: 2, WARNING: 1 } },
      integrity: { lastRunAt: '2026-12-10T04:00:10.000Z', problemsFound: 3 },
      ledger: { trialBalanced: true, trialDifference: '0.00', balanceSheetBalanced: false, balanceSheetDifference: '5.00' },
      controlAccounts: { accruing: false, checked: 3, differing: 2, notChecked: 1 },
      periods: { current: { id: 'p12', startDate: '2026-12-01', status: 'OPEN' }, overdueToClose: 2 },
      waiting: { postings: 1 },
    })
  })

  it('says so when the integrity check has never run and no months are set up', async () => {
    s.prisma.jobRun.findFirst.mockResolvedValue(null)
    s.prisma.financialPeriod.findFirst.mockResolvedValue(null)
    s.prisma.financialPeriod.count.mockResolvedValue(0)
    const summary = await controlCentreSummary(NOW)
    expect(summary.integrity).toEqual({ lastRunAt: null, problemsFound: null })
    expect(summary.periods).toEqual({ current: null, overdueToClose: 0 })
  })

  it('counts months that ended before today and are not closed, by the school day', async () => {
    await controlCentreSummary(new Date('2026-12-09T22:30:00Z')) // already 10 December in Blantyre
    expect(s.prisma.financialPeriod.count).toHaveBeenCalledWith({ where: { endDate: { lt: new Date('2026-12-10T00:00:00Z') }, status: { not: 'CLOSED' } } })
  })
})

describe('auditChainVerdict', () => {
  it('passes the verdict through with the time it was checked', async () => {
    s.chain.mockResolvedValue({ ok: false, checked: 41, brokenAt: 42, reason: 'LINK' })
    expect(await auditChainVerdict(NOW)).toEqual({ ok: false, checked: 41, brokenAt: 42, reason: 'LINK', verifiedAt: NOW.toISOString() })
    s.chain.mockResolvedValue({ ok: true, checked: 99 })
    expect(await auditChainVerdict(NOW)).toEqual({ ok: true, checked: 99, verifiedAt: NOW.toISOString() })
  })
})

describe('auditTrail', () => {
  const row = (seq: number) => ({
    seq, occurredAt: new Date('2026-12-10T07:00:00Z'), actorUid: 'u1', actorRole: 'high_rank', action: 'finance.period_closed',
    entityType: 'FinancialPeriod', entityId: 'p11', reason: null, before: { status: 'OPEN' }, after: { status: 'CLOSED' },
  })

  it('returns a page newest first with the actor name, and says where the next page starts', async () => {
    s.prisma.financialAuditLog.findMany.mockResolvedValue(Array.from({ length: 51 }, (_, i) => row(100 - i)))
    s.prisma.staffProfile.findMany.mockResolvedValue([{ uid: 'u1', firstName: 'Grace', lastName: 'Phiri' }])
    const page = await auditTrail({})
    expect(s.prisma.financialAuditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { seq: 'desc' }, take: 51 }))
    expect(page.rows).toHaveLength(50)
    expect(page.rows[0]).toMatchObject({ seq: 100, actorName: 'Grace Phiri', action: 'finance.period_closed' })
    expect(page.nextBeforeSeq).toBe(51)
  })

  it('has no next page when everything fit, and leaves the actor name empty for someone no longer on staff', async () => {
    s.prisma.financialAuditLog.findMany.mockResolvedValue([row(7)])
    s.prisma.staffProfile.findMany.mockResolvedValue([])
    const page = await auditTrail({})
    expect(page.nextBeforeSeq).toBeNull()
    expect(page.rows[0]!.actorName).toBeNull()
  })

  it('filters by entity, actor, action prefix, dates and the page cursor', async () => {
    s.prisma.financialAuditLog.findMany.mockResolvedValue([])
    s.prisma.staffProfile.findMany.mockResolvedValue([])
    const from = new Date('2026-12-01T00:00:00Z'); const to = new Date('2026-12-08T00:00:00Z')
    await auditTrail({ entityType: 'FinancialPeriod', entityId: 'p11', actorUid: 'u1', action: 'finance.period', from, to, beforeSeq: 40 })
    expect(s.prisma.financialAuditLog.findMany.mock.calls[0]![0].where).toEqual({
      entityType: 'FinancialPeriod', entityId: 'p11', actorUid: 'u1', action: { startsWith: 'finance.period' },
      occurredAt: { gte: from, lt: to }, seq: { lt: 40 },
    })
  })
})
