// @vitest-environment node
/**
 * Historical Continuity HC-4.1: what an as-at statement reads, and what it prints.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  student: vi.fn(), invoices: vi.fn(), classRow: vi.fn(), credits: vi.fn(), text: [] as string[],
  ledgerClass: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/server/services/enrollmentService', () => ({ classForPeriod: h.ledgerClass }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    student: { findUnique: h.student },
    invoice: { findMany: h.invoices },
    class: { findUnique: h.classRow },
    studentCredit: { findMany: h.credits },
  },
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({
  getIdentitySettings: vi.fn(async () => ({})), getCurrentPeriod: vi.fn(async () => ({ academicYear: '2026/2027', term: 1 })),
}))
vi.mock('@/server/services/pdfBranding', async (original) => {
  const real = await original<typeof import('@/server/services/pdfBranding')>()
  return {
    ...real,
    put: (...args: Parameters<typeof real.put>) => { h.text.push(String(args[1])); return real.put(...args) },
    drawDocumentTitle: (...args: Parameters<typeof real.drawDocumentTitle>) => { h.text.push(String(args[4])); return real.drawDocumentTitle(...args) },
    sectionLabel: (...args: Parameters<typeof real.sectionLabel>) => { h.text.push(String(args[1])); return real.sectionLabel(...args) },
  }
})

import { statementDataAsAt } from '@/server/services/history/statementAsAt'
import { buildStatementPdf, type StatementData } from '@/server/services/studentStatementService'
import type { PdfBranding } from '@/server/services/pdfBranding'

const YEAR = '2026/2027'
const at = (ymd: string) => new Date(`${ymd}T10:00:00+02:00`)
const stored = {
  invoiceNumber: 'INV-1', academicYear: YEAR, term: 1, status: 'PARTIAL', createdAt: at('2026-09-07'), dueDate: at('2026-10-07'),
  voidedAt: null, totalAmount: 1000, balance: 600,
  lineItems: [{ feeName: 'Tuition', amount: 1000, createdAt: at('2026-09-07') }],
  payments: [{
    id: 'p1', paidAt: at('2026-09-20'), paymentNumber: 'PMT-1', receiptNumber: 'RCT-1', method: 'CASH', amount: 400, status: 'RECORDED',
    reversedAt: null, creditAmount: 0,
  }],
  creditApplications: [],
}
const branding = {
  schoolName: 'Test School', motto: '', contactLines: ['Blantyre'], logoDataUri: '', place: 'Southern Region · Malawi', timezone: 'Africa/Blantyre',
} as unknown as PdfBranding

const reader = { classForPeriod: vi.fn() }

beforeEach(() => {
  h.text.length = 0
  h.student.mockReset().mockResolvedValue({ firstName: 'Chikondi', lastName: 'Banda', registrationNo: 'MSS/2026/0001' })
  h.invoices.mockReset().mockResolvedValue([stored])
  h.classRow.mockReset().mockResolvedValue({ name: 'Form 2A' })
  h.credits.mockReset().mockResolvedValue([])
  reader.classForPeriod.mockReset().mockResolvedValue({ classId: 'c1', form: 2 })
})

const read = (day: string, term = 1) => statementDataAsAt('s1', YEAR, term, day, reader)

describe('statementDataAsAt', () => {
  it('answers the statement as at the day, with the class of that term and without today’s credit and refunds', async () => {
    const data = await read('2026-09-19')
    expect(data).toMatchObject({
      studentName: 'Chikondi Banda', registrationNo: 'MSS/2026/0001', academicYear: YEAR, term: 1, invoiceNumber: 'INV-1',
      closing: 1000, broughtForward: 0, asAt: '2026-09-19', classLine: 'Form 2A', credit: 0, refunds: [],
    })
    expect(reader.classForPeriod).toHaveBeenCalledWith('s1', YEAR, 1)
  })

  // An overpayment recorded the old way names its payment only in sourcePaymentId, and records no creditAmount.
  it.each([
    ['sourcePaymentId alone', { paymentId: null, sourcePaymentId: 'p1' }],
    ['paymentId', { paymentId: 'p1', sourcePaymentId: 'p1' }],
  ])('takes off only what went to the invoice when the overpayment credit is linked by %s', async (_name, link) => {
    h.invoices.mockResolvedValue([{ ...stored, status: 'PAID', balance: 0, payments: [{ ...stored.payments[0]!, amount: 1200 }] }])
    h.credits.mockResolvedValue([{ originalAmount: 200, ...link }])
    expect((await read('2026-09-19')).closing).toBe(1000)
    expect((await read('2026-09-20')).closing).toBe(0)
    expect(h.credits.mock.calls[0]![0].where).toEqual({ studentId: 's1' })
  })

  it('takes the class from the placement history when no reader is handed in', async () => {
    h.ledgerClass.mockResolvedValue({ classId: 'c-ledger', form: 2 })
    await statementDataAsAt('s1', YEAR, 1, '2026-09-19')
    expect(h.classRow).toHaveBeenCalledWith({ where: { id: 'c-ledger' }, select: { name: true } })
  })

  it('reads only this student’s invoices, this term and earlier ones', async () => {
    await read('2026-09-19', 2).catch(() => undefined)
    expect(h.invoices.mock.calls[0]![0].where).toEqual({
      studentId: 's1', OR: [{ academicYear: { lt: YEAR } }, { academicYear: YEAR, term: { lte: 2 } }],
    })
  })

  it.each([
    ['the class cannot be answered', () => reader.classForPeriod.mockResolvedValue(null)],
    ['the class is gone', () => h.classRow.mockResolvedValue(null)],
  ])('leaves the class out when %s', async (_name, arrange) => {
    arrange()
    expect((await read('2026-09-19')).classLine).toBeNull()
  })

  it('refuses a day before the term was invoiced', async () => {
    await expect(read('2026-09-01')).rejects.toMatchObject({ status: 404, message: expect.stringContaining('had not been invoiced') })
  })

  it('refuses a student who does not exist', async () => {
    h.student.mockResolvedValue(null)
    await expect(read('2026-09-19')).rejects.toMatchObject({ status: 404 })
  })
})

describe('the as-at statement on paper', () => {
  const draw = (data: StatementData) => buildStatementPdf(branding, data)

  it('says the day it stands for, and the class', async () => {
    draw(await read('2026-09-19'))
    const page = h.text.join('\n')
    expect(page).toMatch(/2026\/2027 · Term 1 · As at 19 Sept? 2026/)
    expect(page).toContain('Class: Form 2A')
    expect(page).toMatch(/Amount owing on 19 Sept? 2026/)
  })

  it('leaves the class off when there is none', async () => {
    reader.classForPeriod.mockResolvedValue(null)
    draw(await read('2026-09-19'))
    expect(h.text.join('\n')).not.toContain('Class:')
  })

  it('leaves today’s statement worded as it was', async () => {
    const { asAt: _a, classLine: _c, ...current } = await read('2026-09-19')
    h.text.length = 0
    draw(current)
    const page = h.text.join('\n')
    expect(page).toContain('Amount owing')
    expect(page).not.toContain('As at')
    expect(page).not.toContain('Amount owing on')
  })
})
