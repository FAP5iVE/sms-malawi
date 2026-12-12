// @vitest-environment node
/**
 * refundVoucherService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-07 (printable refund voucher).
 * Draws the voucher for a paid and for an approved refund and checks a real PDF comes out. Reading the data and the school
 * identity need the database, so they are not exercised here.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/approvals/helpers', () => ({ lookupNames: vi.fn(async () => new Map()) }))
vi.mock('@/server/services/schoolLogoService', () => ({ getRasterSchoolLogo: vi.fn(async () => '') }))
vi.mock('@/server/services/settingsService', () => ({ getIdentitySettings: vi.fn(async () => ({})) }))
vi.mock('@/server/services/signatureService', () => ({ loadSignatureImage: vi.fn(async () => null) }))

import { buildRefundVoucherPdf, type RefundVoucherData } from '../refundVoucherService'
import type { PdfBranding } from '@/server/services/pdfBranding'

const branding = {
  schoolName: 'Test School', motto: '', contactLines: ['Blantyre'], logoDataUri: '', place: 'Southern Region · Malawi', timezone: 'Africa/Blantyre',
} as unknown as PdfBranding

const data = (over: Partial<RefundVoucherData> = {}): RefundVoucherData => ({
  refundNumber: 'RFD-2026-00007', status: 'PAID', studentName: 'Chikondi Banda', registrationNo: 'SMS-2026-0001', amount: 2000.5,
  methodLabel: 'Bank Deposit / Transfer', accountName: 'Standard Bank', reference: 'TRF-889', reason: 'Student left the school',
  requestedBy: 'Fin One', requestedAt: new Date('2026-12-01T08:00:00Z'), approvedBy: 'Hr One', approvedAt: new Date('2026-12-02T08:00:00Z'),
  paidBy: 'Fin Two', paidAt: new Date('2026-12-03T08:00:00Z'), ...over,
})

describe('buildRefundVoucherPdf', () => {
  it('draws a paid refund as a PDF', () => {
    const pdf = buildRefundVoucherPdf(branding, data())
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdf.length).toBeGreaterThan(1500)
  })
  it('draws an approved refund that is not paid yet', () => {
    const pdf = buildRefundVoucherPdf(branding, data({ status: 'APPROVED', paidBy: null, paidAt: null, reference: null }))
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  })
})
