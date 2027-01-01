/**
 * studentPublication.itest.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 SIS-2: what a learner can read of unreleased or fee-held results
 * (transcript, stored transcript file, /reports/student), and restoring an archived class.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import express, { type NextFunction, type Request, type Response } from 'express'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { NextRequest } from 'next/server'
import { createTestDb, integrationEnabled, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
  token: null as null | { uid: string; role: string },
}))

vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get(_target, prop) {
      if (!holder.current) throw new Error('A service used the global Prisma client outside a test database.')
      const value = holder.current[prop as string]
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(holder.current) : value
    },
  }),
  withRetry: (fn: () => unknown) => fn(),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/redis', () => ({ getRedis: () => null }))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(), getSchoolDisplayName: vi.fn(async () => 'School') }))
vi.mock('@/lib/verifyAuth', () => ({
  getAdminApp: () => ({}),
  getIdTokenFromRequest: vi.fn(async () => holder.token),
  verifyAuth: (req: Request, _res: Response, next: NextFunction) => {
    const role = String(req.headers['x-role'])
    req.user = { uid: `uid-${role}`, role } as unknown as Request['user']
    next()
  },
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { TRANSCRIPT: 'transcript' },
  canReadFile: () => true,
  streamFile: vi.fn(async () => ({ buffer: Buffer.from('%PDF'), mimeType: 'application/pdf', filename: 't.pdf' })),
  uploadFile: vi.fn(),
  getSignedViewUrl: vi.fn(),
  deleteFile: vi.fn(),
}))
vi.mock('@/server/services/assignmentService', () => ({ canAccessAssignmentFile: vi.fn(async () => false) }))
vi.mock('@/server/services/settingsService', () => ({
  get: vi.fn(async () => undefined),
  getMany: vi.fn(async () => ({})),
  getIdentitySettings: vi.fn(async () => ({ schoolName: 'School', address: 'Blantyre', timezone: 'Africa/Blantyre' })),
}))

import { GET as getFile } from '@/app/api/files/[fileId]/route'
import { reportsRouter } from '@/server/routes/reports'
import { getTranscriptData } from '../services/transcriptService'
import { sealClassResults } from '../services/history/resultSealing'
import * as classService from '../services/classService'

const YEAR = '2026/2027'

let db: TestDb
let server: Server
let base = ''

const newClass = (name: string, extra: Record<string, unknown> = {}) =>
  db.prisma.class.create({ data: { name, form: 1, academicYear: YEAR, ...extra } })

/** A learner with computed results for terms 1 and 2; only term 1 is released. */
async function learnerWithTwoTerms() {
  const cls = await newClass('Form 1A')
  const student = await db.prisma.student.create({
    data: {
      registrationNo: 'PUB-1', firebaseUid: 'uid-student', transcriptKey: 'transcript_PUB-1', classId: cls.id,
      firstName: 'First', lastName: 'Last', dateOfBirth: new Date('2010-01-01T00:00:00Z'), sex: 'FEMALE',
      district: 'Blantyre', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
    },
  })
  for (const term of [1, 2]) {
    await db.prisma.exam.create({
      data: {
        classId: cls.id, academicYear: YEAR, term, type: 'END_TERM',
        status: term === 1 ? 'RESULTS_RELEASED' : 'RESULTS_APPROVED',
        title: 'English end of term', subject: 'English', date: new Date('2027-01-01'),
        timeStart: '08:00', timeEnd: '10:00', venue: 'Hall', createdByUid: 'uid-admin',
      },
    })
    await db.prisma.termResult.create({
      data: {
        studentId: student.id, classId: cls.id, academicYear: YEAR, term, totalMark: 70, average: 70,
        grade: 'B', passStatus: true, subjectResults: { English: { average: 70, grade: 'B', pass: true } },
      },
    })
  }
  await seal(cls.id, 1)
  return { student, cls }
}

/** A real release also seals each result (HC-2.1); a published transcript is read from that. */
const seal = (classId: string, term: number) => sealClassResults(classId, YEAR, term, { uid: 'uid-admin', role: 'admin' })

async function releaseTerm2() {
  await db.prisma.exam.updateMany({ where: { term: 2 }, data: { status: 'RESULTS_RELEASED' } })
  const exam = await db.prisma.exam.findFirstOrThrow({ where: { term: 2 } })
  await seal(exam.classId, 2)
}

async function oweForTerm(studentId: string, term: number) {
  await db.prisma.invoice.create({
    data: {
      invoiceNumber: `INV-${term}`, studentId, academicYear: YEAR, term,
      subtotal: 100, totalAmount: 100, balance: 100, dueDate: new Date('2027-01-01'),
    },
  })
}

async function report(role: string, query = '') {
  const res = await fetch(`${base}/reports/student${query}`, { headers: { 'x-role': role } })
  return { status: res.status, body: (await res.json()) as Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
}

const openTranscript = async (role: string) => {
  holder.token = { uid: `uid-${role}`, role }
  const res = await getFile(
    new NextRequest('http://localhost/api/files/transcript_PUB-1', { headers: { authorization: 'Bearer t' } }),
    { params: Promise.resolve({ fileId: 'transcript_PUB-1' }) },
  )
  return res.status
}

describe.skipIf(!integrationEnabled())('Student 360 SIS-2: publication rules and class restore', () => {
  beforeAll(async () => {
    db = await createTestDb()
    holder.current = db.prisma as unknown as Record<string, unknown>
    const app = express()
    app.use('/reports', reportsRouter)
    app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
      res.status(err.status ?? 500).json({ error: err.message })
    })
    await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()) })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }, 240_000)

  afterAll(async () => {
    server?.close()
    holder.current = null
    await db?.teardown()
  })

  beforeEach(async () => {
    await db.prisma.$executeRawUnsafe('TRUNCATE TABLE students, classes, exams, audit_logs CASCADE')
  })

  it('a transcript leaves out a term that is not released', async () => {
    const { student } = await learnerWithTwoTerms()
    const held = await getTranscriptData(student.id)
    expect(held.records.map((r) => r.term)).toEqual([1])
    expect(held.withheldTerms).toBe(1)

    await releaseTerm2()
    const all = await getTranscriptData(student.id)
    expect(all.records.map((r) => r.term)).toEqual([1, 2])
    expect(all.withheldTerms).toBe(0)
  })

  it('a learner cannot open a stored transcript while a term is waiting for release; staff can', async () => {
    await learnerWithTwoTerms()
    expect(await openTranscript('student')).toBe(403)
    expect(await openTranscript('exam_officer')).toBe(200)

    await releaseTerm2()
    expect(await openTranscript('student')).toBe(200)
  })

  it('the learner report holds only released terms with the fees paid, and finds the learner by sign-in', async () => {
    const { student } = await learnerWithTwoTerms()

    const own = await report('student', '?studentId=someone-else')
    expect(own.status).toBe(200)
    expect(own.body.results.map((r: { term: number }) => r.term)).toEqual([1])
    expect(own.body.withheld).toEqual([])

    await oweForTerm(student.id, 1)
    const owing = await report('student')
    expect(owing.body.results).toEqual([])
    expect(owing.body.withheld).toEqual([{ academicYear: YEAR, term: 1 }])

    const staff = await report('high_rank', `?studentId=${student.id}`)
    expect(staff.status).toBe(200)
    expect(staff.body.results).toHaveLength(2)
  })

  it('a sign-in with no student record gets a clear 404 from the report', async () => {
    const res = await report('student')
    expect(res).toEqual({ status: 404, body: { error: 'No student record is linked to your account.' } })
  })

  it('restoring a class is refused when its old teacher now leads another class', async () => {
    const old = await newClass('Form 1A', { teacherId: 'uid-teacher', status: 'ARCHIVED' })
    const current = await newClass('Form 1B', { teacherId: 'uid-teacher' })

    await expect(classService.updateClass(old.id, { status: 'ACTIVE' }, 'uid-admin', 'admin'))
      .rejects.toMatchObject({ status: 409 })
    expect((await db.prisma.class.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('ARCHIVED')

    await db.prisma.class.update({ where: { id: current.id }, data: { teacherId: null } })
    await classService.updateClass(old.id, { status: 'ACTIVE' }, 'uid-admin', 'admin')
    expect((await db.prisma.class.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('ACTIVE')
  })
})
