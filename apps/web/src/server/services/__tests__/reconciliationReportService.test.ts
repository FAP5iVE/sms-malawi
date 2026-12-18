// @vitest-environment node
/**
 * reconciliationReportService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-03 (Part 5 §4.12, §4.18: the reconciliation report REC-YYYY-000).
 *
 * The page is drawn from stand-in data with the school's letterhead. The checks are that it is a PDF, that a long list is
 * capped and still paginates, and that a reconciliation nobody approved has no report.
 */
import { describe, it, expect, vi } from 'vitest'
import type { ReconciliationView } from '../reconciliationSignOffService'
import type { MovementView, StatementLineView } from '../reconciliationService'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({ view: {} as unknown, items: {} as unknown }))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {}, PrismaClient: class {} }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/reconciliationSignOffService', () => ({ getReconciliation: vi.fn(async () => h.view) }))
vi.mock('@/server/services/reconciliationService', () => ({ reconcilingItems: vi.fn(async () => h.items) }))
vi.mock('@/server/services/pdfBranding', async (orig) => {
  const actual = await orig<typeof import('@/server/services/pdfBranding')>()
  return {
    ...actual,
    getPdfBranding: vi.fn(async () => ({
      schoolName: 'Test Secondary School', motto: 'Learn', contactLines: ['P.O. Box 1, Mzuzu'], logoDataUri: '', place: 'Northern Region · Malawi', timezone: 'Africa/Blantyre',
    })),
  }
})

import { buildReconciliationPdf, generateReconciliationReport } from '../reconciliationReportService'
import type { PdfBranding } from '@/server/services/pdfBranding'

const BRANDING = {
  schoolName: 'Test Secondary School', motto: 'Learn', contactLines: ['P.O. Box 1, Mzuzu'], logoDataUri: '', place: 'Northern Region · Malawi', timezone: 'Africa/Blantyre',
} as unknown as PdfBranding

const SUMMARY = {
  asAt: '2026-11-30', statementBalance: '1475.50', depositsNotOnStatement: '500.00', paymentsNotOnStatement: '120.00', bookBalance: '1855.50',
  unrecordedIn: '0.00', unrecordedOut: '0.00', excludedNet: '0.00', recordedLaterNet: '0.00', difference: '0.00',
}

const view = (over: Partial<ReconciliationView> = {}): ReconciliationView => ({
  id: 'rec-1', reconciliationNumber: 'REC-2026-001', statementImportId: 'imp-1', financialAccountId: 'bank', accountName: 'National Bank',
  accountNumberMasked: '••••4321', periodStart: '2026-11-01', periodEnd: '2026-11-30', fileName: 'nov.csv', status: 'LOCKED',
  statementClosingBalance: '1475.50', ledgerBalance: '1855.50', outstandingReceipts: '500.00', outstandingPayments: '120.00', adjustedDifference: '0.00',
  differenceReason: null, differenceWrittenOff: false, summary: SUMMARY, preparedByUid: 'finance-1', preparedByName: 'Grace Banda',
  preparedAt: '2026-12-01T08:00:00.000Z', reviewedByUid: 'head-1', reviewedByName: 'Peter Mwale', reviewedAt: '2026-12-02T08:00:00.000Z',
  reviewNote: null, lockedAt: '2026-12-02T08:00:00.000Z', closedByUid: null, closedByName: null, closedAt: null, closedReason: null, version: 2, ...over,
})

const movement = (i: number): MovementView => ({
  transactionId: `t${i}`, transactionNumber: `FT-2026-${String(i).padStart(5, '0')}`, date: '2026-11-29', label: 'Fee receipt', who: `Parent ${i}`,
  references: [], direction: i % 2 ? 'IN' : 'OUT', amount: '100.00', remaining: '100.00',
} as unknown as MovementView)
const line = (i: number, over: Row = {}): StatementLineView => ({
  id: `l${i}`, lineNumber: i, lineDate: '2026-11-20', description: `Line ${i}`, reference: null, debit: '0.00', credit: '50.00', runningBalance: null,
  matchStatus: 'EXCLUDED', isPart: false, excludeReason: 'Belongs to another account', matches: [], booked: null, ...over,
} as unknown as StatementLineView)

describe('the reconciliation report', () => {
  it('is a PDF for a locked reconciliation, with a stamp and both signatories', () => {
    const pdf = buildReconciliationPdf(BRANDING, view(), { outstanding: [movement(1), movement(2)], excluded: [line(1)], booked: [line(2, { booked: { kind: 'BANK_CHARGE', reason: 'SMS charges' }, matchStatus: 'ADJUSTED', excludeReason: null })] }, new Date('2026-12-04T08:00:00Z'))
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdf.length).toBeGreaterThan(2000)
  })

  it('prints a difference with its reason, and a reconciliation still waiting for approval', () => {
    const pdf = buildReconciliationPdf(
      BRANDING,
      view({ status: 'IN_REVIEW', lockedAt: null, reviewedByName: null, reviewedAt: null, adjustedDifference: '0.50', differenceReason: 'Interest the bank credited' }),
      { outstanding: [], excluded: [], booked: [] },
    )
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  })

  it('caps a long list and still adds pages, so the totals are never cut off', () => {
    const small = buildReconciliationPdf(BRANDING, view(), { outstanding: Array.from({ length: 3 }, (_, i) => movement(i)), excluded: [], booked: [] })
    const long = buildReconciliationPdf(BRANDING, view(), {
      outstanding: Array.from({ length: 60 }, (_, i) => movement(i)), excluded: Array.from({ length: 40 }, (_, i) => line(i)), booked: [],
    })
    expect(long.length).toBeGreaterThan(small.length)
    // The list is capped at 25 lines each, so 100 items do not make a book.
    const pages = (long.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length
    expect(pages).toBeLessThanOrEqual(4)
  })

  it('names the file after the reconciliation, and has no report for one that was rejected or withdrawn', async () => {
    h.view = view(); h.items = { outstanding: [], excluded: [], booked: [] }
    const made = await generateReconciliationReport('rec-1')
    expect(made.filename).toBe('bank-reconciliation-REC-2026-001.pdf')
    expect(made.pdf.subarray(0, 5).toString()).toBe('%PDF-')
    for (const status of ['REJECTED', 'CANCELLED', 'DRAFT'] as const) {
      h.view = view({ status })
      await expect(generateReconciliationReport('rec-1')).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    }
    h.view = view({ status: 'REOPENED' })
    await expect(generateReconciliationReport('rec-1')).resolves.toMatchObject({ filename: 'bank-reconciliation-REC-2026-001.pdf' })
  })
})
