/**
 * apps/web/src/server/services/__tests__/controlCentreWorkService.test.ts
 *
 * [PLAN]: Finance Hardening Plan Part 5 §4.14. The Control Centre's "waiting on somebody" counts, against stand-ins.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({
  prisma: {
    financialTransaction: { count: vi.fn() },
    statementLine: { count: vi.fn() },
    statutoryRemittance: { findMany: vi.fn() },
    payrollRun: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
  on: new Set<string>(), readiness: vi.fn(), payout: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: s.prisma }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: async (k: string) => s.on.has(k), get: async () => 50_000 }))
vi.mock('@/server/services/reconciliationSignOffService', () => ({ reconciliationReadiness: s.readiness }))
vi.mock('@/server/services/payrollDisbursementService', () => ({ runPayoutSummary: s.payout }))

import { waitingWork } from '../controlCentreWorkService'

const NOW = new Date('2027-01-10T08:00:00Z')
const remittance = (due: string, owed: string, paid = '0') => ({ amountDue: owed, amountPaid: paid, dueDate: new Date(`${due}T00:00:00Z`) })

beforeEach(() => {
  vi.clearAllMocks()
  s.on = new Set(['accountsRegistry', 'reconciliation', 'payroll'])
  s.prisma.financialTransaction.count.mockResolvedValue(2)
  s.prisma.statementLine.count.mockResolvedValue(7)
  s.prisma.statutoryRemittance.findMany.mockResolvedValue([remittance('2027-01-05', '100.00', '40.00'), remittance('2027-01-14', '25.50')])
  s.prisma.payrollRun.findMany.mockResolvedValue([{ id: 'r1' }, { id: 'r2' }])
  s.payout.mockImplementation(async (id: string) => (id === 'r1' ? { toPay: '200.00', waiting: '50.00' } : { toPay: '0.00', waiting: '0.00' }))
  s.readiness.mockResolvedValue({ accounts: [{ reconciled: true }, { reconciled: false }] })
  s.prisma.$queryRaw.mockResolvedValue([{ missing: 3 }])
})

describe('waitingWork', () => {
  it('counts what is waiting, with the amounts still owed', async () => {
    expect(await waitingWork(NOW)).toEqual({
      postings: 2,
      bank: { unmatchedLines: 7, unreconciledAccounts: 1, through: '2026-12-31' },
      statutory: { open: 2, overdue: 1, amount: '85.50' },
      payroll: { runs: 1, amount: '250.00' },
      missingEvidence: 3,
    })
    expect(s.readiness).toHaveBeenCalledWith('2026-12-31')
  })

  it('leaves out the parts whose rules are off', async () => {
    s.on = new Set(['accountsRegistry'])
    const work = await waitingWork(NOW)
    expect(work.bank).toBeNull()
    expect(work.payroll).toBeNull()
    expect(s.prisma.statementLine.count).not.toHaveBeenCalled()
    expect(s.payout).not.toHaveBeenCalled()
  })
})
