/**
 * cashCounts.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-04 (migrations 20270110050000, 20270110060000; A2-MC-02; PR-30).
 *
 * On a REAL Postgres: the cashbook's opening balance, running balance and school-day boundaries read from posted journal
 * lines (a draft is not in it); a count that agrees is kept and posts nothing; a count that differs waits, is approved once
 * by someone who neither counted nor watched it (also when two people press at once) and leaves the books holding what was
 * counted; a count is refused once the books moved under it; and the database itself refuses to edit or delete a count.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration cashCounts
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
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance-evidence' },
  uploadFile: vi.fn(async (_prefix: string, _buffer: Buffer, name: string) => ({ fileId: `stored-${name}`, key: `stored-${name}` })),
  deleteFile: vi.fn(async () => undefined),
}))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async () => true),
  get: vi.fn(async () => 0),
}))

import * as accounts from '../services/financialAccountService'
import * as counts from '../services/cashCountService'
import * as book from '../services/cashbookService'
import { createJournalEntry, postEntry } from '../services/accountingService'
import { schoolDayOf } from '@shared/utils/assignment'

const DIFFERENCES = '5990'
const MAKER = 'itest-cc-counter'
const WITNESS = 'itest-cc-witness'
const CHECKER = 'itest-cc-checker'

describe.skipIf(!integrationEnabled())('cashbook and cash counts (P7-04)', () => {
  let db: TestDb
  let boxId = ''
  let boxCode = ''
  let waitingId = ''
  const today = schoolDayOf(new Date())

  async function post(reference: string, entryDate: Date, debit: number, credit: number): Promise<void> {
    await db.prisma.$transaction(async (tx) => {
      const id = await createJournalEntry({
        reference, description: `itest ${reference}`, entryDate, actorUid: MAKER,
        lines: debit
          ? [{ accountCode: boxCode, debit, financialAccountId: boxId }, { accountCode: '4000', credit: debit }]
          : [{ accountCode: '5900', debit: credit }, { accountCode: boxCode, credit, financialAccountId: boxId }],
      }, tx)
      await postEntry(id, MAKER, tx)
    }, { timeout: 60_000 })
  }

  async function ledgerBalance(where: { code: string } | { paymentAccountId: string }): Promise<number> {
    const ledger = 'code' in where
      ? await db.prisma.chartOfAccount.findUniqueOrThrow({ where: { code: where.code }, select: { id: true } })
      : { id: (await db.prisma.financialAccount.findUniqueOrThrow({ where: { id: where.paymentAccountId }, select: { ledgerAccountId: true } })).ledgerAccountId }
    const rows = await db.prisma.$queryRawUnsafe<Array<{ total: string }>>(
      `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::text AS total
         FROM journal_lines jl JOIN journal_entries je ON je.id = jl."journalEntryId"
        WHERE jl."accountId" = '${ledger.id}' AND je.status IN ('POSTED', 'REVERSED')`,
    )
    return Number(rows[0]?.total ?? 0)
  }

  const count = (countedAmount: string, varianceReason?: string) =>
    counts.recordCashCount({ financialAccountId: boxId, countedAmount, witnessUid: WITNESS, ...(varianceReason ? { varianceReason } : {}) }, MAKER, 'finance')
  const sql = (text: string) => db.prisma.$executeRawUnsafe(text)

  beforeAll(async () => {
    process.env.FINANCE_DATA_KEY = randomBytes(32).toString('hex')
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    let n = 0
    const person = (uid: string, role: 'finance' | 'high_rank') => {
      n += 1
      return db.prisma.staffProfile.create({
        data: {
          uid, employeeNo: `EMP-CC-${n}`, firstName: 'Count', lastName: `Person${n}`, email: `count${n}@itest.invalid`,
          role, department: 'Accounts', jobTitle: 'Staff', dateJoined: new Date('2020-01-01'),
        },
      })
    }
    const custodian = await person(MAKER, 'finance')
    await person(WITNESS, 'finance')
    await person(CHECKER, 'high_rank')
    const draft = await accounts.createAccount({
      category: 'CASH', displayName: 'Office cash box', custodianStaffId: custodian.id,
      supportedMethods: ['CASH'], allowedUses: ['RECEIVE_STUDENT_PAYMENTS'], ledger: { mode: 'create' },
    } as never, MAKER)
    await accounts.submitAccount(draft.id, MAKER)
    await accounts.decideDraft(draft.id, 'APPROVE', null, CHECKER)
    boxId = draft.id
    boxCode = (await db.prisma.financialAccount.findUniqueOrThrow({
      where: { id: boxId }, select: { ledgerAccount: { select: { code: true } } },
    })).ledgerAccount.code

    await post('CB-OLD', new Date('2026-03-31T09:00:00Z'), 1_000, 0)
    // 22:30 UTC on 31 March is 00:30 on 1 April in Malawi: it belongs to April.
    await post('CB-MIDNIGHT', new Date('2026-03-31T22:30:00Z'), 325, 0)
    await post('CB-SPENT', new Date('2026-04-10T09:00:00Z'), 0, 400)
    // 22:30 UTC on 30 April is already May.
    await post('CB-MAY', new Date('2026-04-30T22:30:00Z'), 75, 0)
    await db.prisma.$transaction((tx) => createJournalEntry({
      reference: 'CB-DRAFT', description: 'itest draft, never posted', entryDate: new Date('2026-04-15T09:00:00Z'), actorUid: MAKER,
      lines: [{ accountCode: boxCode, debit: 9_999, financialAccountId: boxId }, { accountCode: '4000', credit: 9_999 }],
    }, tx))
  }, 240_000)

  afterAll(async () => {
    holder.current = null
    delete process.env.FINANCE_DATA_KEY
    await db?.teardown()
  })

  it('the cashbook of a month opens with what was there, cuts at Malawi midnight and leaves drafts out', async () => {
    const april = await book.cashbook(boxId, { from: '2026-04-01', to: '2026-04-30', page: 1, pageSize: 50 })
    expect(april).toMatchObject({ openingBalance: '1000.00', moneyIn: '325.00', moneyOut: '400.00', closingBalance: '925.00', total: 2 })
    expect(april.rows.map((r) => [r.reference, r.date, r.balance])).toEqual([
      ['CB-MIDNIGHT', '2026-04-01', '1325.00'],
      ['CB-SPENT', '2026-04-10', '925.00'],
    ])
  })

  it('a later page carries the balance on from the pages before it', async () => {
    const second = await book.cashbook(boxId, { from: '2026-04-01', to: '2026-04-30', page: 2, pageSize: 1 })
    expect(second.rows).toHaveLength(1)
    expect(second.rows[0]).toMatchObject({ reference: 'CB-SPENT', balance: '925.00' })
  })

  it('the download has every line of the period and ends on the ledger balance', async () => {
    const all = await book.cashbookExport(boxId, { from: '2026-03-01', to: today })
    expect(all.rows.map((r) => r.reference)).toEqual(['CB-OLD', 'CB-MIDNIGHT', 'CB-SPENT', 'CB-MAY'])
    expect(Number(all.closingBalance)).toBe(await ledgerBalance({ paymentAccountId: boxId }))
    expect(all.rows.at(-1)?.balance).toBe('1000.00')
  })

  it('a count that agrees with the books is kept and posts nothing', async () => {
    const result = await count('1000')
    expect(result).toMatchObject({ status: 'BALANCED', ledgerBalance: '1000.00', variance: '0.00', countDate: today })
    expect(await ledgerBalance({ code: DIFFERENCES })).toBe(0)
  })

  it('a count that differs needs a reason, then waits, and the box cannot be counted again while it waits', async () => {
    await expect(count('900')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const result = await count('900', 'A receipt is missing')
    waitingId = result.id
    expect(result).toMatchObject({ status: 'IN_REVIEW', variance: '-100.00', varianceReason: 'A receipt is missing' })
    await expect(count('900', 'Counted again')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(await ledgerBalance({ paymentAccountId: boxId })).toBe(1_000)
  })

  it('the witness must be someone else who works here', async () => {
    await expect(counts.recordCashCount({ financialAccountId: boxId, countedAmount: '1000', witnessUid: MAKER }, MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(counts.recordCashCount({ financialAccountId: boxId, countedAmount: '1000', witnessUid: 'nobody' }, MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('neither the counter nor the witness approves it, and only the counter withdraws it', async () => {
    await expect(counts.approveCashCount(waitingId, undefined, MAKER, 'admin')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await expect(counts.approveCashCount(waitingId, undefined, WITNESS, 'admin')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await expect(counts.cancelCashCount(waitingId, 'Not mine to withdraw', WITNESS, 'finance')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await expect(counts.rejectCashCount(waitingId, 'Rejecting my own', MAKER, 'admin')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
  })

  it('an account with a count waiting cannot be archived', async () => {
    await accounts.deactivateAccount(boxId, 'Closing the box', MAKER)
    await expect(accounts.archiveAccount(boxId, 'Closing the box', CHECKER)).rejects.toMatchObject({
      code: 'ARCHIVE_BLOCKED', message: expect.stringContaining('cash count'),
    })
    await accounts.activateAccount(boxId, null, CHECKER)
  })

  it('it is approved once, also when pressed twice at once, and the books then hold what was counted', async () => {
    const results = await Promise.allSettled([
      counts.approveCashCount(waitingId, 'Checked the box', CHECKER, 'high_rank'),
      counts.approveCashCount(waitingId, 'Checked the box', CHECKER, 'high_rank'),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(await ledgerBalance({ paymentAccountId: boxId })).toBe(900)
    expect(await ledgerBalance({ code: DIFFERENCES })).toBe(100)
    expect(await db.prisma.financialTransaction.count({ where: { sourceType: 'CASH_COUNT', sourceId: waitingId } })).toBe(1)
  })

  it('cash over is posted the other way', async () => {
    const over = await count('950', 'Change was not given')
    await counts.approveCashCount(over.id, undefined, CHECKER, 'high_rank')
    expect(await ledgerBalance({ paymentAccountId: boxId })).toBe(950)
    expect(await ledgerBalance({ code: DIFFERENCES })).toBe(50)
  })

  it('a count is not approved once the books moved under it, and can then be withdrawn', async () => {
    const stale = await count('940', 'Ten short')
    await post('CB-LATE', new Date(), 20, 0)
    await expect(counts.approveCashCount(stale.id, undefined, CHECKER, 'high_rank'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('changed since the count') })
    const withdrawn = await counts.cancelCashCount(stale.id, 'Money was added after the count', MAKER, 'finance')
    expect(withdrawn).toMatchObject({ status: 'CANCELLED', closedReason: 'Money was added after the count' })
    expect(await ledgerBalance({ paymentAccountId: boxId })).toBe(970)
  })

  it('a rejected count posts nothing', async () => {
    const wrong = await count('1', 'Counted the wrong box')
    const rejected = await counts.rejectCashCount(wrong.id, 'This was the kitchen box', CHECKER, 'high_rank')
    expect(rejected.status).toBe('REJECTED')
    expect(await ledgerBalance({ paymentAccountId: boxId })).toBe(970)
  })

  it('the database itself refuses to edit or delete a count', async () => {
    await expect(sql(`DELETE FROM cash_counts WHERE id = '${waitingId}'`)).rejects.toThrow()
    await expect(sql(`UPDATE cash_counts SET "countedAmount" = 1 WHERE id = '${waitingId}'`)).rejects.toThrow()
    await expect(sql(`UPDATE cash_counts SET status = 'IN_REVIEW' WHERE id = '${waitingId}'`)).rejects.toThrow()
    await expect(sql(
      `INSERT INTO cash_counts (id, "countNumber", "financialAccountId", "countDate", "countedAmount", "ledgerBalance", variance, status, "countedByUid", "witnessUid")
       VALUES ('itest-cc-same', 'CC-X-1', '${boxId}', '${today}', 5, 5, 0, 'BALANCED', 'same', 'same')`,
    )).rejects.toThrow()
    await expect(sql(
      `INSERT INTO cash_counts (id, "countNumber", "financialAccountId", "countDate", "countedAmount", "ledgerBalance", variance, status, "countedByUid", "witnessUid")
       VALUES ('itest-cc-math', 'CC-X-2', '${boxId}', '${today}', 5, 9, 1, 'IN_REVIEW', 'a', 'b')`,
    )).rejects.toThrow()
  })
})
