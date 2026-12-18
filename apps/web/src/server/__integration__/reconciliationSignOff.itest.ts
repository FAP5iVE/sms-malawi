/**
 * reconciliationSignOff.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7 closing item (T-12, A2-MC-01, SoD-09): sign-off on a REAL Postgres.
 *
 * Covered: every line must be dealt with before a statement is sent; a difference needs a reason; the sender cannot approve
 * (service and database) and only the sender can withdraw; one rejection and one withdrawal still let the statement be sent
 * again; two people approving at once make one approval; a signed-off statement refuses changes; reopening frees it.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration reconciliationSignOff
 *
 * STATUS: written against the services and harness by reading them; NOT yet run through Prisma (the build environment that
 * wrote it cannot download the Prisma engine). Expect to adjust amounts or wording on the first run.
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
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance-evidence' },
  uploadFile: vi.fn(async (_prefix: string, _buffer: Buffer, name: string) => ({ fileId: `stored-${name}`, key: `stored-${name}` })),
  deleteFile: vi.fn(async () => undefined),
}))
// Every switch on; a threshold of 0 means every transfer waits for approval; matching looks 3 days either way.
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async () => true),
  get: vi.fn(async (key: string) => (key === 'reconciliation.matchDateWindowDays' ? 3 : 0)),
}))

import * as accounts from '../services/financialAccountService'
import * as transfers from '../services/accountTransferService'
import * as reconciliation from '../services/reconciliationService'
import * as signOff from '../services/reconciliationSignOffService'
import { schoolDayOf } from '@shared/utils/assignment'

const MAKER = 'itest-maker'
const CHECKER = 'itest-checker'
const CHECKER_2 = 'itest-checker-2'
const MAPPING = { date: 'Date', description: 'Narration', reference: 'Ref', moneyIn: 'In', moneyOut: 'Out', dateOrder: 'YMD' as const }

describe.skipIf(!integrationEnabled())('reconciliation sign-off (P7-03 closing cases)', () => {
  let db: TestDb
  let bankId = ''
  let importId = ''
  const today = schoolDayOf(new Date())

  async function liveAccount(input: Record<string, unknown>): Promise<string> {
    const draft = await accounts.createAccount(input as never, MAKER)
    await accounts.submitAccount(draft.id, MAKER)
    await accounts.decideDraft(draft.id, 'APPROVE', null, CHECKER)
    return draft.id
  }
  const csv = (rows: string[]) => ({ originalname: 'statement.csv', buffer: Buffer.from(`Date,Narration,Ref,In,Out\n${rows.join('\n')}\n`) })
  const lineWhere = (description: string) => db.prisma.statementLine.findFirstOrThrow({ where: { importId, description } })
  const send = (differenceReason?: string) => signOff.sendForReview({ statementImportId: importId, differenceReason } as never, MAKER, 'finance')
  const sql = (text: string) => db.prisma.$executeRawUnsafe(text)

  beforeAll(async () => {
    process.env.FINANCE_DATA_KEY = randomBytes(32).toString('hex')
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    bankId = await liveAccount({
      category: 'BANK', displayName: 'Sign-off Bank', providerName: 'FDH Bank', registeredName: 'Example School Trust',
      accountNumber: '1002345611', supportedMethods: ['BANK_TRANSFER'], allowedUses: ['TRANSFERS'], ledger: { mode: 'create' },
    })
    const walletId = await liveAccount({
      category: 'MOBILE_MONEY', displayName: 'Sign-off Wallet', providerName: 'Airtel Money', registeredName: 'Example School Trust',
      accountNumber: '0991234611', supportedMethods: ['AIRTEL_MONEY'], allowedUses: ['RECEIVE_STUDENT_PAYMENTS', 'TRANSFERS'], ledger: { mode: 'create' },
    })
    const transfer = await transfers.createTransfer(
      { fromAccountId: walletId, toAccountId: bankId, amountSent: '10000.00', inTransit: false, expectedFeeAmount: '150' } as never, MAKER, 'finance',
    )
    await transfers.approveTransfer(transfer.id, CHECKER, 'high_rank')
    await transfers.sendTransfer(transfer.id, { sentDate: today, sentReference: 'REC-SO-1', amountReceived: '9850' } as never, MAKER, 'finance')
    const imported = await reconciliation.importStatement(
      {
        financialAccountId: bankId, periodStart: today, periodEnd: today, openingBalance: '0.00', closingBalance: '9150.00', mapping: MAPPING,
      } as never,
      csv([`${today},Transfer from wallet,REC-SO-1,9850.00,`, `${today},Monthly account fee,,,1200.00`, `${today},Unknown deposit,,500.00,`]),
      MAKER, 'finance',
    )
    importId = imported.id
  }, 240_000)

  afterAll(async () => {
    holder.current = null
    delete process.env.FINANCE_DATA_KEY
    await db?.teardown()
  })

  it('cannot be sent while a line is not matched, booked or excluded', async () => {
    await expect(send()).rejects.toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('not matched, booked or excluded') })
    await reconciliation.adjustLine((await lineWhere('Monthly account fee')).id, { kind: 'BANK_CHARGE', reason: 'Monthly account fee' }, MAKER, 'finance')
    await reconciliation.adjustLine((await lineWhere('Unknown deposit')).id, { kind: 'UNIDENTIFIED_RECEIPT', reason: 'Depositor not known yet' }, MAKER, 'finance')
    expect((await reconciliation.reconciliationSummary(importId)).difference).toBe('0.00')
  })

  it('a difference is explained before sending (a statement for an earlier month whose opening balance the books do not have)', async () => {
    const old = await reconciliation.importStatement(
      { financialAccountId: bankId, periodStart: '2020-01-01', periodEnd: '2020-01-31', openingBalance: '100.00', closingBalance: '105.00', mapping: MAPPING } as never,
      csv([`2020-01-10,Interest,,5.00,`]), MAKER, 'finance',
    )
    const line = await db.prisma.statementLine.findFirstOrThrow({ where: { importId: old.id } })
    await reconciliation.excludeLine(line.id, 'Interest belongs to the previous statement', MAKER, 'finance')
    await expect(signOff.sendForReview({ statementImportId: old.id } as never, MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('differ by') })
    const sent = await signOff.sendForReview({ statementImportId: old.id, differenceReason: 'Opening balance was never booked' } as never, MAKER, 'finance')
    expect(sent.status).toBe('IN_REVIEW')
    expect(Number(sent.adjustedDifference)).not.toBe(0)
    expect(sent.differenceReason).toBe('Opening balance was never booked')
    await signOff.cancelReconciliation(sent.id, 'Wrong statement chosen', MAKER, 'finance')
  })

  it('is sent once; the statement then refuses changes; only the sender withdraws; High Rank rejects; it can be sent again', async () => {
    const first = await send()
    expect(first.status).toBe('IN_REVIEW')
    await expect(send()).rejects.toMatchObject({ code: 'DUPLICATE' })
    await expect(reconciliation.excludeLine((await lineWhere('Transfer from wallet')).id, 'Changed my mind', MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('waiting for sign-off') })

    // The database refuses an approver who is the preparer, whatever the application says.
    await expect(sql(
      `UPDATE reconciliations SET status = 'LOCKED', "reviewedByUid" = "preparedByUid", "reviewedAt" = now(), "lockedAt" = now() WHERE id = '${first.id}'`,
    )).rejects.toThrow(/reconciliations_sod09_check/)

    await expect(signOff.cancelReconciliation(first.id, 'Not mine to withdraw', CHECKER, 'high_rank')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(signOff.rejectReconciliation(first.id, 'I prepared it', MAKER, 'finance')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(await signOff.rejectReconciliation(first.id, 'Charges need a second look', CHECKER, 'high_rank')).toMatchObject({ status: 'REJECTED' })

    const second = await send()
    expect(await signOff.cancelReconciliation(second.id, 'Found one more line', MAKER, 'finance')).toMatchObject({ status: 'CANCELLED' })
  })

  it('cannot be approved by its sender, and two approvers at once make one approval and one lock', async () => {
    const third = await send()
    await expect(signOff.approveReconciliation(third.id, undefined, MAKER, 'finance')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    const results = await Promise.allSettled([
      signOff.approveReconciliation(third.id, 'Checked against the statement', CHECKER, 'high_rank'),
      signOff.approveReconciliation(third.id, 'Checked against the statement', CHECKER_2, 'high_rank'),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(lost.reason).toMatchObject({ code: 'STATE_CONFLICT' })
    const row = await db.prisma.reconciliation.findUniqueOrThrow({ where: { id: third.id } })
    expect(row).toMatchObject({ status: 'LOCKED' })
    expect(row.reviewedByUid).not.toBe(row.preparedByUid)
    expect(row.lockedAt).not.toBeNull()
    expect(await db.prisma.auditLog.count({ where: { action: 'finance.reconciliation_approved', entityId: third.id } })).toBe(1)

    // Locked: the statement cannot change, and the account is counted as reconciled to the statement's last day.
    await expect(reconciliation.restoreLine((await lineWhere('Transfer from wallet')).id, MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('signed off and locked') })
    await expect(reconciliation.removeImport(importId, 'Wrong statement', MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('is reopened by High Rank with a reason, and the statement can be changed and sent again', async () => {
    const locked = await db.prisma.reconciliation.findFirstOrThrow({ where: { statementImportId: importId, status: 'LOCKED' } })
    await expect(signOff.reopenReconciliation(locked.id, 'no', CHECKER, 'high_rank')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await signOff.reopenReconciliation(locked.id, 'A line was booked to the wrong account', CHECKER, 'high_rank')).toMatchObject({ status: 'REOPENED' })
    await expect(signOff.reopenReconciliation(locked.id, 'Again', CHECKER, 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    const again = await send()
    expect(again.status).toBe('IN_REVIEW')
    // Nothing the earlier reconciliations said was deleted.
    expect(await db.prisma.reconciliation.count({ where: { statementImportId: importId } })).toBe(5)
  })
})
