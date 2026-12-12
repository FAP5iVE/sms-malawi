/**
 * libraryFineSelfService.test.ts
 * Finance Hardening Plan P6-04 (D-07; spec Part 4 §9.4, Part 5 §4.9).
 *
 * "My library fines" for a student or a staff member: every fine with its status and the receipts that paid it, and a
 * "How to pay" panel built from the active accounts flagged RECEIVE_FINES (masked number only). The person sees their
 * own rows and nothing else; the panel appears only when the new fine workflow is on and something is owed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { prismaMock, settings, flags, listSelectable } = vi.hoisted(() => ({
  prismaMock: {
    student:           { findUnique: vi.fn() },
    staffProfile:      { findUnique: vi.fn() },
    libraryFine:       { findMany: vi.fn() },
    libraryFinePayment: { findMany: vi.fn() },
  },
  settings: {} as Record<string, unknown>,
  flags: { fines: true } as Record<string, boolean>,
  listSelectable: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }))
vi.mock('@/lib/storage', () => ({ getSignedViewUrl: vi.fn() }))
vi.mock('../digitalViewRecorder', () => ({ recordDigitalResourceView: vi.fn() }))
vi.mock('@/server/services/algoliaService', () => ({ indexBook: vi.fn(), updateBook: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({
  get: vi.fn(async (k: string) => settings[k]),
  isFinanceV2: vi.fn(async (m: string) => flags[m] === true),
}))
vi.mock('@/server/services/financialAccountService', () => ({ listSelectable }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: vi.fn() }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn() }))
vi.mock('@/server/services/accountMappingService', () => ({ createMappingResolver: () => ({ code: async () => '1110' }) }))
vi.mock('@/server/services/notificationFeedService', () => ({ pushToFeed: vi.fn() }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: vi.fn() }))

import { getMyFinesOverview } from '../libraryService'

const fineRow = (over: Record<string, unknown> = {}) => ({
  id: 'f1', fineNumber: 'LFN-2027-0001', bookTitle: 'Atlas', kind: 'LATE', amount: '1500.00', amountPaid: '0.00',
  reason: 'Late', status: 'PENDING', borrowingId: null, createdAt: new Date('2027-02-01T08:00:00Z'),
  paidAt: null, waivedAt: null, cancelledAt: null, waiverRequests: [], ...over,
})
const paymentRow = (over: Record<string, unknown> = {}) => ({
  id: 'p1', fineId: 'f1', paymentNumber: 'LFP-2027-0001', amount: '500.00', method: 'AIRTEL_MONEY', paidAt: new Date('2027-02-03T10:00:00Z'),
  status: 'RECORDED', reference: 'MP270203.1234.A56789', receivedByUid: 'fin-1', financialAccount: { displayName: 'Airtel Money (Fines)' }, ...over,
})
const selectable = (over: Record<string, unknown> = {}) => ({
  id: 'fa-1', accountCode: 'FA-001', displayName: 'Airtel Money (Fines)', category: 'MOBILE_MONEY', providerName: 'Airtel Money',
  accountNumberMasked: '••••6789', currency: 'MWK', supportedMethods: ['AIRTEL_MONEY'], ledgerAccountId: 'coa-1', ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  for (const k of Object.keys(settings)) delete settings[k]
  flags.fines = true
  prismaMock.student.findUnique.mockResolvedValue(null)
  prismaMock.staffProfile.findUnique.mockResolvedValue({ id: 'staff-1' })
  prismaMock.libraryFine.findMany.mockResolvedValue([fineRow()])
  prismaMock.libraryFinePayment.findMany.mockResolvedValue([])
  listSelectable.mockResolvedValue([selectable()])
})

describe('getMyFinesOverview: the person sees their own fines and receipts', () => {
  it('reads only the fines of the signed-in staff member, and the payments of exactly those fines', async () => {
    await getMyFinesOverview('uid-staff')
    expect(prismaMock.libraryFine.findMany.mock.calls[0]![0].where).toEqual({ staffId: 'staff-1' })
    expect(prismaMock.libraryFinePayment.findMany.mock.calls[0]![0].where).toEqual({ fineId: { in: ['f1'] } })
  })

  it('reads a student by their own sign-in as well', async () => {
    prismaMock.student.findUnique.mockResolvedValue({ id: 'stu-1' })
    await getMyFinesOverview('uid-student')
    expect(prismaMock.libraryFine.findMany.mock.calls[0]![0].where).toEqual({ studentId: 'stu-1' })
  })

  it('gives a person with no student or staff record nothing, and reads no payments', async () => {
    prismaMock.staffProfile.findUnique.mockResolvedValue(null)
    const out = await getMyFinesOverview('uid-nobody')
    expect(out).toMatchObject({ fines: [], owed: 0, howToPay: null })
    expect(prismaMock.libraryFinePayment.findMany).not.toHaveBeenCalled()
  })

  it('shows each receipt (number, amount, date, method, account name) but never the reference or the receiver', async () => {
    prismaMock.libraryFine.findMany.mockResolvedValue([fineRow({ amountPaid: '500.00', status: 'PARTIALLY_PAID' })])
    prismaMock.libraryFinePayment.findMany.mockResolvedValue([paymentRow()])
    const out = await getMyFinesOverview('uid-staff')
    expect(out.fines[0]!.payments).toEqual([{
      id: 'p1', paymentNumber: 'LFP-2027-0001', amount: 500, method: 'AIRTEL_MONEY',
      paidAt: '2027-02-03T10:00:00.000Z', accountName: 'Airtel Money (Fines)', status: 'RECORDED',
    }])
    expect(JSON.stringify(out)).not.toContain('MP270203')
    expect(JSON.stringify(out)).not.toContain('fin-1')
  })

  it('keeps a reversed payment on the list, marked REVERSED, so the person sees why the balance came back', async () => {
    prismaMock.libraryFinePayment.findMany.mockResolvedValue([paymentRow({ status: 'REVERSED' })])
    const out = await getMyFinesOverview('uid-staff')
    expect(out.fines[0]!.payments[0]!.status).toBe('REVERSED')
  })

  it('adds up what is still owed: a part-paid fine counts only its remainder, a paid one nothing', async () => {
    prismaMock.libraryFine.findMany.mockResolvedValue([
      fineRow({ id: 'f1', amount: '1500.00', amountPaid: '500.00', status: 'PARTIALLY_PAID' }),
      fineRow({ id: 'f2', amount: '800.00', amountPaid: '800.00', status: 'PAID' }),
      fineRow({ id: 'f3', amount: '300.00', status: 'WAIVED' }),
    ])
    const out = await getMyFinesOverview('uid-staff')
    expect(out.owed).toBe(1000)
  })
})

describe('getMyFinesOverview: the How to pay panel', () => {
  it('lists the active accounts flagged RECEIVE_FINES with the masked number only', async () => {
    settings['library.fines.payInstructions'] = 'Bring the slip to the Finance office, Mon-Fri 8:00 to 16:00.'
    settings['library.fines.allowPartialPayment'] = true
    const out = await getMyFinesOverview('uid-staff')
    expect(listSelectable).toHaveBeenCalledWith({ use: 'RECEIVE_FINES' })
    expect(out.howToPay).toEqual({
      instructions: 'Bring the slip to the Finance office, Mon-Fri 8:00 to 16:00.',
      allowPartial: true,
      accounts: [{ id: 'fa-1', displayName: 'Airtel Money (Fines)', providerName: 'Airtel Money', accountNumberMasked: '••••6789', supportedMethods: ['AIRTEL_MONEY'] }],
    })
  })

  it('never carries the ledger account, the account code or a full number', async () => {
    const out = await getMyFinesOverview('uid-staff')
    const text = JSON.stringify(out.howToPay)
    expect(text).not.toContain('coa-1')
    expect(text).not.toContain('FA-001')
    expect(text).not.toContain('ledgerAccountId')
  })

  it('has empty instructions and no partial payment when Settings holds nothing', async () => {
    const out = await getMyFinesOverview('uid-staff')
    expect(out.howToPay).toMatchObject({ instructions: '', allowPartial: false })
  })

  it('is hidden while finance.v2.fines is off: the old behaviour stays until the gate passes', async () => {
    flags.fines = false
    const out = await getMyFinesOverview('uid-staff')
    expect(out.howToPay).toBeNull()
    expect(out.finesV2).toBe(false)
    expect(listSelectable).not.toHaveBeenCalled()
  })

  it('is hidden when nothing is owed, so the accounts are not shown to people with no fine', async () => {
    prismaMock.libraryFine.findMany.mockResolvedValue([fineRow({ status: 'PAID', amountPaid: '1500.00' })])
    const out = await getMyFinesOverview('uid-staff')
    expect(out.howToPay).toBeNull()
    expect(listSelectable).not.toHaveBeenCalled()
  })

  it('still answers, with no accounts, when none is flagged for fines', async () => {
    listSelectable.mockResolvedValue([])
    const out = await getMyFinesOverview('uid-staff')
    expect(out.howToPay?.accounts).toEqual([])
  })
})
