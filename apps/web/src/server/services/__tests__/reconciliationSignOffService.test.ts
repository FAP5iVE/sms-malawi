// @vitest-environment node
/**
 * reconciliationSignOffService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-03 (SM-17; UQ-27; SoD-09; PR-30; T-12).
 *
 * In-memory rows. The database rules behind the service (CHECKs, the transition trigger, the lock triggers on lines, matches
 * and bookings, the unique indexes) are proven by the migration run and by __integration__/reconciliation.itest.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({
  flags: { accountsRegistry: true, reconciliation: true } as Record<string, boolean>,
  tx: {} as Record<string, unknown>,
  recs: new Map<string, Record<string, any>>(), // eslint-disable-line @typescript-eslint/no-explicit-any
  imports: new Map<string, Record<string, any>>(), // eslint-disable-line @typescript-eslint/no-explicit-any
  accounts: new Map<string, Record<string, any>>(), // eslint-disable-line @typescript-eslint/no-explicit-any
  adjustments: [] as Array<Record<string, unknown>>,
  summary: {} as Record<string, string>,
  openLines: 0,
  period: null as null | { status: string },
  staff: new Map<string, string>(),
  sequence: 0,
  recordAndPost: vi.fn(),
  audit: vi.fn(),
  assertStatementOpen: vi.fn(),
  lockReconciliation: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(async () => ++h.sequence) }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async (m: string) => h.flags[m] === true) }))
vi.mock('@/server/services/approvals/helpers', () => ({
  lookupNames: vi.fn(async () => new Map([['finance-1', 'Grace Banda'], ['head-1', 'Peter Mwale']])),
}))
vi.mock('@/server/lib/fieldCrypto', () => ({ maskAccountNumber: (last4: string | null) => (last4 ? `••••${last4}` : null) }))
vi.mock('@/server/lib/financialUnitOfWork', async () => {
  const actual = await vi.importActual<typeof import('../../lib/financialUnitOfWork')>('../../lib/financialUnitOfWork')
  return { ...actual, runFinancialTransaction: (_o: unknown, fn: (tx: unknown) => unknown) => fn(h.tx) }
})
vi.mock('@/server/services/accountMappingService', async () => {
  const { defaultCodeFor } = await import('@shared/constants/chartOfAccounts')
  return {
    assertRegistryOn: vi.fn(async () => {
      if (!h.flags.accountsRegistry) throw Object.assign(new Error('registry off'), { code: 'NOT_CONFIGURED' })
    }),
    createMappingResolver: () => ({ code: async (k: string) => defaultCodeFor(k as never) }),
  }
})
vi.mock('@/server/services/reconciliationService', () => ({
  STATEMENT_ACCOUNT_CATEGORIES: ['BANK', 'MOBILE_MONEY'],
  assertStatementOpen: h.assertStatementOpen,
  lockReconciliation: h.lockReconciliation,
  reconciliationSummary: vi.fn(async () => ({ ...h.summary })),
}))

import {
  approveReconciliation, cancelReconciliation, formatReconciliationNumber, getReconciliation, listReconciliations,
  openLineCount, reconciliationReadiness, rejectReconciliation, reopenReconciliation, sendForReview,
} from '../reconciliationSignOffService'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'

const NOW = new Date('2026-12-04T08:00:00.000Z')
const END = new Date('2026-11-30T00:00:00.000Z')

const AGREE = {
  asAt: '2026-11-30', statementBalance: '1475.50', depositsNotOnStatement: '0.00', paymentsNotOnStatement: '0.00', bookBalance: '1475.50',
  unrecordedIn: '0.00', unrecordedOut: '0.00', excludedNet: '0.00', recordedLaterNet: '0.00', difference: '0.00',
}

const err = async (p: Promise<unknown>) => { try { await p } catch (e) { return e as FinancialError } return undefined }

function installDb() {
  h.recs.clear(); h.imports.clear(); h.accounts.clear(); h.adjustments.length = 0; h.staff.clear()
  h.sequence = 0; h.openLines = 0; h.period = null
  h.flags.accountsRegistry = true; h.flags.reconciliation = true
  h.summary = { ...AGREE }
  h.accounts.set('bank', {
    id: 'bank', displayName: 'National Bank', category: 'BANK', accountNumberLast4: '4321', ledgerAccount: { code: '1010' }, createdAt: new Date('2026-01-01'),
    requiresReconciliation: true, status: 'ACTIVE',
  })
  h.accounts.set('cash', { id: 'cash', displayName: 'Cash box', category: 'CASH', accountNumberLast4: null, ledgerAccount: { code: '1000' } })
  h.imports.set('imp-1', {
    id: 'imp-1', financialAccountId: 'bank', status: 'IMPORTED', periodStart: new Date('2026-11-01T00:00:00.000Z'), periodEnd: END, fileName: 'nov.csv',
  })

  const withRelations = (r: Row) => ({
    ...r, financialAccount: h.accounts.get(r.financialAccountId), statementImport: h.imports.get(r.statementImportId),
  })
  Object.assign(h.tx, {
    $queryRaw: vi.fn(async () => []),
    staffProfile: { findUnique: vi.fn(async ({ where }: Row) => (h.staff.has(where.uid) ? { id: h.staff.get(where.uid) } : null)) },
    statementImport: {
      findUnique: vi.fn(async ({ where }: Row) => h.imports.get(where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: Row) => h.imports.get(where.id)),
    },
    statementLine: { count: vi.fn(async () => h.openLines) },
    financialAccount: {
      findUniqueOrThrow: vi.fn(async ({ where }: Row) => h.accounts.get(where.id)),
      findMany: vi.fn(async () => [...h.accounts.values()].filter((a) => a.requiresReconciliation)),
    },
    financialPeriod: { findFirst: vi.fn(async () => h.period) },
    reconciliationAdjustment: { create: vi.fn(async ({ data }: Row) => { h.adjustments.push(data); return data }) },
    reconciliation: {
      findUnique: vi.fn(async ({ where, include }: Row) => {
        const row = h.recs.get(where.id)
        return row ? (include ? withRelations(row) : { ...row }) : null
      }),
      findFirst: vi.fn(async ({ where }: Row) => [...h.recs.values()].find((r) =>
        r.financialAccountId === where.financialAccountId && r.periodEnd.getTime() === where.periodEnd.getTime()
        && !where.status.notIn.includes(r.status)) ?? null),
      findMany: vi.fn(async ({ where }: Row) => [...h.recs.values()]
        .filter((r) => (where?.status?.in ? where.status.in.includes(r.status) : where?.status ? r.status === where.status : true))
        .sort((a, b) => +b.periodEnd - +a.periodEnd)
        .map((r) => (where?.financialAccountId ? r : withRelations(r)))),
      count: vi.fn(async () => h.recs.size),
      create: vi.fn(async ({ data }: Row) => {
        const row: Row = {
          id: `rec-${h.recs.size + 1}`, differenceTransactionId: null, reviewedByUid: null, reviewedAt: null, reviewNote: null, lockedAt: null,
          closedByUid: null, closedAt: null, closedReason: null, version: 1, ...data,
        }
        h.recs.set(row.id, row)
        return { id: row.id, reconciliationNumber: row.reconciliationNumber }
      }),
      updateMany: vi.fn(async ({ where, data }: Row) => {
        const row = h.recs.get(where.id)
        if (!row || row.status !== where.status || row.version !== where.version) return { count: 0 }
        const { version, ...rest } = data
        Object.assign(row, rest, { version: row.version + (version ? 1 : 0) })
        return { count: 1 }
      }),
    },
  })

  h.recordAndPost.mockReset().mockImplementation(async () => {
    // Posting to the bank ledger brings the books up to the statement.
    h.summary = { ...h.summary, difference: '0.00' }
    return { transactionId: 'ft-diff', transactionNumber: 'FT-1', journalEntryId: 'je-1' }
  })
  h.audit.mockReset()
  h.assertStatementOpen.mockReset().mockResolvedValue(undefined)
  h.lockReconciliation.mockReset().mockResolvedValue(undefined)
}

beforeEach(installDb)

const send = (over: Row = {}, uid = 'finance-1') => sendForReview({ statementImportId: 'imp-1', ...over } as never, uid, 'finance', { now: NOW })
const approve = (id: string, uid = 'head-1') => approveReconciliation(id, undefined, uid, 'high_rank', { now: NOW })

describe('the rules that need no database', () => {
  it('numbers reconciliations REC-YYYY-000', () => {
    expect(formatReconciliationNumber(2026, 1)).toBe('REC-2026-001')
    expect(formatReconciliationNumber(2026, 1234)).toBe('REC-2026-1234')
  })
  it('counts the lines still to do', () => {
    expect(openLineCount({ UNMATCHED: 2, SUGGESTED: 1 })).toBe(3)
  })
})

describe('sending for approval', () => {
  it('saves the figures, numbers it and writes the audit row last (T-12)', async () => {
    const view = await send()
    expect(view).toMatchObject({
      reconciliationNumber: 'REC-2026-001', status: 'IN_REVIEW', accountName: 'National Bank', accountNumberMasked: '••••4321',
      periodEnd: '2026-11-30', statementClosingBalance: '1475.50', ledgerBalance: '1475.50', adjustedDifference: '0.00',
      differenceReason: null, differenceWrittenOff: false, preparedByName: 'Grace Banda',
    })
    expect(view.summary).toMatchObject({ statementBalance: '1475.50', difference: '0.00' })
    expect(h.audit).toHaveBeenCalledWith(h.tx, expect.objectContaining({ action: 'finance.reconciliation_sent', entityType: 'Reconciliation' }))
    expect(h.audit.mock.invocationCallOrder[0]!).toBeGreaterThan((h.tx as Row).reconciliation.create.mock.invocationCallOrder[0]!)
    expect(h.lockReconciliation).toHaveBeenCalledWith(h.tx, 'bank')
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('refuses while any line is not matched, booked or excluded', async () => {
    h.openLines = 2
    const e = await err(send())
    expect(e).toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(e!.message).toMatch(/2 lines are not matched, booked or excluded yet/)
    expect(h.recs.size).toBe(0)
  })

  it('refuses a difference with no reason, and keeps the reason when one is given (PR-30)', async () => {
    h.summary = { ...AGREE, bookBalance: '1475.00', difference: '0.50' }
    const refused = await err(send({ differenceReason: ' ' }))
    expect(refused).toMatchObject({ code: 'VALIDATION_ERROR', status: 422 })
    expect(refused!.message).toMatch(/differ by 0\.50/)
    const view = await send({ differenceReason: 'Bank rounding on the interest line' })
    expect(view).toMatchObject({ adjustedDifference: '0.50', differenceReason: 'Bank rounding on the interest line', differenceWrittenOff: false })
    expect(h.audit).toHaveBeenCalledWith(h.tx, expect.objectContaining({ reason: 'Bank rounding on the interest line' }))
  })

  it('allows one live reconciliation for an account and day, and a rejected one frees it (UQ-27)', async () => {
    const first = await send()
    const again = await err(send())
    expect(again).toMatchObject({ code: 'DUPLICATE', status: 409 })
    expect(again!.message).toMatch(/already has a reconciliation for 2026-11-30: REC-2026-001/)
    await rejectReconciliation(first.id, 'Charges were not booked', 'head-1', 'high_rank', { now: NOW })
    await expect(send()).resolves.toMatchObject({ reconciliationNumber: 'REC-2026-002' })
  })

  it('refuses a removed statement, a held statement, and an account that is not a bank or mobile money account', async () => {
    h.imports.get('imp-1')!.status = 'REMOVED'
    expect(await err(send())).toMatchObject({ code: 'STATE_CONFLICT' })
    h.imports.get('imp-1')!.status = 'IMPORTED'
    h.assertStatementOpen.mockRejectedValueOnce(new FinancialError('STATE_CONFLICT', 409, 'REC-2026-009 is waiting for approval.'))
    expect(await err(send())).toMatchObject({ code: 'STATE_CONFLICT' })
    h.imports.get('imp-1')!.financialAccountId = 'cash'
    expect(await err(send())).toMatchObject({ code: 'ACCOUNT_INCOMPATIBLE', status: 422 })
  })

  it('needs cash control to be on, and a statement that exists', async () => {
    h.flags.reconciliation = false
    expect(await err(send())).toMatchObject({ code: 'NOT_CONFIGURED' })
    h.flags.reconciliation = true
    expect(await err(send({ statementImportId: 'nope' }))).toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })
})

describe('approving and locking (SoD-09)', () => {
  it('locks in one step, and posts nothing when the two sides agree', async () => {
    const sent = await send()
    const done = await approveReconciliation(sent.id, ' Checked against the bank portal ', 'head-1', 'high_rank', { now: NOW })
    expect(done).toMatchObject({ status: 'LOCKED', reviewedByName: 'Peter Mwale', reviewNote: 'Checked against the bank portal', differenceWrittenOff: false })
    expect(done.lockedAt).toBe(NOW.toISOString())
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(h.audit).toHaveBeenLastCalledWith(h.tx, expect.objectContaining({
      action: 'finance.reconciliation_approved', before: { status: 'IN_REVIEW' }, after: expect.objectContaining({ status: 'LOCKED', preparedByUid: 'finance-1' }),
    }))
  })

  it('refuses the person who prepared it, by uid and by staff record, and leaves it waiting', async () => {
    const sent = await send()
    expect(await err(approve(sent.id, 'finance-1'))).toMatchObject({ code: 'SEGREGATION_VIOLATION', status: 403 })
    h.staff.set('finance-1', 'staff-7'); h.staff.set('finance-1-other-login', 'staff-7')
    expect(await err(approve(sent.id, 'finance-1-other-login'))).toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(h.recs.get(sent.id)!.status).toBe('IN_REVIEW')
  })

  it('refuses when a figure moved since it was sent, and when a line is open again', async () => {
    const sent = await send()
    h.summary = { ...h.summary, bookBalance: '1400.00', unrecordedIn: '75.50' }
    const moved = await err(approve(sent.id))
    expect(moved).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(moved!.message).toMatch(/figures have moved/)
    h.summary = { ...AGREE }
    h.openLines = 1
    expect(await err(approve(sent.id))).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recs.get(sent.id)!.status).toBe('IN_REVIEW')
  })

  it('writes off a stated difference to Reconciliation Differences, with the books gaining when the statement shows more (PR-30)', async () => {
    h.summary = { ...AGREE, bookBalance: '1475.00', difference: '0.50' }
    const sent = await send({ differenceReason: 'Interest the bank credited' })
    const done = await approve(sent.id)
    expect(done).toMatchObject({ status: 'LOCKED', differenceWrittenOff: true })
    const [, event, body] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({
      type: 'RECONCILIATION_ADJUSTMENT', sourceType: 'RECONCILIATION', sourceId: sent.id, eventKey: 'DIFFERENCE', direction: 'IN', amount: '0.50',
      financialAccountId: 'bank',
    })
    expect(body.lines).toEqual([
      expect.objectContaining({ accountCode: '1010', debit: 0.5, financialAccountId: 'bank' }),
      expect.objectContaining({ accountCode: defaultCodeFor('EXPENSE.RECON_DIFF'), credit: 0.5 }),
    ])
    expect(h.adjustments).toEqual([expect.objectContaining({
      kind: 'DIFFERENCE', statementLineId: null, amount: '0.50', reason: 'Interest the bank credited', financialTransactionId: 'ft-diff',
    })])
    expect(h.recs.get(sent.id)!.differenceTransactionId).toBe('ft-diff')
  })

  it('writes off the other way when the books show more than the statement', async () => {
    h.summary = { ...AGREE, bookBalance: '1476.00', difference: '-0.50' }
    const sent = await send({ differenceReason: 'Unexplained charge on the statement' })
    await approve(sent.id)
    const [, event, body] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({ direction: 'OUT', amount: '0.50' })
    expect(body.lines).toEqual([
      expect.objectContaining({ accountCode: defaultCodeFor('EXPENSE.RECON_DIFF'), debit: 0.5 }),
      expect.objectContaining({ accountCode: '1010', credit: 0.5 }),
    ])
  })

  it('locks nothing if writing the difference off would still leave one', async () => {
    h.summary = { ...AGREE, bookBalance: '1475.00', difference: '0.50' }
    const sent = await send({ differenceReason: 'Interest the bank credited' })
    h.recordAndPost.mockImplementationOnce(async () => ({ transactionId: 'ft-diff' }))
    const e = await err(approve(sent.id))
    expect(e).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(e!.message).toMatch(/left 0\.50 unexplained/)
    expect(h.recs.get(sent.id)!.status).toBe('IN_REVIEW')
  })

  it('cannot be approved twice, or after it was withdrawn', async () => {
    const sent = await send()
    await approve(sent.id)
    expect(await err(approve(sent.id))).toMatchObject({ code: 'STATE_CONFLICT' })
    const other = await (async () => { h.recs.get(sent.id)!.status = 'CANCELLED'; return sent })()
    expect(await err(approve(other.id))).toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('loses cleanly when someone else decided it first', async () => {
    const sent = await send()
    ;(h.tx as Row).reconciliation.updateMany.mockResolvedValueOnce({ count: 0 })
    const e = await err(approve(sent.id))
    expect(e).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(e!.message).toMatch(/changed by someone else/)
  })

  it('says so when the reconciliation does not exist', async () => {
    expect(await err(approve('missing'))).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    expect(await err(getReconciliation('missing'))).toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('rejecting, withdrawing and reopening', () => {
  it('lets someone else reject with a reason, and the preparer withdraw instead', async () => {
    const sent = await send()
    expect(await err(rejectReconciliation(sent.id, 'Charges not booked', 'finance-1', 'finance'))).toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(await err(rejectReconciliation(sent.id, 'no', 'head-1', 'high_rank'))).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await rejectReconciliation(sent.id, 'Charges not booked', 'head-1', 'high_rank', { now: NOW })).toMatchObject({
      status: 'REJECTED', closedReason: 'Charges not booked', closedByName: 'Peter Mwale',
    })
    const again = await send()
    expect(await err(cancelReconciliation(again.id, 'Not mine to withdraw', 'head-1', 'high_rank'))).toMatchObject({ code: 'FORBIDDEN', status: 403 })
    expect(h.recs.get(again.id)!.status).toBe('IN_REVIEW')
    expect(await cancelReconciliation(again.id, 'Found one more line', 'finance-1', 'finance', { now: NOW })).toMatchObject({ status: 'CANCELLED' })
    expect(h.audit).toHaveBeenLastCalledWith(h.tx, expect.objectContaining({ action: 'finance.reconciliation_cancelled', before: { status: 'IN_REVIEW' } }))
  })

  it('reopens only a locked one, while its period is open, and keeps a written-off difference posted', async () => {
    h.summary = { ...AGREE, bookBalance: '1475.00', difference: '0.50' }
    const sent = await send({ differenceReason: 'Interest the bank credited' })
    expect(await err(reopenReconciliation(sent.id, 'Wrong month', 'head-1', 'high_rank'))).toMatchObject({ code: 'STATE_CONFLICT' })
    await approve(sent.id)

    h.period = { status: 'CLOSED' }
    expect(await err(reopenReconciliation(sent.id, 'Wrong month', 'head-1', 'high_rank'))).toMatchObject({ code: 'PERIOD_CLOSED', status: 422 })
    expect(h.recs.get(sent.id)!.status).toBe('LOCKED')

    h.period = { status: 'OPEN' }
    expect(await reopenReconciliation(sent.id, 'Wrong month', 'head-1', 'high_rank', { now: NOW })).toMatchObject({
      status: 'REOPENED', closedReason: 'Wrong month', differenceWrittenOff: true,
    })
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
    // The account can be reconciled again.
    h.summary = { ...AGREE }
    await expect(send()).resolves.toMatchObject({ status: 'IN_REVIEW' })
  })

  it('needs cash control to be on', async () => {
    const sent = await send()
    h.flags.reconciliation = false
    expect(await err(cancelReconciliation(sent.id, 'Changed my mind', 'finance-1', 'finance'))).toMatchObject({ code: 'NOT_CONFIGURED' })
  })
})

describe('what the screens read', () => {
  it('lists newest first and filters by status', async () => {
    const a = await send()
    await rejectReconciliation(a.id, 'Charges not booked', 'head-1', 'high_rank', { now: NOW })
    await send()
    const all = await listReconciliations({ page: 1, pageSize: 25 })
    expect(all.total).toBe(2)
    expect(all.rows.map((r) => r.status).sort()).toEqual(['IN_REVIEW', 'REJECTED'])
    const waiting = await listReconciliations({ status: 'IN_REVIEW', page: 1, pageSize: 25 })
    expect(waiting.rows.every((r) => r.status === 'IN_REVIEW')).toBe(true)
  })

  it('is reconciled through the end of a locked statement, and not before one is signed off (period close input)', async () => {
    expect(await reconciliationReadiness('2026-11-30')).toMatchObject({
      allReconciled: false, accounts: [{ accountId: 'bank', reconciled: false, reconciledThrough: null, inReview: false }],
    })
    const sent = await send()
    expect(await reconciliationReadiness('2026-11-30')).toMatchObject({ allReconciled: false, accounts: [{ inReview: true, reconciled: false }] })
    await approve(sent.id)
    expect(await reconciliationReadiness('2026-11-30')).toMatchObject({
      allReconciled: true, accounts: [{ reconciled: true, reconciledThrough: '2026-11-30', reconciliationNumber: 'REC-2026-001', inReview: false }],
    })
    // A later day is not covered by a statement that ended earlier.
    expect(await reconciliationReadiness('2026-12-31')).toMatchObject({ allReconciled: false, accounts: [{ reconciled: false, reconciledThrough: '2026-11-30' }] })
  })
})
