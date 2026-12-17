// @vitest-environment node
/**
 * cashCountService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-04 (Part 4 §11.5; PR-30; A2-MC-02).
 *
 * In-memory rows. The database rules behind the service (CHECKs, the transition trigger, one waiting count per box) are proven
 * by the migration run and by __integration__/cashCounts.itest.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({
  flags: { accountsRegistry: true, reconciliation: true } as Record<string, boolean>,
  tx: {} as Record<string, unknown>,
  counts: new Map<string, Record<string, any>>(), // eslint-disable-line @typescript-eslint/no-explicit-any
  accounts: new Map<string, Record<string, any>>(), // eslint-disable-line @typescript-eslint/no-explicit-any
  /** uid → staff record */
  staff: new Map<string, { id: string; status: string }>(),
  books: '100000.00',
  sequence: 0,
  recordAndPost: vi.fn(),
  audit: vi.fn(),
  lockReconciliation: vi.fn(),
  balanceAt: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(async () => ++h.sequence) }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async (m: string) => h.flags[m] === true) }))
vi.mock('@/server/services/approvals/helpers', () => ({
  lookupNames: vi.fn(async () => new Map([['finance-1', 'Grace Banda'], ['head-1', 'Peter Mwale'], ['bursar-2', 'Mercy Phiri']])),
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
vi.mock('@/server/services/reconciliationService', () => ({ lockReconciliation: h.lockReconciliation }))
vi.mock('@/server/services/cashbookService', () => ({ ledgerBalanceAt: h.balanceAt }))

import {
  approveCashCount, cancelCashCount, cashCountOptions, formatCountNumber, getCashCount, listCashCounts, recordCashCount, rejectCashCount,
} from '../cashCountService'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'

// 23:30 UTC on 16 December is already 17 December at the school.
const LATE = new Date('2026-12-16T23:30:00.000Z')
const NOW = new Date('2026-12-16T14:00:00.000Z')

const err = async (p: Promise<unknown>) => {
  try { await p } catch (e) { return e as { code?: string; status?: number; message: string } }
  return undefined
}

function installDb() {
  h.counts.clear(); h.accounts.clear(); h.staff.clear()
  h.sequence = 0; h.books = '100000.00'
  h.flags.accountsRegistry = true; h.flags.reconciliation = true
  h.accounts.set('box', { id: 'box', displayName: 'Bursar cash box', category: 'CASH', status: 'ACTIVE', ledgerAccountId: 'coa-box', ledgerAccount: { code: '1000' }, accountNumberLast4: null })
  h.accounts.set('bank', { id: 'bank', displayName: 'National Bank', category: 'BANK', status: 'ACTIVE', ledgerAccountId: 'coa-bank', ledgerAccount: { code: '1010' }, accountNumberLast4: '4321' })
  h.accounts.set('old', { id: 'old', displayName: 'Old box', category: 'CASH', status: 'ARCHIVED', ledgerAccountId: 'coa-old', ledgerAccount: { code: '1001' }, accountNumberLast4: null })
  h.staff.set('finance-1', { id: 'staff-f1', status: 'ACTIVE' })
  h.staff.set('bursar-2', { id: 'staff-b2', status: 'ACTIVE' })
  h.staff.set('head-1', { id: 'staff-h1', status: 'ACTIVE' })
  h.staff.set('gone-9', { id: 'staff-g9', status: 'TERMINATED' })

  const withRelations = (r: Row) => ({ ...r, financialAccount: h.accounts.get(r.financialAccountId) })
  Object.assign(h.tx, {
    $queryRaw: vi.fn(async () => []),
    staffProfile: {
      findUnique: vi.fn(async ({ where }: Row) => { const s = h.staff.get(where.uid); return s ? { id: s.id } : null }),
      findFirst: vi.fn(async ({ where }: Row) => { const s = h.staff.get(where.uid); return s && s.status === where.status ? { id: s.id } : null }),
      findMany: vi.fn(async () => [{ uid: 'bursar-2', firstName: 'Mercy', lastName: 'Phiri' }]),
    },
    financialAccount: {
      findUnique: vi.fn(async ({ where }: Row) => h.accounts.get(where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: Row) => h.accounts.get(where.id)),
      findMany: vi.fn(async () => [h.accounts.get('box')]),
    },
    cashCount: {
      findUnique: vi.fn(async ({ where, include }: Row) => {
        const row = h.counts.get(where.id)
        return row ? (include ? withRelations(row) : { ...row }) : null
      }),
      findFirst: vi.fn(async ({ where }: Row) =>
        [...h.counts.values()].find((r) => r.financialAccountId === where.financialAccountId && r.status === where.status) ?? null),
      findMany: vi.fn(async () => [...h.counts.values()].map(withRelations)),
      count: vi.fn(async () => h.counts.size),
      create: vi.fn(async ({ data }: Row) => {
        const row: Row = {
          id: `cc-${h.counts.size + 1}`, approvedByUid: null, approvedAt: null, approvalNote: null, varianceTransactionId: null,
          closedByUid: null, closedAt: null, closedReason: null, version: 0, ...data,
        }
        h.counts.set(row.id, row)
        return { id: row.id, countNumber: row.countNumber }
      }),
      updateMany: vi.fn(async ({ where, data }: Row) => {
        const row = h.counts.get(where.id)
        if (!row || row.status !== where.status || row.version !== where.version) return { count: 0 }
        const { version: _v, ...rest } = data
        Object.assign(row, rest, { version: row.version + 1 })
        return { count: 1 }
      }),
    },
  })
  h.balanceAt.mockImplementation(async () => h.books)
  h.recordAndPost.mockResolvedValue({ transactionId: 'ftx-1', transactionNumber: 'TXN-2026-000001', journalEntryId: 'je-1' })
}

const count = (countedAmount: string, over: Partial<{ witnessUid: string; varianceReason: string; financialAccountId: string }> = {}, now = NOW) =>
  recordCashCount({ financialAccountId: 'box', countedAmount, witnessUid: 'bursar-2', ...over }, 'finance-1', 'finance', { now })
const short = () => count('98500', { varianceReason: 'Change given without a slip' })

beforeEach(() => { vi.clearAllMocks(); installDb() })

describe('recording a count', () => {
  it('keeps a count that agrees as balanced, with no decision to make', async () => {
    const view = await count('100000')
    expect(view).toMatchObject({
      countNumber: 'CC-2026-001', status: 'BALANCED', countedAmount: '100000.00', ledgerBalance: '100000.00', variance: '0.00',
      varianceReason: null, accountName: 'Bursar cash box', countedByName: 'Grace Banda', witnessName: 'Mercy Phiri',
    })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('does not keep a reason on a count that agrees', async () => {
    expect((await count('100000', { varianceReason: 'typed anyway' })).varianceReason).toBeNull()
  })

  it('sends a count that is short to High Rank, with the reason, and posts nothing yet', async () => {
    const view = await short()
    expect(view).toMatchObject({ status: 'IN_REVIEW', variance: '-1500.00', varianceReason: 'Change given without a slip' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('records cash over as a positive difference', async () => {
    expect((await count('100020.50', { varianceReason: 'Coins found in the drawer' })).variance).toBe('20.50')
  })

  it('asks for a reason when the two differ, and says by how much and which way', async () => {
    const short = await err(count('98500'))
    expect(short).toMatchObject({ code: 'VALIDATION_ERROR', status: 422 })
    expect(short!.message).toContain('100000.00')
    expect(short!.message).toContain('1500.00 more than you counted')
    expect((await err(count('100500')))!.message).toContain('500.00 less than you counted')
    expect(h.counts.size).toBe(0)
  })

  it('is exact to the tambala', async () => {
    h.books = '0.30'
    expect((await count('0.30')).status).toBe('BALANCED')
  })

  it('dates the count by the school day, and reads the books for that day', async () => {
    const view = await count('100000', {}, LATE)
    expect(view.countDate).toBe('2026-12-17')
    expect(h.balanceAt).toHaveBeenCalledWith(h.tx, 'coa-box', '2026-12-17')
  })

  it('takes the account lock before it reads the books', async () => {
    await count('100000')
    expect(h.lockReconciliation.mock.invocationCallOrder[0]!).toBeLessThan(h.balanceAt.mock.invocationCallOrder[0]!)
  })

  it.each([
    ['bank', 'ACCOUNT_INCOMPATIBLE', 422], ['old', 'ACCOUNT_INACTIVE', 422], ['nope', 'NOT_FOUND', 404],
  ])('refuses %s as the cash box (%s)', async (financialAccountId, code, status) => {
    expect(await err(count('1', { financialAccountId }))).toMatchObject({ code, status })
  })

  it('refuses the counter as their own witness, by sign-in and by staff record', async () => {
    expect(await err(count('100000', { witnessUid: 'finance-1' }))).toMatchObject({ code: 'VALIDATION_ERROR' })
    h.staff.set('alias', { id: 'staff-f1', status: 'ACTIVE' })
    expect(await err(count('100000', { witnessUid: 'alias' }))).toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('refuses a witness who is not serving staff', async () => {
    expect(await err(count('100000', { witnessUid: 'gone-9' }))).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await err(count('100000', { witnessUid: 'stranger' }))).toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('refuses a new count while one for the box waits for a decision, naming it', async () => {
    await short()
    const again = await err(count('100000'))
    expect(again).toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(again!.message).toContain('CC-2026-001')
  })

  it('writes the audit row last', async () => {
    await short()
    expect(h.audit).toHaveBeenCalledWith(h.tx, expect.objectContaining({
      action: 'finance.cash_count_recorded', entityType: 'CashCount', actorUid: 'finance-1', reason: 'Change given without a slip',
    }))
  })

  it.each([['reconciliation'], ['accountsRegistry']])('does nothing while %s is off', async (flag) => {
    h.flags[flag] = false
    expect(await err(count('100000'))).toBeDefined()
    expect(h.counts.size).toBe(0)
  })
})

describe('approving a difference', () => {
  it('posts cash short as an expense out of the box and marks the count approved', async () => {
    const sent = await short()
    const view = await approveCashCount(sent.id, 'Counted it with them', 'head-1', 'high_rank', { now: NOW })
    expect(view).toMatchObject({ status: 'APPROVED', approvedByName: 'Peter Mwale', approvalNote: 'Counted it with them' })
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({
      type: 'RECONCILIATION_ADJUSTMENT', sourceType: 'CASH_COUNT', sourceId: sent.id, eventKey: 'VARIANCE',
      direction: 'OUT', amount: '1500.00', financialAccountId: 'box', occurredAt: NOW,
    })
    expect(plan.reference).toBe('CC-2026-001')
    expect(plan.lines).toEqual([
      expect.objectContaining({ accountCode: defaultCodeFor('EXPENSE.RECON_DIFF' as never), debit: 1500 }),
      expect.objectContaining({ accountCode: '1000', financialAccountId: 'box', credit: 1500 }),
    ])
    expect(h.counts.get(sent.id)!.varianceTransactionId).toBe('ftx-1')
  })

  it('posts cash over into the box', async () => {
    const sent = await count('100250', { varianceReason: 'Unrecorded coins' })
    await approveCashCount(sent.id, undefined, 'head-1', 'high_rank')
    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({ direction: 'IN', amount: '250.00' })
    expect(plan.lines).toEqual([
      expect.objectContaining({ accountCode: '1000', debit: 250 }),
      expect.objectContaining({ accountCode: defaultCodeFor('EXPENSE.RECON_DIFF' as never), credit: 250 }),
    ])
  })

  it.each([['finance-1', 'counted'], ['bursar-2', 'witnessed']])('refuses %s, who %s it', async (uid, word) => {
    const sent = await short()
    const refused = await err(approveCashCount(sent.id, undefined, uid, 'high_rank'))
    expect(refused).toMatchObject({ code: 'SEGREGATION_VIOLATION', status: 403 })
    expect(refused!.message).toContain(word)
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('refuses when the books changed since the count, and posts nothing', async () => {
    const sent = await short()
    h.books = '98500.00'
    const refused = await err(approveCashCount(sent.id, undefined, 'head-1', 'high_rank'))
    expect(refused).toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(refused!.message).toContain('100000.00 then and say 98500.00 now')
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(h.counts.get(sent.id)!.status).toBe('IN_REVIEW')
  })

  it('reads the books for the day of the count, not the day of the approval', async () => {
    const sent = await short()
    h.balanceAt.mockClear()
    await approveCashCount(sent.id, undefined, 'head-1', 'high_rank', { now: new Date('2026-12-21T08:00:00Z') })
    expect(h.balanceAt).toHaveBeenCalledWith(h.tx, 'coa-box', '2026-12-16')
  })

  it('refuses a second approval', async () => {
    const sent = await short()
    await approveCashCount(sent.id, undefined, 'head-1', 'high_rank')
    expect(await err(approveCashCount(sent.id, undefined, 'head-1', 'high_rank'))).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
  })

  it('refuses to approve a count that agreed', async () => {
    const even = await count('100000')
    expect(await err(approveCashCount(even.id, undefined, 'head-1', 'high_rank'))).toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('fails with a conflict when the row moved under it', async () => {
    const sent = await short()
    ;(h.tx as Row).cashCount.updateMany.mockResolvedValueOnce({ count: 0 })
    expect(await err(approveCashCount(sent.id, undefined, 'head-1', 'high_rank'))).toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('says so when the count does not exist', async () => {
    expect(await err(approveCashCount('missing', undefined, 'head-1', 'high_rank'))).toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })
})

describe('rejecting and withdrawing', () => {
  it('High Rank rejects with a reason and nothing is posted', async () => {
    const sent = await short()
    const view = await rejectCashCount(sent.id, 'Count it again with me', 'head-1', 'high_rank', { now: NOW })
    expect(view).toMatchObject({ status: 'REJECTED', closedReason: 'Count it again with me', closedByName: 'Peter Mwale' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('the counter cannot reject their own count', async () => {
    const sent = await short()
    expect(await err(rejectCashCount(sent.id, 'no', 'finance-1', 'admin'))).toBeDefined()
    expect(await err(rejectCashCount(sent.id, 'not right', 'finance-1', 'admin'))).toMatchObject({ code: 'SEGREGATION_VIOLATION' })
  })

  it('only the person who counted can withdraw it', async () => {
    const sent = await short()
    expect(await err(cancelCashCount(sent.id, 'Not mine', 'bursar-2', 'finance'))).toMatchObject({ code: 'SEGREGATION_VIOLATION', status: 403 })
    expect((await cancelCashCount(sent.id, 'Missed an envelope', 'finance-1', 'finance')).status).toBe('CANCELLED')
  })

  it('needs a real reason', async () => {
    const sent = await short()
    expect(await err(rejectCashCount(sent.id, '  ', 'head-1', 'high_rank'))).toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('a decided count cannot be decided again', async () => {
    const sent = await short()
    await cancelCashCount(sent.id, 'Missed an envelope', 'finance-1', 'finance')
    expect(await err(rejectCashCount(sent.id, 'too late', 'head-1', 'high_rank'))).toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('the box can be counted again after a rejection', async () => {
    const sent = await short()
    await rejectCashCount(sent.id, 'Count it again', 'head-1', 'high_rank')
    expect((await count('100000')).countNumber).toBe('CC-2026-002')
  })
})

describe('reading', () => {
  it('formats the number', () => {
    expect(formatCountNumber(2027, 42)).toBe('CC-2027-042')
  })

  it('lists with names, and reads one', async () => {
    const sent = await short()
    expect((await listCashCounts({ page: 1, pageSize: 25 })).rows[0]).toMatchObject({ id: sent.id, witnessName: 'Mercy Phiri' })
    expect((await getCashCount(sent.id)).countNumber).toBe('CC-2026-001')
    expect(await err(getCashCount('missing'))).toBeInstanceOf(FinancialError)
  })

  it('offers cash boxes with what the books say, and staff other than the person asking as witnesses', async () => {
    const options = await cashCountOptions('finance-1', NOW)
    expect(options.accounts).toEqual([{ id: 'box', displayName: 'Bursar cash box', accountNumberMasked: null, bookBalance: '100000.00' }])
    expect(options.witnesses).toEqual([{ uid: 'bursar-2', name: 'Mercy Phiri' }])
    expect((h.tx as Row).staffProfile.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'ACTIVE', uid: { not: 'finance-1' } } }))
  })
})
