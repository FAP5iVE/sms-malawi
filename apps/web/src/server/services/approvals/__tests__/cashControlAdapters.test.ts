/**
 * apps/web/src/server/services/approvals/__tests__/cashControlAdapters.test.ts
 *
 * [PLAN]: Finance Hardening Plan P7-03. The Approvals inbox entry for a bank reconciliation sent for sign-off: what the
 *   approver is shown, how each stored state reads in the inbox, and which service decision each button reaches.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const signOff = vi.hoisted(() => ({ approveReconciliation: vi.fn(), rejectReconciliation: vi.fn(), cancelReconciliation: vi.fn() }))
const db = vi.hoisted(() => ({ findMany: vi.fn(), groupBy: vi.fn() }))
const counts = vi.hoisted(() => ({ approveCashCount: vi.fn(), rejectCashCount: vi.fn(), cancelCashCount: vi.fn() }))
const countDb = vi.hoisted(() => ({ findMany: vi.fn(), groupBy: vi.fn() }))
vi.mock('@/server/services/cashCountService', () => counts)

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {}, PrismaClient: class {} }))
vi.mock('@/server/services/reconciliationSignOffService', () => signOff)
vi.mock('@/server/services/accountTransferService', () => ({ approveTransfer: vi.fn(), rejectTransfer: vi.fn(), cancelTransfer: vi.fn() }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    reconciliation: db,
    cashCount: countDb,
    accountTransfer: { findMany: vi.fn(async () => []), groupBy: vi.fn(async () => []) },
    staffProfile: {
      findMany: vi.fn(async () => [
        { uid: 'f1', firstName: 'Grace', lastName: 'Banda' }, { uid: 'h1', firstName: 'Peter', lastName: 'Mwale' },
      ]),
    },
    student: { findMany: vi.fn(async () => []) },
  },
}))

import { cashCountAdapter, reconciliationAdapter } from '../cashControlAdapters'
import { APPROVAL_SOURCES, APPROVAL_SOURCE_META } from '@shared/constants/approvals'

const row = (over: Record<string, unknown> = {}) => ({
  id: 'rec1', reconciliationNumber: 'REC-2026-001', financialAccountId: 'bank', statementImportId: 'imp1', periodEnd: new Date('2026-11-30T00:00:00Z'),
  statementClosingBalance: '150000.00', ledgerBalance: '149000.00', adjustedDifference: '1000.00', differenceReason: 'Interest the bank credited',
  status: 'IN_REVIEW', preparedByUid: 'f1', preparedAt: new Date('2026-12-01T08:00:00Z'), reviewedByUid: null, reviewedAt: null, reviewNote: null,
  closedByUid: null, closedAt: null, closedReason: null, financialAccount: { displayName: 'National Bank' }, statementImport: { fileName: 'nov.csv' }, ...over,
})
const actor = { uid: 'h1', role: 'high_rank' as const }

beforeEach(() => vi.clearAllMocks())

describe('bank reconciliation approvals', () => {
  it('is a source in the hub, for High Rank, never decided by the person who sent it', () => {
    expect(APPROVAL_SOURCES).toContain('reconciliation')
    expect(APPROVAL_SOURCE_META.reconciliation).toMatchObject({
      typeLabel: 'Bank reconciliation', approve: { roles: ['admin', 'high_rank'], financeGate: 'reconciliation.approve' },
      requesterCanCancel: true, blockSelfReview: true, href: '/finances?tab=reconciliation', reasonRequired: true,
    })
  })

  it('shows what is being approved: account, statement, both balances and the difference with its reason', async () => {
    db.findMany.mockResolvedValue([row()])
    const [item] = await reconciliationAdapter.get('rec1').then((i) => [i!])
    expect(item).toMatchObject({
      key: 'reconciliation:rec1', title: 'Reconciliation REC-2026-001 — National Bank', status: 'PENDING', sourceStatus: 'IN_REVIEW',
      requester: { uid: 'f1', name: 'Grace Banda' }, amount: 1000, typeLabel: 'Bank reconciliation',
    })
    expect(item.summary).toMatch(/Difference of .*1,000.* to write off/)
    expect(item.details).toEqual(expect.arrayContaining([
      { label: 'Account', value: 'National Bank' },
      { label: 'Statement', value: 'nov.csv' },
      { label: 'Reason for the difference', value: 'Interest the bank credited' },
      { label: 'Progress', value: 'Waiting for approval' },
    ]))
  })

  it('says the two sides agree when there is no difference', async () => {
    db.findMany.mockResolvedValue([row({ adjustedDifference: '0.00', differenceReason: null })])
    expect((await reconciliationAdapter.get('rec1'))!.summary).toBe('Statement and books agree')
  })

  it.each([
    ['IN_REVIEW', 'PENDING'], ['LOCKED', 'APPROVED'], ['APPROVED', 'APPROVED'], ['REOPENED', 'APPROVED'],
    ['REJECTED', 'REJECTED'], ['CANCELLED', 'CANCELLED'],
  ])('reads %s as %s in the inbox', async (stored, shown) => {
    db.findMany.mockResolvedValue([row({ status: stored, reviewedByUid: 'h1', reviewedAt: new Date('2026-12-02T08:00:00Z'), reviewNote: 'Checked' })])
    const item = (await reconciliationAdapter.get('rec1'))!
    expect(item.status).toBe(shown)
    expect(item.sourceStatus).toBe(stored)
  })

  it('shows who decided it and why, and who withdrew it', async () => {
    db.findMany.mockResolvedValue([row({ status: 'LOCKED', reviewedByUid: 'h1', reviewedAt: new Date('2026-12-02T08:00:00Z'), reviewNote: 'Checked on the bank portal' })])
    expect(await reconciliationAdapter.get('rec1')).toMatchObject({ decidedBy: { uid: 'h1', name: 'Peter Mwale' }, decisionNotes: 'Checked on the bank portal' })
    db.findMany.mockResolvedValue([row({ status: 'CANCELLED', closedByUid: 'f1', closedAt: new Date('2026-12-02T09:00:00Z'), closedReason: 'Found one more line' })])
    expect(await reconciliationAdapter.get('rec1')).toMatchObject({ decidedBy: { uid: 'f1' }, decisionNotes: 'Found one more line' })
  })

  it('lists by the unified status the inbox asks for', async () => {
    db.findMany.mockResolvedValue([])
    await reconciliationAdapter.list({ statuses: ['APPROVED'], take: 10, order: 'desc' } as never)
    expect(db.findMany.mock.calls[0]![0].where.status).toEqual({ in: ['APPROVED', 'LOCKED', 'REOPENED'] })
    await reconciliationAdapter.list({ statuses: ['EXPIRED'], order: 'desc' } as never)
    expect(db.findMany).toHaveBeenCalledTimes(1)
  })

  it('counts each state under the unified status', async () => {
    db.groupBy.mockResolvedValue([{ status: 'IN_REVIEW', _count: { _all: 2 } }, { status: 'LOCKED', _count: { _all: 3 } }, { status: 'REOPENED', _count: { _all: 1 } }])
    expect(await reconciliationAdapter.counts()).toMatchObject({ PENDING: 2, APPROVED: 4 })
  })

  it('sends each button to the sign-off service, with the withdraw reason written for the inbox', async () => {
    await reconciliationAdapter.approve('rec1', actor, { notes: 'Checked' } as never)
    expect(signOff.approveReconciliation).toHaveBeenCalledWith('rec1', 'Checked', 'h1', 'high_rank')
    await reconciliationAdapter.reject('rec1', actor, { notes: 'Charges not booked' } as never)
    expect(signOff.rejectReconciliation).toHaveBeenCalledWith('rec1', 'Charges not booked', 'h1', 'high_rank')
    await reconciliationAdapter.cancel!('rec1', { uid: 'f1', role: 'finance' as never })
    expect(signOff.cancelReconciliation).toHaveBeenCalledWith('rec1', 'Withdrawn in the Approvals inbox.', 'f1', 'finance')
  })
})

describe('cash count approvals', () => {
  const countRow = (over: Record<string, unknown> = {}) => ({
    id: 'cc1', countNumber: 'CC-2026-001', financialAccountId: 'box', countDate: new Date('2026-12-16T00:00:00Z'), countedAt: new Date('2026-12-16T14:00:00Z'),
    countedAmount: '98500.00', ledgerBalance: '100000.00', variance: '-1500.00', varianceReason: 'Change given without a slip', status: 'IN_REVIEW',
    countedByUid: 'f1', witnessUid: 'h1', approvedByUid: null, approvedAt: null, approvalNote: null, closedByUid: null, closedAt: null, closedReason: null,
    financialAccount: { displayName: 'Bursar cash box' }, ...over,
  })

  it('is a source in the hub, for High Rank, never decided by the person who counted', () => {
    expect(APPROVAL_SOURCES).toContain('cash_count')
    expect(APPROVAL_SOURCE_META.cash_count).toMatchObject({
      typeLabel: 'Cash count', approve: { roles: ['admin', 'high_rank'], financeGate: 'cashCount.approve' },
      requesterCanCancel: true, blockSelfReview: true, href: '/finances?tab=cashbook', reasonRequired: true,
    })
  })

  it('shows what was counted against the books, the reason and the witness', async () => {
    countDb.findMany.mockResolvedValue([countRow()])
    const item = (await cashCountAdapter.get('cc1'))!
    expect(item).toMatchObject({
      key: 'cash_count:cc1', title: 'Cash count CC-2026-001 — Bursar cash box', status: 'PENDING', amount: 1500,
      summary: 'MWK 1,500 less in the box than the books say', requester: { uid: 'f1', name: 'Grace Banda' },
    })
    expect(item.details).toEqual(expect.arrayContaining([
      { label: 'Reason for the difference', value: 'Change given without a slip' },
      { label: 'Witness', value: 'Peter Mwale' },
    ]))
  })

  it('says when there is more in the box', async () => {
    countDb.findMany.mockResolvedValue([countRow({ variance: '250.00' })])
    expect((await cashCountAdapter.get('cc1'))!.summary).toBe('MWK 250 more in the box than the books say')
  })

  it.each([['IN_REVIEW', 'PENDING'], ['APPROVED', 'APPROVED'], ['REJECTED', 'REJECTED'], ['CANCELLED', 'CANCELLED']])('reads %s as %s in the inbox', async (stored, shown) => {
    countDb.findMany.mockResolvedValue([countRow({ status: stored })])
    expect((await cashCountAdapter.get('cc1'))!.status).toBe(shown)
  })

  it('never looks at counts that agreed', async () => {
    countDb.findMany.mockResolvedValue([])
    countDb.groupBy.mockResolvedValue([])
    await cashCountAdapter.get('cc1')
    expect(countDb.findMany.mock.calls[0]![0].where.status).toEqual({ not: 'BALANCED' })
    await cashCountAdapter.counts()
    expect(countDb.groupBy.mock.calls[0]![0].where.status).toEqual({ not: 'BALANCED' })
  })

  it('sends each button to the cash count service', async () => {
    await cashCountAdapter.approve('cc1', actor, { notes: 'Seen' } as never)
    expect(counts.approveCashCount).toHaveBeenCalledWith('cc1', 'Seen', 'h1', 'high_rank')
    await cashCountAdapter.reject('cc1', actor, { notes: 'Count again' } as never)
    expect(counts.rejectCashCount).toHaveBeenCalledWith('cc1', 'Count again', 'h1', 'high_rank')
    await cashCountAdapter.cancel!('cc1', { uid: 'f1', role: 'finance' as never })
    expect(counts.cancelCashCount).toHaveBeenCalledWith('cc1', 'Withdrawn in the Approvals inbox.', 'f1', 'finance')
  })
})
