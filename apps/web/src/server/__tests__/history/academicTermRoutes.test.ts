// @vitest-environment node
/**
 * Historical Continuity HC-1.1 — GET/PUT /settings/academic-terms: who may call it, what it refuses, what it passes
 * on, and that it is mounted where the settings router cannot swallow it.
 */
import { readFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }))

vi.mock('@/lib/verifyAuth', () => ({
  requireRole: (allowed: string[]) => (
    req: { headers: Record<string, string>; user?: unknown },
    res: { status(code: number): { json(body: unknown): void } },
    next: () => void,
  ) => {
    const role = req.headers['x-test-role']!
    req.user = { uid: `uid-${role}`, role }
    return allowed.includes(role) ? next() : res.status(403).json({ error: 'Access denied for your role' })
  },
}))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/history/academicTerms', () => ({ getTermCalendar: h.get, saveTermCalendar: h.save }))

import express from 'express'
import { academicTermsRouter } from '@/server/routes/history'

let server: Server
let base = ''
beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/settings/academic-terms', academicTermsRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/settings/academic-terms`
})
afterAll(() => { server.close() })
beforeEach(() => {
  h.get.mockReset().mockResolvedValue({ academicYear: '2025/2026', terms: [] })
  h.save.mockReset().mockResolvedValue({ academicYear: '2025/2026', terms: [] })
})

const call = async (role: string, method: 'GET' | 'PUT', query: string, body?: unknown) => {
  const res = await fetch(`${base}${query}`, {
    method,
    headers: { 'x-test-role': role, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as { error?: string } }
}
const year = '?year=2025%2F2026'
const term1 = { term: 1, startDate: '2025-09-08', endDate: '2025-12-19' }

describe('/settings/academic-terms', () => {
  it.each(['admin', 'high_rank'])('lets %s read and save', async (role) => {
    expect((await call(role, 'GET', year)).status).toBe(200)
    expect((await call(role, 'PUT', year, { terms: [term1], expected: [] })).status).toBe(200)
    expect(h.get).toHaveBeenCalledWith('2025/2026')
    expect(h.save).toHaveBeenCalledWith({ academicYear: '2025/2026', terms: [term1], expected: [] }, { uid: `uid-${role}`, role })
  })

  it.each(['academic', 'finance', 'exam_officer', 'hr', 'student', 'parent'])('refuses %s', async (role) => {
    expect((await call(role, 'GET', year)).status).toBe(403)
    expect((await call(role, 'PUT', year, { terms: [] })).status).toBe(403)
    expect(h.save).not.toHaveBeenCalled()
  })

  it('answers 400 without a proper year', async () => {
    expect((await call('admin', 'GET', '')).status).toBe(400)
    expect((await call('admin', 'PUT', '?year=2025', { terms: [] })).status).toBe(400)
    expect(h.get).not.toHaveBeenCalled()
  })

  it('answers 400 with the reason for overlapping terms and saves nothing', async () => {
    const res = await call('admin', 'PUT', year, {
      terms: [term1, { term: 2, startDate: '2025-12-19', endDate: '2026-04-03' }],
      expected: [],
    })
    expect(res).toEqual({ status: 400, body: { error: 'Term 2 must start after Term 1 ends (19 Dec 2025).' } })
    expect(h.save).not.toHaveBeenCalled()
  })

  it('answers 400 when the list of terms is missing', async () => {
    expect((await call('admin', 'PUT', year, {})).status).toBe(400)
    // What the screen had loaded is required, or one person's save could wipe another's.
    expect((await call('admin', 'PUT', year, { terms: [] })).status).toBe(400)
    expect(h.save).not.toHaveBeenCalled()
  })

  it('passes a conflict through as 409', async () => {
    h.save.mockRejectedValue(Object.assign(new Error('Someone else changed these term dates. Reload and try again.'), { status: 409 }))
    expect(await call('admin', 'PUT', year, { terms: [], expected: [] }))
      .toEqual({ status: 409, body: { error: 'Someone else changed these term dates. Reload and try again.' } })
  })
})

describe('mounting', () => {
  it('is mounted with sign-in, ahead of /settings whose /:key route would answer 404 first', () => {
    const app = readFileSync(new URL('../../../lib/api-app.ts', import.meta.url), 'utf8')
    const terms = app.search(/^\s*app\.use\('\/settings\/academic-terms',\s*verifyAuth,\s*academicTermsRouter\)/m)
    const settings = app.search(/^\s*app\.use\('\/settings',\s*verifyAuth,\s*settingsRouter\)/m)
    expect(terms).toBeGreaterThan(-1)
    expect(terms).toBeLessThan(settings)
  })
})
