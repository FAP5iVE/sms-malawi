// @vitest-environment node
/** The budget and remittance reports, and the PDF drawn from a report table. */
import { describe, it, expect, vi } from 'vitest'

const position = vi.hoisted(() => vi.fn())
const db = vi.hoisted(() => ({ statutoryRemittance: { findMany: vi.fn() } }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/budgetService', () => ({ budgetPosition: position }))
vi.mock('@/server/services/ledgerStatementService', () => ({ balanceSheet: vi.fn(), incomeStatement: vi.fn(), trialBalance: vi.fn() }))
vi.mock('@/server/services/cashFlowService', () => ({ cashFlow: vi.fn() }))
vi.mock('@/server/services/schoolLogoService', () => ({ getRasterSchoolLogo: vi.fn(async () => '') }))
vi.mock('@/server/services/settingsService', () => ({ getIdentitySettings: vi.fn(async () => ({})) }))
vi.mock('@/server/services/signatureService', () => ({ loadSignatureImage: vi.fn(async () => null) }))

import { budgetTable, remittanceReportRows, remittanceTable } from '../statementTables'
import { buildTablePdf } from '../tablePdfService'
import type { PdfBranding } from '@/server/services/pdfBranding'

const branding = {
  schoolName: 'Test School', motto: '', contactLines: ['Blantyre'], logoDataUri: '', place: 'Southern Region · Malawi', timezone: 'Africa/Blantyre',
} as unknown as PdfBranding

describe('budget against actual', () => {
  it('asks for approved lines only and totals them', async () => {
    position.mockResolvedValue([
      { department: 'Science', category: 'SUPPLIES', term: 1, allocated: 1000, committed: 100.1, spent: 200.2, available: 699.7 },
      { department: 'Sports', category: 'SUPPLIES', term: null, allocated: 500, committed: 0, spent: 600, available: -100 },
    ])
    const table = await budgetTable('2026/2027', 1)
    expect(position).toHaveBeenCalledWith('2026/2027', { term: 1, approvedOnly: true })
    expect(table.rows[0]).toEqual(['Science', 'Supplies', 'Term 1', 1000, 100.1, 200.2, 699.7, '30%'])
    expect(table.rows[1]![7]).toBe('120%')
    expect(table.rows[2]).toEqual(['Total', '', '', 1500, 100.1, 800.2, 599.7, ''])
  })
})

describe('tax and pension remittances', () => {
  const row = (over: object) => ({
    periodMonth: 11, periodYear: 2026, kind: 'PAYE', payeeName: 'MRA', amountDue: 900, amountPaid: 400, status: 'PARTIAL',
    dueDate: new Date('2026-12-14'), ...over,
  })

  it('covers both years of the academic year and works out lateness', async () => {
    db.statutoryRemittance.findMany.mockResolvedValue([row({}), row({ status: 'PAID', amountPaid: 900 }), row({ dueDate: new Date('2027-02-14') })])
    const rows = await remittanceReportRows('2026/2027', new Date('2027-01-02T10:00:00Z'))
    expect(db.statutoryRemittance.findMany.mock.calls[0]![0].where.periodYear).toEqual({ gte: 2026, lte: 2027 })
    expect(rows.map((r) => r.status)).toEqual(['Overdue', 'Paid', expect.not.stringMatching('Overdue')])
    expect(rows[0]!.balance).toBe(500)
  })

  it('draws as a PDF that runs to further pages', async () => {
    db.statutoryRemittance.findMany.mockResolvedValue(Array.from({ length: 80 }, () => row({})))
    const pdf = buildTablePdf(branding, await remittanceTable('2026/2027'), '2026/2027')
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(1)
  })
})
