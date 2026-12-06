/**
 * invoiceNumbering.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-07 (X-25, X-26).
 *
 * On a REAL Postgres: numbers taken at the same moment are unique with no gap, a rolled-back transaction gives its
 * number back, and an invoice written by any other route moves the counter past its number.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. Each run builds and drops its own database (see harness.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'
import { nextInvoiceNumber, nextNumber } from '../services/invoiceNumberService'

vi.setConfig({ testTimeout: 240_000 })

describe.skipIf(!integrationEnabled())('sequential numbering (P2-07)', () => {
  let db: TestDb

  beforeAll(async () => {
    db = await createTestDb()
  }, 240_000)

  afterAll(async () => {
    await db?.teardown()
  })

  const take = (scope: string) => patient(db.prisma).$transaction((tx) => nextNumber(tx, 'ITEST', scope))

  it('gives numbers taken at the same moment each their own, with no gap', async () => {
    const results = await db.runConcurrently(5, async ({ client, barrier }) => {
      await barrier()
      const got: number[] = []
      for (let i = 0; i < 4; i += 1) got.push(await patient(client).$transaction((tx) => nextNumber(tx, 'ITEST', 'a')))
      return got
    })
    const numbers = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).sort((a, b) => a - b)
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
  })

  it('gives a number back when the transaction that took it is rolled back', async () => {
    expect(await take('b')).toBe(1)
    await expect(patient(db.prisma).$transaction(async (tx) => {
      expect(await nextNumber(tx, 'ITEST', 'b')).toBe(2)
      throw new Error('the invoice could not be saved')
    })).rejects.toThrow('could not be saved')
    expect(await take('b')).toBe(2)
  })

  it('keeps the invoice counter past numbers written by another route', async () => {
    const student = await db.prisma.student.create({
      data: {
        registrationNo: 'ITEST-NUM-1', firstName: 'Test', lastName: 'Student', dateOfBirth: new Date('2010-01-01'),
        sex: 'FEMALE', district: 'Blantyre', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
    await db.prisma.invoice.create({
      data: {
        invoiceNumber: 'INV-2031-0041', studentId: student.id, academicYear: '2031/2032', term: 1,
        subtotal: 1, totalAmount: 1, balance: 1, dueDate: new Date('2031-01-31'),
      },
    })
    expect(await patient(db.prisma).$transaction((tx) => nextInvoiceNumber(tx, '2031/2032'))).toBe('INV-2031-0042')
  })
})
