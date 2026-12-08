// @vitest-environment node
/**
 * P5-07: the staff loan statement PDF is made from the statement (stand-in data here) with the school's letterhead.
 * Checked by eye once on a rendered page: loan facts, the repayment table, a reversed repayment shown as reversed.
 */
import { it, expect, vi } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

vi.mock('@prisma/client', () => ({ Prisma: {}, PrismaClient: class {} }))
vi.mock('@/lib/prisma', () => ({ prisma: { staffProfile: { findUnique: vi.fn(async () => ({ firstName: 'Ann', lastName: 'Banda', employeeNo: 'E-001' })) } } }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/staffLoanService', () => ({
  statement: vi.fn(async () => ({
    loan: {
      id: 'loan0001abcd', staffId: 's1', amount: new Decimal(1000), interestAmount: new Decimal(100), monthlyDeduction: new Decimal(100),
      balance: new Decimal(800), status: 'REPAYING', disbursement: { paidAt: new Date('2026-09-01'), reference: 'TRF-889' },
      repayments: [
        { id: 'r1', source: 'PAYROLL', principalPortion: new Decimal(91), interestPortion: new Decimal(9), balanceAfter: new Decimal(1000), repaidAt: new Date('2026-10-28'), reversedAt: null },
        { id: 'r2', source: 'MANUAL', principalPortion: new Decimal(91), interestPortion: new Decimal(9), balanceAfter: new Decimal(900), repaidAt: new Date('2026-11-10'), reversedAt: new Date('2026-11-11') },
      ],
    },
    outstanding: { principal: new Decimal(727.27), interest: new Decimal(72.73), total: new Decimal(800) },
  })),
}))
vi.mock('@/server/services/pdfBranding', async (orig) => {
  const actual = await orig<typeof import('@/server/services/pdfBranding')>()
  return { ...actual, getPdfBranding: vi.fn(async () => ({ schoolName: 'Test Secondary School', motto: 'Learn', contactLines: ['P.O. Box 1, Mzuzu'], logoDataUri: '', place: 'Northern Region · Malawi', timezone: 'Africa/Blantyre' })) }
})

it('builds a loan statement PDF', async () => {
  const { buildLoanStatementPdf } = await import('../loanStatementPdf')
  const { buffer, filename } = await buildLoanStatementPdf('loan0001abcd')
  expect(filename).toBe('loan-statement-0001abcd.pdf')
  expect(buffer.subarray(0, 5).toString()).toBe('%PDF-')
  expect(buffer.length).toBeGreaterThan(2000)
})
