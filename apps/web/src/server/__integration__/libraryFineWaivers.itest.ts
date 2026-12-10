/**
 * libraryFineWaivers.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P6-03 (FineWaiverRequest v2; PR-25 waiver and cancel; SM-12, SM-13; X-04, X-06).
 *
 * On a REAL Postgres:
 *   1. A waiver of a part-paid fine clears only what is still owed, keeps what was paid, and posts that remainder.
 *   2. A fine raised in error is cancelled: the receivable and the revenue booked when it was raised are both taken back.
 *   3. A fine with money against it cannot be cancelled (reverse the payment first).
 *   4. Two requests for one fine at the same moment: one is taken, the other is refused (lock + the partial unique index).
 *   5. A waiver approval and a payment at the same moment: exactly one wins, and the books agree with the fine.
 *   6. Only the requester withdraws; a withdrawn request frees the fine for another one.
 *   7. The database refuses an unknown status or kind, and a second open request for a fine.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://... pnpm --filter web test:integration libraryFineWaivers
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
  allowPartial: false,
}))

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
vi.mock('@/server/services/notificationFeedService', () => ({ pushToFeed: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (m: string) => m === 'fines' || m === 'permissions'),
  get: vi.fn(async (key: string) => (key === 'library.fines.allowPartialPayment' ? holder.allowPartial : 100)),
  getMany: vi.fn(async () => ({})),
}))

import {
  assessFine, approveFineWaiver, createFineWaiverRequest, withdrawFineWaiver, rejectFineWaiver,
} from '../services/libraryWorkflowService'
import { receiveFinePayment } from '../services/libraryFinePaymentService'

const use = (db: TestDb) => { holder.current = patient(db.prisma) as unknown as Record<string, unknown> }

describe.skipIf(!integrationEnabled())('library fine waivers and cancellations (P6-03)', () => {
  let db: TestDb
  let seq = 0
  let cashAccountId = ''

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    use(db)
    const ledger = await db.prisma.chartOfAccount.create({
      data: { code: '1001', name: 'Fines cash', type: 'ASSET', category: 'Current Assets' } as never,
    })
    await db.prisma.$executeRawUnsafe(
      `INSERT INTO financial_accounts (id, "accountCode", category, "displayName", "ledgerAccountId", "createdByUid", status,
                                       "approvedByUid", "approvedAt", "supportedMethods", "allowedUses")
       VALUES ('fa-w-cash', 'FA-811', 'CASH', 'Library cash', $1, 'maker', 'ACTIVE', 'checker', now(),
               ARRAY['CASH']::"PaymentMethod"[], ARRAY['RECEIVE_FINES']::"FinancialAccountUse"[])`,
      ledger.id,
    )
    cashAccountId = 'fa-w-cash'
  }, 240_000)
  afterAll(async () => { await db?.teardown().catch(() => undefined) })

  async function newFine(amount = 1000) {
    const n = ++seq
    const student = await db.prisma.student.create({
      data: {
        registrationNo: `ITEST-LW${n}`, firstName: 'Test', lastName: `Student${n}`,
        dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE', district: 'Blantyre',
        guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
    return assessFine({ studentId: student.id, bookTitle: 'Atlas', amount, reason: 'r', kind: 'DAMAGED' }, 'lib-1', 'library')
  }
  const fineRow = (id: string) => db.prisma.libraryFine.findUniqueOrThrow({ where: { id } })
  const request = (id: string) => db.prisma.fineWaiverRequest.findUniqueOrThrow({ where: { id } })
  const pay = (fineId: string, amount?: number) =>
    receiveFinePayment({ fineId, method: 'CASH', financialAccountId: cashAccountId, ...(amount ? { amount } : {}) } as never, 'fin-1', 'finance')
  /** Net movement (debit - credit) per ledger code of the register row of this type for a fine. */
  const netOf = async (fineId: string, type: string) => {
    const rows = await db.prisma.$queryRawUnsafe<Array<{ code: string; net: string }>>(
      `SELECT a.code, SUM(l.debit - l.credit)::text AS net FROM financial_transactions t
         JOIN journal_lines l ON l."journalEntryId" = t."journalEntryId"
         JOIN chart_of_accounts a ON a.id = l."accountId"
        WHERE t."sourceId" = $1 AND t.type = $2::"FinancialTransactionType" GROUP BY a.code ORDER BY a.code`, fineId, type)
    return Object.fromEntries(rows.map((r: { code: string; net: string }) => [r.code, Number(r.net)]))
  }

  describe('waiver', () => {
    it('of a part-paid fine clears only the remainder and keeps what was paid', async () => {
      holder.allowPartial = true
      try {
        const fine = await newFine(1000)
        await pay(fine.id, 400)
        const id = await createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'lib-2', reason: 'Hardship' })
        expect(Number((await request(id)).amount)).toBe(600)
        await approveFineWaiver(id, 'boss-1')

        const row = await fineRow(fine.id)
        expect(row).toMatchObject({ status: 'WAIVED', waiverRequestId: id })
        expect(Number(row.amountPaid)).toBe(400)
        expect(Number((await request(id)).approvedAmount)).toBe(600)
        expect(await netOf(fine.id, 'LIBRARY_FINE_WAIVER')).toEqual({ '1110': -600, '4910': 600 })
      } finally { holder.allowPartial = false }
    })

    it('a request for a fine that is paid, and one for a fine that is waived, are refused', async () => {
      const paid = await newFine(300)
      await pay(paid.id)
      await expect(createFineWaiverRequest({ fineId: paid.id, requestedByUid: 'lib-2', reason: 'x' })).rejects.toMatchObject({ status: 409 })
      const waived = await newFine(300)
      await approveFineWaiver(await createFineWaiverRequest({ fineId: waived.id, requestedByUid: 'lib-2', reason: 'x' }), 'boss-1')
      await expect(createFineWaiverRequest({ fineId: waived.id, requestedByUid: 'lib-2', reason: 'x' })).rejects.toMatchObject({ status: 409 })
    })

    it('approval and payment at the same moment: one wins and the books agree with the fine', async () => {
      const fine = await newFine(800)
      const id = await createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'lib-2', reason: 'Hardship' })
      const results = await db.runConcurrently(2, async ({ client, barrier, index }) => {
        holder.current = patient(client) as unknown as Record<string, unknown>
        await barrier()
        return index === 0 ? approveFineWaiver(id, 'boss-1') : pay(fine.id)
      })
      use(db)
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const row = await fineRow(fine.id)
      if (row.status === 'WAIVED') {
        expect(Number(row.amountPaid)).toBe(0)
        expect(await netOf(fine.id, 'LIBRARY_FINE_PAYMENT')).toEqual({})
        expect((await request(id)).status).toBe('APPROVED')
      } else {
        expect(row.status).toBe('PAID')
        expect(await netOf(fine.id, 'LIBRARY_FINE_WAIVER')).toEqual({})
        expect((await request(id)).status).toBe('PENDING')
      }
    })

    it('refused by High Rank: the request is closed and the fine is untouched', async () => {
      const fine = await newFine(500)
      const id = await createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'lib-2', reason: 'x' })
      await rejectFineWaiver(id, 'The fine is correct', 'boss-1')
      expect(await request(id)).toMatchObject({ status: 'REJECTED', reviewNotes: 'The fine is correct' })
      expect(await fineRow(fine.id)).toMatchObject({ status: 'PENDING' })
    })
  })

  describe('cancellation', () => {
    it('takes back the receivable and the revenue booked when the fine was raised', async () => {
      const fine = await newFine(1000)
      const id = await createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'lib-1', reason: 'Wrong student', requestKind: 'CANCEL' })
      await approveFineWaiver(id, 'boss-1')
      const row = await fineRow(fine.id)
      expect(row).toMatchObject({ status: 'CANCELLED', cancelledByUid: 'boss-1', cancelReason: 'Wrong student' })
      expect(row.cancelledAt).toBeInstanceOf(Date)
      expect(await netOf(fine.id, 'LIBRARY_FINE_CANCEL')).toEqual({ '1110': -1000, '4300': 1000 })
      await expect(pay(fine.id)).rejects.toMatchObject({ status: 409 })
    })

    it('is refused once money is against the fine, and when it is paid between request and approval', async () => {
      holder.allowPartial = true
      try {
        const partly = await newFine(1000)
        await pay(partly.id, 100)
        await expect(createFineWaiverRequest({ fineId: partly.id, requestedByUid: 'lib-1', reason: 'x', requestKind: 'CANCEL' }))
          .rejects.toMatchObject({ status: 409 })

        const later = await newFine(1000)
        const id = await createFineWaiverRequest({ fineId: later.id, requestedByUid: 'lib-1', reason: 'x', requestKind: 'CANCEL' })
        await pay(later.id, 100)
        await expect(approveFineWaiver(id, 'boss-1')).rejects.toMatchObject({ status: 409 })
        expect(await fineRow(later.id)).toMatchObject({ status: 'PARTIALLY_PAID' })
        expect((await request(id)).status).toBe('PENDING')
      } finally { holder.allowPartial = false }
    })
  })

  describe('one open request per fine', () => {
    it('two requests at the same moment: one is taken, one is refused', async () => {
      const fine = await newFine(400)
      const results = await db.runConcurrently(2, async ({ client, barrier, index }) => {
        holder.current = patient(client) as unknown as Record<string, unknown>
        await barrier()
        return createFineWaiverRequest({ fineId: fine.id, requestedByUid: `lib-${index + 2}`, reason: 'x' })
      })
      use(db)
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ status: 409 })
      expect(await db.prisma.fineWaiverRequest.count({ where: { fineId: fine.id, status: 'PENDING' } })).toBe(1)
    })

    it('only the requester withdraws, and the fine can then be asked for again', async () => {
      const fine = await newFine(400)
      const id = await createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'lib-2', reason: 'x' })
      await expect(withdrawFineWaiver(id, 'lib-3')).rejects.toMatchObject({ status: 403 })
      await withdrawFineWaiver(id, 'lib-2')
      expect((await request(id)).status).toBe('WITHDRAWN')
      await expect(withdrawFineWaiver(id, 'lib-2')).rejects.toMatchObject({ status: 409 })
      await expect(createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'lib-2', reason: 'again' })).resolves.toBeTruthy()
    })

    it('the database refuses an unknown status or kind, and a second open request', async () => {
      const fine = await newFine(400)
      const insert = (id: string, status: string, kind: string) => db.prisma.$executeRawUnsafe(
        `INSERT INTO fine_waiver_requests (id, "fineId", "requestedByUid", reason, amount, status, "requestKind")
         VALUES ($1, $2, 'u', 'r', 1, $3, $4)`, id, fine.id, status, kind)
      await expect(insert('bad-status', 'DONE', 'WAIVER')).rejects.toThrow()
      await expect(insert('bad-kind', 'PENDING', 'REFUND')).rejects.toThrow()
      await insert('open-1', 'PENDING', 'WAIVER')
      await expect(insert('open-2', 'PENDING', 'CANCEL')).rejects.toThrow()
    })
  })
})
