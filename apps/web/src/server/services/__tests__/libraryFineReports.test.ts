/**
 * libraryFineReports.test.ts
 * Finance Hardening Plan P6-04 (D-07; spec Part 4 §9.4 point 3 and §9.6).
 *
 * HR sees what a staff member still owes before exit or the end of a contract: it informs, it never deducts. The fine
 * reports give Finance the receivable ageing (tied to account 1110), what was collected by account, method and payer
 * type, what was waived and by whom, who owes the most, and who assessed, collected and approved each fine.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    staffProfile:       { findUnique: vi.fn(), findMany: vi.fn() },
    student:            { findMany: vi.fn() },
    libraryFine:        { findMany: vi.fn() },
    libraryFinePayment: { findMany: vi.fn() },
    fineWaiverRequest:  { findMany: vi.fn() },
    chartOfAccount:     { findUnique: vi.fn() },
    $transaction:       vi.fn(),
  },
}))
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true), get: vi.fn() }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: vi.fn(), reverseAndPost: vi.fn() }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen: vi.fn() }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: vi.fn(), logAfterCommit: vi.fn() }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn() }))
vi.mock('@/server/services/accountMappingService', () => ({
  createMappingResolver: () => ({ code: async (key: string) => (key === 'AR.FINE' ? '1110' : '4300') }),
}))

import { getStaffClearance, getFineReports, ageFines, groupCollected } from '../libraryFinePaymentService'

const DAY = 86_400_000
const ASOF = new Date('2027-06-30T12:00:00Z')
const daysAgo = (n: number) => new Date(ASOF.getTime() - n * DAY)

beforeEach(() => {
  vi.clearAllMocks()
})

// ───────────────────────────────────────────────────────────────────────────
describe('getStaffClearance: HR sees what a staff member still owes', () => {
  const staff = { id: 'staff-1', firstName: 'Grace', lastName: 'Banda' }
  const open = (over: Record<string, unknown> = {}) => ({
    id: 'f1', fineNumber: 'LFN-2027-0001', bookTitle: 'Atlas', kind: 'LOST', amount: '9000.00', amountPaid: '2000.00',
    status: 'PARTIALLY_PAID', createdAt: new Date('2027-03-01T08:00:00Z'), waiverRequests: [], ...over,
  })

  it('lists the open fines with what is left on each and the total, and says the person is not cleared', async () => {
    prismaMock.staffProfile.findUnique.mockResolvedValue(staff)
    prismaMock.libraryFine.findMany.mockResolvedValue([
      open(),
      open({ id: 'f2', fineNumber: 'LFN-2027-0002', amount: '500.00', amountPaid: '0.00', status: 'PENDING', kind: 'LATE' }),
    ])
    const out = await getStaffClearance('staff-1')
    expect(out).toMatchObject({ staffId: 'staff-1', staffName: 'Grace Banda', cleared: false, totalOutstanding: 7500 })
    expect(out.openFines.map((f) => [f.fineNumber, f.outstanding])).toEqual([['LFN-2027-0001', 7000], ['LFN-2027-0002', 500]])
  })

  it('asks only for the open states of this staff member: paid, waived and cancelled fines never appear', async () => {
    prismaMock.staffProfile.findUnique.mockResolvedValue(staff)
    prismaMock.libraryFine.findMany.mockResolvedValue([])
    await getStaffClearance('staff-1')
    const where = prismaMock.libraryFine.findMany.mock.calls[0]![0].where
    expect(where).toEqual({ staffId: 'staff-1', status: { in: ['PENDING', 'PARTIALLY_PAID'] } })
  })

  it('is cleared, with a zero total, when nothing is open', async () => {
    prismaMock.staffProfile.findUnique.mockResolvedValue(staff)
    prismaMock.libraryFine.findMany.mockResolvedValue([])
    expect(await getStaffClearance('staff-1')).toMatchObject({ cleared: true, totalOutstanding: 0, openFines: [] })
  })

  it('tells HR when a waiver or cancellation is already waiting on a fine', async () => {
    prismaMock.staffProfile.findUnique.mockResolvedValue(staff)
    prismaMock.libraryFine.findMany.mockResolvedValue([open({ waiverRequests: [{ id: 'w1', requestKind: 'WAIVER' }] })])
    const out = await getStaffClearance('staff-1')
    expect(out.openFines[0]).toMatchObject({ requestPending: 'WAIVER' })
  })

  it('refuses an unknown staff id with 404 and reads no fines', async () => {
    prismaMock.staffProfile.findUnique.mockResolvedValue(null)
    await expect(getStaffClearance('nope')).rejects.toMatchObject({ status: 404 })
    expect(prismaMock.libraryFine.findMany).not.toHaveBeenCalled()
  })

  it('only reads: it starts no transaction and changes nothing', async () => {
    prismaMock.staffProfile.findUnique.mockResolvedValue(staff)
    prismaMock.libraryFine.findMany.mockResolvedValue([open()])
    await getStaffClearance('staff-1')
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
  })
})

// ───────────────────────────────────────────────────────────────────────────
describe('ageFines: the receivable ageing', () => {
  const f = (days: number, amount: string, paid = '0.00', over: Record<string, unknown> = {}) =>
    ({ amount, amountPaid: paid, accruedAt: daysAgo(days), ...over })

  it('puts each balance in 0-30, 31-60, 61-90 or over 90 days from the day it was booked as owed', () => {
    const out = ageFines([f(0, '100.00'), f(30, '200.00'), f(31, '300.00'), f(60, '400.00'), f(61, '500.00'), f(90, '600.00'), f(91, '700.00')], ASOF)
    expect(out.buckets.map((b) => [b.key, b.count, b.amount])).toEqual([
      ['0-30', 2, 300], ['31-60', 2, 700], ['61-90', 2, 1100], ['90+', 1, 700],
    ])
    expect(out.booked).toBe(2800)
  })

  it('ages only what is left on a part-paid fine', () => {
    const out = ageFines([f(10, '1500.00', '500.00')], ASOF)
    expect(out.buckets[0]).toMatchObject({ key: '0-30', amount: 1000 })
  })

  it('keeps a fine written before accrual out of the buckets and reports it as not booked, so the ledger tie is honest', () => {
    const out = ageFines([f(10, '100.00'), { amount: '250.00', amountPaid: '50.00', accruedAt: null }], ASOF)
    expect(out.booked).toBe(100)
    expect(out.unbooked).toBe(200)
    expect(out.unbookedCount).toBe(1)
  })

  it('treats a booking date in the future as brand new', () => {
    expect(ageFines([f(-3, '100.00')], ASOF).buckets[0]).toMatchObject({ key: '0-30', count: 1 })
  })

  it('adds money exactly: three amounts of 0.10 make 0.30', () => {
    expect(ageFines([f(1, '0.10'), f(1, '0.10'), f(1, '0.10')], ASOF).booked).toBe(0.3)
  })

  it('returns four empty buckets when nothing is open', () => {
    const out = ageFines([], ASOF)
    expect(out.buckets.map((b) => b.count)).toEqual([0, 0, 0, 0])
    expect(out).toMatchObject({ booked: 0, unbooked: 0 })
  })
})

// ───────────────────────────────────────────────────────────────────────────
describe('groupCollected: what came in, by account, method and payer type', () => {
  const p = (amount: string, method: string, accountId: string, accountName: string, student: boolean) =>
    ({ amount, method, financialAccountId: accountId, financialAccount: { displayName: accountName }, fine: student ? { studentId: 's1', staffId: null } : { studentId: null, staffId: 'st1' } })

  it('totals each way, largest first, and every way adds up to the same total', () => {
    const out = groupCollected([
      p('500.00', 'CASH', 'fa-cash', 'Counter cash', true),
      p('1500.00', 'AIRTEL_MONEY', 'fa-air', 'Airtel (Fines)', false),
      p('250.00', 'CASH', 'fa-cash', 'Counter cash', false),
    ])
    expect(out.total).toBe(2250)
    expect(out.byAccount).toEqual([
      { key: 'fa-air', label: 'Airtel (Fines)', count: 1, amount: 1500 },
      { key: 'fa-cash', label: 'Counter cash', count: 2, amount: 750 },
    ])
    expect(out.byMethod.map((r) => [r.key, r.amount])).toEqual([['AIRTEL_MONEY', 1500], ['CASH', 750]])
    expect(out.byPayerType.map((r) => [r.key, r.amount])).toEqual([['STAFF', 1750], ['STUDENT', 500]])
    for (const rows of [out.byAccount, out.byMethod, out.byPayerType]) {
      expect(rows.reduce((s, r) => s + r.amount, 0)).toBe(2250)
    }
  })

  it('is empty for no payments', () => {
    expect(groupCollected([])).toEqual({ total: 0, byAccount: [], byMethod: [], byPayerType: [] })
  })
})

// ───────────────────────────────────────────────────────────────────────────
describe('getFineReports: the whole report', () => {
  beforeEach(() => {
    prismaMock.libraryFine.findMany.mockImplementation(async (args: { where: { status?: unknown } }) => {
      // First call: open fines (ageing, by staff). Second call: fines raised in the period (oversight).
      if (args.where.status) {
        return [
          { id: 'f1', fineNumber: 'LFN-1', studentId: null, staffId: 'st1', amount: '1000.00', amountPaid: '0.00', accruedAt: daysAgo(40), status: 'PENDING' },
          { id: 'f2', fineNumber: 'LFN-2', studentId: 's1',  staffId: null,  amount: '600.00',  amountPaid: '100.00', accruedAt: daysAgo(5),  status: 'PARTIALLY_PAID' },
        ]
      }
      return [{
        id: 'f1', fineNumber: 'LFN-1', studentId: null, staffId: 'st1', bookTitle: 'Atlas', amount: '1000.00', markedByUid: 'lib-1', status: 'PENDING',
        createdAt: daysAgo(40), payments: [{ receivedByUid: 'fin-1', status: 'RECORDED' }], waiverRequests: [{ reviewedByUid: 'hr-1', status: 'APPROVED' }],
      }]
    })
    prismaMock.libraryFinePayment.findMany.mockResolvedValue([
      { amount: '300.00', method: 'CASH', financialAccountId: 'fa-cash', financialAccount: { displayName: 'Counter cash' }, fine: { studentId: 's1', staffId: null } },
    ])
    prismaMock.fineWaiverRequest.findMany.mockResolvedValue([{
      id: 'w1', approvedAmount: '400.00', reason: 'Hardship', reviewedByUid: 'hr-1', reviewedAt: daysAgo(2), requestedByUid: 'lib-1',
      fine: { fineNumber: 'LFN-3', studentId: 's1', staffId: null, bookTitle: 'Atlas' },
    }])
    prismaMock.staffProfile.findMany.mockImplementation(async (args: { where: { uid?: unknown; id?: unknown } }) =>
      args.where.uid
        ? [{ uid: 'lib-1', firstName: 'Lena', lastName: 'Phiri' }, { uid: 'fin-1', firstName: 'Fred', lastName: 'Moyo' }, { uid: 'hr-1', firstName: 'Hope', lastName: 'Kalua' }]
        : [{ id: 'st1', firstName: 'Grace', lastName: 'Banda' }])
    prismaMock.student.findMany.mockResolvedValue([{ id: 's1', firstName: 'Tiwonge', lastName: 'Mwale' }])
    prismaMock.chartOfAccount.findUnique.mockResolvedValue({ code: '1110', balance: '1500.00' })
  })

  const run = () => getFineReports({ from: new Date('2027-06-01T00:00:00Z'), to: new Date('2027-06-30T23:59:59Z') }, ASOF)

  it('ties the booked ageing to account 1110 and shows the difference', async () => {
    const out = await run()
    expect(prismaMock.chartOfAccount.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { code: '1110' } }))
    expect(out.ageing.booked).toBe(1500)
    expect(out.ageing.ledgerBalance).toBe(1500)
    expect(out.ageing.difference).toBe(0)
  })

  it('shows a difference when the ledger and the fines disagree', async () => {
    prismaMock.chartOfAccount.findUnique.mockResolvedValue({ code: '1110', balance: '1200.00' })
    expect((await run()).ageing.difference).toBe(-300)
  })

  it('counts only recorded payments of the period, never reversed ones', async () => {
    await run()
    const where = prismaMock.libraryFinePayment.findMany.mock.calls[0]![0].where
    expect(where.status).toBe('RECORDED')
    expect(where.paidAt).toEqual({ gte: new Date('2027-06-01T00:00:00Z'), lte: new Date('2027-06-30T23:59:59Z') })
  })

  it('lists approved waivers (not cancellations) with the amount cleared and the approver by name', async () => {
    const out = await run()
    const where = prismaMock.fineWaiverRequest.findMany.mock.calls[0]![0].where
    expect(where).toMatchObject({ status: 'APPROVED', requestKind: 'WAIVER' })
    expect(out.waived.total).toBe(400)
    expect(out.waived.rows[0]).toMatchObject({ fineNumber: 'LFN-3', borrowerName: 'Tiwonge Mwale', amount: 400, approvedBy: 'Hope Kalua', reason: 'Hardship' })
  })

  it('lists who owes most, by staff member, for HR clearance', async () => {
    const out = await run()
    expect(out.outstandingByStaff).toEqual([{ staffId: 'st1', staffName: 'Grace Banda', openFines: 1, outstanding: 1000 }])
  })

  it('names the assessor, the collectors and the approver of each fine, so one person doing all three stands out', async () => {
    const out = await run()
    expect(out.oversight[0]).toMatchObject({ fineNumber: 'LFN-1', assessedBy: 'Lena Phiri', collectedBy: ['Fred Moyo'], approvedBy: ['Hope Kalua'] })
  })

  it('reads only: it starts no transaction', async () => {
    await run()
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
  })

  it('answers with no ledger figure when the receivable account cannot be read', async () => {
    prismaMock.chartOfAccount.findUnique.mockResolvedValue(null)
    const out = await run()
    expect(out.ageing.ledgerBalance).toBeNull()
    expect(out.ageing.difference).toBeNull()
  })
})
