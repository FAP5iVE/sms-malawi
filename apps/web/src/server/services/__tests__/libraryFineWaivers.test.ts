/**
 * libraryFineWaivers.test.ts
 * Finance Hardening Plan P6-03 (A1-F11, X-04, X-06; SM-12, SM-13; PR-25; SoD-07, SoD-14).
 *
 * A waiver or a cancellation is decided once, by someone other than the person who asked, the person who raised the
 * fine and the person who owes it. Approval claims the request and the fine together and clears only what is still
 * owed. A fine that was paid in the meantime cannot be waived; a fine that has money against it cannot be cancelled.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { tx, flags, recordAndPost, recordFinancial } = vi.hoisted(() => {
  const tx = {
    libraryFine: { findUnique: vi.fn(), updateMany: vi.fn() },
    fineWaiverRequest: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    staffProfile: { findUnique: vi.fn() },
    $queryRaw: vi.fn(async () => []),
  }
  return {
    tx,
    flags: { fines: true, permissions: true } as Record<string, boolean>,
    recordAndPost: vi.fn(async () => ({ transactionId: 'ft-1', transactionNumber: 'TXN-1', journalEntryId: 'je-1' })),
    recordFinancial: vi.fn(),
  }
})
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)), ...tx } }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async (m: string) => flags[m] === true) }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial, logAfterCommit: vi.fn() }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(async () => 1) }))
vi.mock('@/server/services/accountMappingService', () => ({
  createMappingResolver: () => ({
    code: async (key: string) => ({ 'AR.FINE': '1110', 'REVENUE.LIBRARY_FINE': '4300', 'CONTRA.FINE_WAIVER': '4910' })[key],
  }),
}))

import {
  approveFineWaiver, createFineWaiverRequest, withdrawFineWaiver, rejectFineWaiver,
} from '../libraryWorkflowService'

type Plan = { reference: string; lines: Array<{ accountCode: string; debit?: number; credit?: number }> }
type Event = { type: string; sourceId: string; eventKey: string; direction: string; amount: unknown }
const posted = () => {
  const [, event, plan] = recordAndPost.mock.calls[0] as unknown as [unknown, Event, Plan]
  return { event, plan }
}
const sides = (plan: Plan) => ({
  debit: plan.lines.filter((l) => l.debit).map((l) => [l.accountCode, l.debit]),
  credit: plan.lines.filter((l) => l.credit).map((l) => [l.accountCode, l.credit]),
})

const fine = (over: Record<string, unknown> = {}) => ({
  id: 'fine-1', fineNumber: 'LFN-2027-0007', studentId: 'stu1', staffId: null, bookTitle: 'Atlas', reason: 'late',
  amount: 1000, amountPaid: 0, status: 'PENDING', markedByUid: 'lib-1', accruedAt: new Date('2027-03-01'), ...over,
})
const request = (over: Record<string, unknown> = {}) => ({
  id: 'w1', fineId: 'fine-1', status: 'PENDING', requestedByUid: 'lib-2', reason: 'Hardship', requestKind: 'WAIVER', amount: 1000, ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  flags.fines = true
  flags.permissions = true
  tx.libraryFine.findUnique.mockResolvedValue(fine())
  tx.libraryFine.updateMany.mockResolvedValue({ count: 1 })
  tx.fineWaiverRequest.findUnique.mockResolvedValue(request())
  tx.fineWaiverRequest.findFirst.mockResolvedValue(null)
  tx.fineWaiverRequest.updateMany.mockResolvedValue({ count: 1 })
  tx.fineWaiverRequest.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'w-new', ...data }))
  tx.staffProfile.findUnique.mockImplementation(async ({ where }: { where: { uid: string } }) => ({ id: `sp-${where.uid}` }))
})

describe('waiver approval clears what is still owed', () => {
  it('a part-paid fine: PR-25 for the remainder only, the paid part is kept', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PARTIALLY_PAID', amountPaid: 400 }))
    await approveFineWaiver('w1', 'boss-1')

    const { event, plan } = posted()
    expect(event).toMatchObject({ type: 'LIBRARY_FINE_WAIVER', eventKey: 'WAIVER', direction: 'NONE' })
    expect(plan.reference).toBe('LFN-2027-0007-W')
    expect(sides(plan)).toEqual({ debit: [['4910', 600]], credit: [['1110', 600]] })
    const claim = tx.libraryFine.updateMany.mock.calls[0]![0] as { where: Record<string, unknown>; data: Record<string, unknown> }
    expect(claim.where).toMatchObject({ id: 'fine-1', status: { in: ['PENDING', 'PARTIALLY_PAID'] } })
    expect(claim.data).toMatchObject({ status: 'WAIVED', waiverRequestId: 'w1' })
    expect(claim.data).not.toHaveProperty('amountPaid')
  })

  it('records the amount the approval cleared on the request, not the amount first asked for', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PARTIALLY_PAID', amountPaid: 400 }))
    await approveFineWaiver('w1', 'boss-1')
    expect(tx.fineWaiverRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'w1', status: 'PENDING' },
      data: expect.objectContaining({ status: 'APPROVED', reviewedByUid: 'boss-1', approvedAmount: 600 }),
    }))
  })

  it.each(['PAID', 'WAIVED', 'CANCELLED'])('a %s fine cannot be waived, and nothing is posted', async (status) => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status, amountPaid: status === 'PAID' ? 1000 : 0 }))
    await expect(approveFineWaiver('w1', 'boss-1')).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(tx.fineWaiverRequest.updateMany).not.toHaveBeenCalled()
    expect(recordAndPost).not.toHaveBeenCalled()
  })

  it('a payment that lands between the read and the claim loses the claim: 409, nothing posted', async () => {
    tx.libraryFine.updateMany.mockResolvedValue({ count: 0 })
    await expect(approveFineWaiver('w1', 'boss-1')).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(recordAndPost).not.toHaveBeenCalled()
  })

  it('the fine is locked before anything is read or claimed', async () => {
    await approveFineWaiver('w1', 'boss-1')
    expect(tx.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(tx.libraryFine.updateMany.mock.invocationCallOrder[0]!)
  })

  it('a request already decided is refused', async () => {
    tx.fineWaiverRequest.findUnique.mockResolvedValue(request({ status: 'APPROVED' }))
    await expect(approveFineWaiver('w1', 'boss-1')).rejects.toMatchObject({ status: 409 })
  })

  it('an older fine (never booked as owed) posts nothing', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ accruedAt: null }))
    await approveFineWaiver('w1', 'boss-1')
    expect(recordAndPost).not.toHaveBeenCalled()
    expect(tx.libraryFine.updateMany).toHaveBeenCalledTimes(1)
  })

  it('audit comes last, after the posting', async () => {
    await approveFineWaiver('w1', 'boss-1')
    expect(recordFinancial.mock.invocationCallOrder[0]!).toBeGreaterThan(recordAndPost.mock.invocationCallOrder[0]!)
    expect(recordFinancial).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'library.fine_waived' }))
  })
})

describe('who may approve (SoD-07, SoD-14, requester)', () => {
  it('not the person who asked', async () => {
    await expect(approveFineWaiver('w1', 'lib-2')).rejects.toMatchObject({ status: 403 })
    expect(tx.fineWaiverRequest.updateMany).not.toHaveBeenCalled()
  })

  it('not the person who raised the fine (SoD-07)', async () => {
    await expect(approveFineWaiver('w1', 'lib-1')).rejects.toMatchObject({ status: 403, details: { rule: 'SoD-07' } })
  })

  it('not the staff member who owes it (SoD-14)', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ studentId: null, staffId: 'sp-owner' }))
    await expect(approveFineWaiver('w1', 'owner')).rejects.toMatchObject({ status: 403, details: { rule: 'SoD-14' } })
  })

  it('a third person may', async () => {
    await expect(approveFineWaiver('w1', 'boss-1')).resolves.toBeUndefined()
  })
})

describe('asking for a waiver', () => {
  it('on a part-paid fine, asks for the remainder', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PARTIALLY_PAID', amountPaid: 250 }))
    await createFineWaiverRequest({ fineId: 'fine-1', requestedByUid: 'lib-2', reason: 'Hardship' })
    expect(tx.fineWaiverRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ amount: 750, status: 'PENDING', requestKind: 'WAIVER' }),
    })
  })

  it.each(['PAID', 'WAIVED', 'CANCELLED'])('is refused for a %s fine', async (status) => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status, amountPaid: status === 'PAID' ? 1000 : 0 }))
    await expect(createFineWaiverRequest({ fineId: 'fine-1', requestedByUid: 'lib-2', reason: 'x' }))
      .rejects.toMatchObject({ status: 409 })
    expect(tx.fineWaiverRequest.create).not.toHaveBeenCalled()
  })

  it('is refused while another request for the fine is open', async () => {
    tx.fineWaiverRequest.findFirst.mockResolvedValue({ id: 'other' })
    await expect(createFineWaiverRequest({ fineId: 'fine-1', requestedByUid: 'lib-2', reason: 'x' }))
      .rejects.toMatchObject({ status: 409 })
  })

  it('two requests sent together: the database refuses the second and the answer is 409', async () => {
    tx.fineWaiverRequest.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    await expect(createFineWaiverRequest({ fineId: 'fine-1', requestedByUid: 'lib-2', reason: 'x' }))
      .rejects.toMatchObject({ status: 409 })
  })
})

describe('cancelling a fine raised in error', () => {
  it('the request is for a fine with no money against it, and says it is a cancellation', async () => {
    await createFineWaiverRequest({ fineId: 'fine-1', requestedByUid: 'lib-1', reason: 'Wrong student', requestKind: 'CANCEL' })
    expect(tx.fineWaiverRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ requestKind: 'CANCEL', amount: 1000, reason: 'Wrong student' }),
    })
    expect(recordFinancial).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'library.fine_cancel_requested' }))
  })

  it('is refused once part of the fine is paid: reverse the payment first', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PARTIALLY_PAID', amountPaid: 100 }))
    await expect(createFineWaiverRequest({ fineId: 'fine-1', requestedByUid: 'lib-1', reason: 'x', requestKind: 'CANCEL' }))
      .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/revers/i) })
    expect(tx.fineWaiverRequest.create).not.toHaveBeenCalled()
  })

  it('approval: Dr 4300 revenue / Cr 1110 receivable, the fine is CANCELLED with who, when and why', async () => {
    tx.fineWaiverRequest.findUnique.mockResolvedValue(request({ requestKind: 'CANCEL', reason: 'Wrong student', requestedByUid: 'lib-1' }))
    tx.libraryFine.findUnique.mockResolvedValue(fine({ markedByUid: 'lib-1' }))
    flags.permissions = false   // the assessor may ask for the cancellation of their own mistake; High Rank decides
    await approveFineWaiver('w1', 'boss-1')

    const { event, plan } = posted()
    expect(event).toMatchObject({ type: 'LIBRARY_FINE_CANCEL', eventKey: 'CANCEL', direction: 'NONE' })
    expect(plan.reference).toBe('LFN-2027-0007-C')
    expect(sides(plan)).toEqual({ debit: [['4300', 1000]], credit: [['1110', 1000]] })
    const claim = tx.libraryFine.updateMany.mock.calls[0]![0] as { where: Record<string, unknown>; data: Record<string, unknown> }
    expect(claim.where).toMatchObject({ id: 'fine-1', status: 'PENDING', amountPaid: 0 })
    expect(claim.data).toMatchObject({
      status: 'CANCELLED', cancelledByUid: 'boss-1', cancelReason: 'Wrong student', waiverRequestId: 'w1',
    })
    expect(claim.data.cancelledAt).toBeInstanceOf(Date)
    expect(recordFinancial).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'library.fine_cancelled' }))
  })

  it('approval of an older fine posts nothing', async () => {
    tx.fineWaiverRequest.findUnique.mockResolvedValue(request({ requestKind: 'CANCEL' }))
    tx.libraryFine.findUnique.mockResolvedValue(fine({ accruedAt: null }))
    await approveFineWaiver('w1', 'boss-1')
    expect(recordAndPost).not.toHaveBeenCalled()
    expect(tx.libraryFine.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'CANCELLED' }),
    }))
  })

  it('approval is refused when money came in after the request: 409, nothing posted', async () => {
    tx.fineWaiverRequest.findUnique.mockResolvedValue(request({ requestKind: 'CANCEL' }))
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PARTIALLY_PAID', amountPaid: 300 }))
    await expect(approveFineWaiver('w1', 'boss-1')).rejects.toMatchObject({ status: 409 })
    expect(recordAndPost).not.toHaveBeenCalled()
    expect(tx.libraryFine.updateMany).not.toHaveBeenCalled()
  })

  it('approval needs another person: not the requester', async () => {
    tx.fineWaiverRequest.findUnique.mockResolvedValue(request({ requestKind: 'CANCEL', requestedByUid: 'boss-1' }))
    await expect(approveFineWaiver('w1', 'boss-1')).rejects.toMatchObject({ status: 403 })
  })
})

describe('withdrawing a request', () => {
  it('the person who asked takes it back, once', async () => {
    await withdrawFineWaiver('w1', 'lib-2')
    expect(tx.fineWaiverRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'w1', status: 'PENDING', requestedByUid: 'lib-2' },
      data: expect.objectContaining({ status: 'WITHDRAWN' }),
    })
    expect(recordFinancial).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'library.fine_waiver_withdrawn' }))
  })

  it('nobody else can', async () => {
    await expect(withdrawFineWaiver('w1', 'boss-1')).rejects.toMatchObject({ status: 403 })
    expect(tx.fineWaiverRequest.updateMany).not.toHaveBeenCalled()
  })

  it('a request already decided cannot be withdrawn', async () => {
    tx.fineWaiverRequest.updateMany.mockResolvedValue({ count: 0 })
    await expect(withdrawFineWaiver('w1', 'lib-2')).rejects.toMatchObject({ status: 409 })
  })
})

describe('refusing a request', () => {
  it('records who and why; a cancellation is refused the same way', async () => {
    tx.fineWaiverRequest.findUnique.mockResolvedValue(request({ requestKind: 'CANCEL' }))
    await rejectFineWaiver('w1', 'The fine is correct', 'boss-1')
    expect(tx.fineWaiverRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'REJECTED', reviewNotes: 'The fine is correct', reviewedByUid: 'boss-1' }),
    }))
    expect(recordFinancial).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'library.fine_cancel_rejected' }))
  })

  it('not by the person who asked', async () => {
    await expect(rejectFineWaiver('w1', 'no', 'lib-2')).rejects.toMatchObject({ status: 403 })
  })
})
