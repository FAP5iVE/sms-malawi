/**
 * financialAccountService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-03 (payment-accounts registry).
 *
 * Runs the service against a small in-memory stand-in for the tables (so the rules are exercised end to end, not just
 * counted as calls). What it proves: one registration per number (also when typed differently), account numbers stay
 * masked in every view and never reach an audit row or a revision, editing never makes a second ledger account, a
 * draft that is not approved, an inactive or an archived account is never offered for payment, history is kept, and the
 * approval rules (SoD-01, pending changes, archive blockers) hold. The database rules behind them (UQ-20/21, triggers)
 * are proven on a real database in `__integration__/financialAccounts.itest.ts`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { randomBytes } from 'node:crypto'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => {
  const state = {
    accounts: new Map<string, Row>(),
    chart: new Map<string, Row>(),
    revisions: [] as Row[],
    audit: [] as Row[],
    providers: new Map<string, Row>(),
    postings: 0,
    draftLines: 0,
    pendingOpenings: 0,
    openTransfers: [] as Row[],
    openStatementLines: 0,
    openCashCounts: [] as Row[],
    cashControl: false,
    counter: 0,
  }
  return { state, journalLineCount: vi.fn(), createLedger: vi.fn(), recordFinancial: vi.fn(), tx: {} as Row }
})

vi.mock('@prisma/client', () => ({ Prisma: { DbNull: 'DbNull' } }))
vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/lib/financialUnitOfWork', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/lib/financialUnitOfWork')>()
  return { ...real, runFinancialTransaction: async (_o: unknown, work: (tx: unknown) => unknown) => work(h.tx) }
})
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.recordFinancial }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => state.cashControl) })) // [P7-01]
vi.mock('@/server/services/chartOfAccountsService', () => ({ createAccount: h.createLedger }))

import * as svc from '../financialAccountService'
import { assertChequeAccount, chequeNeedsClearing } from '@/server/lib/chequeClearing' // [P7-01]
import { FinancialError } from '@/server/lib/financialUnitOfWork'

const { state } = h

// ── a tiny in-memory database ────────────────────────────────────────────────

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w))
    const value = row[key]
    if (cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
      if ('not' in cond) return value !== cond.not
      if ('in' in cond) return cond.in.includes(value)
      if ('has' in cond) return Array.isArray(value) && value.includes(cond.has)
      if ('hasSome' in cond) return Array.isArray(value) && (cond.hasSome as unknown[]).some((x) => value.includes(x))
      return true
    }
    return value === cond
  })
}

const NULLABLE = [
  'providerName', 'providerId', 'registeredName', 'accountNumberEnc', 'accountNumberLast4', 'accountFingerprint', 'branch',
  'custodianStaffId', 'location', 'purpose', 'description', 'settlementAccountId', 'settlementDelayDays', 'expectedFeeRule',
  'openingBalanceDate', 'submittedByUid', 'submittedAt', 'approvedByUid', 'approvedAt', 'deactivatedByUid', 'deactivatedAt',
  'deactivationReason', 'archivedByUid', 'archivedAt', 'pendingChange', 'pendingChangeByUid', 'pendingChangeAt', 'pendingChangeReason',
]

function withLedger(row: Row | undefined, include?: unknown): Row | null {
  if (!row) return null
  if (!include) return { ...row }
  const ledger = state.chart.get(row.ledgerAccountId)
  return { ...row, ledgerAccount: ledger ? { code: ledger.code, name: ledger.name, balance: ledger.balance, isActive: ledger.isActive } : undefined }
}

function installFakeDb() {
  state.accounts.clear(); state.chart.clear(); state.revisions.length = 0; state.audit.length = 0; state.providers.clear()
  state.postings = 0; state.draftLines = 0; state.counter = 0; state.pendingOpenings = 0
  state.openTransfers = []; state.openStatementLines = 0; state.openCashCounts = []; state.cashControl = false

  h.tx.$queryRaw = vi.fn().mockResolvedValue([{ held: 1 }])
  h.tx.financialAccount = {
    findUnique: vi.fn(async ({ where, include }: Row) => withLedger(state.accounts.get(where.id), include)),
    findFirst: vi.fn(async ({ where }: Row) => [...state.accounts.values()].find((row) => matches(row, where)) ?? null),
    findMany: vi.fn(async ({ where = {} }: Row = {}) => [...state.accounts.values()].filter((row) => matches(row, where)).map((row) => withLedger(row, true))),
    create: vi.fn(async ({ data }: Row) => {
      const live = [...state.accounts.values()].find((row) => data.accountFingerprint && row.accountFingerprint === data.accountFingerprint && row.status !== 'ARCHIVED')
      if (live) throw Object.assign(new Error('unique'), { code: 'P2002', meta: { target: 'financial_accounts_fingerprint_live' } })
      state.counter += 1
      const row: Row = {
        ...Object.fromEntries(NULLABLE.map((key) => [key, null])),
        currency: 'MWK', supportedMethods: [], allowedUses: [], requiresReconciliation: true, version: 1,
        ...data,
        id: `fa-${state.counter}`, accountCode: `FA-${String(state.counter).padStart(3, '0')}`,
        createdAt: new Date(), updatedAt: new Date(),
      }
      state.accounts.set(row.id, row)
      return { ...row }
    }),
    updateMany: vi.fn(async ({ where, data }: Row) => {
      const row = [...state.accounts.values()].find((r) => matches(r, where))
      if (!row) return { count: 0 }
      for (const [key, value] of Object.entries(data)) {
        if (value && typeof value === 'object' && 'increment' in (value as Row)) row[key] += (value as Row).increment
        else row[key] = value === 'DbNull' ? null : value
      }
      return { count: 1 }
    }),
  }
  h.tx.financialAccountRevision = {
    create: vi.fn(async ({ data }: Row) => { state.revisions.push({ ...data, createdAt: new Date() }); return data }),
    findMany: vi.fn(async ({ where }: Row) => state.revisions.filter((r) => r.accountId === where.accountId).sort((a, b) => b.version - a.version)),
  }
  h.tx.financialProvider = {
    findUnique: vi.fn(async ({ where }: Row) => state.providers.get(where.id) ?? null),
    findMany: vi.fn(async () => [...state.providers.values()]),
  }
  h.tx.chartOfAccount = {
    findUnique: vi.fn(async ({ where }: Row) => {
      const ledger = where.id ? state.chart.get(where.id) : [...state.chart.values()].find((r) => r.code === where.code)
      if (!ledger) return null
      const owner = [...state.accounts.values()].find((a) => a.ledgerAccountId === ledger.id)
      return { ...ledger, financialAccount: owner ? { id: owner.id, accountCode: owner.accountCode } : null }
    }),
    findMany: vi.fn(async ({ where }: Row) => [...state.chart.values()].filter((r) => r.code >= where.code.gte && r.code <= where.code.lte)),
    update: vi.fn(async ({ where, data }: Row) => { Object.assign(state.chart.get(where.id)!, data); return state.chart.get(where.id) }),
  }
  h.tx.journalLine = {
    count: vi.fn(async ({ where }: Row) => (where.journalEntry ? state.draftLines : state.postings)),
  }
  h.tx.openingBalance = { count: vi.fn(async () => state.pendingOpenings) } // [P2-06]
  h.tx.accountTransfer = { findMany: vi.fn(async () => state.openTransfers) } // [P7-01]
  h.tx.statementLine = { count: vi.fn(async () => state.openStatementLines) } // [P7-02]
  h.tx.cashCount = { findMany: vi.fn(async () => state.openCashCounts) } // [P7-04]
  h.tx.staffProfile = {
    findUnique: vi.fn(async ({ where }: Row) => (where.uid ? { id: `staff-${where.uid}` } : { id: where.id })),
  }

  h.createLedger.mockImplementation(async (input: Row) => {
    const id = `chart-${input.code}`
    state.chart.set(id, { id, code: input.code, name: input.name, type: 'ASSET', isActive: true, isPostable: true, isSystem: false, balance: '0.00' })
    return { id }
  })
  h.recordFinancial.mockImplementation(async (_tx: unknown, input: Row) => { state.audit.push(input); return { seq: state.audit.length, hash: 'h' } })
}

function chartAccount(over: Row = {}): Row {
  const row = { id: 'chart-x', code: '1000', name: 'Cash / Bank', type: 'ASSET', isActive: true, isPostable: true, isSystem: true, balance: '0.00', ...over }
  state.chart.set(row.id, row)
  return row
}

const key = randomBytes(32).toString('hex')
const BANK_NUMBER = '1002 3456 78'

const bankInput = (over: Row = {}) => ({
  category: 'BANK' as const,
  displayName: 'FDH Main Collection',
  providerName: 'FDH Bank',
  registeredName: 'Example School Trust',
  accountNumber: BANK_NUMBER,
  supportedMethods: ['BANK_TRANSFER' as const],
  allowedUses: ['RECEIVE_STUDENT_PAYMENTS' as const],
  ledger: { mode: 'create' as const },
  ...over,
})

const cashInput = (over: Row = {}) => ({
  category: 'CASH' as const,
  displayName: 'Bursar cash box',
  custodianStaffId: 'staff-bursar',
  supportedMethods: ['CASH' as const],
  allowedUses: ['RECEIVE_STUDENT_PAYMENTS' as const, 'PAY_EXPENSES' as const],
  ledger: { mode: 'create' as const },
  ...over,
})

/** A live (ACTIVE) bank account made through the real create → submit → approve path. */
async function activeBank(over: Row = {}, creator = 'maker', approver = 'checker') {
  const created = await svc.createAccount(bankInput(over) as never, creator)
  await svc.submitAccount(created.id, creator)
  return svc.decideDraft(created.id, 'APPROVE', null, approver)
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.FINANCE_DATA_KEY = key
  delete process.env.FINANCE_FINGERPRINT_KEY
  installFakeDb()
})

afterEach(() => {
  delete process.env.FINANCE_DATA_KEY
})

const auditText = () => JSON.stringify(state.audit)
const revisionText = () => JSON.stringify(state.revisions)

// ─────────────────────────────────────────────────────────────────────────────

describe('create', () => {
  it('makes a draft with its own ledger account in the category range, and the number is encrypted', async () => {
    const view = await svc.createAccount(bankInput() as never, 'maker')

    expect(view).toMatchObject({ accountCode: 'FA-001', status: 'DRAFT', category: 'BANK', ledgerAccountCode: '1050', ledgerBalance: '0.00' })
    expect(h.createLedger).toHaveBeenCalledTimes(1)
    expect(h.createLedger).toHaveBeenCalledWith(
      expect.objectContaining({ code: '1050', name: 'FDH Main Collection', type: 'ASSET', statementSection: 'CURRENT_ASSET' }),
      'maker', { viaRegistry: true }, h.tx,
    )
    const stored = state.accounts.get(view.id)!
    expect(stored.accountNumberEnc).toMatch(/^v1:/)
    expect(stored.accountNumberEnc).not.toContain('1002345678')
    expect(stored).toMatchObject({ accountNumberLast4: '5678', createdByUid: 'maker', status: 'DRAFT' })
    expect(stored.accountFingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it('takes the next free code in the range for each new account (cash 1010…, bank 1050…, wallet 1300…)', async () => {
    state.chart.set('c1050', { id: 'c1050', code: '1050', name: 'x' })
    state.chart.set('c1051', { id: 'c1051', code: '1051', name: 'x' })
    const bank = await svc.createAccount(bankInput({ accountNumber: '9999999999' }) as never, 'maker')
    const cash = await svc.createAccount(cashInput() as never, 'maker')
    const wallet = await svc.createAccount({
      category: 'MOBILE_MONEY', displayName: 'Airtel collection', providerName: 'Airtel Money', registeredName: 'Example School',
      accountNumber: '0999 123 456', supportedMethods: ['AIRTEL_MONEY'], allowedUses: ['RECEIVE_STUDENT_PAYMENTS'], ledger: { mode: 'create' },
    } as never, 'maker')
    expect([bank.ledgerAccountCode, cash.ledgerAccountCode, wallet.ledgerAccountCode]).toEqual(['1052', '1010', '1300'])
    expect(wallet.accountNumberMasked).toBe('••••3456')
  })

  it('can use an existing asset account that takes postings and is free', async () => {
    chartAccount({ id: 'legacy', code: '1000' })
    const view = await svc.createAccount(cashInput({ ledger: { mode: 'existing', ledgerAccountId: 'legacy' } }) as never, 'maker')
    expect(view.ledgerAccountCode).toBe('1000')
    expect(h.createLedger).not.toHaveBeenCalled()
  })

  it.each([
    ['a revenue account', { type: 'REVENUE' }, 'VALIDATION_ERROR'],
    ['a heading', { isPostable: false }, 'VALIDATION_ERROR'],
    ['a switched-off account', { isActive: false }, 'VALIDATION_ERROR'],
  ])('refuses %s as the ledger account', async (_name, over, code) => {
    chartAccount({ id: 'bad', code: '1001', ...over })
    await expect(svc.createAccount(cashInput({ ledger: { mode: 'existing', ledgerAccountId: 'bad' } }) as never, 'maker'))
      .rejects.toMatchObject({ code })
    expect(state.accounts.size).toBe(0)
  })

  it('refuses a ledger account that already belongs to another payment account (UQ-20)', async () => {
    chartAccount({ id: 'legacy', code: '1000' })
    await svc.createAccount(cashInput({ ledger: { mode: 'existing', ledgerAccountId: 'legacy' } }) as never, 'maker')
    await expect(svc.createAccount(cashInput({ displayName: 'Second', ledger: { mode: 'existing', ledgerAccountId: 'legacy' } }) as never, 'maker'))
      .rejects.toMatchObject({ code: 'DUPLICATE', message: expect.stringContaining('FA-001') })
  })

  it('refuses methods the kind of account cannot take, and a number on a cash account', async () => {
    await expect(svc.createAccount(cashInput({ supportedMethods: ['BANK_TRANSFER'] }) as never, 'maker'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('cannot take BANK_TRANSFER') })
    await expect(svc.createAccount(cashInput({ accountNumber: '12345678' }) as never, 'maker'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(state.accounts.size).toBe(0)
  })

  it('stores nothing when there is no data key (never a plain-text fallback)', async () => {
    delete process.env.FINANCE_DATA_KEY
    await expect(svc.createAccount(bankInput() as never, 'maker')).rejects.toMatchObject({ code: 'NOT_CONFIGURED', status: 409 })
    expect(state.accounts.size).toBe(0)
    expect(h.createLedger).not.toHaveBeenCalled()
  })

  it('writes a revision and one audit row last, with no plain number in either', async () => {
    await svc.createAccount(bankInput() as never, 'maker')
    expect(state.revisions).toHaveLength(1)
    expect(state.revisions[0]).toMatchObject({ version: 1, action: 'created', changedByUid: 'maker' })
    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]).toMatchObject({ action: 'financialAccount.created', entityType: 'FinancialAccount' })
    for (const text of [auditText(), revisionText()]) {
      expect(text).not.toContain('1002345678')
      expect(text).not.toContain('1002 3456 78')
      expect(text).not.toContain('v1:')
    }
    // the audit row is the last thing written
    expect(h.recordFinancial.mock.invocationCallOrder[0]).toBeGreaterThan(h.tx.financialAccountRevision.create.mock.invocationCallOrder[0])
  })
})

describe('duplicate registration (UQ-21)', () => {
  it('refuses the same number at the same bank however it is typed', async () => {
    await svc.createAccount(bankInput() as never, 'maker')
    await expect(svc.createAccount(bankInput({ displayName: 'Again', accountNumber: '1002-3456-78', providerName: ' fdh  bank ' }) as never, 'maker'))
      .rejects.toMatchObject({ code: 'DUPLICATE', message: expect.stringMatching(/already registered as FA-001.*••••5678/) })
    expect(state.accounts.size).toBe(1)
  })

  it('allows the same digits at a different bank', async () => {
    await svc.createAccount(bankInput() as never, 'maker')
    await expect(svc.createAccount(bankInput({ displayName: 'Other bank', providerName: 'Standard Bank' }) as never, 'maker')).resolves.toBeDefined()
  })

  it('treats one phone number as one wallet whatever the operator is called', async () => {
    const wallet = (over: Row) => ({
      category: 'MOBILE_MONEY', displayName: 'Wallet', providerName: 'Airtel Money', registeredName: 'School',
      accountNumber: '0999 123 456', supportedMethods: ['AIRTEL_MONEY'], allowedUses: ['RECEIVE_FINES'], ledger: { mode: 'create' }, ...over,
    })
    await svc.createAccount(wallet({}) as never, 'maker')
    await expect(svc.createAccount(wallet({ displayName: 'Again', providerName: 'Airtel', accountNumber: '+265999123456' }) as never, 'maker'))
      .rejects.toMatchObject({ code: 'DUPLICATE' })
  })

  it('lets the number be registered again once the first account is archived', async () => {
    const first = await svc.createAccount(bankInput() as never, 'maker')
    await svc.archiveAccount(first.id, 'Registered by mistake', 'checker')
    await expect(svc.createAccount(bankInput({ displayName: 'Correct one' }) as never, 'maker')).resolves.toMatchObject({ accountCode: 'FA-002' })
  })

  it('the pre-check names the account but shows only the last four, and never leaks the number', async () => {
    await svc.createAccount(bankInput() as never, 'maker')
    const found = await svc.checkDuplicate({ category: 'BANK', providerName: 'FDH Bank', accountNumber: '1002345678' })
    expect(found).toMatchObject({ duplicate: true, account: { accountCode: 'FA-001', accountNumberMasked: '••••5678' } })
    expect(JSON.stringify(found)).not.toContain('1002345678')
    await expect(svc.checkDuplicate({ category: 'BANK', providerName: 'FDH Bank', accountNumber: '5555555555' })).resolves.toEqual({ duplicate: false })
  })

  it('treats a unique-index violation from a simultaneous request as DUPLICATE', async () => {
    const wins = await svc.createAccount(bankInput({ accountNumber: '7777777777' }) as never, 'maker')
    state.accounts.get(wins.id)!.status = 'ACTIVE'
    // the second request passes the pre-check (race) and the index decides
    h.tx.financialAccount.findFirst.mockResolvedValueOnce(null)
    await expect(svc.createAccount(bankInput({ displayName: 'Racer', accountNumber: '7777777777' }) as never, 'maker'))
      .rejects.toMatchObject({ code: 'DUPLICATE' })
  })
})

describe('masking', () => {
  it('no view carries the number, its token or its fingerprint; only the details call reveals it, and audits that', async () => {
    const created = await svc.createAccount(bankInput() as never, 'maker')
    const everything = JSON.stringify([created, await svc.getAccount(created.id), await svc.listAccounts(), await svc.listRevisions(created.id)])
    expect(everything).toContain('••••5678')
    for (const secret of ['1002345678', '1002 3456 78', 'accountNumberEnc', 'accountFingerprint', 'v1:']) expect(everything).not.toContain(secret)

    state.audit.length = 0
    const details = await svc.getAccountDetails(created.id, 'finance-officer')
    expect(details).toEqual({ id: created.id, accountCode: 'FA-001', accountNumber: '1002345678' })
    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]).toMatchObject({ action: 'financialAccount.details_revealed', actorUid: 'finance-officer', entityId: created.id })
    expect(auditText()).not.toContain('1002345678')
  })

  it('selectable accounts are masked too', async () => {
    await activeBank()
    expect(JSON.stringify(await svc.listSelectable({ use: 'RECEIVE_STUDENT_PAYMENTS' }))).not.toMatch(/1002345678|Enc|Fingerprint/)
  })
})

describe('edit', () => {
  it('does not create a ledger account or change the ledger link when an account is edited', async () => {
    const live = await activeBank()
    h.createLedger.mockClear()
    const edited = await svc.updateAccount(live.id, { displayName: 'FDH Collection (renamed)', branch: 'Blantyre' }, 'maker')

    expect(h.createLedger).not.toHaveBeenCalled()
    expect(state.chart.size).toBe(1)
    expect(edited).toMatchObject({ displayName: 'FDH Collection (renamed)', branch: 'Blantyre', ledgerAccountId: live.ledgerAccountId, ledgerAccountCode: '1050' })
    // the ledger account the registry made keeps the payment account's name
    expect(state.chart.get(live.ledgerAccountId)!.name).toBe('FDH Collection (renamed)')
  })

  it('does not rename a ledger account the registry did not make (a system account)', async () => {
    chartAccount({ id: 'legacy', code: '1000', name: 'Cash / Bank', isSystem: true })
    const created = await svc.createAccount(cashInput({ ledger: { mode: 'existing', ledgerAccountId: 'legacy' } }) as never, 'maker')
    await svc.updateAccount(created.id, { displayName: 'Renamed cash box' }, 'maker')
    expect(state.chart.get('legacy')!.name).toBe('Cash / Bank')
  })

  it('every edit adds one revision with the next version and a masked before/after', async () => {
    const live = await activeBank()
    const before = state.revisions.length
    await svc.updateAccount(live.id, { branch: 'Lilongwe' }, 'maker')
    await svc.updateAccount(live.id, { branch: 'Blantyre', location: 'Head office' }, 'maker')
    const added = state.revisions.slice(before)
    expect(added.map((r) => [r.version, r.action])).toEqual([[live.version + 1, 'updated'], [live.version + 2, 'updated']])
    expect(added[1]?.changedFields).toMatchObject({ branch: { from: 'Lilongwe', to: 'Blantyre' }, location: { from: null, to: 'Head office' } })
  })

  it('refuses an edit that changes nothing, and any edit of an archived account', async () => {
    const live = await activeBank()
    await expect(svc.updateAccount(live.id, { branch: null }, 'maker')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: 'Nothing to change.' })
    await svc.deactivateAccount(live.id, 'Closed', 'maker')
    await svc.archiveAccount(live.id, 'Closed for good', 'checker')
    await expect(svc.updateAccount(live.id, { branch: 'x' }, 'maker')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('a draft changes freely, even the number and the ledger link, but goes back to unsubmitted', async () => {
    const draft = await svc.createAccount(bankInput() as never, 'maker')
    await svc.submitAccount(draft.id, 'maker')
    expect(state.accounts.get(draft.id)!.submittedAt).not.toBeNull()
    const edited = await svc.updateAccount(draft.id, { accountNumber: '2000000001' }, 'maker')
    expect(edited.accountNumberMasked).toBe('••••0001')
    expect(edited.pendingChange).toBeNull()
    expect(state.accounts.get(draft.id)!.submittedAt).toBeNull()
    await expect(svc.decideDraft(draft.id, 'APPROVE', null, 'checker')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('a sensitive edit of a live account waits for approval and changes nothing until then', async () => {
    const live = await activeBank()
    const oldEnc = state.accounts.get(live.id)!.accountNumberEnc

    await expect(svc.updateAccount(live.id, { accountNumber: '2000000001' }, 'maker'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('reason') })

    const proposed = await svc.updateAccount(live.id, { accountNumber: '2000000001', reason: 'Bank issued a new number' }, 'maker')
    expect(proposed.accountNumberMasked).toBe('••••5678')
    expect(proposed.pendingChange).toMatchObject({ proposedByUid: 'maker', reason: 'Bank issued a new number', changes: { accountNumberMasked: '••••0001' } })
    expect(JSON.stringify(proposed)).not.toMatch(/2000000001|Enc|Fingerprint/)
    expect(state.accounts.get(live.id)!.accountNumberEnc).toBe(oldEnc)
    expect(state.revisions.at(-1)).toMatchObject({ action: 'change_proposed' })
    expect(auditText()).not.toContain('2000000001')

    // a second sensitive change cannot be stacked on the first
    await expect(svc.updateAccount(live.id, { allowedUses: ['PAY_EXPENSES'], reason: 'x' }, 'maker')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('the pending change is approved by someone else, then applies and the fingerprint follows the number', async () => {
    const live = await activeBank()
    await svc.updateAccount(live.id, { accountNumber: '2000000001', reason: 'New number' }, 'maker')

    await expect(svc.decidePendingChange(live.id, 'APPROVE', null, 'maker')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION', status: 403 })

    const approved = await svc.decidePendingChange(live.id, 'APPROVE', null, 'checker')
    expect(approved.accountNumberMasked).toBe('••••0001')
    expect(approved.pendingChange).toBeNull()
    expect(state.revisions.at(-1)).toMatchObject({ action: 'change_approved', changedByUid: 'checker' })
    // the old number is free again, the new one is taken
    await expect(svc.checkDuplicate({ category: 'BANK', providerName: 'FDH Bank', accountNumber: '2000000001' })).resolves.toMatchObject({ duplicate: true })
    await expect(svc.checkDuplicate({ category: 'BANK', providerName: 'FDH Bank', accountNumber: BANK_NUMBER })).resolves.toEqual({ duplicate: false })
  })

  it('a rejected pending change leaves the account as it was and needs a reason', async () => {
    const live = await activeBank()
    await svc.updateAccount(live.id, { supportedMethods: ['BANK_TRANSFER', 'CHEQUE'], reason: 'Take cheques' }, 'maker')
    await expect(svc.decidePendingChange(live.id, 'REJECT', '  ', 'checker')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const rejected = await svc.decidePendingChange(live.id, 'REJECT', 'Not needed', 'checker')
    expect(rejected.supportedMethods).toEqual(['BANK_TRANSFER'])
    expect(rejected.pendingChange).toBeNull()
    expect(state.revisions.at(-1)).toMatchObject({ action: 'change_rejected', reason: 'Not needed' })
  })

  it('moving the ledger link is refused once the ledger account has postings (TRG-10, in words)', async () => {
    chartAccount({ id: 'spare', code: '1001', isSystem: false })
    const live = await activeBank()
    state.postings = 3
    await expect(svc.updateAccount(live.id, { ledgerAccountId: 'spare', reason: 'Move' }, 'maker'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('reclassification') })
    expect(state.accounts.get(live.id)!.pendingChange).toBeNull()
  })

  it('refuses a change another request made first (claim-then-act)', async () => {
    const live = await activeBank()
    h.tx.financialAccount.updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(svc.updateAccount(live.id, { branch: 'x' }, 'maker')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(state.revisions.at(-1)!.action).not.toBe('updated')
    expect(state.audit.at(-1)!.action).not.toBe('financialAccount.updated')
  })
})

describe('lifecycle (SM-18)', () => {
  it('a draft that is incomplete cannot be submitted, and the message lists what is missing', async () => {
    const draft = await svc.createAccount({ category: 'CASH', displayName: 'Box', ledger: { mode: 'create' } } as never, 'maker')
    await expect(svc.submitAccount(draft.id, 'maker')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR', details: { missing: expect.arrayContaining(['who holds the cash (custodian)', 'at least one payment method', 'at least one use']) },
    })
  })

  it('submit → approve by someone else makes it ACTIVE; the creator and the submitter cannot approve (SoD-01)', async () => {
    const draft = await svc.createAccount(bankInput() as never, 'maker')
    await svc.submitAccount(draft.id, 'preparer')
    await expect(svc.decideDraft(draft.id, 'APPROVE', null, 'maker')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await expect(svc.decideDraft(draft.id, 'APPROVE', null, 'preparer')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(state.accounts.get(draft.id)!.status).toBe('DRAFT')

    const live = await svc.decideDraft(draft.id, 'APPROVE', 'Looks right', 'checker')
    expect(live).toMatchObject({ status: 'ACTIVE', approvedByUid: 'checker' })
    expect(state.revisions.map((r) => r.action)).toEqual(['created', 'submitted', 'approved'])
    expect(state.audit.map((a) => a.action)).toEqual(['financialAccount.created', 'financialAccount.submitted', 'financialAccount.approved'])
  })

  it('sending a draft back needs a reason and clears the submission', async () => {
    const draft = await svc.createAccount(bankInput() as never, 'maker')
    await svc.submitAccount(draft.id, 'maker')
    await expect(svc.decideDraft(draft.id, 'REJECT', '', 'checker')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const back = await svc.decideDraft(draft.id, 'REJECT', 'Wrong registered name', 'checker')
    expect(back).toMatchObject({ status: 'DRAFT', submittedAt: null })
    await expect(svc.submitAccount(draft.id, 'maker')).resolves.toMatchObject({ status: 'DRAFT' })
  })

  it('only a submitted draft can be approved; only an active account can be deactivated; only an inactive one activated', async () => {
    const draft = await svc.createAccount(bankInput() as never, 'maker')
    await expect(svc.decideDraft(draft.id, 'APPROVE', null, 'checker')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    await expect(svc.deactivateAccount(draft.id, 'x', 'maker')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    await expect(svc.activateAccount(draft.id, null, 'checker')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('deactivate needs a reason; activating again is an approval, so not by the creator', async () => {
    const live = await activeBank()
    await expect(svc.deactivateAccount(live.id, '  ', 'maker')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const off = await svc.deactivateAccount(live.id, 'Bank under review', 'maker')
    expect(off).toMatchObject({ status: 'INACTIVE', deactivationReason: 'Bank under review' })

    await expect(svc.activateAccount(live.id, null, 'maker')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    const on = await svc.activateAccount(live.id, 'Review finished', 'checker')
    expect(on).toMatchObject({ status: 'ACTIVE', deactivatedAt: null, deactivationReason: null })
  })

  it('refuses to activate when the ledger account has been switched off meanwhile', async () => {
    const live = await activeBank()
    await svc.deactivateAccount(live.id, 'Closed', 'maker')
    state.chart.get(live.ledgerAccountId)!.isActive = false
    await expect(svc.activateAccount(live.id, null, 'checker')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('a second approver racing the first loses (claim-then-act)', async () => {
    const draft = await svc.createAccount(bankInput() as never, 'maker')
    await svc.submitAccount(draft.id, 'maker')
    h.tx.financialAccount.updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(svc.decideDraft(draft.id, 'APPROVE', null, 'checker')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(state.accounts.get(draft.id)!.status).toBe('DRAFT')
  })
})

describe('selectable accounts', () => {
  it('lists only ACTIVE accounts open for the workflow, the method and the currency', async () => {
    const bank = await activeBank()
    await activeBank({ displayName: 'Standard payroll', providerName: 'Standard Bank', accountNumber: '3000000003', allowedUses: ['PAY_PAYROLL'] })
    await activeBank({ displayName: 'USD account', providerName: 'Ecobank', accountNumber: '4000000004', currency: 'USD' })

    const collect = await svc.listSelectable({ use: 'RECEIVE_STUDENT_PAYMENTS', method: 'BANK_TRANSFER', currency: 'MWK' })
    expect(collect.map((a) => a.id)).toEqual([bank.id])

    expect((await svc.listSelectable({ use: 'PAY_PAYROLL' })).map((a) => a.displayName)).toEqual(['Standard payroll'])
    expect(await svc.listSelectable({ use: 'RECEIVE_STUDENT_PAYMENTS', method: 'CHEQUE' })).toEqual([])
    expect((await svc.listSelectable({ use: 'RECEIVE_STUDENT_PAYMENTS', currency: 'USD' })).map((a) => a.displayName)).toEqual(['USD account'])
  })

  it('with cash control on, a loan repayment by cheque is offered a clearing account, and other methods the rest (I-509)', async () => {
    const bank = await activeBank({ supportedMethods: ['BANK_TRANSFER', 'CHEQUE'], allowedUses: ['DISBURSE_LOANS'] })
    const clearing = await activeBank({
      displayName: 'Cheques', accountNumber: '5000000005', supportedMethods: ['CHEQUE'], allowedUses: ['RECEIVE_STUDENT_PAYMENTS'],
    })
    state.accounts.get(clearing.id)!.category = 'CLEARING'
    state.cashControl = true

    const offered = await svc.listSelectable({ use: 'DISBURSE_LOANS', incoming: true })
    expect(offered.map((a) => [a.id, a.supportedMethods])).toEqual([[bank.id, ['BANK_TRANSFER']], [clearing.id, ['CHEQUE']]])
  })

  it('with cash control on, offers only a clearing account for a cheque being received, and never one for a cheque being paid', async () => {
    const bank = await activeBank({ supportedMethods: ['BANK_TRANSFER', 'CHEQUE'], allowedUses: ['RECEIVE_STUDENT_PAYMENTS', 'PAY_EXPENSES'] })
    const offered = async (use: 'RECEIVE_STUDENT_PAYMENTS' | 'PAY_EXPENSES') =>
      (await svc.listSelectable({ use, method: 'CHEQUE' })).map((a) => a.id)

    expect(await offered('RECEIVE_STUDENT_PAYMENTS')).toEqual([bank.id])
    state.cashControl = true
    expect(await offered('RECEIVE_STUDENT_PAYMENTS')).toEqual([])
    expect(await offered('PAY_EXPENSES')).toEqual([bank.id])
    expect(await chequeNeedsClearing('CHEQUE')).toBe(true)
    expect(await chequeNeedsClearing('BANK_TRANSFER')).toBe(false)
    expect(() => assertChequeAccount(true, { category: 'BANK', displayName: 'Main' })).toThrow(/cheque clearing account/)
    expect(() => assertChequeAccount(true, { category: 'CLEARING', displayName: 'Cheques' })).not.toThrow()
    expect(() => assertChequeAccount(false, { category: 'BANK', displayName: 'Main' })).not.toThrow()
  })

  it('never offers a draft, an inactive account or an archived one', async () => {
    const draft = await svc.createAccount(bankInput({ accountNumber: '1111111111' }) as never, 'maker')
    const live = await activeBank({ accountNumber: '2222222222', displayName: 'Live' })
    const paused = await activeBank({ accountNumber: '3333333333', displayName: 'Paused' })
    const gone = await activeBank({ accountNumber: '4444444444', displayName: 'Gone' })
    await svc.deactivateAccount(paused.id, 'Paused', 'maker')
    await svc.deactivateAccount(gone.id, 'Closed', 'maker')
    await svc.archiveAccount(gone.id, 'Closed for good', 'checker')

    const offered = (await svc.listSelectable({ use: 'RECEIVE_STUDENT_PAYMENTS' })).map((a) => a.id)
    expect(offered).toEqual([live.id])
    expect(offered).not.toContain(draft.id)
    // and an account that is switched back on is offered again
    await svc.activateAccount(paused.id, null, 'checker')
    expect((await svc.listSelectable({ use: 'RECEIVE_STUDENT_PAYMENTS' })).map((a) => a.id)).toContain(paused.id)
  })
})

describe('archive and history', () => {
  it('an active account is deactivated first; archiving keeps the record, the revisions and the ledger link', async () => {
    const live = await activeBank()
    await expect(svc.archiveAccount(live.id, 'Closed', 'checker')).rejects.toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('Deactivate') })
    await svc.deactivateAccount(live.id, 'Closed', 'maker')
    await expect(svc.archiveAccount(live.id, '', 'checker')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const archived = await svc.archiveAccount(live.id, 'Closed for good', 'checker')

    expect(archived).toMatchObject({ status: 'ARCHIVED', ledgerAccountId: live.ledgerAccountId })
    expect(state.accounts.has(live.id)).toBe(true)
    expect(archived.archivedAt).toBeInstanceOf(Date)
    await expect(svc.archiveAccount(live.id, 'Again', 'checker')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('history is kept in order: every step has its revision with consecutive versions, newest first', async () => {
    const live = await activeBank()
    await svc.updateAccount(live.id, { branch: 'Blantyre' }, 'maker')
    await svc.deactivateAccount(live.id, 'Closed', 'maker')
    await svc.archiveAccount(live.id, 'Closed for good', 'checker')

    const history = await svc.listRevisions(live.id)
    expect(history.map((r) => r.action)).toEqual(['archived', 'deactivated', 'updated', 'approved', 'submitted', 'created'])
    expect(history.map((r) => r.version)).toEqual([6, 5, 4, 3, 2, 1])
    expect(history.at(-1)).toMatchObject({ changedByUid: 'maker' })
    expect(history[0]).toMatchObject({ changedByUid: 'checker', reason: 'Closed for good' })
  })

  it('archive is refused with every reason in words while the account is still in use', async () => {
    const live = await activeBank()
    const other = await activeBank({ displayName: 'Clearing partner', providerName: 'Ecobank', accountNumber: '5000000005' })
    await svc.updateAccount(other.id, { settlementAccountId: live.id }, 'maker')
    await svc.updateAccount(live.id, { allowedUses: ['PAY_EXPENSES'], reason: 'Change use' }, 'maker')
    state.chart.get(live.ledgerAccountId)!.balance = '1500.00'
    state.draftLines = 2
    state.openTransfers = [{ transferNumber: 'TRF-2026-00001' }]
    state.openStatementLines = 3
    state.openCashCounts = [{ countNumber: 'CC-2026-001' }] // [P7-04]
    await svc.deactivateAccount(live.id, 'Closed', 'maker')

    const err = await svc.archiveAccount(live.id, 'Closed for good', 'checker').catch((e: FinancialError) => e)
    expect(err).toBeInstanceOf(FinancialError)
    expect(err).toMatchObject({ code: 'ARCHIVE_BLOCKED', status: 409 })
    const blockers = (err as FinancialError).details as { blockers: string[] }
    expect(blockers.blockers).toHaveLength(7)
    expect(blockers.blockers.join(' ')).toMatch(/balance of 1500\.00/)
    expect(blockers.blockers.join(' ')).toMatch(/2 draft journal entries/)
    expect(blockers.blockers.join(' ')).toMatch(/waiting for approval/)
    expect(blockers.blockers.join(' ')).toMatch(/settles into this account/)
    expect(blockers.blockers.join(' ')).toMatch(/Transfer TRF-2026-00001 is not finished/)
    expect(blockers.blockers.join(' ')).toMatch(/3 statement lines are not matched yet/)
    expect(blockers.blockers.join(' ')).toMatch(/Cash count CC-2026-001 is waiting for approval/) // [P7-04]
    expect(state.accounts.get(live.id)!.status).toBe('INACTIVE')
  })

  it('a draft that was never approved can be discarded by archiving it', async () => {
    const draft = await svc.createAccount(bankInput() as never, 'maker')
    await expect(svc.archiveAccount(draft.id, 'Created by mistake', 'checker')).resolves.toMatchObject({ status: 'ARCHIVED' })
  })
})

describe('reads', () => {
  it('lists by category, status and search text, with the ledger balance from the ledger account', async () => {
    const bank = await activeBank()
    await svc.createAccount(cashInput() as never, 'maker')
    state.chart.get(bank.ledgerAccountId)!.balance = '2500.5'

    expect((await svc.listAccounts({ category: 'CASH' })).map((a) => a.displayName)).toEqual(['Bursar cash box'])
    expect((await svc.listAccounts({ status: 'ACTIVE' })).map((a) => a.id)).toEqual([bank.id])
    const listed = await svc.listAccounts()
    expect(listed.find((a) => a.id === bank.id)!.ledgerBalance).toBe('2500.50')
  })

  it('says so when an account does not exist', async () => {
    await expect(svc.getAccount('nope')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    await expect(svc.listRevisions('nope')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(svc.updateAccount('nope', { branch: 'x' }, 'u')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
