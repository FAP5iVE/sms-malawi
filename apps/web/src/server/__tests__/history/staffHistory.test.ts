// @vitest-environment node
/**
 * Historical Continuity HC-3.3 — an HR edit is recorded with the old and new value of the HR fields, in the same
 * transaction as the edit, and read back at GET /hr/:id/history. Pay, bank and identity data are never copied.
 * The real services run against a small in-memory database.
 */
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(async () => {
  const { createMemoryDb } = await import('./memoryDb')
  return { db: createMemoryDb() }
})

vi.mock('@/lib/prisma', async () => ({ prisma: (await h).db.client }))
vi.mock('firebase-admin', () => ({ auth: () => ({ updateUser: vi.fn() }), apps: [{}], app: () => ({}) }))
vi.mock('@/server/services/algoliaService', () => ({ updateStaff: vi.fn(), indexStaff: vi.fn() }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/attendanceService', () => ({ resolveTermDateRange: vi.fn() }))
vi.mock('@/server/services/history/attendanceCorrections', () => ({ getClassDayCorrections: vi.fn(), getStudentCorrections: vi.fn() }))
vi.mock('@/server/services/history/academicTerms', () => ({ getTermCalendar: vi.fn(), saveTermCalendar: vi.fn() }))
vi.mock('@/server/services/history/policyRevisions', () => ({ listPolicyRevisions: vi.fn() }))

const { db } = await h
const hr = await import('@/server/services/hrService')
const history = await import('@/server/services/history/entityHistoryService')

const actor = { uid: 'uid-hr', role: 'hr' }
const SECRETS = ['850000', '1002003004', 'NRB-SECRET']

const edits = () => db.rows('auditLog').filter((row) => row.action === 'hr.staff_edited')
const list = () => history.list({ kind: 'staff', id: 'staff-1' })
const member = () => db.rows('staffProfile')[0]!

beforeEach(() => {
  db.reset()
  db.insert('staffProfile', {
    id: 'staff-1', uid: 'uid-mary', employeeNo: 'EMP-1', firstName: 'Mary', lastName: 'Banda', role: 'academic',
    jobTitle: 'Teacher', department: 'Sciences', employmentType: 'CONTRACT', status: 'ACTIVE',
    contractExpiry: new Date('2026-12-31T00:00:00Z'), dateJoined: new Date('2020-01-06T00:00:00Z'), phone: '0999',
    basicSalary: 850000, bankAccountNo: '1002003004', nrbNumber: null, performanceNotes: [],
  })
})

describe('an HR edit', () => {
  it('is one history entry with the old and new value of the fields that changed, and nothing else', async () => {
    // The form sends every field back, changed or not.
    await hr.updateStaff('staff-1', {
      firstName: 'Mary', lastName: 'Banda', phone: '0888', nrbNumber: 'NRB-SECRET', employmentType: 'CONTRACT',
      jobTitle: 'Head of Sciences', department: 'Sciences', contractExpiry: '2027-12-31',
    }, actor)

    expect(edits()).toHaveLength(1)
    expect(edits()[0]).toMatchObject({
      entityType: 'StaffProfile', entityId: 'staff-1', actorUid: 'uid-hr', actorRole: 'hr',
      metadata: {
        before: { jobTitle: 'Teacher', contractExpiry: '2026-12-31' },
        after: { jobTitle: 'Head of Sciences', contractExpiry: '2027-12-31' },
      },
    })
    expect(Object.keys((edits()[0]!.metadata as { after: object }).after)).toEqual(['jobTitle', 'contractExpiry'])

    const page = await list()
    expect(page.entries).toHaveLength(1)
    expect(page.entries[0]!.changes).toEqual([
      { field: 'jobTitle', label: 'Job title', from: 'Teacher', to: 'Head of Sciences' },
      { field: 'contractExpiry', label: 'Contract end date', from: '31 Dec 2026', to: '31 Dec 2027' },
    ])
    const shown = JSON.stringify([edits(), page])
    for (const secret of SECRETS) expect(shown).not.toContain(secret)
  })

  it('writes no history entry when no HR field changed', async () => {
    await hr.updateStaff('staff-1', { phone: '0888', jobTitle: 'Teacher', department: 'Sciences', contractExpiry: '2026-12-31' }, actor)

    expect(edits()).toEqual([])
    expect(member().phone).toBe('0888')
  })

  it('records the contract end date being cleared by a move to full time', async () => {
    await hr.updateStaff('staff-1', { employmentType: 'FULL_TIME' }, actor)

    expect(edits()[0]).toMatchObject({ metadata: { before: { contractExpiry: '2026-12-31' }, after: { contractExpiry: null } } })
    expect((await list()).entries[0]!.sentence).toBe('Contract end date changed: 31 Dec 2026 → Not set')
  })

  it('does not happen at all when it cannot be recorded', async () => {
    db.failures['auditLog.create'] = 1

    await expect(hr.updateStaff('staff-1', { jobTitle: 'Head of Sciences' }, actor)).rejects.toThrow('auditLog.create failed')

    expect(member().jobTitle).toBe('Teacher')
    expect(edits()).toEqual([])
  })
})

describe('ending employment', () => {
  const exit = { exitReason: 'DISMISSED' as const, exitDate: '2026-12-31' }

  it('shows the employment status change and not the reason', async () => {
    await hr.terminateStaff('staff-1', exit, actor)

    const page = await list()
    expect(page.entries[0]).toMatchObject({
      sentence: 'Employment ended',
      changes: [{ field: 'status', label: 'Employment status', from: 'Active', to: 'Terminated' }],
    })
    expect(JSON.stringify(page)).not.toMatch(/dismissed/i)
  })

  it('does not happen at all when it cannot be recorded', async () => {
    db.failures['auditLog.create'] = 1

    await expect(hr.terminateStaff('staff-1', exit, actor)).rejects.toThrow('auditLog.create failed')

    expect(member().status).toBe('ACTIVE')
  })
})

describe('GET /hr/:id/history', () => {
  let server: Server
  let base = ''
  beforeAll(async () => {
    const { default: express } = await import('express')
    const { staffHistoryRouter } = await import('@/server/routes/history')
    const app = express()
    app.use('/hr/:id/history', (req, _res, next) => {
      req.user = { uid: 'uid-caller', role: req.headers['x-test-role'] } as never
      next()
    }, staffHistoryRouter)
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hr/staff-1/history`
  })
  afterAll(() => { server.close() })

  const get = (role: string) => fetch(base, { headers: { 'x-test-role': role } })

  it('is read by those who can open a staff record', async () => {
    await hr.updateStaff('staff-1', { jobTitle: 'Head of Sciences' }, actor)

    for (const role of ['admin', 'hr', 'high_rank']) {
      const res = await get(role)
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ entries: [{ sentence: 'Job title changed: Teacher → Head of Sciences' }] })
    }
    for (const role of ['academic', 'finance', 'lower_rank', 'student', 'parent']) expect((await get(role)).status).toBe(403)
  })
})
