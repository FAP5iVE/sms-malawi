/**
 * libraryFineAssessment.test.ts
 * Finance Hardening Plan P6-01 (M10; PR-23, PR-25).
 *
 * A fine is numbered when it is raised. With finance.v2.fines on it is also booked as money owed to the school, and
 * whatever settles it afterwards must then credit that receivable. A fine raised before (or with the flag off) keeps
 * the old booking: revenue when it is paid, nothing when it is waived.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { tx, prismaMock, flags, recordAndPost, recordFinancial, nextNumber } = vi.hoisted(() => {
  const tx = {
    libraryFine: { create: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), updateMany: vi.fn() },
    fineWaiverRequest: { findUnique: vi.fn(), updateMany: vi.fn() },
    student: { findUnique: vi.fn() },
    staffProfile: { findUnique: vi.fn() },
    $queryRaw: vi.fn(async () => []),
  }
  return {
    tx,
    prismaMock: { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) },
    flags: { fines: false, permissions: false } as Record<string, boolean>,
    recordAndPost: vi.fn(async () => ({ transactionId: 'ft-1', transactionNumber: 'TXN-1', journalEntryId: 'je-1' })),
    recordFinancial: vi.fn(),
    nextNumber: vi.fn(async () => 7),
  }
})
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async (m: string) => flags[m] === true) }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial, logAfterCommit: vi.fn() }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber }))
vi.mock('@/server/services/accountMappingService', () => ({
  createMappingResolver: () => ({
    code: async (key: string) => ({
      'AR.FINE': '1110', 'REVENUE.LIBRARY_FINE': '4300', 'CONTRA.FINE_WAIVER': '4910', 'ASSET.LEGACY_CASH': '1000',
    })[key],
  }),
}))

import { assessFine, payLibraryFine, approveFineWaiver } from '../libraryWorkflowService'
import { CreateLibraryFineSchema } from '@shared/schemas/finance'

type Plan = { reference: string; lines: Array<{ accountCode: string; debit?: number; credit?: number }> }
type Event = { type: string; sourceType: string; sourceId: string; eventKey: string; direction: string; partyType?: string; partyId?: string }
const posted = (i = 0) => {
  const [, event, plan] = recordAndPost.mock.calls[i] as unknown as [unknown, Event, Plan]
  return { event, plan }
}
const sides = (plan: Plan) => ({
  debit: plan.lines.filter((l) => l.debit).map((l) => [l.accountCode, l.debit]),
  credit: plan.lines.filter((l) => l.credit).map((l) => [l.accountCode, l.credit]),
})

const input = { studentId: 'stu1', bookTitle: 'Atlas', amount: 1500, reason: 'Torn page', kind: 'DAMAGED' as const }

beforeEach(() => {
  vi.clearAllMocks()
  flags.fines = false
  flags.permissions = false
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-03-10T08:00:00Z'))
  tx.libraryFine.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'fine-1', ...data }))
  tx.student.findUnique.mockResolvedValue({ id: 'stu1' })
  // Each sign-in is its own staff member, so the assessor and the approver are different people (I-431).
  tx.staffProfile.findUnique.mockImplementation(async ({ where }: { where: { uid?: string } }) => ({ id: where.uid ? `stf-${where.uid}` : 'stf1' }))
  tx.libraryFine.updateMany.mockResolvedValue({ count: 1 })
  tx.fineWaiverRequest.updateMany.mockResolvedValue({ count: 1 })
})

describe('assessFine — numbering', () => {
  it('numbers the fine from the LFN counter of the school year it is raised in', async () => {
    const fine = await assessFine(input, 'lib-1', 'library')
    expect(nextNumber).toHaveBeenCalledWith(tx, 'LFN', '2027')
    expect(fine.fineNumber).toBe('LFN-2027-0007')
    expect(recordFinancial).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'library.fine_applied', entityId: 'fine-1' }))
  })

  it('uses the Malawi day: late on 31 December UTC is already the new year', async () => {
    vi.setSystemTime(new Date('2026-12-31T22:30:00Z'))
    const fine = await assessFine(input, 'lib-1', 'library')
    expect(fine.fineNumber).toBe('LFN-2027-0007')
  })

  it('refuses a borrower who does not exist, before writing anything', async () => {
    tx.student.findUnique.mockResolvedValue(null)
    await expect(assessFine(input, 'lib-1', 'library')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    expect(tx.libraryFine.create).not.toHaveBeenCalled()
  })

  it('the request names a student or a staff member, never both', () => {
    expect(CreateLibraryFineSchema.safeParse({ ...input, staffId: 'stf1' }).success).toBe(false)
    expect(CreateLibraryFineSchema.safeParse(input).success).toBe(true)
    expect(CreateLibraryFineSchema.safeParse({ ...input, studentId: null, staffId: 'stf1' }).success).toBe(true)
  })
})

describe('assessFine — PR-23', () => {
  it('flag off: the fine is not booked', async () => {
    const fine = await assessFine(input, 'lib-1', 'library')
    expect(recordAndPost).not.toHaveBeenCalled()
    expect(fine.accruedAt).toBeUndefined()
  })

  it('flag on: Dr 1110 receivable / Cr 4300 revenue, under the fine number, with no cash moving', async () => {
    flags.fines = true
    const fine = await assessFine(input, 'lib-1', 'library')

    expect(fine.accruedAt).toEqual(new Date('2027-03-10T08:00:00Z'))
    const { event, plan } = posted()
    expect(event).toMatchObject({
      type: 'LIBRARY_FINE_ASSESSMENT', sourceType: 'LIBRARY_FINE', sourceId: 'fine-1', eventKey: 'ASSESSMENT',
      direction: 'NONE', partyType: 'STUDENT', partyId: 'stu1',
    })
    expect(plan.reference).toBe('LFN-2027-0007')
    expect(sides(plan)).toEqual({ debit: [['1110', 1500]], credit: [['4300', 1500]] })
    expect(recordFinancial.mock.invocationCallOrder[0]!).toBeGreaterThan(recordAndPost.mock.invocationCallOrder[0]!)
  })

  it('flag on, staff borrower: the party is the staff member', async () => {
    flags.fines = true
    await assessFine({ ...input, studentId: null, staffId: 'stf1' }, 'lib-1', 'library')
    expect(posted().event).toMatchObject({ partyType: 'STAFF', partyId: 'stf1' })
  })

  it('flag on, amount zero: numbered but nothing to book', async () => {
    flags.fines = true
    const fine = await assessFine({ ...input, amount: 0 }, 'lib-1', 'library')
    expect(recordAndPost).not.toHaveBeenCalled()
    expect(fine.accruedAt).toBeUndefined()
  })
})

const stored = (over: Record<string, unknown> = {}) => ({
  id: 'fine-1', fineNumber: 'LFN-2027-0007', studentId: 'stu1', staffId: null, bookTitle: 'Atlas', reason: 'late',
  amount: 1500, amountPaid: 0, status: 'PENDING', markedByUid: 'lib-1', accruedAt: null, ...over,
})

describe('settling a fine that was booked when it was raised', () => {
  it('payment credits the receivable, not revenue a second time', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(stored({ accruedAt: new Date('2027-03-01') }))
    tx.libraryFine.findUniqueOrThrow.mockResolvedValue(stored({ status: 'PAID' }))
    await payLibraryFine('fine-1', 'fin-1', 'finance')

    expect(sides(posted().plan)).toEqual({ debit: [['1000', 1500]], credit: [['1110', 1500]] })
    expect(tx.libraryFine.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'fine-1', status: 'PENDING' },
      data: expect.objectContaining({ status: 'PAID', amountPaid: 1500 }),
    }))
  })

  it('payment of an older fine still credits revenue', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(stored())
    tx.libraryFine.findUniqueOrThrow.mockResolvedValue(stored({ status: 'PAID' }))
    await payLibraryFine('fine-1', 'fin-1', 'finance')
    expect(sides(posted().plan)).toEqual({ debit: [['1000', 1500]], credit: [['4300', 1500]] })
  })

  it('waiver posts PR-25: Dr 4910 waivers / Cr 1110 receivable, and links the request to the fine', async () => {
    tx.fineWaiverRequest.findUnique.mockResolvedValue({ id: 'w1', fineId: 'fine-1', status: 'PENDING', requestedByUid: 'lib-2', reason: 'Hardship' })
    tx.libraryFine.findUnique.mockResolvedValue(stored({ accruedAt: new Date('2027-03-01') }))
    await approveFineWaiver('w1', 'boss-1')

    const { event, plan } = posted()
    expect(event).toMatchObject({ type: 'LIBRARY_FINE_WAIVER', sourceId: 'fine-1', eventKey: 'WAIVER', direction: 'NONE' })
    expect(plan.reference).toBe('LFN-2027-0007-W')
    expect(sides(plan)).toEqual({ debit: [['4910', 1500]], credit: [['1110', 1500]] })
    expect(tx.libraryFine.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'WAIVED', waiverRequestId: 'w1' }),
    }))
  })

  it('waiver of an older fine posts nothing, as before', async () => {
    tx.fineWaiverRequest.findUnique.mockResolvedValue({ id: 'w1', fineId: 'fine-1', status: 'PENDING', requestedByUid: 'lib-2', reason: 'Hardship' })
    tx.libraryFine.findUnique.mockResolvedValue(stored())
    await approveFineWaiver('w1', 'boss-1')
    expect(recordAndPost).not.toHaveBeenCalled()
  })
})
