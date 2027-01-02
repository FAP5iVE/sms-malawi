// @vitest-environment node
/** The payment voucher, remittance advice and fine waiver note: when each may be printed, and what it says. */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const db = vi.hoisted(() => ({
  expensePayment: { findUnique: vi.fn() },
  statutoryRemittance: { findUnique: vi.fn() },
  financialAccount: { findMany: vi.fn(async () => [{ id: 'a1', displayName: 'Standard Bank', accountNumberLast4: '4321' }]) },
  libraryFine: { findUnique: vi.fn() },
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/approvals/helpers', () => ({ lookupNames: vi.fn(async () => new Map([['boss', 'Hr One']])) }))
vi.mock('@/server/services/schoolLogoService', () => ({ getRasterSchoolLogo: vi.fn(async () => '') }))
vi.mock('@/server/services/settingsService', () => ({ getIdentitySettings: vi.fn(async () => ({})) }))
vi.mock('@/server/services/signatureService', () => ({ loadSignatureImage: vi.fn(async () => null) }))

import {
  buildRecordPdf, fineWaiverDocument, paymentVoucherDocument, remittanceAdviceDocument,
} from '../financeDocumentService'
import type { PdfBranding } from '@/server/services/pdfBranding'

const branding = {
  schoolName: 'Test School', motto: '', contactLines: ['Blantyre'], logoDataUri: '', place: 'Southern Region · Malawi', timezone: 'Africa/Blantyre',
} as unknown as PdfBranding
const TZ = 'Africa/Blantyre'
const day = new Date('2026-12-03T08:00:00Z')

const payment = (status: string, expenses = 1) => ({
  voucherNumber: 'VCH-2026-000007', status, payeeName: 'Mzati Stationers', amount: 5000, method: 'BANK_TRANSFER', reference: 'TT-9',
  paidAt: day, createdAt: day, preparedByUid: 'fin', approvedByUid: 'boss', approvedAt: day, reversedByUid: null, reversedAt: null, reversalReason: null,
  financialAccount: { displayName: 'Standard Bank', accountNumberLast4: '4321' },
  allocations: Array.from({ length: expenses }, (_, i) => ({ amount: 5000 / expenses, expense: { description: `Reams ${i + 1}` } })),
})

beforeEach(() => vi.clearAllMocks())

describe('payment voucher', () => {
  it('is refused until the payment is approved', async () => {
    db.expensePayment.findUnique.mockResolvedValue(payment('PENDING_APPROVAL'))
    await expect(paymentVoucherDocument('p1', TZ)).rejects.toMatchObject({ status: 409 })
  })

  it('lists the expenses settled and runs to a second page when there are many', async () => {
    db.expensePayment.findUnique.mockResolvedValue(payment('RECORDED', 60))
    const document = await paymentVoucherDocument('p1', TZ)
    expect(document.number).toBe('VCH-2026-000007')
    expect(document.sections[1]!.rows).toHaveLength(60)
    const pdf = buildRecordPdf(branding, document)
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(1)
  })
})

describe('remittance advice', () => {
  const remittance = (payments: object[]) => ({
    remittanceNumber: 'REM-2026-00002', payeeName: 'Malawi Revenue Authority', kind: 'PAYE', periodMonth: 11, periodYear: 2026,
    amountDue: 900, amountPaid: payments.length ? 400 : 0, dueDate: day, status: 'PARTIAL', payments,
  })

  it('is refused while nothing has been paid', async () => {
    db.statutoryRemittance.findUnique.mockResolvedValue(remittance([]))
    await expect(remittanceAdviceDocument('r1', TZ)).rejects.toMatchObject({ status: 409 })
  })

  it('shows what was paid, from where, and what is still owed', async () => {
    db.statutoryRemittance.findUnique.mockResolvedValue(remittance([
      { amount: 400, paidAt: day, method: 'BANK_TRANSFER', reference: 'MRA-1', financialAccountId: 'a1', paidByUid: 'boss' },
    ]))
    const document = await remittanceAdviceDocument('r1', TZ)
    expect(document.sections[0]!.rows).toContainEqual(['Payroll month', 'November 2026'])
    expect(document.sections[0]!.rows.find(([label]) => label === 'Still owed')![1]).toContain('500')
    expect(document.sections[1]!.rows[0]![0]).toContain('ref MRA-1 · Standard Bank')
    expect(document.stamp).toBeNull()
  })
})

describe('fine waiver note', () => {
  const fine = (status: string, requests: object[]) => ({
    id: 'f1', fineNumber: 'LF-1', status, bookTitle: 'Things Fall Apart', reason: 'Returned late', amount: 1000, amountPaid: 200, createdAt: day,
    waivedByUid: null, waivedAt: null, staff: null, student: { firstName: 'Chikondi', lastName: 'Banda', registrationNo: 'SMS-1' }, waiverRequests: requests,
  })

  it('is refused when nothing was waived', async () => {
    db.libraryFine.findUnique.mockResolvedValue(fine('PENDING', []))
    await expect(fineWaiverDocument('f1', TZ)).rejects.toMatchObject({ status: 409 })
  })

  it('states the amount the approval cleared, not the whole fine', async () => {
    db.libraryFine.findUnique.mockResolvedValue(fine('WAIVED', [
      { amount: 800, approvedAmount: 800, reason: 'Illness', requestedByUid: 'fin', reviewedByUid: 'boss', reviewedAt: day },
    ]))
    const document = await fineWaiverDocument('f1', TZ)
    expect(document.amount).toBe(800)
    expect(buildRecordPdf(branding, document).subarray(0, 5).toString()).toBe('%PDF-')
  })
})
