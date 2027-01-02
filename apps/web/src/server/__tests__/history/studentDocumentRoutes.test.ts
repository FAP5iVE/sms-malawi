// @vitest-environment node
/**
 * Historical Continuity HC-2.3 — GET /students/:studentId/documents: who may read it, what it passes on, and that it
 * is mounted ahead of the students router.
 */
import { readFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ list: vi.fn() }))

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
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/history/documentList', () => ({ listStudentDocuments: h.list }))

import express from 'express'
import { studentDocumentsRouter } from '@/server/routes/history'

let server: Server
let base = ''
beforeAll(async () => {
  const app = express()
  app.use('/students/:studentId/documents', studentDocumentsRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/students/s1/documents`
})
afterAll(() => { server.close() })
beforeEach(() => { h.list.mockReset().mockResolvedValue([]) })

const call = async (role: string, query = '') => (await fetch(`${base}${query}`, { headers: { 'x-test-role': role } })).status

describe('GET /students/:studentId/documents', () => {
  it.each(['admin', 'high_rank', 'exam_officer'])('lets %s read', async (role) => {
    expect(await call(role)).toBe(200)
    expect(h.list).toHaveBeenCalledWith('s1', {})
  })

  it.each(['academic', 'finance', 'student', 'parent'])('refuses %s', async (role) => {
    expect(await call(role)).toBe(403)
    expect(h.list).not.toHaveBeenCalled()
  })

  it('passes the filter on, and refuses an unknown kind', async () => {
    expect(await call('admin', '?kind=TRANSCRIPT')).toBe(200)
    expect(h.list).toHaveBeenCalledWith('s1', { kind: 'TRANSCRIPT' })
    expect(await call('admin', '?kind=PAYSLIP')).toBe(400)
  })

  it('is mounted before the students router', () => {
    const app = readFileSync('src/lib/api-app.ts', 'utf8')
    const mine = app.indexOf("app.use('/students/:studentId/documents'")
    expect(mine).toBeGreaterThan(-1)
    expect(mine).toBeLessThan(app.indexOf("app.use('/students',"))
  })
})
