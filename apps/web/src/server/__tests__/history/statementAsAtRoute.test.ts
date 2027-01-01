// @vitest-environment node
/**
 * Historical Continuity HC-4.1: GET /finances/statements/:studentId?asAt=
 */
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ current: vi.fn(), asAt: vi.fn(), own: vi.fn(), v2: vi.fn() }))

vi.mock('@/lib/verifyAuth', () => ({
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  verifyAuth: (req: { headers: Record<string, string>; user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { uid: 'u1', role: req.headers['x-test-role'] }
    next()
  },
}))
vi.mock('@/server/middleware/verifyPermission', () => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next()
  return { requireFinancePermission: pass, requirePermission: pass, requireAnyPermission: pass }
})
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/studentStatementService', () => ({ generateStatement: h.current }))
vi.mock('@/server/services/history/statementAsAt', () => ({ generateStatementAsAt: h.asAt }))
vi.mock('@/server/services/studentService', () => ({ resolveStudentFromUid: h.own }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: h.v2,
  resolvePeriod: vi.fn(async (q: { academicYear?: string }) => ({ academicYear: q.academicYear ?? '2026/2027', term: 1 })),
}))

import express from 'express'
import { todayInSchool } from '@shared/utils/assignment'
import { financesRouter } from '@/server/routes/finances'

let server: Server
let base = ''
beforeAll(async () => {
  const app = express()
  app.use('/finances', financesRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/finances/statements`
})
afterAll(() => { server.close() })
beforeEach(() => {
  h.current.mockReset().mockResolvedValue({ pdf: Buffer.from('%PDF-now'), filename: 'now.pdf' })
  h.asAt.mockReset().mockResolvedValue({ pdf: Buffer.from('%PDF-then'), filename: 'then.pdf' })
  h.own.mockReset().mockResolvedValue({ id: 'own-student' })
  h.v2.mockReset().mockResolvedValue(true)
})

const get = async (query: string, role = 'finance') => {
  const res = await fetch(`${base}/s1${query}`, { headers: { 'x-test-role': role } })
  return { status: res.status, body: await res.text(), name: res.headers.get('content-disposition') }
}

describe('GET /finances/statements/:studentId', () => {
  it('prints the statement as it is now when no date is given', async () => {
    expect(await get('?term=1')).toMatchObject({ status: 200, body: '%PDF-now' })
    expect(h.current).toHaveBeenCalledWith('s1', '2026/2027', 1)
    expect(h.asAt).not.toHaveBeenCalled()
  })

  it('prints the statement as at the date asked for', async () => {
    expect(await get('?term=2&academicYear=2025/2026&asAt=2026-03-01')).toMatchObject({
      status: 200, body: '%PDF-then', name: 'inline; filename="then.pdf"',
    })
    expect(h.asAt).toHaveBeenCalledWith('s1', '2025/2026', 2, '2026-03-01')
    expect(h.current).not.toHaveBeenCalled()
  })

  it('accepts today', async () => {
    expect((await get(`?term=1&asAt=${todayInSchool()}`)).status).toBe(200)
  })

  it.each([
    ['', 'Choose a date.'],
    ['yesterday', 'Choose a date.'],
    ['2026-02-30', 'That date does not exist.'],
    ['2999-01-01', 'The date cannot be in the future.'],
  ])('refuses the date "%s"', async (asAt, message) => {
    const res = await get(`?term=1&asAt=${asAt}`)
    expect(res.status).toBe(400)
    expect(JSON.parse(res.body)).toEqual({ error: message })
    expect(h.asAt).not.toHaveBeenCalled()
    expect(h.current).not.toHaveBeenCalled()
  })

  it('gives a student their own, whatever the address says', async () => {
    await get('?term=1&asAt=2026-03-01', 'student')
    expect(h.asAt).toHaveBeenCalledWith('own-student', '2026/2027', 1, '2026-03-01')
  })

  it('is not available before the new receivables rules', async () => {
    h.v2.mockResolvedValue(false)
    expect((await get('?term=1&asAt=2026-03-01')).status).toBe(409)
    expect(h.asAt).not.toHaveBeenCalled()
  })
})
