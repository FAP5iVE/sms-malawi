/**
 * openingBalanceService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-06 (opening balances, PR-28, SoD-01).
 *
 * The service against a small stand-in for the database, with storage and the register replaced. What it proves: nothing
 * is posted when a balance is prepared; approving posts Dr account / Cr opening equity (the other way for an overdraft),
 * as an OPENING entry dated that day; the preparer can never approve; one per account; and the refusals (not active,
 * future date, overdrawn cash, money already in the ledger by that day, closed period). The database rules behind them
 * are in the migration and were exercised on a real Postgres.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({
  tx: {} as Row,
  upload: vi.fn(),
  recordAndPost: vi.fn(),
  recordFinancial: vi.fn(),
  assertDateOpen: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/lib/financialUnitOfWork', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/lib/financialUnitOfWork')>()
  return { ...real, runFinancialTransaction: async (_o: unknown, work: (tx: unknown) => unknown) => work(h.tx) }
})
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true) }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance_evidence' },
  assertUploadAllowed: vi.fn(),
  uploadFile: h.upload,
  getSignedViewUrl: vi.fn(async (id: string) => `/api/files/${id}`),
}))
vi.mock('@/server/services/accountMappingService', () => ({ createMappingResolver: () => ({ code: async () => '3100' }) }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.recordFinancial }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen: h.assertDateOpen }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))

import * as svc from '../openingBalanceService'
import { FinancialError } from '@/server/lib/financialUnitOfWork'

let account: Row
let requests: Row[]
let evidence: Row[]
let revisions: Row[]
let held: { debit: number; credit: number }
/** [P9-05] A repair item that moved legacy cash here, and what legacy cash held on the opening date. */
let moved: Row | null
let legacy: number

const file = { buffer: Buffer.from('statement'), originalname: 'june.pdf', mimetype: 'application/pdf' }
const input = { financialAccountId: 'fa-1', asOfDate: '2026-11-30', amount: '1250000.50' }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-05T10:00:00Z'))
  vi.clearAllMocks()
  account = {
    id: 'fa-1', accountCode: 'FA-001', displayName: 'Fees account', category: 'BANK', status: 'ACTIVE', version: 4,
    openingEntryId: null, openingBalanceDate: null, ledgerAccountId: 'l-1', ledgerAccount: { id: 'l-1', code: '1100' },
  }
  requests = []; evidence = []; revisions = []; held = { debit: 0, credit: 0 }
  moved = null; legacy = 0

  h.tx.financialAccount = {
    findUnique: vi.fn(async () => ({ ...account })),
    updateMany: vi.fn(async ({ where, data }: Row) => {
      if (where.version !== undefined && where.version !== account.version) return { count: 0 }
      if (where.openingEntryId === null && account.openingEntryId !== null) return { count: 0 }
      for (const [key, value] of Object.entries(data)) {
        if (key === 'version') account.version += 1
        else account[key] = value
      }
      return { count: 1 }
    }),
  }
  h.tx.journalLine = {
    aggregate: vi.fn(async ({ where }: Row) => ({
      _sum: where.account
        ? { debit: new Decimal(legacy), credit: new Decimal(0) }
        : { debit: new Decimal(held.debit), credit: new Decimal(held.credit) },
    })),
  }
  h.tx.repairBatchItem = { findFirst: vi.fn(async () => moved) }
  h.tx.openingBalance = {
    findFirst: vi.fn(async ({ where }: Row) => requests.find((r) => r.financialAccountId === where.financialAccountId && where.status.in.includes(r.status)) ?? null),
    findUnique: vi.fn(async ({ where }: Row) => {
      const row = requests.find((r) => r.id === where.id)
      return row ? { ...row } : null
    }),
    create: vi.fn(async ({ data }: Row) => {
      const row = { id: `ob-${requests.length + 1}`, status: 'PENDING', ...data }
      requests.push(row)
      return { id: row.id }
    }),
    updateMany: vi.fn(async ({ where, data }: Row) => {
      const row = requests.find((r) => r.id === where.id && r.status === where.status)
      if (!row) return { count: 0 }
      Object.assign(row, data)
      return { count: 1 }
    }),
  }
  h.tx.financialEvidence = { create: vi.fn(async ({ data }: Row) => { evidence.push(data); return data }) }
  h.tx.financialAccountRevision = { create: vi.fn(async ({ data }: Row) => { revisions.push(data); return data }) }
  h.tx.staffProfile = { findUnique: vi.fn(async ({ where }: Row) => ({ id: `staff-${where.uid}` })) }
  h.tx.idempotencyRecord = { findUnique: vi.fn(async () => null) }

  h.upload.mockResolvedValue({ fileId: 'finance_evidence_abc' })
  h.recordAndPost.mockResolvedValue({ transactionId: 'txn-1', transactionNumber: 'TXN-2026-000001', journalEntryId: 'je-1' })
  h.assertDateOpen.mockResolvedValue(undefined)
})

afterEach(() => { vi.useRealTimers() })

const prepare = (over: Row = {}, by = 'finance-1') => svc.prepareOpeningBalance({ ...input, ...over }, file, by)

describe('preparing an opening balance', () => {
  it('saves a pending request with its evidence and posts nothing', async () => {
    const { id } = await prepare()
    expect(requests).toEqual([expect.objectContaining({ id, status: 'PENDING', preparedByUid: 'finance-1' })])
    expect(requests[0]!.amount.toFixed(2)).toBe('1250000.50')
    expect(evidence).toEqual([expect.objectContaining({ ownerType: 'OpeningBalance', ownerId: id, kind: 'STATEMENT', fileKey: 'finance_evidence_abc', sizeBytes: 9 })])
    expect(evidence[0]!.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(account.openingEntryId).toBeNull()
  })

  it('allows one waiting request per account, and uploads nothing for the second', async () => {
    await prepare()
    h.upload.mockClear()
    await expect(prepare()).rejects.toMatchObject({ code: 'DUPLICATE', status: 409 })
    expect(h.upload).not.toHaveBeenCalled()
  })

  it.each([
    ['an account that is not active', () => { account.status = 'DRAFT' }, {}, 'STATE_CONFLICT'],
    ['an account that already has one', () => { account.openingEntryId = 'je-0' }, {}, 'STATE_CONFLICT'],
    ['a date in the future', () => {}, { asOfDate: '2026-12-06' }, 'VALIDATION_ERROR'],
    ['an overdrawn cash box', () => { account.category = 'CASH' }, { amount: '-10' }, 'VALIDATION_ERROR'],
    ['money already in the ledger by that day', () => { held = { debit: 500, credit: 0 } }, {}, 'STATE_CONFLICT'],
  ])('refuses %s', async (_what, arrange, over, code) => {
    arrange()
    await expect(prepare(over)).rejects.toMatchObject({ code })
    expect(h.upload).not.toHaveBeenCalled()
    expect(requests).toHaveLength(0)
  })

  it('accepts postings that cancel each other out', async () => {
    held = { debit: 500, credit: 500 }
    await expect(prepare()).resolves.toMatchObject({ id: 'ob-1' })
  })

  it('refuses a date in a period that takes no postings', async () => {
    h.assertDateOpen.mockRejectedValue(new FinancialError('PERIOD_CLOSED', 422, 'closed'))
    await expect(prepare()).rejects.toMatchObject({ code: 'PERIOD_CLOSED' })
  })
})

describe('deciding it (SoD-01)', () => {
  it('never lets the preparer approve or reject it', async () => {
    const { id } = await prepare()
    for (const decision of ['APPROVE', 'REJECT'] as const) {
      await expect(svc.decideOpeningBalance(id, decision, 'why', 'finance-1')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION', status: 403 })
    }
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(requests[0]!.status).toBe('PENDING')
  })

  it('approval posts PR-28 as an OPENING entry dated that day and marks the account', async () => {
    const { id } = await prepare()
    await expect(svc.decideOpeningBalance(id, 'APPROVE', undefined, 'high-1')).resolves.toMatchObject({ status: 'APPROVED', journalEntryId: 'je-1' })

    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({
      type: 'OPENING_BALANCE', sourceType: 'OPENING_BALANCE', sourceId: id, eventKey: 'OPENING', amount: 1250000.5,
      actorUid: 'high-1', approvedByUid: 'high-1', financialAccountId: 'fa-1',
    })
    expect(event.occurredAt.toISOString()).toBe('2026-11-30T10:00:00.000Z')
    expect(plan.entryKind).toBe('OPENING')
    expect(plan.lines).toEqual([
      { accountCode: '1100', financialAccountId: 'fa-1', debit: 1250000.5 },
      { accountCode: '3100', credit: 1250000.5 },
    ])
    expect(account.openingEntryId).toBe('je-1')
    expect(account.openingBalanceDate.toISOString()).toBe('2026-11-30T00:00:00.000Z')
    expect(account.version).toBe(5)
    expect(revisions).toEqual([expect.objectContaining({ action: 'opening_balance', version: 5 })])
    expect(requests[0]).toMatchObject({ status: 'APPROVED', journalEntryId: 'je-1', financialTransactionId: 'txn-1', decidedByUid: 'high-1' })
    expect(h.recordFinancial.mock.calls.at(-1)![1]).toMatchObject({ action: 'openingBalance.approved', financialTransactionId: 'txn-1' })
  })

  it('turns the lines round for an overdraft, with a positive register amount', async () => {
    const { id } = await prepare({ amount: '-200' })
    await svc.decideOpeningBalance(id, 'APPROVE', undefined, 'high-1')
    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event.amount).toBe(200)
    expect(plan.lines).toEqual([
      { accountCode: '3100', debit: 200 },
      { accountCode: '1100', financialAccountId: 'fa-1', credit: 200 },
    ])
  })

  it('rejecting needs a reason, posts nothing, and leaves room for a new request', async () => {
    const { id } = await prepare()
    await expect(svc.decideOpeningBalance(id, 'REJECT', '  ', 'high-1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await svc.decideOpeningBalance(id, 'REJECT', 'Wrong statement', 'high-1')
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(requests[0]).toMatchObject({ status: 'REJECTED', decisionNote: 'Wrong statement' })
    await expect(prepare()).resolves.toMatchObject({ id: 'ob-2' })
  })

  it('cannot be decided twice', async () => {
    const { id } = await prepare()
    await svc.decideOpeningBalance(id, 'APPROVE', undefined, 'high-1')
    await expect(svc.decideOpeningBalance(id, 'APPROVE', undefined, 'high-2')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
  })

  it('checks the account again at approval, and posts nothing if it was deactivated meanwhile', async () => {
    const { id } = await prepare()
    account.status = 'INACTIVE'
    await expect(svc.decideOpeningBalance(id, 'APPROVE', undefined, 'high-1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('posts nothing when someone else changed the account while it was being approved', async () => {
    const { id } = await prepare()
    h.tx.financialAccount.updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(svc.decideOpeningBalance(id, 'APPROVE', undefined, 'high-1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
})

describe('legacy cash moved to the account (P9-05)', () => {
  it('refuses a balance on a day when legacy cash already held money: it would be counted twice', async () => {
    moved = { id: 'ri-1' }; legacy = 500
    await expect(prepare()).rejects.toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('count it twice') })
    expect(h.upload).not.toHaveBeenCalled()
  })

  it('allows one dated before legacy cash held anything', async () => {
    moved = { id: 'ri-1' }
    await expect(prepare()).resolves.toMatchObject({ id: 'ob-1' })
  })
})
