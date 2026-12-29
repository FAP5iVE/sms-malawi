// @vitest-environment node
/**
 * Historical Continuity HC-1.5 — a special need is ended, not deleted. The real routes, studentService and
 * supportNeeds service run against a small in-memory database whose transactions roll back.
 */
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const h = vi.hoisted(() => {
  const data = { needs: [] as Row[], audit: [] as Array<{ entry: Row; inTransaction: boolean }> }
  const flags = { auditFails: false, endsAfterRead: false }

  /** The few Prisma filters these queries use: equality, null, { not: null } and { lt }. */
  const matches = (row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([key, want]) => {
      if (key === 'student') return true
      const have = row[key]
      if (want !== null && typeof want === 'object') {
        const filter = want as { not?: unknown; lt?: Date }
        if ('not' in filter) return have !== filter.not
        return have instanceof Date && have < filter.lt!
      }
      return have === want
    })
  const time = (value: unknown) => (value instanceof Date ? value.getTime() : Number.POSITIVE_INFINITY)
  const sorted = (rows: Row[], orderBy: unknown): Row[] => {
    const orders = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []) as Array<Record<string, unknown>>
    return [...rows].sort((a, b) => {
      for (const order of orders) {
        const [key, rule] = Object.entries(order)[0]!
        const direction = typeof rule === 'string' ? rule : (rule as { sort: string }).sort
        // Nulls count as the largest value, as in Postgres.
        const diff = time(a[key]) === time(b[key]) ? 0 : time(a[key]) < time(b[key]) ? -1 : 1
        if (diff !== 0) return direction === 'asc' ? diff : -diff
      }
      return 0
    })
  }
  const find = (args: { where?: Row; orderBy?: unknown; take?: number } = {}) =>
    sorted(data.needs.filter((n) => matches(n, args.where)), args.orderBy).slice(0, args.take).map((n) => ({ ...n }))

  const student = {
    id: 's1', orphanStatus: 'UNKNOWN', isVulnerable: false, vulnerabilityNote: null, vulnerabilityReviewedAt: null,
    medicalAlert: null, exitNote: null,
  }

  const db = {
    studentSupportNeed: {
      findMany: async (args?: { where?: Row; orderBy?: unknown; take?: number }) => find(args),
      findFirst: async (args?: { where?: Row }) => {
        const [found] = find(args)
        // Someone else ends the need between this read and the caller's next write.
        if (found && flags.endsAfterRead) data.needs.forEach((n) => { n.endedAt = new Date('2025-07-01T00:00:00Z') })
        return found ?? null
      },
      count: async (args?: { where?: Row }) => find(args).length,
      groupBy: async ({ where }: { where: Row }) => {
        const byType = new Map<unknown, number>()
        for (const n of find({ where })) byType.set(n.type, (byType.get(n.type) ?? 0) + 1)
        return [...byType].map(([type, all]) => ({ type, _count: { _all: all } }))
      },
      update: async ({ where, data: patch }: { where: Row; data: Row }) => {
        const row = data.needs.find((n) => matches(n, where))
        if (!row) throw Object.assign(new Error('Record to update not found.'), { code: 'P2025' })
        return { ...Object.assign(row, patch) }
      },
      updateMany: async ({ where, data: patch }: { where: Row; data: Row }) => {
        const rows = data.needs.filter((n) => matches(n, where))
        rows.forEach((n) => Object.assign(n, patch))
        return { count: rows.length }
      },
      delete: async ({ where }: { where: Row }) => {
        data.needs = data.needs.filter((n) => !matches(n, where))
      },
    },
    student: {
      findUnique: async ({ where, select }: { where: Row; select?: { supportNeeds?: { where?: Row; orderBy?: unknown } } }) =>
        where.id === 's1' ? { ...student, supportNeeds: find(select?.supportNeeds) } : null,
      count: async ({ where }: { where: Row }) => {
        const some = (where.supportNeeds as { some?: Row } | undefined)?.some
        return some ? (find({ where: some }).length > 0 ? 1 : 0) : 1
      },
      groupBy: async () => [],
    },
    staffProfile: {
      findMany: async () => [{ uid: 'uid-high_rank', firstName: 'Head', lastName: 'Teacher', role: 'high_rank' }],
    },
  }
  const prisma = {
    ...db,
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const needs = data.needs.map((n) => ({ ...n }))
      const audit = [...data.audit]
      try {
        return await run({ ...db, isTransaction: true })
      } catch (err) {
        data.needs = needs
        data.audit = audit
        throw err
      }
    },
  }
  return { data, flags, prisma }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prisma, withRetry: (run: () => unknown) => run() }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({
  createDiff: () => ({}),
  logAfterCommit: async () => {}, // Student 360 SIS-6.6: reading welfare is recorded; not what is tested here
  log: async (entry: Row, client?: { isTransaction?: boolean }) => {
    if (h.flags.auditFails) throw new Error('audit is down')
    h.data.audit.push({ entry, inTransaction: client?.isTransaction === true })
  },
}))
vi.mock('@/lib/verifyAuth', () => ({
  getAdminApp: () => ({}),
  verifyAuth: (req: { headers: Record<string, string>; user?: unknown }, _res: unknown, next: () => void) => {
    const role = req.headers['x-test-role']!
    req.user = { uid: `uid-${role}`, role }
    next()
  },
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}))
vi.mock('@/server/middleware/verifyPermission', async () => {
  const { hasPermission } = await import('@shared/types/permissions')
  type Req = { user?: { role: never } }
  type Res = { status(code: number): { json(body: unknown): void } }
  const guard = (allowed: (role: never) => boolean) => (req: Req, res: Res, next: () => void) =>
    allowed(req.user!.role) ? next() : res.status(403).json({ error: 'Forbidden' })
  return {
    requirePermission: (permission: never) => guard((role) => hasPermission(role, permission)),
    requireAnyPermission: (permissions: never[]) => guard((role) => permissions.some((p) => hasPermission(role, p))),
    attachPermissions: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  }
})
vi.mock('@/lib/ratelimit', () => ({ rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }))
vi.mock('@/lib/storage', () => ({ createDirectUploadTicket: vi.fn(), FILE_PREFIX: {} }))
vi.mock('@/server/services/classService', () => ({}))
vi.mock('@/server/services/pendingActionService', () => ({}))
vi.mock('@/server/services/settingsService', () => ({ get: async () => null, getMany: async () => ({}) }))
vi.mock('@/server/services/manebRegistrationService', () => ({ registrationSummaryForStudent: async () => null }))
vi.mock('@/server/services/riskService', () => ({
  NO_RISK_VIEWER: {}, assessStudents: async () => new Map(), resolveRiskPeriod: async () => ({}),
  riskFields: () => ({ riskLevel: null, riskScore: null, riskFactors: [], insights: [] }),
}))
vi.mock('@/server/services/algoliaService', () => ({ updateStudent: vi.fn(), indexStudent: vi.fn() }))
vi.mock('@/server/services/guardian/guardianDirectorySync', () => ({ syncAfterWrite: vi.fn() }))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(), getSchoolDisplayName: vi.fn() }))
vi.mock('firebase-admin', () => ({ auth: () => ({}) }))

import express, { type NextFunction, type Request, type Response } from 'express'
import { studentsRouter } from '@/server/routes/students'
import * as studentService from '@/server/services/studentService'
import { retentionContribution } from '@/server/services/history/retention'
import { historyTimelineSources } from '@/server/services/history/timelineSources'

let server: Server
let base = ''
beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/students', studentsRouter)
  app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message })
  })
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close() })

const need = (id: string, extra: Row = {}): Row => ({
  id, studentId: 's1', type: 'HARD_OF_HEARING', accommodation: 'Front desk near the window',
  assistiveDevice: 'Hearing aid', identifiedAt: new Date('2025-01-10T00:00:00Z'), recordedByUid: 'uid-admin',
  createdAt: new Date('2025-01-10T08:00:00Z'), endedAt: null, endedReason: null, endedByUid: null, ...extra,
})
const ended = (id: string, on: string, by: string, extra: Row = {}) =>
  need(id, { endedAt: new Date(on), endedReason: 'Surgery went well', endedByUid: by, ...extra })

beforeEach(() => {
  h.flags.auditFails = false
  h.flags.endsAfterRead = false
  h.data.needs = [need('n1')]
  h.data.audit = []
})

const call = async (role: string, method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}/students/${path}`, {
    method,
    headers: { 'x-test-role': role, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  return { status: res.status, body: (text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text) as never }
}
const end = (role = 'high_rank', body: unknown = { endedReason: '  Surgery went well  ' }, path = 's1/support-needs/n1/end') =>
  call(role, 'POST', path, body)

const WELFARE_TEXT = /Front desk|Hearing aid|Surgery/

describe('ending a need', () => {
  it('keeps the row and records when, why and by whom', async () => {
    expect((await end()).status).toBe(200)

    expect(h.data.needs).toEqual([expect.objectContaining({
      id: 'n1', accommodation: 'Front desk near the window', assistiveDevice: 'Hearing aid',
      endedAt: expect.any(Date), endedReason: 'Surgery went well', endedByUid: 'uid-high_rank',
    })])
  })

  it('audits the change in the same transaction, without any welfare text', async () => {
    await end()

    expect(h.data.audit).toEqual([{
      inTransaction: true,
      entry: {
        action: 'student.welfare_edited', entityType: 'Student', entityId: 's1', actorUid: 'uid-high_rank',
        actorRole: 'high_rank',
        metadata: { context: { change: 'supportNeedEnded', supportNeedId: 'n1', type: 'HARD_OF_HEARING' } },
      },
    }])
    expect(JSON.stringify(h.data.audit)).not.toMatch(WELFARE_TEXT)
  })

  it('leaves the need current when the audit entry cannot be written', async () => {
    h.flags.auditFails = true

    expect((await end()).status).toBe(500)
    expect(h.data.needs[0]).toMatchObject({ endedAt: null, endedReason: null, endedByUid: null })
  })

  it.each([[{}], [{ endedReason: '   ' }], [{ endedReason: 'x'.repeat(301) }]])('asks for a short reason: %o', async (body) => {
    const res = await end('high_rank', body)

    expect(res.status).toBe(400)
    expect(h.data.needs[0]).toMatchObject({ endedAt: null })
  })

  it('refuses a second ending and keeps the first', async () => {
    await end('admin', { endedReason: 'First' })

    expect(await end('high_rank', { endedReason: 'Second' })).toEqual({
      status: 409, body: { error: 'This need has already ended.' },
    })
    expect(h.data.needs[0]).toMatchObject({ endedReason: 'First', endedByUid: 'uid-admin' })
    expect(h.data.audit).toHaveLength(1)
  })

  it('does not end a need through another student', async () => {
    expect((await end('admin', { endedReason: 'x' }, 's2/support-needs/n1/end')).status).toBe(404)
    expect(h.data.needs[0]).toMatchObject({ endedAt: null })
  })

  it.each(['admin', 'high_rank'])('lets %s end a need', async (role) => {
    expect((await end(role)).status).toBe(200)
  })

  it.each(['hr', 'lower_rank', 'academic', 'exam_officer', 'finance', 'library', 'student', 'parent'])(
    'refuses %s', async (role) => {
      expect((await end(role)).status).toBe(403)
      expect(h.data.needs[0]).toMatchObject({ endedAt: null })
    })

  it('can no longer delete a need', async () => {
    expect((await call('admin', 'DELETE', 's1/support-needs/n1')).status).toBe(404)
    expect(h.data.needs).toHaveLength(1)
  })
})

describe('everything that reads current needs', () => {
  beforeEach(() => { h.data.needs = [need('n1'), ended('n0', '2025-06-01T00:00:00Z', 'uid-admin', { type: 'ALBINISM' })] })

  it('lists only current needs on the welfare record', async () => {
    const welfare = await studentService.getWelfare('s1')
    expect(welfare.supportNeeds.map((n) => n.id)).toEqual(['n1'])
  })

  it('counts only current needs on the dashboard', async () => {
    h.data.needs = [ended('n0', '2025-06-01T00:00:00Z', 'uid-admin')]

    await expect(studentService.getWelfareSummary()).resolves.toMatchObject({ withSupportNeeds: 0, supportNeedsByType: [] })
  })

  it('does not let an ended need be edited', async () => {
    const res = await call('admin', 'PATCH', 's1/support-needs/n0', { accommodation: 'Rewritten' })

    expect(res.status).toBe(404)
    expect(h.data.needs[1]).toMatchObject({ accommodation: 'Front desk near the window' })
  })

  it('does not let an edit land on a need that ended while it was being saved', async () => {
    h.flags.endsAfterRead = true

    const res = await call('admin', 'PATCH', 's1/support-needs/n1', { accommodation: 'Rewritten' })

    expect(res).toEqual({ status: 404, body: { error: 'Support need not found.' } })
    expect(h.data.needs[0]).toMatchObject({ accommodation: 'Front desk near the window' })
  })
})

describe('GET /students/:id/support-needs', () => {
  beforeEach(() => {
    h.data.needs = [
      ended('old', '2025-03-01T00:00:00Z', 'gone'),
      need('n1'),
      ended('newer', '2025-06-01T00:00:00Z', 'uid-high_rank'),
    ]
  })
  const list = (role: string, query = '') => call(role, 'GET', `s1/support-needs${query}`)

  it('lists current needs, then past ones newest first, saying who ended each', async () => {
    const res = await list('high_rank', '?includeEnded=true')
    const rows = res.body as unknown as Row[]

    expect(rows.map((r) => r.id)).toEqual(['n1', 'newer', 'old'])
    expect(rows[1]).toEqual({
      id: 'newer', type: 'HARD_OF_HEARING', accommodation: 'Front desk near the window', assistiveDevice: 'Hearing aid',
      identifiedAt: '2025-01-10T00:00:00.000Z', createdAt: '2025-01-10T08:00:00.000Z',
      endedAt: '2025-06-01T00:00:00.000Z', endedReason: 'Surgery went well', endedBy: 'Head Teacher',
    })
    expect(rows[2]).toMatchObject({ endedBy: 'A staff member' })
    expect(rows[0]).toMatchObject({ endedAt: null, endedReason: null, endedBy: null })
  })

  it('leaves past needs out unless they are asked for', async () => {
    expect(((await list('admin')).body as unknown as Row[]).map((r) => r.id)).toEqual(['n1'])
  })

  it.each(['admin', 'high_rank', 'hr'])('lets %s, who may see welfare, read it', async (role) => {
    expect((await list(role, '?includeEnded=true')).status).toBe(200)
  })

  it.each(['lower_rank', 'academic', 'exam_officer', 'finance', 'student', 'parent'])('refuses %s', async (role) => {
    expect((await list(role, '?includeEnded=true')).status).toBe(403)
  })
})

describe('what Student 360 is handed', () => {
  beforeEach(() => { h.data.needs = [need('n1'), ended('n0', '2025-06-01T00:00:00Z', 'uid-high_rank')] })

  const db = {
    ...h.prisma,
    attendanceCorrection: { findMany: async () => [] },
    termResultRevision: { count: async () => 0, findMany: async () => [] },
    studentDocument: { count: async () => 0, findMany: async () => [] },
    studentIdentityRevision: { findMany: async () => [] },
  }
  const timeline = async (role: string, before?: Date) => (await Promise.all(historyTimelineSources.map((read) =>
    read({ db: db as never, studentId: 's1', viewer: { uid: 'u', role: role as never }, limit: 10, ...(before ? { before } : {}) })
  ))).flat()

  it('tells that a need ended, with its type and nothing else about the child', async () => {
    const events = await timeline('hr')

    expect(events).toEqual([{
      id: 'supportNeedEnded:n0:ended', at: new Date('2025-06-01T00:00:00Z'), chapter: 'care', type: 'ended',
      title: 'Special need ended: Hard of hearing', actor: { role: 'high_rank' },
    }])
    expect(JSON.stringify(events)).not.toMatch(WELFARE_TEXT)
  })

  it('pages back from the cursor', async () => {
    await expect(timeline('admin', new Date('2025-06-01T00:00:00Z'))).resolves.toEqual([])
  })

  it('gives nothing to someone who may not see welfare', async () => {
    await expect(timeline('lower_rank')).resolves.toEqual([])
  })

  it('counts ended needs for the retention review', async () => {
    const none = { count: async () => 0 }
    const rows = await retentionContribution({
      ...h.prisma, academicPolicyRevision: none, academicTerm: none, attendanceCorrection: none,
      studentIdentityRevision: none,
      termResultRevision: none,
      studentDocument: none,
    } as never)

    expect(rows).toContainEqual({
      table: 'student_support_needs', rule: 'with support needs: enrolled + 2 years after exit, then free text redacted',
      eligibleCount: 0, totalCount: 1,
    })
  })
})
