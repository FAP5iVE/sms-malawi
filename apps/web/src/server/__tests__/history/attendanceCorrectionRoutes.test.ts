// @vitest-environment node
/**
 * Historical Continuity HC-1.2 — the attendance correction endpoints: who may read the history, what the register
 * save answers when a reason is missing, and where the routes are mounted.
 */
import { readFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ mark: vi.fn(), range: vi.fn(), day: vi.fn(), student: vi.fn() }))

vi.mock('@/lib/verifyAuth', () => ({
  verifyAuth: (req: { headers: Record<string, string>; user?: unknown }, _res: unknown, next: () => void) => {
    const role = req.headers['x-test-role']!
    req.user = { uid: `uid-${role}`, role }
    next()
  },
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: { class: { findUnique: async () => ({ teacherId: 'uid-academic' }) } } }))
vi.mock('@/server/services/history/academicTerms', () => ({ getTermCalendar: vi.fn(), saveTermCalendar: vi.fn() }))
vi.mock('@/server/services/attendanceService', () => ({
  markAttendance: h.mark, resolveTermDateRange: h.range, RosterChangedError: class extends Error {},
}))
vi.mock('@/server/services/history/attendanceCorrections', async () => ({
  ReasonRequiredError: class extends Error {
    status = 422
    code = 'REASON_REQUIRED'
    constructor(readonly changes: unknown[]) { super('A reason is needed to change attendance for a past day.') }
  },
  getClassDayCorrections: h.day,
  getStudentCorrections: h.student,
}))

import express from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { attendanceRouter } from '@/server/routes/attendance'
import { attendanceCorrectionsRouter, studentAttendanceCorrectionsRouter } from '@/server/routes/history'
import { ReasonRequiredError } from '@/server/services/history/attendanceCorrections'

let server: Server
let base = ''
beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/attendance/corrections', verifyAuth, attendanceCorrectionsRouter)
  app.use('/students/:studentId/attendance-corrections', verifyAuth, studentAttendanceCorrectionsRouter)
  app.use('/attendance', attendanceRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close() })
beforeEach(() => {
  h.mark.mockReset().mockResolvedValue(undefined)
  h.range.mockReset().mockResolvedValue({ start: new Date('2026-09-01T00:00:00Z'), end: new Date('2026-12-18T23:59:59Z') })
  h.day.mockReset().mockResolvedValue([])
  h.student.mockReset().mockResolvedValue([])
})

const call = async (role: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-test-role': role, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
const marks = { date: '2026-10-14', entries: [{ studentId: 's1', status: 'PRESENT' }] }

describe('POST /attendance/class/:classId', () => {
  it('passes the reason on to the save', async () => {
    const res = await call('academic', '/attendance/class/c1', { ...marks, reasonCode: 'OTHER', reasonText: ' Gate list was wrong ' })
    expect(res.status).toBe(200)
    expect(h.mark).toHaveBeenCalledWith('c1', '2026-10-14', marks.entries, 'uid-academic', 'academic',
      { reasonCode: 'OTHER', reasonText: 'Gate list was wrong' })
  })

  it('answers 422 with a code and the changes when a reason is missing', async () => {
    const changes = [{ studentId: 's1', from: 'ABSENT', to: 'PRESENT' }]
    h.mark.mockRejectedValue(new ReasonRequiredError(changes as never))
    expect(await call('academic', '/attendance/class/c1', marks)).toEqual({
      status: 422,
      body: { error: 'A reason is needed to change attendance for a past day.', code: 'REASON_REQUIRED', changes },
    })
  })

  it('answers 400 to a reason it does not know, and saves nothing', async () => {
    expect((await call('academic', '/attendance/class/c1', { ...marks, reasonCode: 'NOPE' })).status).toBe(400)
    expect(h.mark).not.toHaveBeenCalled()
  })
})

const STAFF = ['admin', 'high_rank', 'lower_rank', 'academic', 'exam_officer']
const OTHERS = ['student', 'parent', 'finance', 'library', 'hr']

describe('reading corrections', () => {
  const classPath = '/attendance/corrections?classId=c1&date=2026-10-14'
  const studentPath = '/students/s1/attendance-corrections?year=2026%2F2027&term=1'

  it.each(STAFF)('lets %s read a register’s and a student’s corrections', async (role) => {
    expect((await call(role, classPath)).status).toBe(200)
    expect((await call(role, studentPath)).status).toBe(200)
    expect(h.day).toHaveBeenCalledWith('c1', '2026-10-14')
    expect(h.range).toHaveBeenCalledWith('2026/2027', 1)
    expect(h.student).toHaveBeenCalledWith('s1', { start: new Date('2026-09-01T00:00:00Z'), end: new Date('2026-12-18T23:59:59Z') })
  })

  it.each(OTHERS)('refuses %s: the history is for staff only', async (role) => {
    expect((await call(role, classPath)).status).toBe(403)
    expect((await call(role, studentPath)).status).toBe(403)
    expect(h.day).not.toHaveBeenCalled()
    expect(h.student).not.toHaveBeenCalled()
  })

  it.each([
    '/attendance/corrections?date=2026-10-14',
    '/attendance/corrections?classId=c1',
    '/attendance/corrections?classId=c1&date=14-10-2026',
    '/students/s1/attendance-corrections?year=2026&term=1',
    '/students/s1/attendance-corrections?year=2026%2F2027&term=4',
    '/students/s1/attendance-corrections?year=2026%2F2027',
  ])('answers 400 to %s', async (path) => {
    expect((await call('admin', path)).status).toBe(400)
  })
})

describe('mounting', () => {
  it('mounts both with sign-in, ahead of the routers that share their prefix', () => {
    const app = readFileSync(new URL('../../../lib/api-app.ts', import.meta.url), 'utf8')
    const at = (line: RegExp) => {
      const index = app.search(line)
      expect(index, String(line)).toBeGreaterThan(-1)
      return index
    }
    expect(at(/^\s*app\.use\('\/attendance\/corrections',\s*verifyAuth,\s*attendanceCorrectionsRouter\)/m))
      .toBeLessThan(at(/^\s*app\.use\('\/attendance',\s*attendanceRouter\)/m))
    expect(at(/^\s*app\.use\('\/students\/:studentId\/attendance-corrections',\s*verifyAuth,\s*studentAttendanceCorrectionsRouter\)/m))
      .toBeLessThan(at(/^\s*app\.use\('\/students',\s*studentsRouter\)/m))
  })
})
