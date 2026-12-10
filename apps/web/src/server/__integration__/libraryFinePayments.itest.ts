/**
 * libraryFinePayments.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P6-02 (LibraryFinePayment; PR-24; UQ-29; SoD-02, SoD-07; CHK-12).
 *
 * On a REAL Postgres:
 *   1. A fine paid by two cashiers at the same moment is paid once; the second is refused with a 409.
 *   2. A fine that was waived cannot be paid, and a waiver cannot be approved once the fine was paid (the request stays open).
 *   3. Part payments follow library.fines.allowPartialPayment; the fine moves PENDING -> PARTIALLY_PAID -> PAID.
 *   4. A payment lands on the ledger account of the payment account that took it (reconciliation sees it there).
 *   5. A reversal needs another person (SoD-02), restores the fine and mirrors the journal on the same account.
 *   6. The same bank reference cannot be used twice at the same moment (UQ-29), and is free again after a reversal.
 *   7. A staff member cannot take payment of their own fine (SoD-07); the database refuses edits and deletes of a payment.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. Each run builds and drops its own database (see harness.ts).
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

import { assessFine, approveFineWaiver, createFineWaiverRequest } from '../services/libraryWorkflowService'
import {
  receiveFinePayment, requestPaymentReversal, approvePaymentReversal,
} from '../services/libraryFinePaymentService'

const use = (db: TestDb) => { holder.current = patient(db.prisma) as unknown as Record<string, unknown> }

describe.skipIf(!integrationEnabled())('library fine payments (P6-02)', () => {
  let db: TestDb
  let seq = 0
  let cashAccountId = ''   // ledger 1001
  let bankAccountId = ''   // ledger 1002

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    use(db)
    const ledgers = [] as string[]
    for (const [code, name] of [['1001', 'Fines cash'], ['1002', 'Fines bank']] as const) {
      const row = await db.prisma.chartOfAccount.create({
        data: { code, name, type: 'ASSET', category: 'Current Assets' } as never,
      })
      ledgers.push(row.id)
    }
    const account = async (id: string, code: string, ledgerId: string, name: string) => {
      await db.prisma.$executeRawUnsafe(
        `INSERT INTO financial_accounts (id, "accountCode", category, "displayName", "ledgerAccountId", "createdByUid", status,
                                         "approvedByUid", "approvedAt", "supportedMethods", "allowedUses")
         VALUES ($1, $2, 'CASH', $3, $4, 'maker', 'ACTIVE', 'checker', now(),
                 ARRAY['CASH','BANK_TRANSFER','AIRTEL_MONEY']::"PaymentMethod"[], ARRAY['RECEIVE_FINES']::"FinancialAccountUse"[])`,
        id, code, name, ledgerId,
      )
      return id
    }
    cashAccountId = await account('fa-lfp-cash', 'FA-801', ledgers[0]!, 'Library cash')
    bankAccountId = await account('fa-lfp-bank', 'FA-802', ledgers[1]!, 'Library bank')
  }, 240_000)
  afterAll(async () => { await db?.teardown().catch(() => undefined) })

  async function newStudent() {
    const n = ++seq
    return db.prisma.student.create({
      data: {
        registrationNo: `ITEST-LP${n}`, firstName: 'Test', lastName: `Student${n}`,
        dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE', district: 'Blantyre',
        guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
  }
  async function newFine(amount = 1000) {
    const student = await newStudent()
    return assessFine({ studentId: student.id, bookTitle: 'Atlas', amount, reason: 'r', kind: 'DAMAGED' }, 'lib-1', 'library')
  }
  const fineRow = (id: string) => db.prisma.libraryFine.findUniqueOrThrow({ where: { id } })
  const paymentsOf = (fineId: string) => db.prisma.libraryFinePayment.findMany({ where: { fineId }, orderBy: { createdAt: 'asc' } })
  /** Net movement (debit - credit) per ledger code of the entry behind a register row. */
  const netOf = async (transactionId: string | null) => {
    if (!transactionId) return {}
    const rows = await db.prisma.$queryRawUnsafe<Array<{ code: string; net: string }>>(
      `SELECT a.code, SUM(l.debit - l.credit)::text AS net FROM financial_transactions t
         JOIN journal_lines l ON l."journalEntryId" = t."journalEntryId"
         JOIN chart_of_accounts a ON a.id = l."accountId"
        WHERE t.id = $1 GROUP BY a.code ORDER BY a.code`, transactionId)
    return Object.fromEntries(rows.map((r) => [r.code, Number(r.net)]))
  }
  const cash = (fineId: string, extra: Record<string, unknown> = {}) => ({
    fineId, method: 'CASH' as const, financialAccountId: cashAccountId, ...extra,
  })

  describe('a payment takes the fine and books it once', () => {
    it('lands on the ledger account of the account that took it, clearing the receivable', async () => {
      const fine = await newFine(1500)
      const { payment } = await receiveFinePayment(cash(fine.id) as never, 'fin-1', 'finance')
      expect(payment.paymentNumber).toMatch(/^LFP-\d{4}-\d{4}$/)
      expect(await fineRow(fine.id)).toMatchObject({ status: 'PAID' })
      expect(Number((await fineRow(fine.id)).amountPaid)).toBe(1500)
      expect(await netOf(payment.financialTransactionId)).toEqual({ '1001': 1500, '1110': -1500 })

      const other = await newFine(700)
      const bank = await receiveFinePayment(
        { fineId: other.id, method: 'BANK_TRANSFER', financialAccountId: bankAccountId, reference: 'FDH-100' } as never, 'fin-1', 'finance',
      )
      expect(await netOf(bank.payment.financialTransactionId)).toEqual({ '1002': 700, '1110': -700 })
    })

    it('two cashiers paying the same fine at the same moment: one wins, one is refused', async () => {
      const fine = await newFine(900)
      const results = await db.runConcurrently(2, async ({ client, barrier }) => {
        holder.current = patient(client) as unknown as Record<string, unknown>
        await barrier()
        return receiveFinePayment(cash(fine.id) as never, 'fin-1', 'finance')
      })
      use(db)
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
      expect(refused.reason).toMatchObject({ status: 409 })
      expect(await paymentsOf(fine.id)).toHaveLength(1)
      expect(Number((await fineRow(fine.id)).amountPaid)).toBe(900)
    })

    it('a fine already paid cannot be paid again', async () => {
      const fine = await newFine(300)
      await receiveFinePayment(cash(fine.id) as never, 'fin-1', 'finance')
      await expect(receiveFinePayment(cash(fine.id) as never, 'fin-1', 'finance')).rejects.toMatchObject({ status: 409 })
      expect(await paymentsOf(fine.id)).toHaveLength(1)
    })
  })

  describe('pay and waive exclude each other', () => {
    it('a waived fine cannot be paid', async () => {
      const fine = await newFine(800)
      const requestId = await createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'lib-2', reason: 'Hardship' })
      await approveFineWaiver(requestId, 'boss-1')
      expect(await fineRow(fine.id)).toMatchObject({ status: 'WAIVED' })
      await expect(receiveFinePayment(cash(fine.id) as never, 'fin-1', 'finance')).rejects.toMatchObject({ status: 409 })
      expect(await paymentsOf(fine.id)).toHaveLength(0)
    })

    it('a fine paid in the meantime cannot be waived, and the request stays open', async () => {
      const fine = await newFine(800)
      const requestId = await createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'lib-2', reason: 'Hardship' })
      await receiveFinePayment(cash(fine.id) as never, 'fin-1', 'finance')
      await expect(approveFineWaiver(requestId, 'boss-1')).rejects.toMatchObject({ status: 409 })
      expect(await fineRow(fine.id)).toMatchObject({ status: 'PAID' })
      expect(await db.prisma.fineWaiverRequest.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({ status: 'PENDING' })
    })
  })

  describe('part payments', () => {
    it('are refused while the setting is off, and the fine is untouched', async () => {
      holder.allowPartial = false
      const fine = await newFine(1000)
      await expect(receiveFinePayment(cash(fine.id, { amount: 400 }) as never, 'fin-1', 'finance')).rejects.toBeTruthy()
      expect(await fineRow(fine.id)).toMatchObject({ status: 'PENDING' })
      expect(await paymentsOf(fine.id)).toHaveLength(0)
    })

    it('are taken when the setting is on: PENDING -> PARTIALLY_PAID -> PAID, never over the amount', async () => {
      holder.allowPartial = true
      try {
        const fine = await newFine(1000)
        await receiveFinePayment(cash(fine.id, { amount: 400 }) as never, 'fin-1', 'finance')
        const part = await fineRow(fine.id)
        expect(part).toMatchObject({ status: 'PARTIALLY_PAID' })
        expect(Number(part.amountPaid)).toBe(400)
        await expect(receiveFinePayment(cash(fine.id, { amount: 700 }) as never, 'fin-1', 'finance')).rejects.toBeTruthy()
        await receiveFinePayment(cash(fine.id, { amount: 600 }) as never, 'fin-1', 'finance')
        const done = await fineRow(fine.id)
        expect(done).toMatchObject({ status: 'PAID' })
        expect(Number(done.amountPaid)).toBe(1000)
        expect(await paymentsOf(fine.id)).toHaveLength(2)
      } finally { holder.allowPartial = false }
    })
  })

  describe('reversal', () => {
    it('needs another person, restores the fine and mirrors the booking on the same account', async () => {
      const fine = await newFine(1200)
      const { payment } = await receiveFinePayment(cash(fine.id) as never, 'fin-1', 'finance')
      await requestPaymentReversal(payment.id, 'Posted to the wrong fine', 'fin-2')
      await expect(approvePaymentReversal(payment.id, 'fin-1')).rejects.toMatchObject({ status: 403 })   // took the payment
      await expect(approvePaymentReversal(payment.id, 'fin-2')).rejects.toMatchObject({ status: 403 })   // asked for it
      await approvePaymentReversal(payment.id, 'boss-1')

      const restored = await fineRow(fine.id)
      expect(restored).toMatchObject({ status: 'PENDING', paidAt: null })
      expect(Number(restored.amountPaid)).toBe(0)
      const [row] = await paymentsOf(fine.id)
      expect(row).toMatchObject({ status: 'REVERSED', reversedByUid: 'boss-1' })
      expect(await netOf(row!.reversalTransactionId)).toEqual({ '1001': -1200, '1110': 1200 })
      await expect(approvePaymentReversal(payment.id, 'boss-1')).rejects.toMatchObject({ status: 409 })   // only once
      // the fine can be paid again after the reversal
      await expect(receiveFinePayment(cash(fine.id) as never, 'fin-1', 'finance')).resolves.toBeTruthy()
    })
  })

  describe('references (UQ-29)', () => {
    it('one bank reference, two fines, same moment: one is taken, the other names the first', async () => {
      const a = await newFine(500)
      const b = await newFine(500)
      const results = await db.runConcurrently(2, async ({ client, barrier, index }) => {
        holder.current = patient(client) as unknown as Record<string, unknown>
        await barrier()
        return receiveFinePayment(
          { fineId: index === 0 ? a.id : b.id, method: 'BANK_TRANSFER', financialAccountId: bankAccountId, reference: 'slip-77/A' } as never,
          'fin-1', 'finance',
        )
      })
      use(db)
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
      expect(refused.reason).toMatchObject({ status: 409 })
      const loser = (await fineRow(a.id)).status === 'PAID' ? b : a
      expect(await fineRow(loser.id)).toMatchObject({ status: 'PENDING' })   // the whole transaction rolled back
    })

    it('a reference is free again once its payment is reversed', async () => {
      const a = await newFine(250)
      const b = await newFine(250)
      const input = (fineId: string) =>
        ({ fineId, method: 'BANK_TRANSFER', financialAccountId: bankAccountId, reference: 'TX 9-9-9' }) as never
      const first = await receiveFinePayment(input(a.id), 'fin-1', 'finance')
      await expect(receiveFinePayment(input(b.id), 'fin-1', 'finance')).rejects.toMatchObject({ status: 409 })
      await requestPaymentReversal(first.payment.id, 'Wrong student', 'fin-2')
      await approvePaymentReversal(first.payment.id, 'boss-1')
      await expect(receiveFinePayment(input(b.id), 'fin-1', 'finance')).resolves.toBeTruthy()
    })

    it('a bank payment without a reference is refused', async () => {
      const fine = await newFine(100)
      await expect(receiveFinePayment(
        { fineId: fine.id, method: 'BANK_TRANSFER', financialAccountId: bankAccountId } as never, 'fin-1', 'finance',
      )).rejects.toMatchObject({ status: 422 })
    })
  })

  describe('who may take it, and what the database keeps', () => {
    it('a staff member cannot take payment of their own fine (SoD-07)', async () => {
      const staff = await db.prisma.staffProfile.create({
        data: {
          uid: 'itest-lp-staff', employeeNo: 'EMP-LP-1', firstName: 'S', lastName: 'T', email: 'lp@itest.invalid',
          role: 'academic', department: 'Maths', jobTitle: 'Teacher', dateJoined: new Date('2020-01-01'),
        },
      })
      const fine = await db.prisma.libraryFine.create({
        data: { staffId: staff.id, bookTitle: 'Atlas', amount: 500, reason: 'late', markedByUid: 'lib-1' } as never,
      })
      await expect(receiveFinePayment(cash(fine.id) as never, 'itest-lp-staff', 'finance')).rejects.toMatchObject({ status: 403 })
      expect(await fineRow(fine.id)).toMatchObject({ status: 'PENDING' })
      await expect(receiveFinePayment(cash(fine.id) as never, 'fin-1', 'finance')).resolves.toBeTruthy()
    })

    it('the database refuses to change the money of a payment, to delete one, or to un-reverse one', async () => {
      const fine = await newFine(640)
      const { payment } = await receiveFinePayment(cash(fine.id) as never, 'fin-1', 'finance')
      await expect(db.prisma.libraryFinePayment.update({ where: { id: payment.id }, data: { amount: 1 } })).rejects.toThrow()
      await expect(db.prisma.libraryFinePayment.delete({ where: { id: payment.id } })).rejects.toThrow()
      await requestPaymentReversal(payment.id, 'Error', 'fin-2')
      await approvePaymentReversal(payment.id, 'boss-1')
      await expect(db.prisma.libraryFinePayment.update({ where: { id: payment.id }, data: { status: 'RECORDED' } })).rejects.toThrow()
    })

    it('numbers for payments taken at the same moment are distinct with no gap', async () => {
      const fines = await Promise.all([newFine(100), newFine(100), newFine(100), newFine(100)])
      const results = await db.runConcurrently(4, async ({ client, barrier, index }) => {
        holder.current = patient(client) as unknown as Record<string, unknown>
        await barrier()
        return receiveFinePayment(cash(fines[index]!.id) as never, 'fin-1', 'finance')
      })
      use(db)
      const numbers = results.flatMap((r: PromiseSettledResult<{ payment: { paymentNumber: string } }>) => (r.status === 'fulfilled' ? [r.value.payment.paymentNumber] : []))
      expect(numbers).toHaveLength(4)
      const counters = numbers.map((n) => Number(n.split('-')[2])).sort((x, y) => x - y)
      expect(counters[3]! - counters[0]!).toBe(3)
    })
  })
})
