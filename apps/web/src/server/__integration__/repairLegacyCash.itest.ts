/**
 * repairLegacyCash.itest.ts
 * [CHANGE TYPE]: NEW FILE (RB-10 needs a payment account and a statement, which the other class B records do not).
 * [PLAN]: Finance Hardening Plan P9-05 (PR-29, RB-10).
 *
 * On a REAL Postgres: money the old code left in legacy cash is moved to a registered payment account on attested
 * evidence. Nothing moves without evidence or beyond what legacy cash holds; the account reconciles with no invented
 * outstanding item; an opening balance cannot count the money a second time; and a reversed batch puts it back.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration repairLegacyCash
 */
import { randomBytes } from 'node:crypto'
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 })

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
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance-evidence' },
  assertUploadAllowed: vi.fn(),
  uploadFile: vi.fn(async (_prefix: string, _buffer: Buffer, name: string) => ({ fileId: `stored-${name}`, key: `stored-${name}` })),
  deleteFile: vi.fn(async () => undefined),
  getSignedViewUrl: vi.fn(async (id: string) => `/api/files/${id}`),
}))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async () => true),
  get: vi.fn(async (key: string) => (key === 'reconciliation.matchDateWindowDays' ? 3 : 0)),
}))

import * as accounts from '../services/financialAccountService'
import { createJournalEntry, postEntry } from '../services/accountingService'
import { prepareOpeningBalance } from '../services/openingBalanceService'
import * as reconciliation from '../services/reconciliationService'
import { applyRepairBatch, approveRepairBatch, prepareRepairBatch, reverseRepairBatch } from '../services/repairBatchService'
import { runRepairScan } from '../services/repairService'
import { schoolDayOf } from '@shared/utils/assignment'

const FINANCE = { uid: 'itest-cash-finance', role: 'finance' }
const HIGH = { uid: 'itest-cash-high', role: 'high_rank' }
const STATEMENT = { buffer: Buffer.from('%PDF-1.4 statement'), originalname: 'statement.pdf', mimetype: 'application/pdf' }

describe.skipIf(!integrationEnabled())('legacy cash into registered accounts (P9-05)', () => {
  let db: TestDb
  let bankId = ''
  let scanId = ''
  let batchId = ''
  const today = schoolDayOf(new Date())
  /** The statement day attested: in the past, as it will be in real use. */
  const HELD = '2026-09-30'

  const net = async (code: string) => {
    const [row] = await db.prisma.$queryRawUnsafe<Array<{ net: string }>>(
      `SELECT COALESCE(SUM(jl."debit") - SUM(jl."credit"), 0)::numeric(14,2)::text AS net FROM "journal_lines" jl
       JOIN "journal_entries" je ON je."id" = jl."journalEntryId" AND je."isPosted"
       JOIN "chart_of_accounts" a ON a."id" = jl."accountId" WHERE a."code" = $1`, code)
    return row!.net
  }
  const bankCode = async () => (await db.prisma.financialAccount.findUniqueOrThrow({
    where: { id: bankId }, select: { ledgerAccount: { select: { code: true } } },
  })).ledgerAccount.code

  const move = (amount: number, asOfDate = HELD) => ({
    scanId, repairClass: 'B' as const, ruleIds: ['RB-10' as const],
    attestations: [{ ruleId: 'RB-10' as const, financialAccountId: bankId, amount, asOfDate, reference: 'STMT-1' }],
  })

  beforeAll(async () => {
    process.env.FINANCE_DATA_KEY = randomBytes(32).toString('hex')
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>

    const draft = await accounts.createAccount({
      category: 'BANK', displayName: 'Fees Bank', providerName: 'FDH Bank', registeredName: 'Example School Trust',
      accountNumber: '1002345678', supportedMethods: ['BANK_TRANSFER'], allowedUses: ['TRANSFERS'], ledger: { mode: 'create' },
    } as never, FINANCE.uid)
    await accounts.submitAccount(draft.id, FINANCE.uid)
    await accounts.decideDraft(draft.id, 'APPROVE', null, HIGH.uid)
    bankId = draft.id

    const entry = await createJournalEntry({
      reference: 'LIB-LEGACY01', description: 'Old cash receipt', entryDate: new Date('2026-09-02T08:00:00Z'), actorUid: 'old-app',
      lines: [{ accountCode: '1000', debit: 900, description: 'd' }, { accountCode: '1110', credit: 900, description: 'c' }],
    })
    await postEntry(entry, 'old-app')
    const scan = await runRepairScan(FINANCE)
    scanId = scan.id
    expect(scan.report.rules.find((r) => r.id === 'RB-10')).toMatchObject({ count: 1, amount: '900.00', failed: false })
  })

  afterAll(async () => {
    holder.current = null
    delete process.env.FINANCE_DATA_KEY
    await db?.teardown()
  })

  it('needs evidence, and never moves more than legacy cash holds', async () => {
    await expect(prepareRepairBatch(move(600), FINANCE)).rejects.toMatchObject({ code: 'EVIDENCE_REQUIRED' })
    await expect(prepareRepairBatch(move(900.01), FINANCE, STATEMENT))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('only MWK 900.00') })
    await expect(prepareRepairBatch(move(100, '2026-09-01'), FINANCE, STATEMENT))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('only MWK 0.00') })
    expect(await db.prisma.repairBatch.count()).toBe(0)
  })

  it('moves the attested amount to the account, and the rest stays listed', async () => {
    const prepared = await prepareRepairBatch(move(600), FINANCE, STATEMENT)
    batchId = prepared.batchId!
    await approveRepairBatch(batchId, 'checked', HIGH)
    const batch = await applyRepairBatch(batchId, 'pre-P9-05', FINANCE)
    expect(batch.items.map((i) => [i.status, i.amount, i.message])).toEqual([['APPLIED', '600.00', null]])
    expect(batch.verification).toMatchObject({ trialBalance: { balanced: true }, auditChain: { ok: true }, legacyCashBalance: '300.00' })
    expect([await net('1000'), await net(await bankCode())]).toEqual(['300.00', '600.00'])

    const row = await db.prisma.financialTransaction.findFirstOrThrow({ where: { financialAccountId: bankId } })
    expect(row).toMatchObject({ type: 'RECLASSIFICATION', sourceType: 'HISTORICAL_REPAIR', direction: 'NONE', status: 'POSTED' })
    const scan = await runRepairScan(FINANCE)
    scanId = scan.id
    expect(scan.report.rules.find((r) => r.id === 'RB-10')).toMatchObject({ count: 1, amount: '300.00' })

    // The same account and day is not prepared twice.
    expect((await prepareRepairBatch(move(100), FINANCE, STATEMENT)).batchId).toBeNull()
  })

  it('reconciles: a statement that already shows the money has nothing outstanding', async () => {
    const imported = await reconciliation.importStatement(
      {
        financialAccountId: bankId, periodStart: today, periodEnd: today, openingBalance: '600.00', closingBalance: '600.00',
        mapping: { date: 'Date', description: 'Narration', reference: 'Ref', moneyIn: 'In', moneyOut: 'Out', dateOrder: 'YMD' },
      } as never,
      { originalname: 's.csv', buffer: Buffer.from(`Date,Narration,Ref,In,Out\n${today},In and out,,5.00,\n${today},Back out,,,5.00\n`) },
      FINANCE.uid, FINANCE.role,
    )
    expect(await reconciliation.reconciliationSummary(imported.id)).toMatchObject({
      bookBalance: '600.00', depositsNotOnStatement: '0.00', unrecordedIn: '5.00', unrecordedOut: '5.00', difference: '0.00',
    })
  })

  it('will not let an opening balance count the same money again', async () => {
    await expect(prepareOpeningBalance({ financialAccountId: bankId, asOfDate: '2026-09-15', amount: '600.00' }, STATEMENT, FINANCE.uid))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('from legacy cash') })
  })

  it('a reversed batch puts the money back, and it can then be moved again', async () => {
    await reverseRepairBatch(batchId, 'rehearsal', HIGH)
    expect([await net('1000'), await net(await bankCode())]).toEqual(['900.00', '0.00'])
    const scan = await runRepairScan(FINANCE)
    scanId = scan.id
    const again = await prepareRepairBatch(move(900), FINANCE, STATEMENT)
    expect(again.itemCount).toBe(1)
  })

  it('refuses at apply time what is no longer there', async () => {
    const waiting = await db.prisma.repairBatch.findFirstOrThrow({ where: { status: 'PENDING_APPROVAL' }, select: { id: true } })
    await approveRepairBatch(waiting.id, 'checked', HIGH)
    const spent = await createJournalEntry({
      reference: 'EXP-LEGACY02', description: 'Old cash payment', entryDate: new Date(), actorUid: 'old-app',
      lines: [{ accountCode: '5100', debit: 500, description: 'd' }, { accountCode: '1000', credit: 500, description: 'c' }],
    })
    await postEntry(spent, 'old-app')
    const batch = await applyRepairBatch(waiting.id, 'pre-P9-05b', FINANCE)
    expect(batch.items.map((i) => [i.status, i.message])).toEqual([['SKIPPED', expect.stringContaining('Only MWK 400.00')]])
    expect([await net('1000'), await net(await bankCode())]).toEqual(['400.00', '0.00'])
  })
})
