// @vitest-environment node
/**
 * Historical Continuity HC-1.3 — the routes that change the academic policies and list their history: who may call
 * them, what they refuse, what they pass on.
 */
import { readFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ update: vi.fn(), reset: vi.fn(), list: vi.fn(), saveExam: vi.fn() }))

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
  getAdminApp: () => ({}),
}))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/gradeService', () => ({
  listGradingScales: async () => [], updateGradeScales: h.update, resetToDefaults: h.reset, invalidateGradeCache: vi.fn(),
}))
vi.mock('@/server/services/history/policyRevisions', () => ({ listPolicyRevisions: h.list, saveExamPolicy: h.saveExam }))

import express from 'express'
import { policyRevisionsRouter } from '@/server/routes/history'
import { settingsRouter } from '@/server/routes/settings'

let server: Server
let base = ''
beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/grading/policy-revisions', policyRevisionsRouter)
  app.use('/settings', (req, _res, next) => { req.user = { uid: `uid-${req.headers['x-test-role']}`, role: req.headers['x-test-role'] } as never; next() }, settingsRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close() })
beforeEach(() => {
  h.update.mockReset().mockResolvedValue(true)
  h.reset.mockReset().mockResolvedValue(true)
  h.list.mockReset().mockResolvedValue([])
  h.saveExam.mockReset().mockResolvedValue(undefined)
})

const call = async (role: string, method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'x-test-role': role, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: (text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text) as { error?: string } }
}

const values = { minPercent: 70, maxPercent: 100, pass: true, label: null }
const change = { id: 'g1', ...values, expected: { ...values, minPercent: 75 } }

describe('GET /grading/policy-revisions', () => {
  it.each(['admin', 'high_rank', 'exam_officer'])('lets %s read each kind', async (role) => {
    for (const kind of ['GRADING_SCALE', 'PROMOTION_RULES', 'CA_CONFIG']) {
      expect((await call(role, 'GET', `/grading/policy-revisions?kind=${kind}`)).status).toBe(200)
      expect(h.list).toHaveBeenLastCalledWith(kind)
    }
  })

  it.each(['academic', 'finance', 'hr', 'library', 'lower_rank', 'student', 'parent'])('refuses %s', async (role) => {
    expect((await call(role, 'GET', '/grading/policy-revisions?kind=GRADING_SCALE')).status).toBe(403)
    expect(h.list).not.toHaveBeenCalled()
  })

  it('answers 400 for an unknown kind', async () => {
    expect((await call('admin', 'GET', '/grading/policy-revisions?kind=FEES')).status).toBe(400)
  })

  it('is mounted with sign-in', () => {
    const app = readFileSync(new URL('../../../lib/api-app.ts', import.meta.url), 'utf8')
    expect(app).toMatch(/^\s*app\.use\('\/grading\/policy-revisions',\s*verifyAuth,\s*policyRevisionsRouter\)/m)
  })
})

describe('PATCH /settings/grading-scales', () => {
  it.each(['admin', 'high_rank'])('saves all the changed rows at once for %s, with the reason', async (role) => {
    expect((await call(role, 'PATCH', '/settings/grading-scales', { changes: [change], reason: ' Board ' })).status).toBe(200)
    expect(h.update).toHaveBeenCalledWith([change], { actor: { uid: `uid-${role}`, role }, reason: 'Board' })
  })

  it('refuses exam_officer', async () => {
    expect((await call('exam_officer', 'PATCH', '/settings/grading-scales', { changes: [change] })).status).toBe(403)
    expect(h.update).not.toHaveBeenCalled()
  })

  it('answers 400 for a mark over 100, a missing previous value or an over-long reason', async () => {
    for (const body of [
      { changes: [{ ...change, minPercent: 101 }] },
      { changes: [{ id: 'g1', ...values }] },
      { changes: [] },
      { changes: [change], reason: 'x'.repeat(301) },
    ]) {
      expect((await call('admin', 'PATCH', '/settings/grading-scales', body)).status).toBe(400)
    }
    expect(h.update).not.toHaveBeenCalled()
  })

  it('passes a conflict through as 409', async () => {
    h.update.mockRejectedValue(Object.assign(new Error('Someone else changed the grading scale. Reload and try again.'), { status: 409 }))
    expect(await call('admin', 'PATCH', '/settings/grading-scales', { changes: [change] }))
      .toEqual({ status: 409, body: { error: 'Someone else changed the grading scale. Reload and try again.' } })
  })
})

describe('POST /settings/grading-scales/reset', () => {
  it('passes the reason on, and stays admin only', async () => {
    expect((await call('high_rank', 'POST', '/settings/grading-scales/reset', {})).status).toBe(403)
    expect((await call('admin', 'POST', '/settings/grading-scales/reset', { reason: 'Back to MANEB' })).status).toBe(200)
    expect(h.reset).toHaveBeenCalledTimes(1)
    expect(h.reset).toHaveBeenCalledWith({ actor: { uid: 'uid-admin', role: 'admin' }, reason: 'Back to MANEB' })
  })
})

describe('PATCH /settings/exam', () => {
  it('saves through the history, with the reason', async () => {
    const res = await call('admin', 'PATCH', '/settings/exam', { promotion_min_average: 40, reason: 'New rule' })

    expect(res.status).toBe(200)
    expect(h.saveExam).toHaveBeenCalledWith([{ key: 'promotion_min_average', value: 40 }], { actor: { uid: 'uid-admin', role: 'admin' }, reason: 'New rule' })
  })
})
