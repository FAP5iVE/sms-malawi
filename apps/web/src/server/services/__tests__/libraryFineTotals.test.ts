/**
 * libraryFineTotals.test.ts
 * Finance Hardening Plan P6-01 (SM-12, INV-12).
 *
 * With PARTIALLY_PAID and CANCELLED, "pending" is no longer "owed". What is owed is amount - amountPaid on a PENDING
 * or PARTIALLY_PAID fine; money received counts whatever the status; a cancelled fine counts for nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    book: { aggregate: vi.fn() },
    borrowing: { count: vi.fn() },
    digitalResource: { count: vi.fn() },
    libraryFine: { findMany: vi.fn(), groupBy: vi.fn(), count: vi.fn(), aggregate: vi.fn() },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}))
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }))
vi.mock('@/lib/storage', () => ({ getSignedViewUrl: vi.fn() }))
vi.mock('../digitalViewRecorder', () => ({ recordDigitalResourceView: vi.fn() }))
vi.mock('@/server/services/algoliaService', () => ({ indexBook: vi.fn(), updateBook: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ get: vi.fn(async () => 100), isFinanceV2: vi.fn(async () => false) }))
vi.mock('@/server/services/notificationFeedService', () => ({ pushToFeed: vi.fn() }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: vi.fn() }))

import { fineOutstanding, OPEN_FINE_STATUSES } from '@shared/schemas/finance'
import { getLibraryStats } from '../libraryService'
import { getLibraryFines } from '../analytics/libraryAnalytics'

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.book.aggregate.mockResolvedValue({ _sum: { totalCopies: 10 } })
  prismaMock.borrowing.count.mockResolvedValue(0)
  prismaMock.digitalResource.count.mockResolvedValue(0)
})

describe('what is owed on a fine', () => {
  it('is the unpaid part of a pending or part-paid fine', () => {
    expect(fineOutstanding({ status: 'PENDING', amount: '1500.00', amountPaid: '0.00' })).toBe(1500)
    expect(fineOutstanding({ status: 'PARTIALLY_PAID', amount: 1000.3, amountPaid: 1000.2 })).toBe(0.1)
  })

  it('is nothing once paid, waived or cancelled', () => {
    for (const status of ['PAID', 'WAIVED', 'CANCELLED']) {
      expect(fineOutstanding({ status, amount: 1500, amountPaid: 0 })).toBe(0)
    }
    expect(OPEN_FINE_STATUSES).toEqual(['PENDING', 'PARTIALLY_PAID'])
  })
})

describe('library summary', () => {
  it('counts part-paid fines as pending, for their unpaid part only', async () => {
    prismaMock.libraryFine.count.mockResolvedValue(3)
    prismaMock.libraryFine.aggregate.mockResolvedValue({ _sum: { amount: '2500.00', amountPaid: '400.00' } })
    const stats = await getLibraryStats()
    expect(stats).toMatchObject({ pendingFines: 3, pendingFinesAmount: 2100 })
    const where = { status: { in: ['PENDING', 'PARTIALLY_PAID'] } }
    expect(prismaMock.libraryFine.count).toHaveBeenCalledWith({ where })
    expect(prismaMock.libraryFine.aggregate).toHaveBeenCalledWith({ where, _sum: { amount: true, amountPaid: true } })
  })
})

describe('fine report', () => {
  it('splits every status into received, waived and still owed; cancelled counts for nothing', async () => {
    prismaMock.libraryFine.findMany.mockResolvedValue([])
    const group = (status: string, n: number, amount: number, amountPaid: number) =>
      ({ status, _count: { _all: n }, _sum: { amount, amountPaid } })
    prismaMock.libraryFine.groupBy.mockResolvedValue([
      group('PENDING', 2, 1000, 0),
      group('PARTIALLY_PAID', 1, 500, 200),
      group('PAID', 4, 800, 800),
      group('WAIVED', 1, 300, 100),
      group('CANCELLED', 1, 9999, 0),
    ])
    const r = await getLibraryFines(3)
    expect(r).toMatchObject({ pendingCount: 3, pendingAmount: 1300, paidAmount: 1100, waivedAmount: 200 })
    expect(r.collectionRate).toBeCloseTo(42.3, 1)
  })
})
