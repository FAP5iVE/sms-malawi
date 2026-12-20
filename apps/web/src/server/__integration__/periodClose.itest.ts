/**
 * periodClose.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-03 (A2-MC-09; SM-19; T-13).
 *
 * On a REAL Postgres: a month is closed, its snapshot equals the trial balance, nothing can be posted to it (TRG-04) and
 * direct SQL cannot change the month, its snapshot, or reopen it without who and why; a soft closed month takes a
 * posting only through a High Rank override, which is audited; a reopen needs a reason, removes the snapshot, and a
 * later close writes a new one.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration periodClose
 *
 * STATUS: written against the schema and harness API by reading them; NOT yet run through Prisma (the build
 * environment that wrote it cannot download the Prisma engine). The database guards were run as SQL on a local
 * Postgres 16 with the migrations applied (see the implementation log).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))

vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get(_target, prop) {
      if (!holder.current) throw new Error('A service used the global Prisma client outside a test database.')
      const value = holder.current[prop as string]
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(holder.current) : value
    },
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (flag: string) => flag === 'accountsRegistry'),
  get: vi.fn(async () => 1),
}))

// The integrity rules look at the whole ledger; this test has hand-made entries with no register rows behind them.
vi.mock('@/server/services/integrityMonitorService', () => ({ peekIntegrity: async () => ({ findings: [], failed: [], rulesChecked: 0 }) }))

import { createJournalEntry, postEntry } from '../services/accountingService'
import { authorisePeriodOverride } from '../services/financialPeriodService'
import { closePeriod, reopenPeriod, softClosePeriod } from '../services/periodCloseService'
import { trialBalance } from '../services/ledgerStatementService'

const ACTOR = 'itest-pc-high'
const LATER = new Date('2027-03-15T08:00:00Z')

describe.skipIf(!integrationEnabled())('period close (P8-03)', () => {
  let db: TestDb
  let periodId = ''

  async function post(reference: string, entryDate: Date, amount: number, override?: ReturnType<typeof authorisePeriodOverride>) {
    await db.prisma.$transaction(async (tx) => {
      const id = await createJournalEntry({
        reference, description: `itest ${reference}`, entryDate, actorUid: ACTOR,
        lines: [{ accountCode: '1100', debit: amount }, { accountCode: '4000', credit: amount }],
      }, tx)
      await postEntry(id, ACTOR, tx, override ? { periodOverride: override } : undefined)
    }, { timeout: 60_000 })
  }
  const sql = (text: string, ...values: unknown[]) => db.prisma.$executeRawUnsafe(text, ...values)

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    const period = await db.prisma.financialPeriod.create({
      data: { startDate: new Date('2027-01-01T00:00:00Z'), endDate: new Date('2027-01-31T00:00:00Z'), fiscalYear: 2027, createdByUid: ACTOR },
    })
    periodId = period.id
    await post('PC-A', new Date('2027-01-10T09:00:00Z'), 500)
    await post('PC-B', new Date('2027-01-20T09:00:00Z'), 250)
  }, 240_000)

  afterAll(async () => {
    holder.current = null
    await db?.teardown()
  })

  it('soft close refuses a posting without an override, and takes one from High Rank, audited', async () => {
    await softClosePeriod(periodId, { uid: ACTOR }, LATER)
    await expect(post('PC-C', new Date('2027-01-25T09:00:00Z'), 10)).rejects.toMatchObject({ code: 'PERIOD_CLOSED' })
    await post('PC-D', new Date('2027-01-25T09:00:00Z'), 10, authorisePeriodOverride({ uid: ACTOR, role: 'high_rank' }, 'Late fee waiver'))
    const audit = await db.prisma.financialAuditLog.findMany({ where: { action: 'period.soft_close_override' } })
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ actorUid: ACTOR, reason: 'Late fee waiver' })
  })

  it('closing writes a snapshot equal to the trial balance and locks the month', async () => {
    const result = await closePeriod(periodId, { uid: ACTOR }, { overrideReason: 'Only High Rank in the itest' }, LATER)
    expect(result.status).toBe('CLOSED')
    const tb = await trialBalance({ from: '2027-01-01', to: '2027-01-31', periodId })
    const snapshot = await db.prisma.accountPeriodBalance.findMany({ where: { periodId }, include: { account: { select: { code: true } } } })
    for (const row of snapshot) {
      const line = tb.rows.find((r) => r.code === row.account.code)!
      expect(row.closingBalance.toFixed(2)).toBe(line.closing)
      expect(row.debits.toFixed(2)).toBe(line.debits)
    }
    expect(snapshot.find((r) => r.account.code === '1100')?.closingBalance.toFixed(2)).toBe('760.00')
  })

  it('T-13: after the close, no posting and no direct SQL can change the month', async () => {
    await expect(post('PC-E', new Date('2027-01-26T09:00:00Z'), 10)).rejects.toMatchObject({ code: 'PERIOD_CLOSED' })
    await expect(post('PC-F', new Date('2027-01-26T09:00:00Z'), 10, authorisePeriodOverride({ uid: ACTOR, role: 'high_rank' }, 'Try the override')))
      .rejects.toMatchObject({ code: 'PERIOD_CLOSED' })
    await expect(sql(`UPDATE "financial_periods" SET "status" = 'OPEN' WHERE "id" = $1`, periodId)).rejects.toThrow(/who, when and why/)
    await expect(sql(`DELETE FROM "financial_periods" WHERE "id" = $1`, periodId)).rejects.toThrow(/cannot be deleted/)
    await expect(sql(`UPDATE "account_period_balances" SET "closingBalance" = 1 WHERE "periodId" = $1`, periodId)).rejects.toThrow(/cannot be changed/)
    await expect(sql(`DELETE FROM "account_period_balances" WHERE "periodId" = $1`, periodId)).rejects.toThrow(/cannot be changed/)
    await expect(sql(`UPDATE "journal_entries" SET "description" = 'edited' WHERE "periodId" = $1`, periodId)).rejects.toThrow()
  })

  it('reopen needs a reason, removes the snapshot and audits; closing again writes a new snapshot', async () => {
    await expect(reopenPeriod(periodId, { uid: ACTOR }, '')).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    await reopenPeriod(periodId, { uid: ACTOR }, 'Fee waiver posted to the wrong month')
    const period = await db.prisma.financialPeriod.findUniqueOrThrow({ where: { id: periodId } })
    expect(period).toMatchObject({ status: 'OPEN', reopenedByUid: ACTOR, reopenReason: 'Fee waiver posted to the wrong month', closedAt: null })
    expect(await db.prisma.accountPeriodBalance.count({ where: { periodId } })).toBe(0)
    const audit = await db.prisma.financialAuditLog.findMany({ where: { action: 'finance.period_reopened' } })
    expect(audit).toHaveLength(1)

    await post('PC-G', new Date('2027-01-27T09:00:00Z'), 40)
    await closePeriod(periodId, { uid: ACTOR }, { overrideReason: 'Only High Rank in the itest' }, LATER)
    const bank = await db.prisma.accountPeriodBalance.findFirstOrThrow({ where: { periodId, account: { code: '1100' } } })
    expect(bank.closingBalance.toFixed(2)).toBe('800.00')
  })
})
