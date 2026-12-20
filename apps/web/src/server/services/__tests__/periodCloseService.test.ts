/**
 * apps/web/src/server/services/__tests__/periodCloseService.test.ts
 *
 * [PLAN]: Finance Hardening Plan P8-03 (A2-MC-09; SM-19; SoD-11). The checklist, soft close, close (snapshot, accepted
 *   unpaid payroll, separation of duties) and reopen, against an in-memory stand-in. The database guards (T-13) are
 *   exercised on a real Postgres, see __integration__/periodClose.itest.ts.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({
  period: { id: 'p1', startDate: new Date('2026-10-01T00:00:00Z'), endDate: new Date('2026-10-31T00:00:00Z'), fiscalYear: 2026, status: 'OPEN', closedByUid: null as string | null, closedAt: null as Date | null, closeChecklist: null as unknown },
  laterClosed: null as null | { startDate: Date },
  flags: { accountsRegistry: true, receivables: true, payroll: true } as Record<string, boolean>,
  readiness: { allReconciled: true, accounts: [{ displayName: 'Main bank', reconciled: true }] as Array<{ displayName: string; reconciled: boolean }> },
  openErrors: [] as Array<{ status: string; _count: { _all: number } }>,
  peek: { findings: [] as Array<{ id: string; severity: string; found: number; incomplete: boolean }>, failed: [] as string[], rulesChecked: 12 },
  deferredLines: 0,
  runs: [] as Array<{ id: string; status: string; version: number }>,
  payout: { toPay: '0.00', waiting: '0.00' },
  tb: { balanced: true, difference: '0.00', totals: { debits: '100.00', credits: '100.00' }, rows: [
    { accountId: 'a1', code: '1100', name: 'Bank', opening: '10.00', debits: '90.00', credits: '0.00', closing: '100.00' },
    { accountId: 'a2', code: '4000', name: 'Fees', opening: '0.00', debits: '0.00', credits: '90.00', closing: '-90.00' },
    { accountId: 'a3', code: '5000', name: 'Idle', opening: '0.00', debits: '0.00', credits: '0.00', closing: '0.00' },
  ] },
  prepared: { reconciliations: 0, manualJournals: 0 },
  earlierOpen: 0,
  created: [] as Array<Record<string, unknown>>,
  deleted: 0,
  updates: [] as Array<Record<string, unknown>>,
  audit: vi.fn(),
}))

vi.mock('@prisma/client', () => ({ Prisma: { sql: (strings: TemplateStringsArray) => ({ strings }), DbNull: 'DbNull' } }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    financialPeriod: {
      findUnique: async () => s.period,
      findUniqueOrThrow: async () => s.period,
      findFirst: async () => s.laterClosed,
      count: async () => s.earlierOpen,
      update: async ({ data }: { data: Record<string, unknown> }) => { s.updates.push(data); Object.assign(s.period, data) },
    },
    postingException: { groupBy: async () => s.openErrors },
    payrollRun: { findMany: async () => s.runs },
    reconciliation: { count: async () => s.prepared.reconciliations },
    journalEntry: { count: async () => s.prepared.manualJournals },
    accountPeriodBalance: {
      deleteMany: async () => { s.deleted += 1; return { count: s.created.length } },
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => { s.created = data },
      findMany: async () => [],
    },
    $queryRaw: async () => [{ invoices: s.deferredLines ? 1 : 0, lines: s.deferredLines }],
  },
}))
vi.mock('@/server/lib/financialUnitOfWork', async () => {
  class FinancialError extends Error { constructor(public code: string, public status: number, message: string) { super(message) } }
  const { prisma } = await import('@/lib/prisma')
  return { FinancialError, runFinancialTransaction: async (_c: unknown, work: (tx: unknown) => unknown) => work(prisma) }
})
vi.mock('@/server/services/auditService', () => ({ recordFinancial: s.audit }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: async (k: string) => s.flags[k] ?? false }))
vi.mock('@/server/services/integrityMonitorService', () => ({ peekIntegrity: async () => s.peek }))
vi.mock('@/server/services/reconciliationSignOffService', () => ({
  reconciliationReadiness: async () => ({ periodEnd: '2026-10-31', allReconciled: s.readiness.allReconciled, accounts: s.readiness.accounts }),
}))
vi.mock('@/server/services/payrollDisbursementService', () => ({ runPayoutSummary: async () => ({ netPay: '500.00', paid: '0.00', ...s.payout }) }))
vi.mock('@/server/services/ledgerStatementService', () => ({
  trialBalance: async () => s.tb,
  incomeStatement: async () => ({ netRevenue: '90.00', totalExpenses: '0.00', netResult: '90.00' }),
}))

import { closePeriod, evaluateChecklist, reopenPeriod, softClosePeriod } from '../periodCloseService'

const AFTER = new Date('2026-11-05T08:00:00Z')
const DURING = new Date('2026-10-20T08:00:00Z')
const actor = { uid: 'high1', role: 'high_rank' }

beforeEach(() => {
  s.period.status = 'OPEN'; s.period.closedByUid = null; s.period.closedAt = null; s.period.closeChecklist = null
  s.laterClosed = null
  s.flags = { accountsRegistry: true, receivables: true, payroll: true }
  s.readiness = { allReconciled: true, accounts: [{ displayName: 'Main bank', reconciled: true }] }
  s.openErrors = []; s.peek = { findings: [], failed: [], rulesChecked: 12 }
  s.deferredLines = 0; s.runs = []; s.payout = { toPay: '0.00', waiting: '0.00' }
  s.tb.balanced = true; s.tb.difference = '0.00'
  s.prepared = { reconciliations: 0, manualJournals: 0 }; s.earlierOpen = 0
  s.created = []; s.deleted = 0; s.updates = []; s.audit.mockReset()
})

describe('evaluateChecklist', () => {
  it('passes when everything is done after the month end', async () => {
    const c = await evaluateChecklist('p1', 'high1', AFTER)
    expect(c.canClose).toBe(true)
    expect(c.canSoftClose).toBe(true)
    expect(c.blockers).toEqual([])
    expect(c.items.map((i) => i.key)).toEqual(['PERIOD_ENDED', 'RECONCILED', 'EXCEPTIONS', 'DEFERRED_INCOME', 'PAYROLL', 'INTEGRITY', 'TRIAL_BALANCE', 'EARLIER_OPEN'])
  })

  it('blocks the close, and the soft close, while the month has not ended', async () => {
    const c = await evaluateChecklist('p1', 'high1', DURING)
    expect(c.canClose).toBe(false)
    expect(c.canSoftClose).toBe(false)
    expect(c.items.find((i) => i.key === 'PERIOD_ENDED')?.status).toBe('FAIL')
  })

  it('names the accounts that are not reconciled', async () => {
    s.readiness = { allReconciled: false, accounts: [{ displayName: 'Main bank', reconciled: true }, { displayName: 'Airtel Money', reconciled: false }] }
    const c = await evaluateChecklist('p1', 'high1', AFTER)
    expect(c.canClose).toBe(false)
    expect(c.items.find((i) => i.key === 'RECONCILED')?.detail).toContain('Airtel Money')
  })

  it('blocks on open error-level exceptions but not on acknowledged ones', async () => {
    s.openErrors = [{ status: 'ACKNOWLEDGED', _count: { _all: 3 } }]
    expect((await evaluateChecklist('p1', 'high1', AFTER)).canClose).toBe(true)
    s.openErrors = [{ status: 'OPEN', _count: { _all: 2 } }]
    expect((await evaluateChecklist('p1', 'high1', AFTER)).canClose).toBe(false)
  })

  it('blocks on fee lines still to recognise, and skips the item when receivables are off', async () => {
    s.deferredLines = 4
    expect((await evaluateChecklist('p1', 'high1', AFTER)).items.find((i) => i.key === 'DEFERRED_INCOME')?.status).toBe('FAIL')
    s.flags.receivables = false
    expect((await evaluateChecklist('p1', 'high1', AFTER)).items.find((i) => i.key === 'DEFERRED_INCOME')?.status).toBe('NOT_APPLICABLE')
  })

  it('blocks on serious integrity findings and failed rules, but only warns on minor ones', async () => {
    s.peek.findings = [{ id: 'INV-05', severity: 'WARNING', found: 1, incomplete: false }]
    let c = await evaluateChecklist('p1', 'high1', AFTER)
    expect(c.canClose).toBe(true)
    expect(c.items.find((i) => i.key === 'INTEGRITY')?.status).toBe('WARN')
    s.peek.findings = [{ id: 'INV-01', severity: 'CRITICAL', found: 2, incomplete: false }]
    c = await evaluateChecklist('p1', 'high1', AFTER)
    expect(c.canClose).toBe(false)
    s.peek = { findings: [], failed: ['INV-02'], rulesChecked: 12 }
    expect((await evaluateChecklist('p1', 'high1', AFTER)).canClose).toBe(false)
  })

  it('blocks on an unbalanced trial balance', async () => {
    s.tb.balanced = false; s.tb.difference = '5.00'
    const c = await evaluateChecklist('p1', 'high1', AFTER)
    expect(c.canClose).toBe(false)
    expect(c.items.find((i) => i.key === 'TRIAL_BALANCE')?.detail).toContain('5.00')
  })

  it('blocks on payroll that is not locked; unpaid locked payroll can be accepted at the close', async () => {
    s.runs = [{ id: 'r1', status: 'APPROVED', version: 1 }]
    expect((await evaluateChecklist('p1', 'high1', AFTER)).canClose).toBe(false)
    s.runs = [{ id: 'r1', status: 'LOCKED', version: 1 }]
    s.payout = { toPay: '120.00', waiting: '30.00' }
    const c = await evaluateChecklist('p1', 'high1', AFTER)
    expect(c.items.find((i) => i.key === 'PAYROLL')?.status).toBe('FAIL')
    expect(c.unpaidPayrollRuns).toEqual([{ runId: 'r1', month: 10, year: 2026, version: 1, toPay: '150.00' }])
    expect(c.canClose).toBe(true)
  })

  it('does not check payouts when payroll tracking is off', async () => {
    s.flags.payroll = false
    s.runs = [{ id: 'r1', status: 'COMPLETED', version: 1 }]
    s.payout = { toPay: '500.00', waiting: '0.00' }
    expect((await evaluateChecklist('p1', 'high1', AFTER)).items.find((i) => i.key === 'PAYROLL')?.status).toBe('PASS')
  })

  it('only warns about earlier open months', async () => {
    s.earlierOpen = 2
    const c = await evaluateChecklist('p1', 'high1', AFTER)
    expect(c.items.find((i) => i.key === 'EARLIER_OPEN')?.status).toBe('WARN')
    expect(c.canClose).toBe(true)
  })

  it('tells the closer when they prepared work in the month (SoD-11)', async () => {
    s.prepared = { reconciliations: 1, manualJournals: 2 }
    expect((await evaluateChecklist('p1', 'high1', AFTER)).preparedBySelf).toEqual({ reconciliations: 1, manualJournals: 2 })
  })
})

describe('softClosePeriod', () => {
  it('refuses a month that has not ended', async () => {
    await expect(softClosePeriod('p1', actor, DURING)).rejects.toMatchObject({ code: 'PERIOD_NOT_ENDED' })
  })
  it('moves an open month to SOFT_CLOSED and audits it', async () => {
    expect(await softClosePeriod('p1', actor, AFTER)).toEqual({ periodId: 'p1', status: 'SOFT_CLOSED' })
    expect(s.period.status).toBe('SOFT_CLOSED')
    expect(s.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'finance.period_soft_closed', actorUid: 'high1' }))
  })
  it('refuses a month that is already being closed', async () => {
    s.period.status = 'SOFT_CLOSED'
    await expect(softClosePeriod('p1', actor, AFTER)).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })
})

describe('closePeriod', () => {
  it('refuses while the checklist has a blocker', async () => {
    s.deferredLines = 1
    await expect(closePeriod('p1', actor, {}, AFTER)).rejects.toMatchObject({ code: 'CHECKLIST_FAILED' })
    expect(s.created).toEqual([])
    expect(s.period.status).toBe('OPEN')
  })

  it('writes a snapshot of the accounts with activity or a balance, marks CLOSED and audits', async () => {
    const result = await closePeriod('p1', actor, {}, AFTER)
    expect(result).toMatchObject({ periodId: 'p1', status: 'CLOSED', snapshots: 2 })
    expect(s.created).toEqual([
      { accountId: 'a1', periodId: 'p1', openingBalance: '10.00', debits: '90.00', credits: '0.00', closingBalance: '100.00' },
      { accountId: 'a2', periodId: 'p1', openingBalance: '0.00', debits: '0.00', credits: '90.00', closingBalance: '-90.00' },
    ])
    expect(s.period).toMatchObject({ status: 'CLOSED', closedByUid: 'high1' })
    expect(s.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'finance.period_closed', after: expect.objectContaining({ snapshotRows: 2 }) }))
  })

  it('refuses a month that is already closed', async () => {
    s.period.status = 'CLOSED'
    await expect(closePeriod('p1', actor, {}, AFTER)).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })

  it('needs each unpaid payroll run accepted with a note, and records the acceptance', async () => {
    s.runs = [{ id: 'r1', status: 'LOCKED', version: 1 }]
    s.payout = { toPay: '120.00', waiting: '0.00' }
    await expect(closePeriod('p1', actor, {}, AFTER)).rejects.toMatchObject({ code: 'UNPAID_PAYROLL_NOT_ACCEPTED' })
    await expect(closePeriod('p1', actor, { acceptUnpaidRuns: [{ runId: 'r1', note: 'no' }] }, AFTER)).rejects.toMatchObject({ code: 'UNPAID_PAYROLL_NOT_ACCEPTED' })
    await closePeriod('p1', actor, { acceptUnpaidRuns: [{ runId: 'r1', note: 'Staff paid by cash next week' }] }, AFTER)
    expect((s.period.closeChecklist as { acceptedUnpaid: unknown[] }).acceptedUnpaid).toEqual([{ runId: 'r1', note: 'Staff paid by cash next week', toPay: '120.00' }])
  })

  it('asks for a reason when the closer prepared work in the month, and keeps it', async () => {
    s.prepared = { reconciliations: 1, manualJournals: 0 }
    await expect(closePeriod('p1', actor, {}, AFTER)).rejects.toMatchObject({ code: 'SEPARATION_OF_DUTIES' })
    await closePeriod('p1', actor, { overrideReason: 'Only High Rank on leave cover' }, AFTER)
    expect(s.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reason: 'Only High Rank on leave cover' }))
    expect((s.period.closeChecklist as { overrideReason: string }).overrideReason).toBe('Only High Rank on leave cover')
  })

  it('stops if the trial balance is out at the moment of closing', async () => {
    const original = s.tb.balanced
    // The checklist saw a balanced ledger; by the time the lock is held it is not.
    let calls = 0
    Object.defineProperty(s.tb, 'balanced', { configurable: true, get: () => (++calls <= 1 ? true : false) })
    s.tb.difference = '1.00'
    await expect(closePeriod('p1', actor, {}, AFTER)).rejects.toMatchObject({ code: 'CHECKLIST_FAILED' })
    Object.defineProperty(s.tb, 'balanced', { configurable: true, writable: true, value: original })
  })
})

describe('reopenPeriod', () => {
  it('needs a reason', async () => {
    s.period.status = 'CLOSED'
    await expect(reopenPeriod('p1', actor, ' no')).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
  })
  it('refuses an open month', async () => {
    await expect(reopenPeriod('p1', actor, 'A good reason')).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })
  it('refuses while a later month is closed', async () => {
    s.period.status = 'CLOSED'
    s.laterClosed = { startDate: new Date('2026-11-01T00:00:00Z') }
    await expect(reopenPeriod('p1', actor, 'A good reason')).rejects.toMatchObject({ code: 'LATER_PERIOD_CLOSED' })
    expect(s.period.status).toBe('CLOSED')
  })
  it('opens the month with who, when and why, removes the snapshot and audits', async () => {
    s.period.status = 'CLOSED'; s.period.closedByUid = 'high1'
    expect(await reopenPeriod('p1', actor, ' Fee waiver posted in error ')).toEqual({ periodId: 'p1', status: 'OPEN' })
    expect(s.period).toMatchObject({ status: 'OPEN', reopenedByUid: 'high1', reopenReason: 'Fee waiver posted in error', closedAt: null, closedByUid: null })
    expect(s.updates[0]).toHaveProperty('reopenedAt')
    expect(s.deleted).toBe(1)
    expect(s.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'finance.period_reopened', reason: 'Fee waiver posted in error' }))
  })
  it('can take a soft closed month back to open', async () => {
    s.period.status = 'SOFT_CLOSED'
    expect((await reopenPeriod('p1', actor, 'More invoices to post')).status).toBe('OPEN')
  })
})
