// @vitest-environment node
/**
 * integrityMonitorService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-13.
 *
 * Prisma is mocked: these prove how the checker keeps the exception queue (listed once, brought up to date, accepted
 * problems left alone, closed only on a complete reading), that one failing rule does not stop the others, and that
 * every rule only reads. That the SQL finds the right records is proven on a real database in
 * `__integration__/integrityMonitor.itest.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  prisma: {
    $queryRaw: vi.fn(),
    postingException: { findMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
    jobRun: { createMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  },
  error: vi.fn(),
}))

vi.mock('@prisma/client', () => ({
  Prisma: {
    DbNull: 'DbNull',
    // Nested fragments are written out, so a test can read the whole statement.
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
      text: strings.reduce((all, part, i) => {
        const value = values[i - 1]
        return all + ((value as { text?: string })?.text ?? '?') + part
      }),
      values,
    }),
  },
}))
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: h.error } }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => false) }))
vi.mock('@/server/services/financialRegisterService', () => ({ postRegistered: vi.fn() }))
vi.mock('@/server/services/auditService', async () => ({
  canonicalJson: (value: unknown) =>
    JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v)),
  log: vi.fn(), logAfterCommit: vi.fn(), recordFinancial: vi.fn(),
  verifyFinancialAuditChain: vi.fn(async () => ({ ok: true, checked: 0 })),
}))
// [P8-04] The computed rules read reports, which have their own tests; here they find nothing.
vi.mock('@/server/services/controlAccountService', () => ({ controlAccountReport: vi.fn(async () => ({ cutoverApplied: true, ties: [] })) }))
vi.mock('@/server/services/ledgerStatementService', () => ({
  trialBalance: vi.fn(async () => ({ balanced: true, difference: '0.00' })),
  balanceSheet: vi.fn(async () => ({ balanced: true, difference: '0.00' })),
}))

import {
  INTEGRITY_ACTOR, INTEGRITY_RULES, integrityFingerprint, runIntegrityChecks, runIntegrityMonitor,
} from '../integrityMonitorService'
import { SCAN_LIMIT } from '../postingRecoveryService'

const NOW = new Date('2026-12-01T04:00:00.000Z')
/** Rules written as one query; the others (INV-09, 27, 28, 29) are computed. */
const QUERY_RULES = INTEGRITY_RULES.filter((r) => r.query)
const textOf = (query: unknown) => (query as { text: string }).text
const BALANCE = 'INV-08.balance'
const balanceRule = INTEGRITY_RULES.find((r) => r.id === BALANCE)!
const finding = (sourceId: string, stored = '999.00') => ({ sourceId, detail: { accountCode: '4300', stored } })
const storedDetail = (stored = '999.00') =>
  ({ description: balanceRule.description, check: 'INV-08', stored, accountCode: '4300' })

/** Only the balance rule finds anything; the queue holds `known` for it. */
function given(rows: unknown[], known: Array<{ id: string; status: string; detail?: unknown }> = []) {
  h.prisma.$queryRaw.mockImplementation(async (query: unknown) =>
    (textOf(query).includes('"fromLines"') ? rows : []))
  h.prisma.postingException.findMany.mockImplementation(async ({ where }: { where: { fingerprint: { startsWith: string } } }) =>
    (where.fingerprint.startsWith === `INV:${BALANCE}:`
      ? known.map((k) => ({
          fingerprint: integrityFingerprint(BALANCE, k.id), status: k.status, detail: k.detail ?? storedDetail(),
        }))
      : []))
}

beforeEach(() => {
  vi.resetAllMocks()
  h.prisma.$queryRaw.mockResolvedValue([])
  h.prisma.postingException.findMany.mockResolvedValue([])
  h.prisma.postingException.createMany.mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length }))
  h.prisma.postingException.updateMany.mockResolvedValue({ count: 1 })
  h.prisma.jobRun.createMany.mockResolvedValue({ count: 1 })
  h.prisma.jobRun.updateMany.mockResolvedValue({ count: 1 })
  h.prisma.jobRun.deleteMany.mockResolvedValue({ count: 1 })
})

describe('the rules', () => {
  it('cover INV-01 to 14, 19 to 29 (15 to 18 and 30 are held by the database and the write path)', () => {
    expect([...new Set(INTEGRITY_RULES.map((r) => r.id.split('.')[0]))].sort())
      .toEqual(['INV-01', 'INV-02', 'INV-03', 'INV-04', 'INV-05', 'INV-06', 'INV-07', 'INV-08', 'INV-09', 'INV-10', 'INV-11', 'INV-12', 'INV-13', 'INV-14', 'INV-19', 'INV-20', 'INV-21', 'INV-22', 'INV-23', 'INV-24', 'INV-25', 'INV-26', 'INV-27', 'INV-28', 'INV-29'])
  })

  it('have names that cannot be confused in a fingerprint', () => {
    const prefixes = INTEGRITY_RULES.map((r) => integrityFingerprint(r.id, ''))
    for (const prefix of prefixes) expect(prefixes.filter((p) => p.startsWith(prefix))).toEqual([prefix])
  })

  it.each(QUERY_RULES.map((r) => [r.id, r] as const))('%s only reads, and reads a limited number of rows', (_id, rule) => {
    const sql = textOf(rule.query!(NOW)).trim()
    expect(sql).toMatch(/^(SELECT|WITH)\b/)
    // Quoted names ("createdAt") and quoted values are not statements.
    const statements = sql.replace(/"[^"]*"|'[^']*'/g, '')
    expect(statements).not.toMatch(/\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|merge|call|copy)\b/i)
    expect(statements).not.toContain(';')
    expect(sql).toMatch(/LIMIT \?$/)
    expect(sql).toContain('AS "sourceId"')
    expect(sql).toContain('AS "detail"')
  })
})

describe('runIntegrityChecks', () => {
  it('lists a new problem with its rule, once', async () => {
    given([finding('acc1')])
    const summary = await runIntegrityChecks(NOW)

    expect(summary).toMatchObject({ listed: 1, updated: 0, closed: 0, incomplete: [], failed: [] })
    expect(summary.found[BALANCE]).toBe(1)
    expect(h.prisma.postingException.createMany).toHaveBeenCalledTimes(1)
    expect(h.prisma.postingException.createMany).toHaveBeenCalledWith({
      skipDuplicates: true,
      data: [{
        kind: 'LEDGER_CACHE_MISMATCH', severity: 'ERROR', sourceType: 'CHART_OF_ACCOUNT', sourceId: 'acc1',
        fingerprint: 'INV:INV-08.balance:acc1', autoRetry: false,
        detail: { accountCode: '4300', stored: '999.00', check: 'INV-08', description: balanceRule.description },
      }],
    })
  })

  it('does not rewrite an item whose figures are the same, in whatever order they come back', async () => {
    given([finding('acc1')], [{ id: 'acc1', status: 'OPEN' }])
    await expect(runIntegrityChecks(NOW)).resolves.toMatchObject({ listed: 0, updated: 0, closed: 0 })
    expect(h.prisma.postingException.createMany).not.toHaveBeenCalled()
    expect(h.prisma.postingException.updateMany).not.toHaveBeenCalled()
  })

  it('brings an unresolved item up to date when the figures change', async () => {
    given([finding('acc1', '500.00')], [{ id: 'acc1', status: 'ACKNOWLEDGED' }])
    await expect(runIntegrityChecks(NOW)).resolves.toMatchObject({ listed: 0, updated: 1, closed: 0 })
    expect(h.prisma.postingException.updateMany).toHaveBeenCalledWith({
      where: { fingerprint: 'INV:INV-08.balance:acc1', status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
      data: { detail: expect.objectContaining({ stored: '500.00' }) },
    })
  })

  it('leaves an accepted problem alone, whether it is still there or not', async () => {
    given([finding('acc1', '1.00')], [{ id: 'acc1', status: 'ACCEPTED' }, { id: 'acc2', status: 'ACCEPTED' }])
    await expect(runIntegrityChecks(NOW)).resolves.toMatchObject({ listed: 0, updated: 0, closed: 0 })
    expect(h.prisma.postingException.createMany).not.toHaveBeenCalled()
    expect(h.prisma.postingException.updateMany).not.toHaveBeenCalled()
  })

  it('closes an item whose problem is gone', async () => {
    given([], [{ id: 'acc1', status: 'OPEN' }])
    await expect(runIntegrityChecks(NOW)).resolves.toMatchObject({ closed: 1 })
    expect(h.prisma.postingException.updateMany).toHaveBeenCalledWith({
      where: { fingerprint: { in: ['INV:INV-08.balance:acc1'] }, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
      data: expect.objectContaining({ status: 'RESOLVED', resolvedByUid: INTEGRITY_ACTOR }),
    })
  })

  it('closes nothing when a rule has more problems than one run reads', async () => {
    const many = Array.from({ length: SCAN_LIMIT + 1 }, (_, i) => finding(`a${i}`))
    given(many, [{ id: 'older', status: 'OPEN' }])
    const summary = await runIntegrityChecks(NOW)
    expect(summary.incomplete).toEqual([BALANCE])
    expect(summary.listed).toBe(SCAN_LIMIT)
    expect(summary.closed).toBe(0)
  })

  it('runs the other rules when one cannot run, closes nothing for it and names it', async () => {
    h.prisma.$queryRaw.mockImplementation(async (query: unknown) => {
      if (textOf(query).includes('"fromLines"')) throw new Error('statement timeout')
      return []
    })
    const summary = await runIntegrityChecks(NOW)
    expect(summary.failed).toEqual([BALANCE])
    expect(h.prisma.$queryRaw).toHaveBeenCalledTimes(QUERY_RULES.length)
    expect(Object.keys(summary.found)).toHaveLength(INTEGRITY_RULES.length - 1)
    expect(h.prisma.postingException.findMany).toHaveBeenCalledTimes(INTEGRITY_RULES.length - 1)
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ rule: BALANCE }))
  })
})

describe('runIntegrityMonitor', () => {
  it('claims the hour and saves what it did', async () => {
    await expect(runIntegrityMonitor(NOW)).resolves.toMatchObject({ failed: [] })
    expect(h.prisma.jobRun.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ jobName: 'integrity-monitor', windowKey: '2026-12-01T04' })],
    }))
    expect(h.prisma.jobRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ finishedAt: expect.any(Date) }),
    }))
  })

  it('does nothing when another run holds the hour', async () => {
    h.prisma.jobRun.createMany.mockResolvedValue({ count: 0 })
    h.prisma.jobRun.updateMany.mockResolvedValue({ count: 0 })
    await expect(runIntegrityMonitor(NOW)).resolves.toEqual({ skipped: 'Another run covers this hour.' })
    expect(h.prisma.$queryRaw).not.toHaveBeenCalled()
  })

  it('reports a run in which a rule failed as failed, and frees the hour', async () => {
    h.prisma.$queryRaw.mockRejectedValue(new Error('database away'))
    await expect(runIntegrityMonitor(NOW)).rejects.toThrow(/could not run: INV-01\.unbalanced/)
    expect(h.prisma.jobRun.deleteMany).toHaveBeenCalled()
  })
})


describe('the computed rules [P8-04]', () => {
  const rule = (id: string) => INTEGRITY_RULES.find((r) => r.id === id)!

  it('INV-27 and INV-28 report one finding with the difference when the books do not balance', async () => {
    const statements = await import('@/server/services/ledgerStatementService')
    vi.mocked(statements.trialBalance).mockResolvedValueOnce({ balanced: false, difference: '12.00' } as never)
    vi.mocked(statements.balanceSheet).mockResolvedValueOnce({ balanced: false, difference: '3.50' } as never)
    expect(await rule('INV-27.trial_balance').run!(NOW)).toEqual([{ sourceId: 'trial-balance', detail: { difference: '12.00' } }])
    expect(await rule('INV-28.balance_sheet').run!(NOW)).toEqual([{ sourceId: 'balance-sheet', detail: { difference: '3.50' } }])
    expect(await rule('INV-27.trial_balance').run!(NOW)).toEqual([])
  })

  it('INV-09 lists each differing control account, but only once the accrual cutover is applied', async () => {
    const controls = await import('@/server/services/controlAccountService')
    const tie = { accountCode: '1100', accountName: 'Fees receivable', subLedger: 'Open invoices', ledger: '900.00', subLedgerTotal: '1000.00', difference: '-100.00', status: 'DIFFERS' }
    vi.mocked(controls.controlAccountReport).mockResolvedValueOnce({ cutoverApplied: false, ties: [tie] } as never)
    expect(await rule('INV-09.control_accounts').run!(NOW)).toEqual([])
    vi.mocked(controls.controlAccountReport).mockResolvedValueOnce({ cutoverApplied: true, ties: [tie, { ...tie, accountCode: '2000', status: 'AGREES' }] } as never)
    expect(await rule('INV-09.control_accounts').run!(NOW)).toEqual([{
      sourceId: '1100',
      detail: { account: 'Fees receivable', subLedger: 'Open invoices', ledger: '900.00', subLedgerTotal: '1000.00', difference: '-100.00' },
    }])
  })

  it('INV-29 reports where the audit chain breaks', async () => {
    const audit = await import('@/server/services/auditService')
    vi.mocked(audit.verifyFinancialAuditChain).mockResolvedValueOnce({ ok: false, checked: 41, brokenAt: 42, reason: 'CONTENT' } as never)
    expect(await rule('INV-29.audit_chain').run!(NOW)).toEqual([{ sourceId: 'seq-42', detail: { brokenAt: 42, reason: 'CONTENT', checked: 41 } }])
    expect(await rule('INV-29.audit_chain').run!(NOW)).toEqual([])
  })
})

describe('peekIntegrity [P8-03]', () => {
  it('reports what the rules find without writing, leaving accepted problems out', async () => {
    h.prisma.postingException.findMany.mockResolvedValue([{ fingerprint: integrityFingerprint(BALANCE, 'acc2') }])
    h.prisma.$queryRaw.mockImplementation(async (query: unknown) =>
      (textOf(query).includes('"fromLines"') ? [finding('acc1'), finding('acc2')] : []))
    const { peekIntegrity } = await import('../integrityMonitorService')
    const peek = await peekIntegrity(NOW)
    expect(peek.findings).toEqual([expect.objectContaining({ id: BALANCE, severity: 'ERROR', found: 1, incomplete: false })])
    expect(peek.failed).toEqual([])
    expect(peek.rulesChecked).toBe(INTEGRITY_RULES.length)
    expect(h.prisma.postingException.createMany).not.toHaveBeenCalled()
    expect(h.prisma.postingException.updateMany).not.toHaveBeenCalled()
  })

  it('names a rule that could not run', async () => {
    h.prisma.postingException.findMany.mockResolvedValue([])
    h.prisma.$queryRaw.mockImplementation(async (query: unknown) => {
      if (textOf(query).includes('"fromLines"')) throw new Error('statement timeout')
      return []
    })
    const { peekIntegrity } = await import('../integrityMonitorService')
    expect((await peekIntegrity(NOW)).failed).toEqual([BALANCE])
  })
})
