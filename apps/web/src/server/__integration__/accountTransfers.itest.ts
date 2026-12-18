/**
 * accountTransfers.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-01 (migrations 20270110000000, 20270110010000; SM-16, PR-26;
 *   CHK-16, INV-19, SoD-10, TRG-08).
 *
 * On a REAL Postgres: money moved between two payment accounts reaches the ledger once, sent equals received plus the
 * charge, a transfer in transit is empty again on arrival, two people sending the same transfer at once post it once, a
 * reversal puts every balance back, and the database itself refuses what the service must never do.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration accountTransfers
 *
 * STATUS: written against the schema and harness API by reading them; NOT yet run through Prisma (the build environment
 * that wrote it cannot download the Prisma engine). Both migrations were applied twice and the database rules below were
 * exercised on a local Postgres 16.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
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
// Every switch on; a threshold of 0 means every transfer waits for approval.
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true), get: vi.fn(async () => 0) }))

import * as accounts from '../services/financialAccountService'
import * as transfers from '../services/accountTransferService'
import { schoolDayOf } from '@shared/utils/assignment'

/** Seeded account mappings: ASSET.IN_TRANSIT and EXPENSE.BANK_CHARGES. */
const IN_TRANSIT = '1390'
const CHARGES = '5400'
const MAKER = 'itest-maker'
const CHECKER = 'itest-checker'

describe.skipIf(!integrationEnabled())('transfers between payment accounts (P7-01)', () => {
  let db: TestDb
  let bankId = ''
  let walletId = ''
  const today = schoolDayOf(new Date())

  /** The balance of a ledger account, read from its posted lines. */
  async function balanceOf(where: { code: string } | { paymentAccountId: string }): Promise<number> {
    const ledger = 'code' in where
      ? await db.prisma.chartOfAccount.findUniqueOrThrow({ where: { code: where.code }, select: { id: true } })
      : { id: (await db.prisma.financialAccount.findUniqueOrThrow({ where: { id: where.paymentAccountId }, select: { ledgerAccountId: true } })).ledgerAccountId }
    const rows = await db.prisma.$queryRawUnsafe<Array<{ total: string }>>(
      `SELECT COALESCE(SUM(debit - credit), 0)::text AS total FROM journal_lines WHERE "accountId" = '${ledger.id}'`,
    )
    return Number(rows[0]?.total ?? 0)
  }

  const balances = async () => ({
    bank: await balanceOf({ paymentAccountId: bankId }),
    wallet: await balanceOf({ paymentAccountId: walletId }),
    transit: await balanceOf({ code: IN_TRANSIT }),
    charges: await balanceOf({ code: CHARGES }),
  })

  const change = (before: Awaited<ReturnType<typeof balances>>, after: Awaited<ReturnType<typeof balances>>) => ({
    bank: after.bank - before.bank,
    wallet: after.wallet - before.wallet,
    transit: after.transit - before.transit,
    charges: after.charges - before.charges,
  })

  async function liveAccount(input: Record<string, unknown>): Promise<string> {
    const draft = await accounts.createAccount(input as never, MAKER)
    await accounts.submitAccount(draft.id, MAKER)
    await accounts.decideDraft(draft.id, 'APPROVE', null, CHECKER)
    return draft.id
  }

  const start = (over: Record<string, unknown> = {}) => transfers.createTransfer(
    { fromAccountId: walletId, toAccountId: bankId, amountSent: '10000.00', inTransit: false, expectedFeeAmount: '100', ...over } as never,
    MAKER, 'finance',
  )

  async function approved(over: Record<string, unknown> = {}) {
    const transfer = await start(over)
    return transfers.approveTransfer(transfer.id, CHECKER, 'high_rank')
  }

  const send = (id: string, over: Record<string, unknown> = {}) => transfers.sendTransfer(
    id, { sentDate: today, sentReference: `SENT-${id}`, ...over } as never, MAKER, 'finance',
  )

  beforeAll(async () => {
    process.env.FINANCE_DATA_KEY = randomBytes(32).toString('hex')
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    bankId = await liveAccount({
      category: 'BANK', displayName: 'Transfer Bank', providerName: 'FDH Bank', registeredName: 'Example School Trust',
      accountNumber: '1002345678', supportedMethods: ['BANK_TRANSFER'], allowedUses: ['TRANSFERS'], ledger: { mode: 'create' },
    })
    walletId = await liveAccount({
      category: 'MOBILE_MONEY', displayName: 'Transfer Wallet', providerName: 'Airtel Money', registeredName: 'Example School Trust',
      accountNumber: '0991234567', supportedMethods: ['AIRTEL_MONEY'], allowedUses: ['RECEIVE_STUDENT_PAYMENTS', 'TRANSFERS'],
      ledger: { mode: 'create' },
    })
  }, 240_000)

  afterAll(async () => {
    holder.current = null
    delete process.env.FINANCE_DATA_KEY
    await db?.teardown()
  })

  it('money that arrives at once is posted once: sent equals received plus the charge', async () => {
    const before = await balances()
    const waiting = await start()
    expect(waiting).toMatchObject({ status: 'PENDING_APPROVAL', kind: 'SETTLEMENT' })
    await expect(transfers.approveTransfer(waiting.id, MAKER, 'finance')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await transfers.approveTransfer(waiting.id, CHECKER, 'high_rank')
    expect(change(before, await balances())).toEqual({ bank: 0, wallet: 0, transit: 0, charges: 0 })

    const done = await send(waiting.id, { amountReceived: '9850' })
    expect(done).toMatchObject({ status: 'COMPLETED', amountReceived: '9850.00', feeAmount: '150.00' })
    expect(change(before, await balances())).toEqual({ bank: 9_850, wallet: -10_000, transit: 0, charges: 150 })

    const registered = await db.prisma.financialTransaction.findMany({ where: { sourceType: 'ACCOUNT_TRANSFER', sourceId: waiting.id } })
    expect(registered).toHaveLength(1)
    expect(registered[0]).toMatchObject({ type: 'ACCOUNT_TRANSFER', direction: 'INTERNAL', status: 'POSTED' })
  })

  it('money in transit leaves the source on sending, reaches the destination on arrival, and leaves nothing in transit', async () => {
    const before = await balances()
    const transfer = await approved({ inTransit: true })
    await send(transfer.id)
    expect(change(before, await balances())).toEqual({ bank: 0, wallet: -10_000, transit: 10_000, charges: 0 })

    await expect(transfers.receiveTransfer(transfer.id, { receivedDate: today, amountReceived: '10001' } as never, MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await transfers.receiveTransfer(transfer.id, { receivedDate: today, amountReceived: '9900' } as never, MAKER, 'finance')
    expect(change(before, await balances())).toEqual({ bank: 9_900, wallet: -10_000, transit: 0, charges: 100 })
  })

  it('two sends of the same transfer at once post it once', async () => {
    const before = await balances()
    const transfer = await approved()
    const results = await Promise.allSettled([send(transfer.id), send(transfer.id)])
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect((results.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(change(before, await balances())).toEqual({ bank: 9_900, wallet: -10_000, transit: 0, charges: 100 })
    expect(await db.prisma.financialTransaction.count({ where: { sourceId: transfer.id } })).toBe(1)
  })

  it('a reversal puts every balance back, once, by someone other than the person who started it', async () => {
    const before = await balances()
    const transfer = await approved({ inTransit: true })
    await send(transfer.id)
    await transfers.receiveTransfer(transfer.id, { receivedDate: today, amountReceived: '9800' } as never, MAKER, 'finance')

    await expect(transfers.reverseTransfer(transfer.id, 'Sent to the wrong account', MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    const reversed = await transfers.reverseTransfer(transfer.id, 'Sent to the wrong account', CHECKER, 'high_rank')
    expect(reversed.status).toBe('REVERSED')
    expect(change(before, await balances())).toEqual({ bank: 0, wallet: 0, transit: 0, charges: 0 })

    const registered = await db.prisma.financialTransaction.findMany({ where: { sourceId: transfer.id } })
    expect(registered).toHaveLength(4)
    expect(registered.filter((entry: { status: string }) => entry.status === 'REVERSED')).toHaveLength(2)
    await expect(transfers.reverseTransfer(transfer.id, 'Again please', CHECKER, 'high_rank'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('one live transfer per sent reference on an account, also when two are started at once', async () => {
    const results = await Promise.allSettled([start({ sentReference: 'RACE 1' }), start({ sentReference: 'race-1' })])
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect((results.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason)
      .toMatchObject({ code: 'DUPLICATE_REFERENCE' })

    const winner = (results.find((x) => x.status === 'fulfilled') as PromiseFulfilledResult<{ id: string }>).value
    await transfers.cancelTransfer(winner.id, 'Started by mistake', MAKER, 'finance')
    await expect(start({ sentReference: 'RACE 1' })).resolves.toMatchObject({ status: 'PENDING_APPROVAL' })
  })

  it('an account with a transfer still open cannot be archived', async () => {
    const open = await approved()
    await accounts.deactivateAccount(bankId, 'Closing the account', MAKER)
    await expect(accounts.archiveAccount(bankId, 'Closing the account', CHECKER)).rejects.toMatchObject({
      code: 'ARCHIVE_BLOCKED',
      message: expect.stringContaining(open.transferNumber),
    })
    // Nothing moves through an account that is switched off.
    await expect(send(open.id)).rejects.toMatchObject({ code: 'ACCOUNT_INACTIVE' })
    await transfers.cancelTransfer(open.id, 'Not needed now', MAKER, 'finance')
    await accounts.activateAccount(bankId, null, CHECKER)
  })

  it('the database itself refuses what the service must never do', async () => {
    const done = await db.prisma.accountTransfer.findFirstOrThrow({ where: { status: 'COMPLETED' } })
    const sql = (text: string) => db.prisma.$executeRawUnsafe(text)

    await expect(sql(`DELETE FROM account_transfers WHERE id = '${done.id}'`)).rejects.toThrow(/never deleted/)
    await expect(sql(`UPDATE account_transfers SET "amountSent" = 1 WHERE id = '${done.id}'`)).rejects.toThrow()
    await expect(sql(`UPDATE account_transfers SET status = 'CANCELLED' WHERE id = '${done.id}'`)).rejects.toThrow()

    const waiting = await start()
    await expect(sql(`UPDATE account_transfers SET status = 'COMPLETED' WHERE id = '${waiting.id}'`)).rejects.toThrow()
    await expect(sql(
      `UPDATE account_transfers SET status = 'APPROVED', "approvedByUid" = "initiatedByUid", "approvedAt" = now() WHERE id = '${waiting.id}'`,
    )).rejects.toThrow()
    await expect(sql(
      `INSERT INTO account_transfers (id, "transferNumber", kind, "fromAccountId", "toAccountId", "amountSent", "initiatedByUid")
       VALUES ('itest-same', 'TRF-X-1', 'FUNDING', '${bankId}', '${bankId}', 10, 'x')`,
    )).rejects.toThrow()
  })
})
