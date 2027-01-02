// @vitest-environment node
/**
 * Historical Continuity HC-1.4 — the list of identity changes, who may read it, the timeline entry and the
 * retention row.
 */
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  revisions: vi.fn(), staff: vi.fn(), student: vi.fn(), count: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    termResultRevision: { count: async () => 0, findMany: async () => [] },
    studentDocument: { count: async () => 0, findMany: async () => [] },
    studentIdentityRevision: { findMany: h.revisions },
    staffProfile: { findMany: h.staff },
    student: { findUnique: h.student },
  },
}))
vi.mock('@/lib/verifyAuth', () => ({ requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next() }))
vi.mock('@/server/middleware/verifyPermission', async () => {
  const { hasPermission } = await import('@shared/types/permissions')
  type Req = { headers: Record<string, string>; user?: unknown }
  type Res = { status(code: number): { json(body: unknown): void } }
  const guard = (allowed: (role: never) => boolean) => (req: Req, res: Res, next: () => void) => {
    const role = req.headers['x-test-role'] as never
    req.user = { uid: 'u1', role }
    return allowed(role) ? next() : res.status(403).json({ error: 'Forbidden' })
  }
  return {
    requirePermission: (permission: never) => guard((role) => hasPermission(role, permission)),
    requireAnyPermission: (permissions: never[]) => guard((role) => permissions.some((p) => hasPermission(role, p))),
  }
})
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/attendanceService', () => ({ resolveTermDateRange: vi.fn() }))
vi.mock('@/server/services/history/attendanceCorrections', () => ({ getClassDayCorrections: vi.fn(), getStudentCorrections: vi.fn() }))
vi.mock('@/server/services/history/academicTerms', () => ({ getTermCalendar: vi.fn(), saveTermCalendar: vi.fn() }))
vi.mock('@/server/services/history/policyRevisions', () => ({ listPolicyRevisions: vi.fn() }))

import express from 'express'
import { identityRevisionsRouter } from '@/server/routes/history'
import { listIdentityRevisions } from '@/server/services/history/identityHistory'
import { retentionContribution } from '@/server/services/history/retention'
import { historyTimelineSources } from '@/server/services/history/timelineSources'

const revision = (id: string, changedByUid: string, extra: Record<string, unknown> = {}) => ({
  id, studentId: 's1', changedByUid, recordedAt: new Date('2026-03-02T08:00:00Z'), redactedAt: null,
  changedFields: ['village', 'nrbNumber'], before: { village: 'Old' }, after: { village: 'New' }, nrbChanged: true, ...extra,
})

let server: Server
let base = ''
beforeAll(async () => {
  const app = express()
  app.use('/students/:studentId/identity-revisions', identityRevisionsRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close() })
beforeEach(() => {
  h.revisions.mockReset().mockResolvedValue([revision('r1', 'staff-1')])
  h.staff.mockReset().mockResolvedValue([{ uid: 'staff-1', firstName: 'Head', lastName: 'Teacher' }])
  h.student.mockReset().mockResolvedValue({ firebaseUid: 'uid-student' })
})

describe('the list of changes', () => {
  it('names who made each change and shows old and new values, with none for the NRB number', async () => {
    h.revisions.mockResolvedValue([revision('r2', 'uid-student'), revision('r1', 'staff-1'), revision('r0', 'gone')])

    const list = await listIdentityRevisions('s1')

    expect(list.map((r) => r.by)).toEqual(['The student', 'Head Teacher', 'A staff member'])
    expect(list[1]).toEqual({
      id: 'r1', at: '2026-03-02T08:00:00.000Z', by: 'Head Teacher',
      changes: [
        { field: 'village', label: 'Village', from: 'Old', to: 'New' },
        { field: 'nrbNumber', label: 'NRB number', from: null, to: null },
      ],
    })
  })
})

describe('GET /students/:studentId/identity-revisions', () => {
  const get = (role: string) => fetch(`${base}/students/s1/identity-revisions`, { headers: { 'x-test-role': role } })

  it.each(['admin', 'high_rank', 'lower_rank'])('lets %s, who may edit students, read it', async (role) => {
    expect((await get(role)).status).toBe(200)
  })

  it.each(['academic', 'exam_officer', 'finance', 'hr', 'library', 'student', 'parent'])('refuses %s', async (role) => {
    expect((await get(role)).status).toBe(403)
    expect(h.revisions).not.toHaveBeenCalled()
  })
})

describe('timeline', () => {
  const source = (role: string, db: unknown) => Promise.all(historyTimelineSources.map((read) =>
    read({ db: db as never, studentId: 's1', viewer: { uid: 'u', role: role as never }, limit: 10 })))
  const db = {
    attendanceCorrection: { findMany: async () => [] },
    termResultRevision: { count: async () => 0, findMany: async () => [] },
    studentDocument: { count: async () => 0, findMany: async () => [] },
    studentIdentityRevision: { findMany: async () => [revision('r1', 'staff-1')] },
    studentSupportNeed: { findMany: async () => [] },
    staffProfile: { findMany: async () => [{ uid: 'staff-1', role: 'high_rank' }] },
  }

  it('says which fields changed, without their values', async () => {
    const events = (await source('high_rank', db)).flat()

    expect(events).toEqual([{
      id: 'identityRevisions:r1:edited', at: new Date('2026-03-02T08:00:00Z'), chapter: 'records', type: 'edited',
      title: 'Record updated: village, NRB number', actor: { role: 'high_rank' },
    }])
  })

  it('shows nothing to someone who may not edit students', async () => {
    expect((await source('exam_officer', db)).flat()).toEqual([])
  })
})

describe('retention', () => {
  it('counts the identity revisions', async () => {
    const none = { count: async () => 0 }
    const rows = await retentionContribution({
      academicPolicyRevision: none, academicTerm: none, attendanceCorrection: none,
      termResultRevision: { count: async () => 0, findMany: async () => [] },
      studentDocument: { count: async () => 0, findMany: async () => [] },
      studentIdentityRevision: { count: async () => 3 }, studentSupportNeed: none,
    } as never)

    expect(rows).toContainEqual({
      table: 'student_identity_revisions',
      rule: 'with guardian contact cards: values removed 2 years after exit or graduation',
      eligibleCount: 0, totalCount: 3,
    })
  })
})
