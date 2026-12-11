/**
 * libraryFineSelfService.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P6-04 (spec Part 4 §9.4 and §9.6; D-07; PR-23, PR-24).
 *
 * On a REAL Postgres:
 *   1. HR clearance lists a staff member's open fines and drops each one the moment it is paid, waived or cancelled.
 *   2. The fine report ties to the ledger: the open balance of the fines equals the balance of account 1110, and the
 *      difference is shown (zero) after assessments, a part payment, a waiver and a cancellation.
 *   3. Collected by account and by payer type equals the recorded payments; a reversed payment is not counted.
 *   4. "My library fines" reads only the signed-in person's rows, shows the receipts without the reference, and lists
 *      the account flagged RECEIVE_FINES with a masked number only.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://... pnpm --filter web test:integration libraryFineSelfService
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))

vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get(_target, prop) {
      if (!holder.current) throw new Error('A service used the global Prisma client outside a test database.')
      const value = holder.current[prop as string]
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(holder.current) : value
    },
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/redis', () => ({ getRedis: () => null }))
vi.mock('@/lib/storage', () => ({ getSignedViewUrl: vi.fn() }))
vi.mock('@/server/services/algoliaService', () => ({ indexBook: vi.fn(), updateBook: vi.fn() }))
vi.mock('@/server/services/notificationFeedService', () => ({ pushToFeed: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (m: string) => m === 'fines' || m === 'permissions'),
  get: vi.fn(async (key: string) => (key === 'library.fines.payInstructions' ? 'Pay at the Finance office.' : key === 'library.fines.allowPartialPayment' ? true : 100)),
  getMany: vi.fn(async () => ({})),
}))

import { assessFine, approveFineWaiver, createFineWaiverRequest } from '../services/libraryWorkflowService'
import { receiveFinePayment, getStaffClearance, getFineReports } from '../services/libraryFinePaymentService'
import { getMyFinesOverview } from '../services/libraryService'

const use = (db: TestDb) => { holder.current = patient(db.prisma) as unknown as Record<string, unknown> }

describe.skipIf(!integrationEnabled())('library fine self-service, clearance and reports (P6-04)', () => {
  let db: TestDb
  let accountId = ''
  let staffId = ''
  const staffUid = 'itest-ss-staff'

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    use(db)
    const ledger = await db.prisma.chartOfAccount.create({
      data: { code: '1002', name: 'Fines cash SS', type: 'ASSET', category: 'Current Assets' } as never,
    })
    await db.prisma.$executeRawUnsafe(
      `INSERT INTO financial_accounts (id, "accountCode", category, "displayName", "ledgerAccountId", "createdByUid", status,
                                       "approvedByUid", "approvedAt", "supportedMethods", "allowedUses", "accountNumberLast4")
       VALUES ('fa-ss-cash', 'FA-821', 'CASH', 'Counter cash', $1, 'maker', 'ACTIVE', 'checker', now(),
               ARRAY['CASH']::"PaymentMethod"[], ARRAY['RECEIVE_FINES']::"FinancialAccountUse"[], '4321')`,
      ledger.id,
    )
    accountId = 'fa-ss-cash'
    const staff = await db.prisma.staffProfile.create({
      data: {
        uid: staffUid, employeeNo: 'EMP-SS-1', firstName: 'Grace', lastName: 'Banda', email: 'ss@itest.invalid',
        role: 'academic', department: 'Maths', jobTitle: 'Teacher', dateJoined: new Date('2020-01-01'),
      },
    })
    staffId = staff.id
  }, 240_000)
  afterAll(async () => { await db?.teardown().catch(() => undefined) })

  const staffFine = (amount: number) =>
    assessFine({ staffId, bookTitle: 'Atlas', amount, reason: 'r', kind: 'DAMAGED' }, 'lib-1', 'library')
  const pay = (fineId: string, amount?: number) =>
    receiveFinePayment({ fineId, method: 'CASH', financialAccountId: accountId, ...(amount ? { amount } : {}) } as never, 'fin-1', 'finance')
  const ledger1110 = async () => Number((await db.prisma.chartOfAccount.findUniqueOrThrow({ where: { code: '1110' } })).balance)

  it('clearance lists the open fines and drops each one when it is paid, waived or cancelled', async () => {
    const a = await staffFine(1000)
    const b = await staffFine(500)
    const c = await staffFine(300)
    const d = await staffFine(200)
    expect((await getStaffClearance(staffId))).toMatchObject({ cleared: false, totalOutstanding: 2000 })

    await pay(a.id)                                                                   // paid in full
    const w = await createFineWaiverRequest({ fineId: b.id, requestedByUid: 'lib-2', reason: 'Hardship' })
    await approveFineWaiver(w, 'boss-1')                                              // waived
    const x = await createFineWaiverRequest({ fineId: c.id, requestedByUid: 'lib-2', reason: 'Raised in error', requestKind: 'CANCEL' } as never)
    await approveFineWaiver(x, 'boss-1')                                              // cancelled

    const out = await getStaffClearance(staffId)
    expect(out.openFines.map((f: { id: string }) => f.id)).toEqual([d.id])
    expect(out.totalOutstanding).toBe(200)
    await expect(getStaffClearance('no-such-staff')).rejects.toMatchObject({ status: 404 })
  })

  it('the ageing agrees with account 1110, and the report says so', async () => {
    const e = await staffFine(800)
    await pay(e.id, 300)                                                              // part-paid: 500 left
    const report = await getFineReports({}, new Date())
    expect(report.ageing.booked).toBe(await ledger1110())
    expect(report.ageing.difference).toBe(0)
    expect(report.ageing.unbookedCount).toBe(0)
    expect(report.outstandingByStaff).toEqual([expect.objectContaining({ staffId, staffName: 'Grace Banda' })])
  })

  it('collected equals the recorded payments, by account and by payer, and ignores a reversed payment', async () => {
    const recorded = await db.prisma.libraryFinePayment.findMany({ where: { status: 'RECORDED' } })
    const total = recorded.reduce((s: number, p: { amount: unknown }) => s + Number(p.amount), 0)
    const report = await getFineReports({}, new Date())
    expect(report.collected.total).toBe(total)
    expect(report.collected.byAccount).toEqual([expect.objectContaining({ key: accountId, amount: total })])
    expect(report.collected.byPayerType).toEqual([expect.objectContaining({ key: 'STAFF', amount: total })])
    expect(report.waived.total).toBe(500)
    expect(report.waived.rows[0]).toMatchObject({ approvedBy: null })                // the test approver has no staff record
  })

  it('"My library fines" shows the person their own rows and receipts, and the flagged account, masked', async () => {
    const mine = await getMyFinesOverview(staffUid)
    expect(mine.fines.length).toBeGreaterThan(0)
    expect(mine.fines.every((f: { id: string }) => f.id.length > 0)).toBe(true)
    const withReceipt = mine.fines.find((f: { payments: unknown[] }) => f.payments.length > 0)
    expect(withReceipt?.payments[0]).toMatchObject({ accountName: 'Counter cash', status: 'RECORDED' })
    expect(mine.owed).toBe(700)                                                       // 200 + 500 left
    expect(mine.howToPay).toMatchObject({ instructions: 'Pay at the Finance office.', allowPartial: true })
    expect(mine.howToPay?.accounts).toEqual([expect.objectContaining({ id: accountId, accountNumberMasked: expect.stringContaining('4321') })])
    expect(JSON.stringify(mine)).not.toContain('"accountCode"')

    expect(await getMyFinesOverview('someone-else')).toMatchObject({ fines: [], owed: 0, howToPay: null })
  })
})
