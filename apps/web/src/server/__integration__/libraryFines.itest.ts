/**
 * libraryFines.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P6-01 (M10; CHK-12, INV-12, TRG-08, UQ-LFN, PR-23, PR-25).
 *
 * On a REAL Postgres:
 *   1. A fine names exactly one real borrower, amountPaid agrees with the status, a fine is never deleted, and a loan
 *      has one live fine of each kind.
 *   2. Fines raised at the same moment get their own LFN numbers with no gap.
 *   3. With finance.v2.fines on, a fine is booked as owed (Dr 1110 / Cr 4300) in the same transaction, payment then
 *      credits 1110 and a waiver posts PR-25. A fine raised with the flag off keeps the old booking.
 *   4. Two returns of one loan at the same moment charge the borrower once.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. Each run builds and drops its own database (see harness.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({ current: null as null | Record<string, unknown>, fines: false }))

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
vi.mock('@/server/services/algoliaService', () => ({ indexBook: vi.fn(), updateBook: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (m: string) => m === 'fines' && holder.fines),
  get: vi.fn(async () => 100),
  getMany: vi.fn(async () => ({})),
}))

import { assessFine, approveFineWaiver, createFineWaiverRequest, payLibraryFine } from '../services/libraryWorkflowService'
import { returnBook } from '../services/libraryService'

const use = (db: TestDb) => { holder.current = patient(db.prisma) as unknown as Record<string, unknown> }

describe.skipIf(!integrationEnabled())('library fines v2 (P6-01)', () => {
  let db: TestDb
  let seq = 0

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    use(db)
  }, 240_000)
  afterAll(async () => { await db?.teardown().catch(() => undefined) })

  async function newStudent() {
    const n = ++seq
    return db.prisma.student.create({
      data: {
        registrationNo: `ITEST-LF${n}`, firstName: 'Test', lastName: `Student${n}`,
        dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE', district: 'Blantyre',
        guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
  }
  const raw = (data: Record<string, unknown>) =>
    db.prisma.libraryFine.create({ data: { bookTitle: 'Atlas', amount: 1000, reason: 'late', markedByUid: 'u1', ...data } as never })
  const journalOf = (reference: string) => db.prisma.$queryRawUnsafe<Array<{ code: string; debit: string; credit: string }>>(
    `SELECT a.code, l.debit::text, l.credit::text FROM journal_entries je
       JOIN journal_lines l ON l."journalEntryId" = je.id JOIN chart_of_accounts a ON a.id = l."accountId"
      WHERE je.reference = $1 AND je."isPosted" ORDER BY a.code`, reference)

  describe('the rules the database keeps', () => {
    it('refuses a fine with two borrowers, none, or one who does not exist', async () => {
      const student = await newStudent()
      const staff = await db.prisma.staffProfile.create({
        data: {
          uid: 'itest-lf-staff', employeeNo: 'EMP-LF-1', firstName: 'S', lastName: 'T', email: 'lf@itest.invalid',
          role: 'academic', department: 'Maths', jobTitle: 'Teacher', dateJoined: new Date('2020-01-01'),
        },
      })
      await expect(raw({ studentId: student.id, staffId: staff.id })).rejects.toThrow(/one_borrower/)
      await expect(raw({})).rejects.toThrow(/one_borrower/)
      await expect(raw({ studentId: 'nobody' })).rejects.toThrow(/studentId_fkey/)
      await expect(raw({ staffId: 'nobody' })).rejects.toThrow(/staffId_fkey/)
      await expect(raw({ staffId: staff.id })).resolves.toBeTruthy()
    })

    it('keeps amountPaid in step with the status, and never above the amount', async () => {
      const student = await newStudent()
      const fine = await raw({ studentId: student.id })
      const set = (data: Record<string, unknown>) => db.prisma.libraryFine.update({ where: { id: fine.id }, data })
      await expect(set({ amountPaid: 1 })).rejects.toThrow(/paid_status/)                               // PENDING with money
      await expect(set({ status: 'PARTIALLY_PAID' })).rejects.toThrow(/paid_status/)                    // part paid with none
      await expect(set({ status: 'PAID', amountPaid: 1001 })).rejects.toThrow(/amount_paid/)            // over paid
      await expect(set({ status: 'PARTIALLY_PAID', amountPaid: 400 })).resolves.toMatchObject({ status: 'PARTIALLY_PAID' })
      await expect(set({ status: 'PAID', amountPaid: 600 })).rejects.toThrow(/paid_status/)             // PAID but short
    })

    it('fills amountPaid when an older version marks a pending fine PAID', async () => {
      const student = await newStudent()
      const fine = await raw({ studentId: student.id })
      const paid = await db.prisma.libraryFine.update({ where: { id: fine.id }, data: { status: 'PAID', paidAt: new Date() } })
      expect(Number(paid.amountPaid)).toBe(1000)
    })

    it('never deletes a fine, and a student with fines cannot be deleted', async () => {
      const student = await newStudent()
      const fine = await raw({ studentId: student.id })
      await expect(db.prisma.libraryFine.delete({ where: { id: fine.id } })).rejects.toThrow(/never deleted/)
      await expect(db.prisma.student.delete({ where: { id: student.id } })).rejects.toThrow()
    })

    it('allows one live fine of each kind per loan, and a new one once the first is cancelled', async () => {
      const student = await newStudent()
      const book = await db.prisma.book.create({
        data: { title: 'T', author: 'A', category: 'GENERAL', totalCopies: 1, availableCopies: 0 } as never,
      })
      const loan = await db.prisma.borrowing.create({
        data: { bookId: book.id, borrowerType: 'STUDENT', studentId: student.id, issuedByUid: 'u1', dueDate: new Date() } as never,
      })
      const first = await raw({ studentId: student.id, borrowingId: loan.id, kind: 'LATE' })
      await expect(raw({ studentId: student.id, borrowingId: loan.id, kind: 'LATE' })).rejects.toThrow(/borrowing_kind/)
      await expect(raw({ studentId: student.id, borrowingId: loan.id, kind: 'DAMAGED' })).resolves.toBeTruthy()
      await db.prisma.libraryFine.update({ where: { id: first.id }, data: { status: 'CANCELLED' } })
      await expect(raw({ studentId: student.id, borrowingId: loan.id, kind: 'LATE' })).resolves.toBeTruthy()
    })
  })

  describe('numbering', () => {
    it('gives fines raised at the same moment their own number, with no gap', async () => {
      const student = await newStudent()
      const results = await db.runConcurrently(4, async ({ client, barrier }) => {
        await barrier()
        const got: string[] = []
        for (let i = 0; i < 3; i += 1) {
          holder.current = patient(client) as unknown as Record<string, unknown>
          const fine = await assessFine(
            { studentId: student.id, bookTitle: 'Atlas', amount: 10, reason: 'r', kind: 'OTHER' }, 'u1', 'library',
          )
          got.push(fine.fineNumber!)
        }
        return got
      })
      use(db)
      const numbers = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
      expect(new Set(numbers).size).toBe(12)
      const year = new Date().toISOString().slice(0, 4)
      const counters = numbers.map((n) => Number(n.split('-')[2])).sort((a, b) => a - b)
      expect(numbers.every((n) => n.startsWith(`LFN-${year}-`))).toBe(true)
      expect(counters[counters.length - 1]! - counters[0]!).toBe(11)
    })
  })

  describe('booking (finance.v2.fines)', () => {
    it('flag on: raised as owed, paid against the receivable', async () => {
      holder.fines = true
      const student = await newStudent()
      const fine = await assessFine({ studentId: student.id, bookTitle: 'Atlas', amount: 1500, reason: 'r', kind: 'DAMAGED' }, 'u1', 'library')
      expect(fine.accruedAt).toBeTruthy()
      expect(await journalOf(fine.fineNumber!)).toEqual([
        { code: '1110', debit: '1500.00', credit: '0.00' }, { code: '4300', debit: '0.00', credit: '1500.00' },
      ])
      await payLibraryFine(fine.id, 'fin-1', 'finance')
      const reference = `LIB-${fine.id.slice(-8).toUpperCase()}`
      expect(await journalOf(reference)).toEqual([
        { code: '1000', debit: '1500.00', credit: '0.00' }, { code: '1110', debit: '0.00', credit: '1500.00' },
      ])
      const paid = await db.prisma.libraryFine.findUniqueOrThrow({ where: { id: fine.id } })
      expect(paid).toMatchObject({ status: 'PAID' })
      expect(Number(paid.amountPaid)).toBe(1500)
    })

    it('flag on: a waiver posts PR-25, and the fine then cannot be paid', async () => {
      holder.fines = true
      const student = await newStudent()
      const fine = await assessFine({ studentId: student.id, bookTitle: 'Atlas', amount: 800, reason: 'r', kind: 'LATE' }, 'u1', 'library')
      const requestId = await createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'lib-2', reason: 'Hardship' })
      await approveFineWaiver(requestId, 'boss-1')
      expect(await journalOf(`${fine.fineNumber}-W`)).toEqual([
        { code: '1110', debit: '0.00', credit: '800.00' }, { code: '4910', debit: '800.00', credit: '0.00' },
      ])
      const waived = await db.prisma.libraryFine.findUniqueOrThrow({ where: { id: fine.id } })
      expect(waived).toMatchObject({ status: 'WAIVED', waiverRequestId: requestId })
      await expect(payLibraryFine(fine.id, 'fin-1', 'finance')).rejects.toMatchObject({ status: 409 })
    })

    it('flag off: nothing is booked at assessment, and payment credits revenue as before', async () => {
      holder.fines = false
      const student = await newStudent()
      const fine = await assessFine({ studentId: student.id, bookTitle: 'Atlas', amount: 300, reason: 'r', kind: 'LATE' }, 'u1', 'library')
      expect(fine.accruedAt).toBeNull()
      expect(await journalOf(fine.fineNumber!)).toEqual([])
      await payLibraryFine(fine.id, 'fin-1', 'finance')
      expect((await journalOf(`LIB-${fine.id.slice(-8).toUpperCase()}`)).map((l: { code: string }) => l.code)).toEqual(['1000', '4300'])
    })
  })

  describe('returning a book', () => {
    it('two returns of one loan at the same moment charge the borrower once', async () => {
      holder.fines = true
      const student = await newStudent()
      const book = await db.prisma.book.create({
        data: { title: 'Race', author: 'A', category: 'GENERAL', totalCopies: 1, availableCopies: 0 } as never,
      })
      const loan = await db.prisma.borrowing.create({
        data: { bookId: book.id, borrowerType: 'STUDENT', studentId: student.id, issuedByUid: 'u1', dueDate: new Date(Date.now() + 86_400_000) } as never,
      })
      const results = await db.runConcurrently(2, async ({ client, barrier }) => {
        holder.current = patient(client) as unknown as Record<string, unknown>
        await barrier()
        return returnBook(loan.id, { condition: 'DAMAGED', fee: 2000 } as never, 'lib-1')
      })
      use(db)
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
      expect(refused.reason).toMatchObject({ status: 409 })
      const fines = await db.prisma.libraryFine.findMany({ where: { borrowingId: loan.id } })
      expect(fines).toHaveLength(1)
      expect((await db.prisma.book.findUniqueOrThrow({ where: { id: book.id } })).availableCopies).toBe(1)
    })
  })
})
