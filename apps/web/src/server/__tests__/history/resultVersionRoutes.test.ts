// @vitest-environment node
/**
 * Historical Continuity HC-2.2 — GET /students/:studentId/result-versions and /compare: who may read them and what
 * they pass on.
 */
import { readFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ list: vi.fn(), compare: vi.fn() }))

vi.mock('@/lib/verifyAuth', () => ({
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}))
vi.mock('@/server/middleware/verifyPermission', async () => {
  const { hasPermission } = await import('@shared/types/permissions')
  const guard = (permission: never) => (
    req: { headers: Record<string, string> },
    res: { status(code: number): { json(body: unknown): void } },
    next: () => void,
  ) => (hasPermission(req.headers['x-test-role'] as never, permission)
    ? next()
    : res.status(403).json({ error: 'Access denied' }))
  return { requirePermission: guard, requireAnyPermission: guard }
})
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/server/services/attendanceService', () => ({ resolveTermDateRange: vi.fn() }))
vi.mock('@/server/services/history/academicTerms', () => ({ getTermCalendar: vi.fn(), saveTermCalendar: vi.fn() }))
vi.mock('@/server/services/history/attendanceCorrections', () => ({
  getClassDayCorrections: vi.fn(), getStudentCorrections: vi.fn(),
}))
vi.mock('@/server/services/history/policyRevisions', () => ({ listPolicyRevisions: vi.fn() }))
vi.mock('@/server/services/history/identityHistory', () => ({ listIdentityRevisions: vi.fn() }))
vi.mock('@/server/services/history/documentList', () => ({ listStudentDocuments: vi.fn() }))
vi.mock('@/server/services/history/resultVersions', () => ({
  listResultVersions: h.list, compareResultVersions: h.compare,
}))

import express from 'express'
import { resultVersionsRouter } from '@/server/routes/history'

let server: Server
let base = ''
beforeAll(async () => {
  const app = express()
  app.use('/students/:studentId/result-versions', resultVersionsRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/students/s1/result-versions`
})
afterAll(() => { server.close() })
beforeEach(() => {
  h.list.mockReset().mockResolvedValue([])
  h.compare.mockReset().mockResolvedValue({})
})

const call = async (path: string, role = 'exam_officer') => (await fetch(`${base}${path}`, { headers: { 'x-test-role': role } })).status
const PERIOD = '?academicYear=2025%2F2026&term=1'

describe('GET /students/:studentId/result-versions', () => {
  it.each(['admin', 'high_rank', 'exam_officer'])('lets %s read', async (role) => {
    expect(await call(PERIOD, role)).toBe(200)
    expect(h.list).toHaveBeenCalledWith('s1', '2025/2026', 1)
  })

  it.each(['academic', 'finance', 'student', 'parent'])('refuses %s', async (role) => {
    expect(await call(PERIOD, role)).toBe(403)
    expect(await call(`/compare${PERIOD}&from=1&to=2`, role)).toBe(403)
    expect(h.list).not.toHaveBeenCalled()
    expect(h.compare).not.toHaveBeenCalled()
  })

  it('compares the two versions asked for', async () => {
    expect(await call(`/compare${PERIOD}&from=1&to=2`)).toBe(200)
    expect(h.compare).toHaveBeenCalledWith('s1', '2025/2026', 1, 1, 2)
  })

  it('refuses a missing or wrong period or version', async () => {
    expect(await call('')).toBe(400)
    expect(await call('?academicYear=2025&term=1')).toBe(400)
    expect(await call('?academicYear=2025%2F2026&term=4')).toBe(400)
    expect(await call(`/compare${PERIOD}&from=0&to=2`)).toBe(400)
    expect(await call(`/compare${PERIOD}&from=1`)).toBe(400)
  })

  it('passes a missing version through as not found', async () => {
    h.compare.mockRejectedValue(Object.assign(new Error('That version does not exist.'), { status: 404 }))

    expect(await call(`/compare${PERIOD}&from=1&to=9`)).toBe(404)
  })

  it('is mounted before the students router', () => {
    const app = readFileSync('src/lib/api-app.ts', 'utf8')
    const mine = app.indexOf("app.use('/students/:studentId/result-versions'")
    expect(mine).toBeGreaterThan(-1)
    expect(mine).toBeLessThan(app.indexOf("app.use('/students',"))
  })
})
