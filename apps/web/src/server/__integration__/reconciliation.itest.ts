/**
 * reconciliation.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-02 (migrations 20270110020000, 20270110030000; A1-§10F, A2-MC-01;
 *   PR-27, PR-30; UQ-25, UQ-26, TRG-09).
 *
 * On a REAL Postgres: a statement imported once, never twice and never over days another statement covers; a line that names
 * the reference of a recorded transfer matches it by itself; a bank charge or an unidentified receipt is booked to the ledger
 * once (also when two people press at once) and can be undone once; the summary difference stays zero while the lines are
 * worked; and the database itself refuses to change or delete what a statement said.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration reconciliation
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
// Every switch on; a threshold of 0 means every transfer waits for approval; matching looks 3 days either way.
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async () => true),
  get: vi.fn(async (key: string) => (key === 'reconciliation.matchDateWindowDays' ? 3 : 0)),
}))

import * as accounts from '../services/financialAccountService'
import * as transfers from '../services/accountTransferService'
import * as reconciliation from '../services/reconciliationService'
import { schoolDayOf } from '@shared/utils/assignment'

const CHARGES = '5400'
const MAKER = 'itest-maker'
const CHECKER = 'itest-checker'
const MAPPING = { date: 'Date', description: 'Narration', reference: 'Ref', moneyIn: 'In', moneyOut: 'Out', dateOrder: 'YMD' as const }

describe.skipIf(!integrationEnabled())('statement import and matching (P7-02)', () => {
  let db: TestDb
  let bankId = ''
  let walletId = ''
  let importId = ''
  const today = schoolDayOf(new Date())

  async function ledgerBalance(where: { code: string } | { paymentAccountId: string }): Promise<number> {
    const ledger = 'code' in where
      ? await db.prisma.chartOfAccount.findUniqueOrThrow({ where: { code: where.code }, select: { id: true } })
      : { id: (await db.prisma.financialAccount.findUniqueOrThrow({ where: { id: where.paymentAccountId }, select: { ledgerAccountId: true } })).ledgerAccountId }
    const rows = await db.prisma.$queryRawUnsafe<Array<{ total: string }>>(
      `SELECT COALESCE(SUM(debit - credit), 0)::text AS total FROM journal_lines WHERE "accountId" = '${ledger.id}'`,
    )
    return Number(rows[0]?.total ?? 0)
  }

  async function liveAccount(input: Record<string, unknown>): Promise<string> {
    const draft = await accounts.createAccount(input as never, MAKER)
    await accounts.submitAccount(draft.id, MAKER)
    await accounts.decideDraft(draft.id, 'APPROVE', null, CHECKER)
    return draft.id
  }

  const csv = (rows: string[]) => ({ originalname: 'statement.csv', buffer: Buffer.from(`Date,Narration,Ref,In,Out\n${rows.join('\n')}\n`) })
  const importInput = (over: Record<string, unknown> = {}) => ({
    financialAccountId: bankId, periodStart: today, periodEnd: today, openingBalance: '0.00', closingBalance: '9150.00', mapping: MAPPING, ...over,
  })
  const statementRows = () => [
    `${today},Transfer from wallet,REC-SENT-1,9850.00,`,
    `${today},Monthly account fee,,,1200.00`,
    `${today},Unknown deposit,,500.00,`,
  ]
  const lineWhere = async (description: string) => db.prisma.statementLine.findFirstOrThrow({ where: { importId, description } })
  const sql = (text: string) => db.prisma.$executeRawUnsafe(text)

  beforeAll(async () => {
    process.env.FINANCE_DATA_KEY = randomBytes(32).toString('hex')
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    bankId = await liveAccount({
      category: 'BANK', displayName: 'Statement Bank', providerName: 'FDH Bank', registeredName: 'Example School Trust',
      accountNumber: '1002345678', supportedMethods: ['BANK_TRANSFER'], allowedUses: ['TRANSFERS'], ledger: { mode: 'create' },
    })
    walletId = await liveAccount({
      category: 'MOBILE_MONEY', displayName: 'Statement Wallet', providerName: 'Airtel Money', registeredName: 'Example School Trust',
      accountNumber: '0991234567', supportedMethods: ['AIRTEL_MONEY'], allowedUses: ['RECEIVE_STUDENT_PAYMENTS', 'TRANSFERS'],
      ledger: { mode: 'create' },
    })
    // One recorded movement on the bank: 9,850 arrives from the wallet, with the wallet's charge of 150.
    const transfer = await transfers.createTransfer(
      { fromAccountId: walletId, toAccountId: bankId, amountSent: '10000.00', inTransit: false, expectedFeeAmount: '150' } as never, MAKER, 'finance',
    )
    await transfers.approveTransfer(transfer.id, CHECKER, 'high_rank')
    await transfers.sendTransfer(
      transfer.id, { sentDate: today, sentReference: 'REC-SENT-1', amountReceived: '9850' } as never, MAKER, 'finance',
    )
  }, 240_000)

  afterAll(async () => {
    holder.current = null
    delete process.env.FINANCE_DATA_KEY
    await db?.teardown()
  })

  it('imports a statement, matches the line that names a recorded transfer, and leaves the rest open', async () => {
    const result = await reconciliation.importStatement(importInput() as never, csv(statementRows()), MAKER, 'finance')
    importId = result.id
    expect(result).toMatchObject({ lineCount: 3, autoMatched: 1, skippedRows: 0 })

    const matched = await lineWhere('Transfer from wallet')
    expect(matched).toMatchObject({ matchStatus: 'MATCHED' })
    expect((await lineWhere('Monthly account fee')).matchStatus).toMatch(/UNMATCHED|SUGGESTED/)
    expect(await db.prisma.reconciliationMatch.count({ where: { statementLineId: matched.id } })).toBe(1)

    // The statement and the books explain each other: the two open lines are the unrecorded money.
    const summary = await reconciliation.reconciliationSummary(importId)
    expect(summary).toMatchObject({ statementBalance: '9150.00', bookBalance: '9850.00', unrecordedIn: '500.00', unrecordedOut: '1200.00', difference: '0.00' })

    // The saved column choice comes back on the next preview.
    const preview = await reconciliation.previewImport(bankId, csv(statementRows()))
    expect(preview.savedMapping).toEqual(MAPPING)
  })

  it('refuses the same file twice, a period another statement covers, and a statement that does not add up', async () => {
    await expect(reconciliation.importStatement(importInput() as never, csv(statementRows()), MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'DUPLICATE' })
    await expect(reconciliation.importStatement(importInput({ closingBalance: '100.00' }) as never, csv([`${today},Other,,100.00,`]), MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'DUPLICATE', message: expect.stringContaining('already imported') })
    await expect(reconciliation.importStatement(
      importInput({ periodStart: '2020-01-01', periodEnd: '2020-01-31', closingBalance: '1.00' }) as never,
      csv([`2020-01-05,Fee,,,10.00`]), MAKER, 'finance',
    )).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('do not add up') })
    expect(await db.prisma.statementImport.count({ where: { financialAccountId: bankId, status: 'IMPORTED' } })).toBe(1)
  })

  it('books a bank charge once, also when two people press at once, and the difference stays zero', async () => {
    const line = await lineWhere('Monthly account fee')
    const bankBefore = await ledgerBalance({ paymentAccountId: bankId })
    const chargesBefore = await ledgerBalance({ code: CHARGES })
    const results = await Promise.allSettled([
      reconciliation.adjustLine(line.id, { kind: 'BANK_CHARGE', reason: 'Monthly account fee' }, MAKER, 'finance'),
      reconciliation.adjustLine(line.id, { kind: 'BANK_CHARGE', reason: 'Monthly account fee' }, CHECKER, 'finance'),
    ])
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect((results.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'STATE_CONFLICT' })

    expect(await ledgerBalance({ paymentAccountId: bankId })).toBe(bankBefore - 1_200)
    expect(await ledgerBalance({ code: CHARGES })).toBe(chargesBefore + 1_200)
    expect((await lineWhere('Monthly account fee')).matchStatus).toBe('ADJUSTED')
    expect((await reconciliation.reconciliationSummary(importId)).difference).toBe('0.00')
  })

  it('an unidentified receipt is held in suspense, and a line is only booked as the kind that fits it', async () => {
    const receipt = await lineWhere('Unknown deposit')
    const fee = await lineWhere('Monthly account fee')
    // A booked line cannot be booked again, and a bank charge is money out.
    await expect(reconciliation.adjustLine(fee.id, { kind: 'UNIDENTIFIED_RECEIPT', reason: 'Booked twice' }, MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    await expect(reconciliation.adjustLine(receipt.id, { kind: 'BANK_CHARGE', reason: 'Wrong kind' }, MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const bankBefore = await ledgerBalance({ paymentAccountId: bankId })
    await reconciliation.adjustLine(receipt.id, { kind: 'UNIDENTIFIED_RECEIPT', reason: 'Depositor not known yet' }, MAKER, 'finance')
    expect(await ledgerBalance({ paymentAccountId: bankId })).toBe(bankBefore + 500)
    expect((await reconciliation.reconciliationSummary(importId))).toMatchObject({ bookBalance: '9150.00', difference: '0.00' })
  })

  it('a booking is undone once, and the line is open again', async () => {
    const receipt = await lineWhere('Unknown deposit')
    const bankBefore = await ledgerBalance({ paymentAccountId: bankId })
    await reconciliation.reverseAdjustment(receipt.id, 'The depositor is known now', CHECKER, 'finance')
    expect(await ledgerBalance({ paymentAccountId: bankId })).toBe(bankBefore - 500)
    expect((await lineWhere('Unknown deposit')).matchStatus).toMatch(/UNMATCHED|SUGGESTED/)
    await expect(reconciliation.reverseAdjustment(receipt.id, 'Again', CHECKER, 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect((await reconciliation.reconciliationSummary(importId)).difference).toBe('0.00')
  })

  it('a line can be excluded with a reason and brought back, and a statement with a booking cannot be removed', async () => {
    const receipt = await lineWhere('Unknown deposit')
    await reconciliation.excludeLine(receipt.id, 'Belongs to the October statement', MAKER, 'finance')
    expect(await lineWhere('Unknown deposit')).toMatchObject({ matchStatus: 'EXCLUDED', excludeReason: 'Belongs to the October statement' })
    await reconciliation.restoreLine(receipt.id, MAKER, 'finance')

    await expect(reconciliation.removeImport(importId, 'Wrong columns chosen', MAKER, 'finance'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('booked from this statement') })
  })

  it('a statement is removed once nothing is booked, frees its file and period, and can be imported again', async () => {
    const fee = await lineWhere('Monthly account fee')
    await reconciliation.reverseAdjustment(fee.id, 'Booked in error', CHECKER, 'finance')
    const removed = await reconciliation.removeImport(importId, 'Wrong columns chosen', MAKER, 'finance')
    expect(removed.status).toBe('REMOVED')
    expect(await db.prisma.reconciliationMatch.count({ where: { statementLine: { importId } } })).toBe(0)

    const again = await reconciliation.importStatement(importInput() as never, csv(statementRows()), MAKER, 'finance')
    expect(again).toMatchObject({ lineCount: 3, autoMatched: 1 })
    importId = again.id
  })

  it('the database itself refuses to change or delete what a statement said', async () => {
    const line = await lineWhere('Transfer from wallet')
    const statement = await db.prisma.statementImport.findUniqueOrThrow({ where: { id: importId } })

    await expect(sql(`DELETE FROM statement_lines WHERE id = '${line.id}'`)).rejects.toThrow(/never deleted/)
    await expect(sql(`UPDATE statement_lines SET credit = 1 WHERE id = '${line.id}'`)).rejects.toThrow(/cannot be changed/)
    await expect(sql(`UPDATE statement_lines SET description = 'Changed' WHERE id = '${line.id}'`)).rejects.toThrow(/cannot be changed/)
    await expect(sql(`DELETE FROM statement_imports WHERE id = '${importId}'`)).rejects.toThrow(/never deleted/)
    await expect(sql(`UPDATE statement_imports SET "closingBalance" = 1 WHERE id = '${importId}'`)).rejects.toThrow(/cannot be changed/)
    await expect(sql(`UPDATE statement_lines SET "debit" = 5, "credit" = 5 WHERE id = '${line.id}'`)).rejects.toThrow()

    // The same file cannot be live twice for one account, even by a direct insert.
    await expect(sql(
      `INSERT INTO statement_imports (id, "financialAccountId", "periodStart", "periodEnd", "openingBalance", "closingBalance",
         "sourceFileKey", "fileName", "fileHash", format, "importedByUid")
       VALUES ('itest-dup', '${bankId}', '2019-01-01', '2019-01-31', 0, 0, 'k', 'dup.csv', '${statement.fileHash}', 'CSV', 'x')`,
    )).rejects.toThrow()
    // A line is money in or money out, never both and never nothing.
    await expect(sql(
      `INSERT INTO statement_lines (id, "importId", "financialAccountId", "lineNumber", "lineDate", debit, credit, "lineHash")
       VALUES ('itest-both', '${importId}', '${bankId}', 99, '${today}', 5, 5, 'h-both')`,
    )).rejects.toThrow()
    await expect(sql(
      `INSERT INTO statement_lines (id, "importId", "financialAccountId", "lineNumber", "lineDate", debit, credit, "lineHash")
       VALUES ('itest-none', '${importId}', '${bankId}', 98, '${today}', 0, 0, 'h-none')`,
    )).rejects.toThrow()

    // A booking stays on record: it is reversed, never deleted or edited.
    const fee = await lineWhere('Monthly account fee')
    await reconciliation.adjustLine(fee.id, { kind: 'BANK_CHARGE', reason: 'Monthly account fee' }, MAKER, 'finance')
    const booked = await db.prisma.reconciliationAdjustment.findFirstOrThrow({ where: { statementLineId: fee.id, reversedAt: null } })
    await expect(sql(`DELETE FROM reconciliation_adjustments WHERE id = '${booked.id}'`)).rejects.toThrow(/never deleted/)
    await expect(sql(`UPDATE reconciliation_adjustments SET amount = 1 WHERE id = '${booked.id}'`)).rejects.toThrow(/cannot be changed/)
    await expect(sql(`UPDATE reconciliation_adjustments SET "reversedAt" = now() WHERE id = '${booked.id}'`)).rejects.toThrow()
  })

  it('an account with a statement line not matched yet cannot be archived', async () => {
    await accounts.deactivateAccount(bankId, 'Closing the account', MAKER)
    await expect(accounts.archiveAccount(bankId, 'Closing the account', CHECKER)).rejects.toMatchObject({
      code: 'ARCHIVE_BLOCKED',
      message: expect.stringContaining('statement line'),
    })
    await accounts.activateAccount(bankId, null, CHECKER)
  })
})
