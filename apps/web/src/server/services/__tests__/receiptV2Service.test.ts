// @vitest-environment node
/**
 * receiptV2Service.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3-10 (X-25, A1-F5).
 * The number rules and the keep-the-first-file rule use fakes; the receipt itself is drawn for real (a PDF comes out, with and
 * without the account line and the reversal stamp). The column constraints and the unique index belong to the migration run.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  prisma: {} as Record<string, unknown>, generate: vi.fn(), nextNumber: vi.fn(), settingsGet: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: h.nextNumber }))
vi.mock('@/server/services/notificationService', () => ({
  getSchoolBranding: vi.fn(async () => ({ schoolName: 'Test School', schoolAddress: 'Blantyre', schoolPhone: '1', schoolEmail: null })),
}))
vi.mock('@/server/services/settingsService', () => ({ get: h.settingsGet }))
vi.mock('@/server/services/receiptService', async () => {
  const actual = await vi.importActual<typeof import('../receiptService')>('../receiptService')
  return { ...actual, generateReceipt: h.generate }
})
vi.mock('@/server/services/signatureService', () => ({ loadSignatureImage: vi.fn(async () => null) }))
vi.mock('@/server/services/schoolLogoService', () => ({ getRasterSchoolLogo: vi.fn(async () => '') }))
vi.mock('@/lib/storage', () => ({ uploadFile: vi.fn(), FILE_PREFIX: { RECEIPT: 'receipt' } }))

import { ensureReceiptV2, receiptNumberFor } from '../receiptV2Service'
import { formatReceiptNumber, legacyReceiptNumber, receiptAccountLabel } from '@/lib/receiptNumber'
import { buildReceiptPdf, RECEIPT_RECORDED_NOTE } from '../receiptService'
import type { PdfBranding } from '@/server/services/pdfBranding'

describe('receipt number helpers', () => {
  it('formats RCT-YYYY-000000', () => {
    expect(formatReceiptNumber(2026, 7)).toBe('RCT-2026-000007')
    expect(formatReceiptNumber(2027, 1234567)).toBe('RCT-2027-1234567')
  })
  it('the old style is the prefix and the first eight characters of the id', () => {
    expect(legacyReceiptNumber('SMS', 'abcdef123456')).toBe('SMS-ABCDEF12')
  })
  it('prints the account as name and last four digits only', () => {
    expect(receiptAccountLabel('Standard Bank', '1234')).toBe('Standard Bank ••••1234')
    expect(receiptAccountLabel('Cash office', null)).toBe('Cash office')
    expect(receiptAccountLabel('  ', '1234')).toBeNull()
    expect(receiptAccountLabel(null, '1234')).toBeNull()
  })
})

describe('receiptNumberFor', () => {
  it('uses the stored number', () => {
    expect(receiptNumberFor({ id: 'p1', receiptNumber: 'RCT-2026-000001', receiptKey: 'f' }, 'SMS')).toEqual({ number: 'RCT-2026-000001', needsAssigning: false })
  })
  it('a receipt already drawn before keeps the number it printed', () => {
    expect(receiptNumberFor({ id: 'abcdef123456', receiptNumber: null, receiptKey: 'f' }, 'SMS')).toEqual({ number: 'SMS-ABCDEF12', needsAssigning: false })
  })
  it('a payment whose receipt was never drawn is given a number', () => {
    expect(receiptNumberFor({ id: 'p1', receiptNumber: null, receiptKey: null }, 'SMS').needsAssigning).toBe(true)
  })
})

interface Pay {
  id: string; status: string; receiptNumber: string | null; receiptKey: string | null; reversedReceiptKey: string | null
  receiptAccountName: string | null; receiptAccountLast4: string | null; paidAt: Date; amount: number; method: string; reference: string | null
  reversedAt: Date | null; reversalReason: string | null
}
let pay: Pay
const base = (over: Partial<Pay> = {}): Pay => ({
  id: 'pay-1', status: 'RECORDED', receiptNumber: 'RCT-2026-000009', receiptKey: null, reversedReceiptKey: null,
  receiptAccountName: 'Standard Bank', receiptAccountLast4: '1234', paidAt: new Date('2026-12-01T10:00:00Z'), amount: 5000, method: 'BANK_TRANSFER',
  reference: 'TRF-1', reversedAt: null, reversalReason: null, ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  pay = base()
  h.settingsGet.mockResolvedValue('RCT')
  h.generate.mockResolvedValue('file-new')
  h.nextNumber.mockResolvedValue(12)
  Object.assign(h.prisma, {
    student: { findUnique: vi.fn(async () => ({ firstName: 'Ada', lastName: 'Banda', registrationNo: 'R1' })) },
    payment: {
      findUniqueOrThrow: vi.fn(async () => ({ ...pay, invoice: { id: 'inv-1', studentId: 'stu-1', academicYear: '2026/2027', term: 1 }, financialAccount: { displayName: 'Live name', accountNumberLast4: '9999' } })),
      findUnique: vi.fn(async () => ({ ...pay })),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const key = 'reversedReceiptKey' in where ? 'reversedReceiptKey' : 'receiptKey'
        if ((pay as unknown as Record<string, unknown>)[key] !== null) return { count: 0 }
        Object.assign(pay, data)
        return { count: 1 }
      }),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(h.prisma)),
  })
})

describe('ensureReceiptV2', () => {
  it('returns the stored receipt without drawing another', async () => {
    pay = base({ receiptKey: 'file-old' })
    expect(await ensureReceiptV2('pay-1')).toBe('file-old')
    expect(h.generate).not.toHaveBeenCalled()
  })
  it('draws it with the stored number and the account as recorded (not as it is named now), and keeps the file', async () => {
    expect(await ensureReceiptV2('pay-1')).toBe('file-new')
    const extra = h.generate.mock.calls[0]![6]
    expect(extra).toMatchObject({ receiptNumber: 'RCT-2026-000009', accountLabel: 'Standard Bank ••••1234', reversal: null })
    expect(pay.receiptKey).toBe('file-new')
  })
  it('a payment without a snapshot falls back to the account as it is now', async () => {
    pay = base({ receiptAccountName: null, receiptAccountLast4: null })
    await ensureReceiptV2('pay-1')
    expect(h.generate.mock.calls[0]![6]).toMatchObject({ accountLabel: 'Live name ••••9999' })
  })
  it('a payment with no number and no receipt yet is given the next RCT number, from the year it was paid', async () => {
    pay = base({ receiptNumber: null })
    await ensureReceiptV2('pay-1')
    expect(h.nextNumber.mock.calls[0]!.slice(1)).toEqual(['RCT', 2026])
  })
  it('a reversed payment gets its own stamped receipt and the original key is left alone', async () => {
    pay = base({ status: 'REVERSED', receiptKey: 'file-orig', reversedAt: new Date('2026-12-05T08:00:00Z'), reversalReason: 'Bounced cheque' })
    expect(await ensureReceiptV2('pay-1')).toBe('file-new')
    expect(h.generate.mock.calls[0]![6]).toMatchObject({ reversal: { reason: 'Bounced cheque' } })
    expect(pay.reversedReceiptKey).toBe('file-new')
    expect(pay.receiptKey).toBe('file-orig')
  })
  it('two requests at once: the first file is kept and both get it', async () => {
    const update = (h.prisma.payment as { updateMany: ReturnType<typeof vi.fn> }).updateMany
    update.mockImplementationOnce(async () => { pay.receiptKey = 'file-other'; return { count: 0 } })
    expect(await ensureReceiptV2('pay-1')).toBe('file-other')
  })
})

describe('buildReceiptPdf', () => {
  const branding = { schoolName: 'Test School', motto: '', contactLines: ['Blantyre'], logoDataUri: '', place: 'Southern Region · Malawi', timezone: 'Africa/Blantyre' } as unknown as PdfBranding
  const ctx = {
    studentName: 'Ada Banda', registrationNo: 'R1', className: 'Form 1', invoiceNumber: 'INV-2026-000001', academicYear: '2026/2027', term: 1,
    amount: 5000, methodLabel: 'Bank Deposit / Transfer', reference: 'TRF-1', paidAt: new Date('2026-12-01T10:00:00Z'),
    lines: [{ fee: 'Tuition', fixed: 10000, before: 10000, allocated: 5000, after: 5000 }], credit: 0,
    invoice: { fixedTotal: 10000, netDue: 10000, paidToDate: 5000, balanceDue: 5000 }, officer: null,
  }
  it('draws a receipt with the account line', () => {
    const pdf = buildReceiptPdf(branding, { ...ctx, accountLabel: 'Standard Bank ••••1234' }, 'RCT-2026-000009')
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  })
  it('says on the receipt that it records the payment and does not prove the bank has settled it (P7-05)', () => {
    // The fonts are embedded with glyph codes, so the sentence cannot be read back from the bytes. A receipt drawn by hand
    // (pdftotext, one page) showed it centred under the title. Here: the words are the agreed ones, and the receipt is still one page.
    expect(RECEIPT_RECORDED_NOTE).toBe('Payment recorded by the school. This receipt is not proof that the bank or mobile money provider has settled it.')
    const pdf = buildReceiptPdf(branding, ctx, 'RCT-2026-000009').toString('latin1')
    expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(1)
  })
  it('draws a reversed receipt, which differs from the original', () => {
    const plain = buildReceiptPdf(branding, ctx, 'RCT-2026-000009')
    const reversed = buildReceiptPdf(branding, { ...ctx, reversal: { reversedAt: new Date('2026-12-05T08:00:00Z'), reason: 'Bounced cheque' } }, 'RCT-2026-000009')
    expect(reversed.subarray(0, 5).toString()).toBe('%PDF-')
    expect(reversed.equals(plain)).toBe(false)
  })
})
