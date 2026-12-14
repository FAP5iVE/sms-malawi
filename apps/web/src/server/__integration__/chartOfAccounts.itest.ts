/**
 * chartOfAccounts.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-01 (migration M03; D-13).
 *
 * On a REAL Postgres: the migration put the whole chart v2 in place; seeding again changes nothing that exists; a
 * heading cannot take a journal line (TRG-06); the chart's own checks hold; and the chart service switches accounts
 * off and on with its blockers, writing one audit row for each change.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. Each run builds and drops its own database (see harness.ts).
 *
 * STATUS: written against the schema and harness API by reading them; NOT yet run through Prisma (the build
 * environment that wrote it cannot download the Prisma engine). The migration itself was applied twice, and its triggers
 * and checks exercised, on a local Postgres 16: see IMPLEMENTATION-LOG.md P2-01.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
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
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true) }))

import { createJournalEntry, seedChartOfAccounts, LedgerError } from '../services/accountingService'
import * as chart from '../services/chartOfAccountsService'
import { CHART_OF_ACCOUNTS_V2 } from '@shared/constants/chartOfAccounts'

const ACTOR = 'itest-finance'

describe.skipIf(!integrationEnabled())('chart of accounts v2 (P2-01)', () => {
  let db: TestDb

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
  })

  afterAll(async () => {
    holder.current = null
    await db.teardown()
  })

  beforeEach(async () => {
    await db.prisma.$executeRawUnsafe('TRUNCATE TABLE "journal_lines", "journal_entries", "financial_transactions", "opening_balances", "financial_account_revisions", "financial_accounts", "library_fine_payments" CASCADE')
    await db.prisma.chartOfAccount.updateMany({ data: { balance: 0 } })
  })

  const auditCount = async (action: string) =>
    Number((await db.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*) AS n FROM "financial_audit_log" WHERE "action" = '${action}'`,
    ))[0]!.n)

  it('the migration holds every account of the shared list, with its section and system flag', async () => {
    const rows = await db.prisma.chartOfAccount.findMany({ where: { code: { in: CHART_OF_ACCOUNTS_V2.map((a) => a.code) } } })
    expect(rows).toHaveLength(CHART_OF_ACCOUNTS_V2.length)
    for (const want of CHART_OF_ACCOUNTS_V2) {
      const got = rows.find((r) => r.code === want.code)!
      expect({ name: got.name, type: got.type, section: got.statementSection, system: got.isSystem }, want.code)
        .toEqual({ name: want.name, type: want.type, section: want.statementSection, system: want.isSystem })
      expect(got.isPostable).toBe(true)
      expect(got.isActive).toBe(true)
    }
  })

  it('seeding again changes no name, group or balance that exists', async () => {
    await db.prisma.chartOfAccount.update({ where: { code: '5100' }, data: { name: 'Water & Power', balance: 42.5 } })
    await seedChartOfAccounts()
    const row = await db.prisma.chartOfAccount.findUniqueOrThrow({ where: { code: '5100' } })
    expect(row.name).toBe('Water & Power')
    expect(row.balance.toFixed(2)).toBe('42.50')
    await db.prisma.chartOfAccount.update({ where: { code: '5100' }, data: { name: 'Utilities Expense', balance: 0 } })
  })

  it('a heading takes no journal line: the service says so, and so does the database (TRG-06)', async () => {
    const heading = await chart.createAccount(
      { code: '5700', name: 'Events (heading)', type: 'EXPENSE', statementSection: 'OPERATING_EXPENSE', isPostable: false },
      ACTOR,
    )
    const entry = {
      reference: 'ITEST-HEAD', description: 'x', entryDate: new Date('2026-12-01'), actorUid: ACTOR,
      lines: [{ accountCode: '5700', debit: 10 }, { accountCode: '1000', credit: 10 }],
    }
    await expect(createJournalEntry(entry)).rejects.toMatchObject({ code: 'ACCOUNT_NOT_POSTABLE' })

    // Past the service: straight SQL.
    await db.prisma.$executeRawUnsafe(
      `INSERT INTO "journal_entries" ("id", "reference", "description", "entryDate") VALUES ('je-head', 'R', 'd', now())`,
    )
    await expect(db.prisma.$executeRawUnsafe(
      `INSERT INTO "journal_lines" ("id", "journalEntryId", "accountId", "debit", "credit") VALUES ('jl-head', 'je-head', '${heading.id}', 10, 0)`,
    )).rejects.toThrow(/LEDGER_ACCOUNT_NOT_POSTABLE/)
  })

  it('a switched-off account takes no new entry', async () => {
    const created = await chart.createAccount(
      { code: '5710', name: 'Trips', type: 'EXPENSE', statementSection: 'OPERATING_EXPENSE' }, ACTOR,
    )
    await chart.deactivateAccount(created.id, 'Not used', ACTOR)
    await expect(createJournalEntry({
      reference: 'ITEST-OFF', description: 'x', entryDate: new Date('2026-12-01'), actorUid: ACTOR,
      lines: [{ accountCode: '5710', debit: 10 }, { accountCode: '1000', credit: 10 }],
    })).rejects.toBeInstanceOf(LedgerError)
  })

  it('the chart refuses its own bad rows', async () => {
    await expect(db.prisma.$executeRawUnsafe(`UPDATE "chart_of_accounts" SET "parentId" = "id" WHERE "code" = '5200'`))
      .rejects.toThrow(/chart_of_accounts_not_own_parent/)
    await expect(db.prisma.$executeRawUnsafe(`UPDATE "chart_of_accounts" SET "isActive" = false WHERE "code" = '5200'`))
      .rejects.toThrow(/chart_of_accounts_deactivated_consistent/)
  })

  it('every change is one audit row, and a refused change leaves none', async () => {
    const before = {
      created: await auditCount('chart.account.created'),
      off: await auditCount('chart.account.deactivated'),
      on: await auditCount('chart.account.reactivated'),
    }
    const a = await chart.createAccount({ code: '5720', name: 'Awards', type: 'EXPENSE', statementSection: 'OPERATING_EXPENSE' }, ACTOR)
    await chart.deactivateAccount(a.id, 'Pause', ACTOR)
    await chart.reactivateAccount(a.id, 'Resume', ACTOR)
    await expect(chart.deactivateAccount((await chart.listAccounts({ search: '4000' }))[0]!.id, 'No', ACTOR))
      .rejects.toMatchObject({ code: 'ARCHIVE_BLOCKED' })
    expect(await auditCount('chart.account.created')).toBe(before.created + 1)
    expect(await auditCount('chart.account.deactivated')).toBe(before.off + 1)
    expect(await auditCount('chart.account.reactivated')).toBe(before.on + 1)
  })

  it('an account with a balance, or draft lines, cannot be switched off', async () => {
    const a = await chart.createAccount({ code: '5730', name: 'Prizes', type: 'EXPENSE', statementSection: 'OPERATING_EXPENSE' }, ACTOR)
    await createJournalEntry({
      reference: 'ITEST-DRAFT', description: 'x', entryDate: new Date('2026-12-01'), actorUid: ACTOR,
      lines: [{ accountCode: '5730', debit: 10 }, { accountCode: '1000', credit: 10 }],
    })
    await expect(chart.deactivateAccount(a.id, 'Try', ACTOR)).rejects.toMatchObject({ code: 'ARCHIVE_BLOCKED' })
    await db.prisma.chartOfAccount.update({ where: { id: a.id }, data: { balance: 0 } })
  })
})
