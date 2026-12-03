/**
 * accountMappings.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-02 (migration M04; D-13, SoD-13, UQ-22).
 *
 * On a REAL Postgres: the migration mapped every key to the account the application always used; the database allows
 * one ACTIVE mapping and one PENDING proposal per key and keeps history; the propose / approve workflow replaces the
 * live mapping in one step; the proposer cannot approve; and postings follow the map once the registry flag is on and
 * refuse (NOT_CONFIGURED) when a key has no account.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *
 * STATUS: written against the schema and harness API by reading them; NOT yet run through Prisma (the build environment
 * that wrote it cannot download the Prisma engine). The migration SQL was applied twice and its constraints and trigger
 * exercised on a local Postgres 16: see IMPLEMENTATION-LOG.md P2-02.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({ current: null as null | Record<string, unknown>, registryOn: true }))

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
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => holder.registryOn) }))

import * as mappings from '../services/accountMappingService'
import { ACCOUNT_MAPPING_KEYS, ACCOUNT_MAPPING_RULES } from '@shared/constants/chartOfAccounts'

describe.skipIf(!integrationEnabled())('posting map (P2-02)', () => {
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

  const idOf = async (code: string) => (await db.prisma.chartOfAccount.findUniqueOrThrow({ where: { code } })).id

  it('the migration mapped every key to the account the application always used', async () => {
    const rows = await db.prisma.accountMapping.findMany({ where: { status: 'ACTIVE' }, include: { account: true } })
    expect(rows).toHaveLength(ACCOUNT_MAPPING_KEYS.length)
    for (const key of ACCOUNT_MAPPING_KEYS) {
      expect(rows.find((r) => r.key === key)?.account.code, key).toBe(ACCOUNT_MAPPING_RULES[key].defaultCode)
    }
  })

  it('resolves to the map when the registry is on, and to the old codes (no read) when it is off', async () => {
    holder.registryOn = true
    expect(await mappings.createMappingResolver().code('REVENUE.FEE.TUITION')).toBe('4000')
    holder.registryOn = false
    expect(await mappings.createMappingResolver().code('REVENUE.FEE.TUITION')).toBe('4000')
    holder.registryOn = true
  })

  it('the database keeps one live mapping and one waiting proposal per key, and never forgets one', async () => {
    const a = await idOf('4100')
    await expect(db.prisma.$executeRawUnsafe(
      `INSERT INTO "account_mappings" ("id","key","accountId","status","proposedByUid","decidedByUid","decidedAt")
       VALUES ('dup-active','REVENUE.FEE.TUITION','${a}','ACTIVE','x','x',now())`,
    )).rejects.toThrow(/account_mappings_one_active_per_key/)
    const refunds = await idOf('2250')
    const pendingRow = (id: string) =>
      `INSERT INTO "account_mappings" ("id","key","accountId","status","proposedByUid") VALUES ('${id}','LIAB.REFUNDS_PAYABLE','${refunds}','PENDING','x')`
    await db.prisma.$executeRawUnsafe(pendingRow('pend-1'))
    await expect(db.prisma.$executeRawUnsafe(pendingRow('pend-2'))).rejects.toThrow(/account_mappings_one_pending_per_key/)
    await db.prisma.$executeRawUnsafe(
      `UPDATE "account_mappings" SET "status" = 'REJECTED', "decidedAt" = now(), "decidedByUid" = 'x' WHERE "id" = 'pend-1'`,
    )
    await expect(db.prisma.$executeRawUnsafe(
      `DELETE FROM "account_mappings" WHERE "key" = 'REVENUE.FEE.TUITION'`,
    )).rejects.toThrow(/MAPPING_HISTORY/)
    await expect(db.prisma.$executeRawUnsafe(
      `UPDATE "account_mappings" SET "accountId" = '${a}' WHERE "key" = 'REVENUE.FEE.TUITION' AND "status" = 'ACTIVE'`,
    )).rejects.toThrow(/MAPPING_HISTORY/)
  })

  it('propose, then approve by someone else: the live mapping is replaced and the old one is kept as history', async () => {
    const newAccount = await db.prisma.chartOfAccount.create({
      data: { code: '4090', name: 'Tuition (Boarding School)', type: 'REVENUE', category: 'Operating Revenue', statementSection: 'OPERATING_REVENUE' },
    })
    const { id } = await mappings.proposeMapping({ key: 'REVENUE.FEE.EXAM', accountId: newAccount.id, reason: 'Separate exam income' }, 'proposer-uid')

    await expect(mappings.proposeMapping({ key: 'REVENUE.FEE.EXAM', accountId: await idOf('4000'), reason: 'again' }, 'someone'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    await expect(mappings.decideMapping(id, 'APPROVE', null, 'proposer-uid'))
      .rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })

    await expect(mappings.decideMapping(id, 'APPROVE', 'Agreed', 'approver-uid')).resolves.toEqual({ id, status: 'ACTIVE' })
    expect(await mappings.createMappingResolver().code('REVENUE.FEE.EXAM')).toBe('4090')

    const history = await mappings.getMappingHistory('REVENUE.FEE.EXAM')
    expect(history.map((h) => [h.code, h.status]).sort()).toEqual([['4090', 'ACTIVE'], ['4200', 'SUPERSEDED']])
    await expect(mappings.decideMapping(id, 'REJECT', 'late', 'approver-uid')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('a rejected proposal changes nothing and can be followed by a new one', async () => {
    const { id } = await mappings.proposeMapping({ key: 'REVENUE.FEE.LEVY', accountId: await idOf('4800'), reason: 'Try' }, 'proposer-uid')
    await mappings.decideMapping(id, 'REJECT', 'Not now', 'approver-uid')
    expect(await mappings.createMappingResolver().code('REVENUE.FEE.LEVY')).toBe('4600')
    await expect(mappings.proposeMapping({ key: 'REVENUE.FEE.LEVY', accountId: await idOf('4800'), reason: 'Again' }, 'proposer-uid')).resolves.toBeDefined()
  })

  it('a key that points at the wrong kind of account is refused when proposed', async () => {
    await expect(mappings.proposeMapping({ key: 'AR.STUDENT', accountId: await idOf('4000'), reason: 'x' }, 'u'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('a key with no live mapping refuses the posting while the registry is on, and uses the old code while it is off', async () => {
    await db.prisma.$executeRawUnsafe(`UPDATE "account_mappings" SET "status" = 'SUPERSEDED' WHERE "key" = 'LIAB.SUSPENSE' AND "status" = 'ACTIVE'`)
    holder.registryOn = true
    await expect(mappings.createMappingResolver().code('LIAB.SUSPENSE')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    holder.registryOn = false
    expect(await mappings.createMappingResolver().code('LIAB.SUSPENSE')).toBe('2900')
    holder.registryOn = true
  })

  it('every proposal and decision is on the audit chain', async () => {
    const rows = await db.prisma.$queryRawUnsafe<Array<{ action: string; n: bigint }>>(
      `SELECT "action", count(*) AS n FROM "financial_audit_log" WHERE "action" LIKE 'mapping.%' GROUP BY "action"`,
    )
    const by = Object.fromEntries(rows.map((r) => [r.action, Number(r.n)]))
    expect(by['mapping.proposed']).toBeGreaterThanOrEqual(2)
    expect(by['mapping.approved']).toBe(1)
    expect(by['mapping.rejected']).toBe(1)
  })
})
