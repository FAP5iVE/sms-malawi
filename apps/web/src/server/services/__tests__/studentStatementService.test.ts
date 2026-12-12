// @vitest-environment node
/**
 * studentStatementService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P3 follow-up, I-165 (printable statement of account for one term).
 * The rows and the running balance are pure and tested here, including the rule that the printed balance is always the invoice's own
 * balance. The PDF is drawn from sample data and checked to be a real PDF (and to run over more than one page when it must).
 * Reading the data from the database is not exercised here.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/schoolLogoService', () => ({ getRasterSchoolLogo: vi.fn(async () => '') }))
vi.mock('@/server/services/settingsService', () => ({ getIdentitySettings: vi.fn(async () => ({})) }))
vi.mock('@/server/services/signatureService', () => ({ loadSignatureImage: vi.fn(async () => null) }))

import { buildStatementPdf, buildStatementRows, type StatementData, type StatementInvoice, type StatementPayment } from '../studentStatementService'
import type { PdfBranding } from '@/server/services/pdfBranding'

const branding = {
  schoolName: 'Test School', motto: '', contactLines: ['Blantyre'], logoDataUri: '', place: 'Southern Region · Malawi', timezone: 'Africa/Blantyre',
} as unknown as PdfBranding

const d = (s: string) => new Date(`${s}T08:00:00Z`)
const invoice = (over: Partial<StatementInvoice> = {}): StatementInvoice => ({
  invoiceNumber: 'INV-2026-0042', createdAt: d('2026-09-01'), dueDate: d('2026-10-01'), status: 'PARTIAL', totalAmount: 100000, balance: 60000,
  lines: [{ feeName: 'Tuition', amount: 80000 }, { feeName: 'Boarding', amount: 20000 }], ...over,
})
const pay = (over: Partial<StatementPayment> = {}): StatementPayment => ({
  paidAt: d('2026-09-10'), paymentNumber: 'PMT-2026-000001', receiptNumber: 'RCT-2026-000001', method: 'BANK_TRANSFER', amount: 40000,
  status: 'RECORDED', reversedAt: null, ...over,
})
const build = (over: Partial<Parameters<typeof buildStatementRows>[0]> = {}) =>
  buildStatementRows({ broughtForward: 0, invoice: invoice(), payments: [pay()], creditUses: [], ...over })

describe('buildStatementRows', () => {
  it('lists the charges, then the payment, with a running balance that ends at what is owed', () => {
    const { rows, closing } = build()
    expect(rows.map((r) => [r.kind, r.charge, r.credit, r.balance])).toEqual([
      ['CHARGE', 80000, null, 80000],
      ['CHARGE', 20000, null, 100000],
      ['PAYMENT', null, 40000, 60000],
    ])
    expect(closing).toBe(60000)
    expect(rows[2]?.reference).toBe('RCT-2026-000001')
  })
  it('starts from the balance brought forward and adds it to what is owed', () => {
    const { rows, closing } = build({ broughtForward: 15000 })
    expect(rows[0]).toMatchObject({ kind: 'BROUGHT_FORWARD', balance: 15000 })
    expect(closing).toBe(75000)
  })
  it('shows a reversed payment twice, so the history is honest', () => {
    const { rows, closing } = build({
      invoice: invoice({ balance: 100000 }),
      payments: [pay({ status: 'REVERSED', reversedAt: d('2026-09-15') })],
    })
    expect(rows.map((r) => r.kind)).toEqual(['CHARGE', 'CHARGE', 'PAYMENT', 'REVERSAL'])
    expect(rows[3]).toMatchObject({ charge: 40000, balance: 100000 })
    expect(closing).toBe(100000)
  })
  it('shows credit used from an earlier overpayment as money off', () => {
    const { rows, closing } = build({
      invoice: invoice({ balance: 50000 }), creditUses: [{ appliedAt: d('2026-09-12'), amount: 10000 }],
    })
    expect(rows.find((r) => r.kind === 'CREDIT_USED')).toMatchObject({ credit: 10000, balance: 50000 })
    expect(closing).toBe(50000)
  })
  it('puts payments in date order', () => {
    const { rows } = build({
      invoice: invoice({ balance: 40000 }),
      payments: [pay({ paidAt: d('2026-10-05'), amount: 30000, receiptNumber: 'RCT-B' }), pay({ paidAt: d('2026-09-05'), amount: 30000, receiptNumber: 'RCT-A' })],
    })
    expect(rows.filter((r) => r.kind === 'PAYMENT').map((r) => r.reference)).toEqual(['RCT-A', 'RCT-B'])
  })
  it('falls back to the payment number when there is no receipt number', () => {
    const { rows } = build({ payments: [pay({ receiptNumber: null })] })
    expect(rows.find((r) => r.kind === 'PAYMENT')?.reference).toBe('PMT-2026-000001')
  })
  it('never prints a balance other than the invoice balance: a difference shows as one row', () => {
    // Lines and payments say 60000 is owed; the invoice says 55000 (for example a discount applied later).
    const { rows, closing } = build({ invoice: invoice({ balance: 55000 }) })
    const other = rows.filter((r) => r.kind === 'OTHER')
    expect(other).toHaveLength(1)
    expect(other[0]).toMatchObject({ credit: 5000, balance: 55000 })
    expect(closing).toBe(55000)
  })
  it('shows a difference that adds to what is owed as a charge', () => {
    const { rows, closing } = build({ invoice: invoice({ balance: 62500 }) })
    expect(rows.find((r) => r.kind === 'OTHER')).toMatchObject({ charge: 2500, balance: 62500 })
    expect(closing).toBe(62500)
  })
  it('says a voided invoice was cancelled', () => {
    const { rows, closing } = build({ invoice: invoice({ status: 'VOID', balance: 0 }), payments: [] })
    expect(rows.find((r) => r.kind === 'OTHER')).toMatchObject({ description: 'Invoice cancelled', credit: 100000, balance: 0 })
    expect(closing).toBe(0)
  })
  it('adds no extra row when everything adds up', () => {
    expect(build().rows.some((r) => r.kind === 'OTHER')).toBe(false)
  })
  it('keeps cents exact', () => {
    const { closing } = build({
      invoice: invoice({ balance: 0.3, lines: [{ feeName: 'A', amount: 0.1 }, { feeName: 'B', amount: 0.2 }] }), payments: [],
    })
    expect(closing).toBe(0.3)
  })
})

const data = (over: Partial<StatementData> = {}): StatementData => {
  const { rows, closing } = build()
  return {
    studentName: 'Chikondi Banda', registrationNo: 'SMS-2026-0001', academicYear: '2026', term: 1, invoiceNumber: 'INV-2026-0042',
    status: 'PARTIAL', dueDate: d('2026-10-01'), broughtForward: 0, rows, closing, credit: 0, refunds: [], ...over,
  }
}

describe('buildStatementPdf', () => {
  it('draws a statement as a PDF', () => {
    const pdf = buildStatementPdf(branding, data())
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdf.length).toBeGreaterThan(1500)
  })
  it('draws a settled statement with credit and refunds', () => {
    const pdf = buildStatementPdf(branding, data({
      closing: 0, credit: 5000,
      refunds: [{ refundNumber: 'RFD-2026-00007', amount: 2000, status: 'Paid', date: d('2026-11-01') }],
    }))
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  })
  it('runs over to a second page when there are many rows', () => {
    const many = Array.from({ length: 60 }, (_, i) => pay({ paidAt: d('2026-09-10'), amount: 100, receiptNumber: `RCT-${i}` }))
    const { rows, closing } = buildStatementRows({ broughtForward: 0, invoice: invoice({ balance: 94000 }), payments: many, creditUses: [] })
    const pdf = buildStatementPdf(branding, data({ rows, closing }))
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    // A page object is written per page; a longer statement has more of them.
    const pages = (b: Buffer) => (b.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length
    expect(pages(pdf)).toBeGreaterThan(pages(buildStatementPdf(branding, data())))
  })
})
