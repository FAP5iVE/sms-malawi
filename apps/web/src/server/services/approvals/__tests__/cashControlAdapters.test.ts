/**
 * apps/web/src/server/services/approvals/__tests__/cashControlAdapters.test.ts
 *
 * [PLAN]: Finance Hardening Plan P7-03. The Approvals inbox entry for a bank reconciliation sent for sign-off: what the
 *   approver is shown, how each stored state reads in the inbox, and which service decision each button reaches.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const signOff = vi.hoisted(() => ({ approveReconciliation: vi.fn(), rejectReconciliation: vi.fn(), cancelReconciliation: vi.fn() }))
const db = vi.hoisted(() => ({ findMany: vi.fn(), groupBy: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {}, PrismaClient: class {} }))
vi.mock('@/server/services/reconciliationSignOffService', () => signOff)
vi.mock('@/server/services/accountTransferService', () => ({ approveTransfer: vi.fn(), rejectTransfer: vi.fn(), cancelTransfer: vi.fn() }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    reconciliation: db,
    accountTransfer: { findMany: vi.fn(async () => []), groupBy: vi.fn(async () => []) },
    staffProfile: {
      findMany: vi.fn(async () => [
        { uid: 'f1', firstName: 'Grace', lastName: 'Banda' }, { uid: 'h1', firstName: 'Peter', lastName: 'Mwale' },
      ]),
    },
    student: { findMany: vi.fn(async () => []) },
  },
}))

import { reconciliationAdapter } from '../cashControlAdapters'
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
