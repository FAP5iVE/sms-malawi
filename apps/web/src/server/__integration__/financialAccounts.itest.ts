/**
 * financialAccounts.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-03 (migration 20261202110000; D-03, D-06, SM-18, UQ-20, UQ-21, TRG-08).
 *
 * On a REAL Postgres: the registry migration is in place; a payment account is created with its own ledger account in
 * the category range and its number stored encrypted; two requests at once get different codes; the database refuses a
 * second live registration of a number (UQ-21) or of a ledger account (UQ-20), an approver who is the creator, a live
 * bank account without its number, a deletion, a changed revision, and a ledger move once postings exist; and an
 * account walks DRAFT → ACTIVE → INACTIVE → ARCHIVED, offered for payment only while ACTIVE.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *
 * STATUS: written against the schema and harness API by reading them; NOT yet run through Prisma (the build environment
 * that wrote it cannot download the Prisma engine). The migration SQL was applied twice and every database rule below was
 * exercised on a local Postgres 16: see IMPLEMENTATION-LOG.md P2-03.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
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

import * as accounts from '../services/financialAccountService'

const bank = (over: Record<string, unknown> = {}) => ({
  category: 'BANK' as const,
  displayName: 'FDH Collection',
  providerName: 'FDH Bank',
  registeredName: 'Example School Trust',
  accountNumber: '1002 3456 78',
  supportedMethods: ['BANK_TRANSFER' as const],
  allowedUses: ['RECEIVE_STUDENT_PAYMENTS' as const],
  ledger: { mode: 'create' as const },
  ...over,
})

describe.skipIf(!integrationEnabled())('payment accounts registry (P2-03)', () => {
  let db: TestDb

  beforeAll(async () => {
    process.env.FINANCE_DATA_KEY = randomBytes(32).toString('hex')
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
  })

  afterAll(async () => {
    holder.current = null
    delete process.env.FINANCE_DATA_KEY
    await db.teardown()
  })

  it('the migration is in place: suggested providers, and no account yet', async () => {
    expect(await db.prisma.financialProvider.count()).toBeGreaterThanOrEqual(9)
    expect(await db.prisma.financialAccount.count()).toBe(0)
  })

  it('creates a draft with its own ledger account in the bank range; the number is encrypted in the table', async () => {
    const view = await accounts.createAccount(bank() as never, 'maker')
    expect(view).toMatchObject({ accountCode: 'FA-001', status: 'DRAFT', ledgerAccountCode: '1050', accountNumberMasked: '••••5678' })

    const [stored] = await db.prisma.$queryRawUnsafe<Array<{ accountNumberEnc: string; accountNumberLast4: string }>>(
      `SELECT "accountNumberEnc", "accountNumberLast4" FROM financial_accounts WHERE id = '${view.id}'`,
    )
    expect(stored?.accountNumberEnc).toMatch(/^v1:/)
    expect(stored?.accountNumberEnc).not.toContain('1002345678')
    expect(stored?.accountNumberLast4).toBe('5678')

    const ledger = await db.prisma.chartOfAccount.findUniqueOrThrow({ where: { code: '1050' } })
    expect(ledger).toMatchObject({ type: 'ASSET', isPostable: true, isActive: true, name: 'FDH Collection' })
    const log = await db.prisma.financialAuditLog.findMany({ where: { entityId: view.id } })
    expect(JSON.stringify(log)).not.toContain('1002345678')
  })

  it('two requests at once get different payment-account codes and different ledger codes', async () => {
    const [a, b] = await Promise.all([
      accounts.createAccount(bank({ displayName: 'Race A', accountNumber: '2000000001' }) as never, 'maker'),
      accounts.createAccount(bank({ displayName: 'Race B', accountNumber: '2000000002' }) as never, 'maker'),
    ])
    expect(new Set([a.accountCode, b.accountCode]).size).toBe(2)
    expect(new Set([a.ledgerAccountCode, b.ledgerAccountCode]).size).toBe(2)
  })

  it('refuses a second live registration of a number (UQ-21), also when typed differently, and frees it on archive', async () => {
    await expect(accounts.createAccount(bank({ displayName: 'Again', accountNumber: '1002-3456-78' }) as never, 'maker'))
      .rejects.toMatchObject({ code: 'DUPLICATE' })

    const [first] = await accounts.listAccounts({ q: '5678' })
    if (!first) throw new Error('the first account should be listed')
    await accounts.archiveAccount(first.id, 'Registered by mistake', 'checker')
    await expect(accounts.createAccount(bank({ displayName: 'Correct' }) as never, 'maker')).resolves.toMatchObject({ status: 'DRAFT' })
  })

  it('the database itself refuses a duplicate fingerprint, a shared ledger account and a bad approver', async () => {
    const row = await db.prisma.financialAccount.findFirstOrThrow({ where: { displayName: 'Correct' } })
    await expect(db.prisma.$executeRawUnsafe(
      `INSERT INTO financial_accounts (id, category, "displayName", "ledgerAccountId", "createdByUid", "accountNumberEnc", "accountNumberLast4", "accountFingerprint")
       SELECT 'dup-fp', 'BANK', 'Dup', id, 'x', 'e', '0000', '${row.accountFingerprint}' FROM chart_of_accounts WHERE code = '1099'`,
    )).rejects.toThrow()
    await expect(db.prisma.$executeRawUnsafe(
      `INSERT INTO financial_accounts (id, category, "displayName", "ledgerAccountId", "createdByUid")
       VALUES ('dup-ledger', 'CASH', 'Dup', '${row.ledgerAccountId}', 'x')`,
    )).rejects.toThrow(/financial_accounts_ledgerAccountId_key/)
    await expect(db.prisma.$executeRawUnsafe(
      `UPDATE financial_accounts SET status = 'ACTIVE', "approvedByUid" = "createdByUid", "approvedAt" = now() WHERE id = '${row.id}'`,
    )).rejects.toThrow(/financial_accounts_approver_not_creator/)
    await expect(db.prisma.$executeRawUnsafe(
      `UPDATE financial_accounts SET "accountNumberEnc" = NULL, "accountNumberLast4" = NULL, "accountFingerprint" = NULL, status = 'ACTIVE',
              "approvedByUid" = 'other', "approvedAt" = now() WHERE id = '${row.id}'`,
    )).rejects.toThrow(/financial_accounts_number_required/)
  })

  it('refuses an asset-less or heading ledger account, a code change, a deletion and a changed revision', async () => {
    const row = await db.prisma.financialAccount.findFirstOrThrow({ where: { displayName: 'Correct' } })
    const revenue = await db.prisma.chartOfAccount.findFirstOrThrow({ where: { type: 'REVENUE' } })
    await expect(db.prisma.$executeRawUnsafe(
      `UPDATE financial_accounts SET "ledgerAccountId" = '${revenue.id}' WHERE id = '${row.id}'`,
    )).rejects.toThrow(/FINANCIAL_ACCOUNT_LEDGER/)
    await expect(db.prisma.$executeRawUnsafe(
      `UPDATE financial_accounts SET "accountCode" = 'FA-999' WHERE id = '${row.id}'`,
    )).rejects.toThrow(/FINANCIAL_ACCOUNT_FIXED/)
    await expect(db.prisma.$executeRawUnsafe(`DELETE FROM financial_accounts WHERE id = '${row.id}'`)).rejects.toThrow(/FINANCIAL_ACCOUNT_KEPT/)
    await expect(db.prisma.$executeRawUnsafe(`UPDATE financial_account_revisions SET reason = 'x' WHERE "accountId" = '${row.id}'`)).rejects.toThrow(/append-only/)
    await expect(db.prisma.$executeRawUnsafe(`DELETE FROM financial_account_revisions WHERE "accountId" = '${row.id}'`)).rejects.toThrow(/append-only/)
  })

  it('walks DRAFT → ACTIVE → INACTIVE → ARCHIVED, offered for payment only while ACTIVE', async () => {
    const draft = await accounts.createAccount(bank({ displayName: 'Walker', accountNumber: '3000000003' }) as never, 'maker')
    const offered = async () => (await accounts.listSelectable({ use: 'RECEIVE_STUDENT_PAYMENTS', method: 'BANK_TRANSFER' })).map((a) => a.id)
    expect(await offered()).not.toContain(draft.id)

    await accounts.submitAccount(draft.id, 'maker')
    await expect(accounts.decideDraft(draft.id, 'APPROVE', null, 'maker')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await accounts.decideDraft(draft.id, 'APPROVE', null, 'checker')
    expect(await offered()).toContain(draft.id)

    await accounts.deactivateAccount(draft.id, 'Bank under review', 'maker')
    expect(await offered()).not.toContain(draft.id)
    await accounts.activateAccount(draft.id, null, 'checker')
    expect(await offered()).toContain(draft.id)

    await accounts.deactivateAccount(draft.id, 'Closed', 'maker')
    await accounts.archiveAccount(draft.id, 'Closed for good', 'checker')
    expect(await offered()).not.toContain(draft.id)

    const history = await accounts.listRevisions(draft.id)
    expect(history.map((r) => r.version)).toEqual([8, 7, 6, 5, 4, 3, 2, 1])
    expect(await db.prisma.financialAccount.count({ where: { id: draft.id } })).toBe(1)
  })

  it('editing a live account does not make a second ledger account', async () => {
    const live = await accounts.createAccount(bank({ displayName: 'Edited', accountNumber: '4000000004' }) as never, 'maker')
    await accounts.submitAccount(live.id, 'maker')
    await accounts.decideDraft(live.id, 'APPROVE', null, 'checker')
    const before = await db.prisma.chartOfAccount.count()
    const edited = await accounts.updateAccount(live.id, { branch: 'Blantyre', displayName: 'Edited (renamed)' }, 'maker')
    expect(await db.prisma.chartOfAccount.count()).toBe(before)
    expect(edited.ledgerAccountId).toBe(live.ledgerAccountId)
  })

  it('moving the ledger link is refused once the ledger account has a line (TRG-10)', async () => {
    const row = await db.prisma.financialAccount.findFirstOrThrow({ where: { displayName: 'Correct' } })
    const spare = await db.prisma.chartOfAccount.create({
      data: { code: '1098', name: 'Spare asset', type: 'ASSET', statementSection: 'CURRENT_ASSET', category: 'Current Assets' },
    })
    await db.prisma.$executeRawUnsafe(
      `INSERT INTO journal_entries (id, reference, description, "entryDate") VALUES ('p203-je', 'P203', 'test', now())`,
    )
    await db.prisma.$executeRawUnsafe(
      `INSERT INTO journal_lines (id, "journalEntryId", "accountId", debit) VALUES ('p203-jl', 'p203-je', '${row.ledgerAccountId}', 10)`,
    )
    await expect(db.prisma.$executeRawUnsafe(
      `UPDATE financial_accounts SET "ledgerAccountId" = '${spare.id}' WHERE id = '${row.id}'`,
    )).rejects.toThrow(/FINANCIAL_ACCOUNT_LEDGER_IN_USE/)
    // archive reports the draft line in words
    await expect(accounts.archiveAccount(row.id, 'Try', 'checker')).rejects.toMatchObject({ code: 'ARCHIVE_BLOCKED' })
  })
})
