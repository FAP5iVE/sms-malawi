// @vitest-environment node
/**
 * postingRecoveryService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-07.
 *
 * Prisma and the posting function are mocked: these prove the queue's rules (one unresolved item per problem,
 * accepted problems left alone), the retry bookkeeping (backoff, CRITICAL after the fifth failure) and what the
 * missing-journal check lists and closes. That the SQL, the partial unique index and the row lock behave on a real
 * database is proven in `__integration__/financeClaims.itest.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    $queryRaw: vi.fn(),
    postingException: {
      count: vi.fn(), createMany: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(),
      findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), groupBy: vi.fn(),
    },
    financialTransaction: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    idempotencyRecord: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    jobRun: { createMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  }
  prisma.$transaction = vi.fn(async (fn: (c: unknown) => unknown) => fn(prisma))
  return { prisma, postRegistered: vi.fn(), audit: vi.fn() }
})

vi.mock('@prisma/client', () => ({
  Prisma: { DbNull: 'DbNull', sql: (strings: TemplateStringsArray) => ({ text: strings.join('?') }) },
}))
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => false) }))
vi.mock('@/server/services/financialRegisterService', () => ({ postRegistered: h.postRegistered }))
vi.mock('@/server/services/auditService', () => ({
  log: h.audit, logAfterCommit: h.audit, recordFinancial: vi.fn(),
}))

import {
  MAX_POSTING_ATTEMPTS, raiseException, listExceptions, acknowledgeException, resolveException, retryPosting,
  retryDuePostings, scanForMissingJournals, runPostingRecovery, readPostingPlan,
} from '../postingRecoveryService'

const NOW = new Date('2026-11-28T04:00:00.000Z')
const plan = {
  reference: 'PAY-ABC', description: 'Fee payment',
  lines: [{ accountCode: '1000', debit: 50 }, { accountCode: '4000', credit: 50 }],
}
const row = (over: Record<string, unknown> = {}) => ({
  id: 'ft1', transactionNumber: 'TXN-2026-000001', status: 'POSTING_FAILED', postingPlan: plan, postingAttempts: 0,
  sourceType: 'PAYMENT', sourceId: 'p1', occurredAt: new Date('2026-11-27T09:00:00.000Z'), actorUid: 'cashier',
  amount: new Decimal('50'), lastError: null, ...over,
})
const input = {
  kind: 'POSTING_FAILED' as const, severity: 'ERROR' as const, sourceType: 'PAYMENT', sourceId: 'p1',
  fingerprint: 'POSTING:ft1', detail: {}, autoRetry: true,
}

beforeEach(() => {
  vi.resetAllMocks()
  h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
  h.prisma.$queryRaw.mockResolvedValue([])
  h.prisma.postingException.count.mockResolvedValue(0)
  h.prisma.postingException.createMany.mockResolvedValue({ count: 1 })
  h.prisma.postingException.updateMany.mockResolvedValue({ count: 1 })
  h.prisma.postingException.findMany.mockResolvedValue([])
  h.prisma.postingException.groupBy.mockResolvedValue([])
  h.prisma.financialTransaction.findUnique.mockResolvedValue(row())
  h.prisma.financialTransaction.findMany.mockResolvedValue([])
  h.prisma.jobRun.createMany.mockResolvedValue({ count: 1 })
  h.postRegistered.mockResolvedValue('je1')
})

describe('the queue', () => {
  it('lists a new problem once', async () => {
    await expect(raiseException(input)).resolves.toBe('created')
    expect(h.prisma.postingException.createMany).toHaveBeenCalledWith({ data: [input], skipDuplicates: true })
    expect(h.prisma.postingException.updateMany).not.toHaveBeenCalled()
  })

  it('brings an unresolved item up to date instead of listing it twice', async () => {
    h.prisma.postingException.createMany.mockResolvedValue({ count: 0 })
    await expect(raiseException({ ...input, severity: 'CRITICAL', autoRetry: false })).resolves.toBe('updated')
    expect(h.prisma.postingException.updateMany).toHaveBeenCalledWith({
      where: { fingerprint: 'POSTING:ft1', status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
      data: { severity: 'CRITICAL', detail: {}, autoRetry: false },
    })
  })

  it('does not list again what a person accepted', async () => {
    h.prisma.postingException.count.mockResolvedValue(1)
    await expect(raiseException(input)).resolves.toBe('accepted')
    expect(h.prisma.postingException.createMany).not.toHaveBeenCalled()
  })

  it('counts everything unresolved, whatever status is asked for', async () => {
    h.prisma.postingException.findMany.mockResolvedValue([])
    h.prisma.postingException.count.mockResolvedValue(7)
    h.prisma.postingException.groupBy
      .mockResolvedValueOnce([{ kind: 'MISSING_JOURNAL', _count: { _all: 2 } }, { kind: 'POSTING_FAILED', _count: { _all: 1 } }])
      .mockResolvedValueOnce([{ severity: 'ERROR', _count: { _all: 3 } }])
    const result = await listExceptions({ status: 'RESOLVED', limit: 9999 })
    expect(result.total).toBe(7)
    expect(result.attention).toEqual({
      total: 3, byKind: { MISSING_JOURNAL: 2, POSTING_FAILED: 1 }, bySeverity: { ERROR: 3 },
    })
    expect(h.prisma.postingException.findMany.mock.calls[0]![0]).toMatchObject({ where: { status: 'RESOLVED' }, take: 200 })
  })

  const item = { id: 'x1', kind: 'POSTING_FAILED', sourceType: 'PAYMENT', sourceId: 'p1', status: 'ACKNOWLEDGED' }

  it('acknowledges an open item once and audits it', async () => {
    h.prisma.postingException.findUniqueOrThrow.mockResolvedValue(item)
    await acknowledgeException('x1', 'u1', 'finance')
    expect(h.prisma.postingException.updateMany.mock.calls[0]![0].where).toEqual({ id: 'x1', status: 'OPEN' })
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'finance.exception_acknowledged', entityId: 'x1' }))
  })

  it.each([
    ['already handled', { status: 'RESOLVED' }, 409],
    ['unknown', null, 404],
  ])('an %s item is refused, with no audit entry', async (_name, found, status) => {
    h.prisma.postingException.updateMany.mockResolvedValue({ count: 0 })
    h.prisma.postingException.findUnique.mockResolvedValue(found)
    await expect(acknowledgeException('x1', 'u1', 'finance')).rejects.toMatchObject({ status })
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('needs a note to close an item', async () => {
    await expect(resolveException('x1', 'u1', 'finance', { note: '   ' })).rejects.toMatchObject({ status: 400 })
    expect(h.prisma.postingException.updateMany).not.toHaveBeenCalled()
  })

  it.each([
    [false, 'RESOLVED', 'finance.exception_resolved'],
    [true, 'ACCEPTED', 'finance.exception_accepted'],
  ])('closing (accept: %s) stores %s with the note and stops automatic retry', async (accept, status, action) => {
    h.prisma.postingException.findUniqueOrThrow.mockResolvedValue({ ...item, status })
    await resolveException('x1', 'u1', 'high_rank', { note: ' checked ', accept })
    expect(h.prisma.postingException.updateMany.mock.calls[0]![0].data).toMatchObject({
      status, resolutionNote: 'checked', resolvedByUid: 'u1', autoRetry: false,
    })
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action }))
  })
})

describe('retrying a register row', () => {
  it('posts the stored plan for the person who recorded the money, and closes the item', async () => {
    const result = await retryPosting('ft1', { actorUid: 'retrier', actorRole: 'finance' })
    expect(result).toEqual({ posted: true, transactionId: 'ft1', transactionNumber: 'TXN-2026-000001', journalEntryId: 'je1' })
    expect(h.postRegistered.mock.calls[0]![2]).toMatchObject({ sourceId: 'p1', actorUid: 'cashier' })
    expect(h.prisma.postingException.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { fingerprint: { in: ['POSTING:ft1'] } }, data: { status: 'RESOLVED', resolvedByUid: 'retrier' },
    })
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'finance.posting_retried' }))
  })

  it.each([
    ['is already posted', row({ status: 'POSTED' }), 'ALREADY_POSTED'],
    ['was reversed', row({ status: 'REVERSED' }), 'STATE_CONFLICT'],
    ['has no stored plan', row({ postingPlan: null }), 'STATE_CONFLICT'],
    ['does not exist', null, 'NOT_FOUND'],
  ])('refuses a row that %s, counting no attempt', async (_name, found, code) => {
    h.prisma.financialTransaction.findUnique.mockResolvedValue(found)
    await expect(retryPosting('ft1', { actorUid: 'u1' })).rejects.toMatchObject({ code })
    expect(h.postRegistered).not.toHaveBeenCalled()
    expect(h.prisma.financialTransaction.update).not.toHaveBeenCalled()
  })

  it.each([
    [0, 15], [1, 60], [2, 360], [3, 1440],
  ])('failure after %s earlier attempts waits %s minutes', async (earlier, minutes) => {
    h.prisma.financialTransaction.findUnique.mockResolvedValue(row({ postingAttempts: earlier }))
    h.postRegistered.mockRejectedValue(new Error('Unknown account codes: 4000'))
    const result = await retryPosting('ft1', { actorUid: 'u1', now: NOW })
    const next = new Date(NOW.getTime() + minutes * 60_000)
    expect(result).toMatchObject({ posted: false, attempts: earlier + 1, critical: false, nextRetryAt: next.toISOString() })
    expect(h.prisma.financialTransaction.update).toHaveBeenCalledWith({
      where: { id: 'ft1' },
      data: { status: 'POSTING_FAILED', postingAttempts: earlier + 1, lastError: 'Unknown account codes: 4000', nextRetryAt: next },
    })
    expect(h.prisma.postingException.createMany.mock.calls[0]![0].data[0]).toMatchObject({ severity: 'ERROR', autoRetry: true })
  })

  it(`failure number ${MAX_POSTING_ATTEMPTS} is CRITICAL and stops automatic retries`, async () => {
    h.prisma.financialTransaction.findUnique.mockResolvedValue(row({ postingAttempts: MAX_POSTING_ATTEMPTS - 1 }))
    h.postRegistered.mockRejectedValue(new Error('nope'))
    await expect(retryPosting('ft1', { actorUid: 'u1' })).resolves.toMatchObject({ critical: true, nextRetryAt: null })
    expect(h.prisma.postingException.createMany.mock.calls[0]![0].data[0]).toMatchObject({ severity: 'CRITICAL', autoRetry: false })
  })

  it('a database error is stored as its code only, never its query text', async () => {
    h.postRegistered.mockRejectedValue(Object.assign(new Error('SELECT secret FROM "journal_entries"'), {
      name: 'PrismaClientKnownRequestError', code: 'P2002',
    }))
    await expect(retryPosting('ft1', { actorUid: 'u1' })).resolves.toMatchObject({ error: 'Database error (P2002).' })
  })

  it('a stored plan with one line is not a plan', () => {
    expect(readPostingPlan({ ...plan, lines: [plan.lines[0]] })).toBeNull()
    expect(readPostingPlan(null)).toBeNull()
    expect(readPostingPlan(plan)).toMatchObject({ reference: 'PAY-ABC' })
  })
})

describe('the scheduled retry', () => {
  it('leaves accepted rows alone and asks only for rows that are due and have attempts left', async () => {
    h.prisma.postingException.findMany.mockResolvedValueOnce([{ fingerprint: 'POSTING:ft9' }])
    await retryDuePostings(NOW)
    expect(h.prisma.financialTransaction.findMany.mock.calls[0]![0].where).toMatchObject({
      postingAttempts: { lt: MAX_POSTING_ATTEMPTS },
      id: { notIn: ['ft9'] },
      OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: NOW } }],
    })
  })

  it('counts posted, failed and skipped rows, lists stuck ones and closes finished items', async () => {
    h.prisma.postingException.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ fingerprint: 'POSTING:done' }])
    h.prisma.financialTransaction.findMany
      .mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
      .mockResolvedValueOnce([row({ id: 'stuck', postingPlan: null })])
      .mockResolvedValueOnce([{ id: 'done' }])
    h.prisma.financialTransaction.findUnique
      .mockResolvedValueOnce(row({ id: 'a' }))
      .mockResolvedValueOnce(row({ id: 'b' }))
      .mockResolvedValueOnce(row({ id: 'b' }))
      .mockResolvedValueOnce(row({ id: 'c', status: 'POSTED' }))
    h.postRegistered.mockResolvedValueOnce('je-a').mockRejectedValueOnce(new Error('nope'))
    await expect(retryDuePostings(NOW)).resolves.toEqual({ posted: 1, failed: 1, skipped: 1, stuck: 1, closed: 1 })
    // The worker acts without a person, so it writes no audit entry.
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('runs once per hour: a second call does nothing', async () => {
    h.prisma.jobRun.createMany.mockResolvedValue({ count: 0 })
    h.prisma.jobRun.updateMany.mockResolvedValue({ count: 0 })
    await expect(runPostingRecovery(NOW)).resolves.toEqual({ skipped: 'Another run covers this hour.' })
    expect(h.prisma.jobRun.createMany.mock.calls[0]![0].data[0]).toMatchObject({ jobName: 'posting-recovery', windowKey: '2026-11-28T04' })
    expect(h.prisma.financialTransaction.findMany).not.toHaveBeenCalled()
  })
})

describe('records with no journal entry', () => {
  const found = { sourceId: 'p1', amount: '97900.00', happenedAt: new Date('2026-07-01T00:00:00.000Z'), reference: 'PAY-ABCDEFGH' }

  it('lists a record once, with automatic retry off, and posts nothing', async () => {
    h.prisma.$queryRaw.mockResolvedValueOnce([found])
    const summary = await scanForMissingJournals()
    expect(summary).toMatchObject({ found: 1, listed: 1, incomplete: [] })
    expect(h.prisma.$queryRaw).toHaveBeenCalledTimes(5)
    expect(h.prisma.postingException.createMany.mock.calls[0]![0].data[0]).toMatchObject({
      kind: 'MISSING_JOURNAL', sourceType: 'PAYMENT', sourceId: 'p1', autoRetry: false,
      fingerprint: 'MISSING_JOURNAL:PAYMENT:p1', detail: { amount: '97900.00', expectedReference: 'PAY-ABCDEFGH' },
    })
    expect(h.postRegistered).not.toHaveBeenCalled()
  })

  it('a locked payroll run is accounted for only by its recognition row, not by a disbursement or remittance row', async () => {
    await scanForMissingJournals()
    const queries = h.prisma.$queryRaw.mock.calls.map((c: unknown[]) => String((c[0] as { text: string }).text))
    const payroll = queries.find((q: string) => q.includes('payroll_runs'))!
    expect(payroll).toContain(`t."type" = 'PAYROLL_RECOGNITION'`)
    expect(payroll).toContain(`t."sourceType" = 'PAYROLL_RUN'`)
  })

  it('does not list an accepted or already listed record again', async () => {
    h.prisma.$queryRaw.mockResolvedValueOnce([found])
    h.prisma.postingException.findMany.mockResolvedValueOnce([{ fingerprint: 'MISSING_JOURNAL:PAYMENT:p1', status: 'ACCEPTED' }])
    await scanForMissingJournals()
    expect(h.prisma.postingException.createMany).not.toHaveBeenCalled()
  })

  it('closes an item whose record now has an entry, but never an accepted one', async () => {
    h.prisma.postingException.findMany.mockResolvedValueOnce([
      { fingerprint: 'MISSING_JOURNAL:PAYMENT:fixed', status: 'OPEN' },
      { fingerprint: 'MISSING_JOURNAL:PAYMENT:accepted', status: 'ACCEPTED' },
    ])
    await scanForMissingJournals()
    expect(h.prisma.postingException.updateMany).toHaveBeenCalledTimes(1)
    expect(h.prisma.postingException.updateMany.mock.calls[0]![0].where.fingerprint).toEqual({ in: ['MISSING_JOURNAL:PAYMENT:fixed'] })
  })

  it('closes nothing for a kind whose check was cut off', async () => {
    h.prisma.$queryRaw.mockResolvedValueOnce(Array.from({ length: 2001 }, (_, i) => ({ ...found, sourceId: `p${i}` })))
    h.prisma.postingException.createMany.mockResolvedValue({ count: 2000 })
    h.prisma.postingException.findMany.mockResolvedValueOnce([{ fingerprint: 'MISSING_JOURNAL:PAYMENT:other', status: 'OPEN' }])
    const summary = await scanForMissingJournals()
    expect(summary.incomplete).toEqual(['PAYMENT'])
    expect(summary.found).toBe(2000)
    expect(h.prisma.postingException.updateMany).not.toHaveBeenCalled()
  })
})
