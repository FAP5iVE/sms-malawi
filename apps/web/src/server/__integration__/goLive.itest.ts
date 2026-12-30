/**
 * [PLAN]: Finance Hardening Plan P9-06. The enforcement migration (I-136 voided invoices, validated constraints,
 *   golive_signoffs trigger), the integrity rules added for go-live on real Postgres, and the sign-off itself.
 */
import { randomBytes } from 'node:crypto'
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000, hookTimeout: 600_000 })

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
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/settingsService', async () => {
  const { FINANCE_V2_MODULES } = await import('@shared/types/settings')
  return {
    isFinanceV2: vi.fn(async () => true),
    getFinanceV2Flags: vi.fn(async () => Object.fromEntries(FINANCE_V2_MODULES.map((m) => [m, true]))),
    getCurrentPeriod: vi.fn(async () => ({ term: 1, academicYear: '2026/2027' })),
    getTermDates: vi.fn(async () => ({ term1: {}, term2: {}, term3: {} })),
    get: vi.fn(async () => 1),
  }
})

import * as accounts from '../services/financialAccountService'
import { generatePeriods } from '../services/financialPeriodService'
import { peekIntegrity } from '../services/integrityMonitorService'
import { getGoLiveStatus, signGoLive, withdrawGoLive } from '../services/goLiveService'
import { uatScriptsFor } from '@shared/types/finance-control'

const FINANCE = 'itest-golive-finance'
const HIGH = 'itest-golive-high'
const sign = (uid: string, role: 'finance' | 'high_rank') =>
  signGoLive({ scripts: uatScriptsFor(role).map((s) => s.id), backupReference: 'branch pre-golive' }, uid, role)

describe.skipIf(!integrationEnabled())('go-live (P9-06)', () => {
  let db: TestDb
  let studentId = ''

  const invoice = (number: string) => db.prisma.invoice.create({
    data: {
      invoiceNumber: number, studentId, academicYear: '2026/2027', term: 1, subtotal: 100, totalAmount: 100,
      paidAmount: 0, balance: 100, status: 'UNPAID', dueDate: new Date('2027-01-31'), recognitionStatus: 'POSTED',
      lineItems: { create: [{ feeName: 'Tuition', amount: 100, paidAmount: 0, balance: 100 }] },
    },
  })

  beforeAll(async () => {
    process.env.FINANCE_DATA_KEY = randomBytes(32).toString('hex')
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    studentId = (await db.prisma.student.create({
      data: {
        registrationNo: 'ITEST-GL-1', firstName: 'Go', lastName: 'Live', dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE',
        district: 'Blantyre', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })).id
  })
  afterAll(async () => {
    delete process.env.FINANCE_DATA_KEY
    await db?.teardown()
  })

  it('holds one live invoice per student and term, and lets a voided term be billed again (I-136)', async () => {
    const first = await invoice('INV-GL-1')
    await expect(invoice('INV-GL-2')).rejects.toBeTruthy()
    await db.prisma.invoice.update({ where: { id: first.id }, data: { status: 'VOID' } })
    await expect(invoice('INV-GL-3')).resolves.toBeTruthy()
    await db.prisma.invoice.updateMany({ where: { studentId }, data: { status: 'VOID' } })
  })

  it('leaves no constraint unvalidated on a fresh database', async () => {
    const rows = await db.prisma.$queryRaw<unknown[]>`
      SELECT "conname"::text FROM "pg_constraint" WHERE NOT "convalidated" AND "connamespace" = current_schema()::regnamespace`
    expect(rows).toEqual([])
  })

  it('runs every integrity rule on real Postgres', async () => {
    expect((await peekIntegrity()).failed).toEqual([])
  })

  it('is blocked, and refuses to be signed, while no payment account exists', async () => {
    const status = await getGoLiveStatus()
    expect(status.ready).toBe(false)
    expect(status.checks.find((c) => c.id === 'accounts')?.ok).toBe(false)
    await expect(sign(FINANCE, 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('is signed by Finance then High Rank, never edited, and withdrawn together', async () => {
    for (const [uid, role] of [[FINANCE, 'finance'], [HIGH, 'high_rank']] as const) {
      await db.prisma.staffProfile.create({
        data: {
          uid, employeeNo: uid, firstName: role, lastName: 'Signer', email: `${role}@example.test`, role,
          department: 'Admin', jobTitle: 'Officer', dateJoined: new Date('2020-01-01'),
        },
      })
    }
    const draft = await accounts.createAccount({
      category: 'BANK', displayName: 'Fees Bank', providerName: 'FDH Bank', registeredName: 'Example School Trust',
      accountNumber: '1002345678', supportedMethods: ['BANK_TRANSFER'], allowedUses: ['RECEIVE_STUDENT_PAYMENTS'], ledger: { mode: 'create' },
    } as never, FINANCE)
    await accounts.submitAccount(draft.id, FINANCE)
    await accounts.decideDraft(draft.id, 'APPROVE', null, HIGH)
    await generatePeriods({ fiscalYear: new Date().getUTCMonth() >= 8 ? new Date().getUTCFullYear() : new Date().getUTCFullYear() - 1 } as never, FINANCE)

    const ready = await getGoLiveStatus()
    expect(ready.checks.filter((c) => !c.ok && c.level === 'blocker')).toEqual([])

    await expect(sign(HIGH, 'high_rank')).rejects.toThrow('Finance signs first')
    await expect(signGoLive({ scripts: ['counter'], backupReference: 'x y z' }, FINANCE, 'finance')).rejects.toThrow('Missing')
    await expect(sign('someone', 'finance' as never)).resolves.toMatchObject({ live: false })
    await expect(sign(FINANCE, 'finance')).rejects.toThrow('already signed')
    await expect(sign('someone', 'high_rank')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    const live = await sign(HIGH, 'high_rank')
    expect(live.live).toBe(true)

    const first = live.signoffs.find((s) => s.role === 'finance')!
    await expect(db.prisma.goLiveSignoff.update({ where: { id: first.id }, data: { note: 'changed' } })).rejects.toBeTruthy()
    await expect(db.prisma.goLiveSignoff.delete({ where: { id: first.id } })).rejects.toBeTruthy()
    const after = await withdrawGoLive(first.id, 'Counter script failed on a retest', HIGH, 'high_rank')
    expect(after.signoffs).toEqual([])
  })
})
