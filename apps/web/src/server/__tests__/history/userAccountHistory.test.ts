// @vitest-environment node
/**
 * Historical Continuity HC-3.2 — a change to a user account is recorded once the sign-in provider has made it, and
 * read back at GET /users/:uid/history. The real services run against a small in-memory database and a fake provider.
 */
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(async () => {
  const { createMemoryDb } = await import('./memoryDb')
  const auth = {
    createUser: vi.fn(), getUser: vi.fn(), updateUser: vi.fn(), setCustomUserClaims: vi.fn(), deleteUser: vi.fn(),
  }
  return { db: createMemoryDb(), auth, email: vi.fn(), clearTokens: vi.fn() }
})

vi.mock('@/lib/prisma', async () => ({ prisma: (await h).db.client }))
vi.mock('firebase-admin', async () => {
  const { auth } = await h
  return { auth: () => auth, apps: [{}], app: () => ({}) }
})
vi.mock('@/lib/push', async () => ({ clearTokensForUser: (await h).clearTokens }))
vi.mock('@/lib/email', async () => ({ sendEmail: (await h).email, getSchoolDisplayName: async () => 'School' }))
vi.mock('@/server/services/algoliaService', () => ({
  updateUserAccount: vi.fn(), indexUserAccount: vi.fn(), indexStaff: vi.fn(), updateStaff: vi.fn(),
}))
vi.mock('@/server/services/passwordResetService', () => ({ sendResetEmail: vi.fn() }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/attendanceService', () => ({ resolveTermDateRange: vi.fn() }))
vi.mock('@/server/services/history/attendanceCorrections', () => ({ getClassDayCorrections: vi.fn(), getStudentCorrections: vi.fn() }))
vi.mock('@/server/services/history/academicTerms', () => ({ getTermCalendar: vi.fn(), saveTermCalendar: vi.fn() }))
vi.mock('@/server/services/history/policyRevisions', () => ({ listPolicyRevisions: vi.fn() }))

const { db, auth, email, clearTokens } = await h
const users = await import('@/server/services/userManagementService')
const staffService = await import('@/server/services/hrService')
const history = await import('@/server/services/history/entityHistoryService')

const rows = () => db.rows('auditLog').map((row) => ({ action: row.action, entityId: row.entityId, actorUid: row.actorUid, actorRole: row.actorRole, metadata: row.metadata }))
const sentences = async (uid: string) => (await history.list({ kind: 'user', id: uid })).entries.map((entry) => entry.sentence)

beforeEach(() => {
  db.reset()
  for (const mock of Object.values(auth)) mock.mockReset().mockResolvedValue(undefined)
  auth.getUser.mockResolvedValue({ uid: 'u9', disabled: false, customClaims: { role: 'lower_rank', requiresPasswordChange: true } })
  auth.createUser.mockResolvedValue({ uid: 'u9', metadata: { creationTime: 'now' } })
  email.mockReset().mockResolvedValue({ ok: true })
  clearTokens.mockReset().mockResolvedValue(undefined)
})

describe('account changes', () => {
  it('records a role change with the old and new role', async () => {
    await users.updateUserRole('u9', 'high_rank', 'uid-admin', false, 'admin')

    expect(rows()).toEqual([{
      action: 'user.role_changed', entityId: 'u9', actorUid: 'uid-admin', actorRole: 'admin',
      metadata: { before: { role: 'lower_rank' }, after: { role: 'high_rank' } },
    }])
    expect(db.rows('auditLog')[0]!.entityType).toBe('User')
  })

  it('records a suspension and the account being enabled again', async () => {
    await users.toggleUserDisabled('u9', true, 'uid-admin', false, 'admin')
    auth.getUser.mockResolvedValue({ uid: 'u9', disabled: true, customClaims: {} })
    await users.toggleUserDisabled('u9', false, 'uid-admin', false, 'admin')

    expect(rows().map((row) => [row.action, row.metadata])).toEqual([
      ['user.suspended', { before: { disabled: false }, after: { disabled: true } }],
      ['user.reactivated', { before: { disabled: true }, after: { disabled: false } }],
    ])
  })

  it('records the first password change against the account holder', async () => {
    await users.clearPasswordChangeRequirement('u9', 'lower_rank')

    expect(rows()).toEqual([{
      action: 'user.claims_updated', entityId: 'u9', actorUid: 'u9', actorRole: 'lower_rank',
      metadata: { before: { requiresPasswordChange: true }, after: { requiresPasswordChange: false } },
    }])
    expect(await sentences('u9')).toEqual(['Temporary password replaced'])
  })

  it('records a new account with its role', async () => {
    await users.createUser({ email: 'a@b.mw', displayName: 'A B', role: 'library' }, 'uid-admin', 'admin')

    expect(rows()).toEqual([{
      action: 'user.created', entityId: 'u9', actorUid: 'uid-admin', actorRole: 'admin',
      metadata: { after: { role: 'library', disabled: false, requiresPasswordChange: true, subtitle: null } },
    }])
  })

  it('writes nothing when the provider refuses', async () => {
    auth.setCustomUserClaims.mockRejectedValue(new Error('provider down'))
    auth.updateUser.mockRejectedValue(new Error('provider down'))

    await expect(users.updateUserRole('u9', 'high_rank', 'uid-admin', false, 'admin')).rejects.toThrow('provider down')
    await expect(users.toggleUserDisabled('u9', true, 'uid-admin', false, 'admin')).rejects.toThrow('provider down')
    await expect(users.clearPasswordChangeRequirement('u9', 'lower_rank')).rejects.toThrow('provider down')
    await expect(users.createUser({ email: 'a@b.mw', displayName: 'A B', role: 'library' }, 'uid-admin', 'admin')).rejects.toThrow('provider down')

    expect(rows()).toEqual([])
  })

  it('reports an error when the change cannot be recorded, and records it when it is repeated', async () => {
    db.failures['auditLog.create'] = 1

    await expect(users.toggleUserDisabled('u9', true, 'uid-admin', false, 'admin')).rejects.toMatchObject({
      name: 'AccountHistoryError', status: 500,
      message: 'The change was made, but it could not be saved to the history. Please try again.',
    })
    // The sign-in is off and its notifications stopped, whatever happened to the record.
    expect(auth.updateUser).toHaveBeenCalledWith('u9', { disabled: true })
    expect(clearTokens).toHaveBeenCalledWith('u9')

    auth.getUser.mockResolvedValue({ uid: 'u9', disabled: true, customClaims: {} })
    await users.toggleUserDisabled('u9', true, 'uid-admin', false, 'admin')
    expect(await sentences('u9')).toEqual(['Account disabled'])
  })

  it('says the new account exists when only its record failed, and sends no password email', async () => {
    db.failures['auditLog.create'] = 1

    await expect(users.createUser({ email: 'a@b.mw', displayName: 'A B', role: 'library' }, 'uid-admin', 'admin')).rejects.toThrow(
      'The account was created, but it could not be saved to the history and no welcome email was sent.',
    )
    expect(email).not.toHaveBeenCalled()
    expect(auth.deleteUser).not.toHaveBeenCalled()
  })

  it('shows a role change and a suspension in the account history', async () => {
    await users.updateUserRole('u9', 'high_rank', 'uid-admin', false, 'admin')
    await users.toggleUserDisabled('u9', true, 'uid-admin', false, 'admin')

    expect(await sentences('u9')).toEqual(['Account disabled', 'Role changed: Lower Rank Staff → High Rank Staff'])
  })
})

describe('an account made with a staff record', () => {
  const input = {
    firstName: 'Mary', lastName: 'Banda', email: 'm@b.mw', role: 'library' as const, department: 'Library',
    jobTitle: 'Librarian', employmentType: 'FULL_TIME' as const, dateJoined: '2026-01-05',
  }

  it('is recorded as created', async () => {
    await staffService.createStaff(input as never, 'uid-hr', 'hr')

    expect(rows()).toEqual([{
      action: 'user.created', entityId: 'u9', actorUid: 'uid-hr', actorRole: 'hr',
      metadata: { after: { role: 'library', disabled: false, requiresPasswordChange: true, subtitle: 'Librarian' } },
    }])
  })

  it('is not made at all when it cannot be recorded', async () => {
    db.failures['auditLog.create'] = 1

    await expect(staffService.createStaff(input as never, 'uid-hr', 'hr')).rejects.toThrow('auditLog.create failed')

    expect(db.rows('staffProfile')).toEqual([])
    expect(auth.deleteUser).toHaveBeenCalledWith('u9')
    expect(email).not.toHaveBeenCalled()
  })
})

describe('GET /users/:uid/history', () => {
  let server: Server
  let base = ''
  beforeAll(async () => {
    const { default: express } = await import('express')
    const { userHistoryRouter } = await import('@/server/routes/history')
    const app = express()
    app.use('/users/:uid/history', (req, _res, next) => {
      req.user = { uid: 'uid-caller', role: req.headers['x-test-role'] } as never
      next()
    }, userHistoryRouter)
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/users/u9/history`
  })
  afterAll(() => { server.close() })

  const get = (role: string, query = '') => fetch(`${base}${query}`, { headers: { 'x-test-role': role } })

  it('gives an admin the history of that account', async () => {
    await users.updateUserRole('u9', 'high_rank', 'uid-admin', false, 'admin')

    const res = await get('admin')

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ nextCursor: null, entries: [{ sentence: 'Role changed: Lower Rank Staff → High Rank Staff' }] })
  })

  it('is for admins only', async () => {
    for (const role of ['high_rank', 'hr', 'lower_rank', 'student', 'parent']) expect((await get(role)).status).toBe(403)
  })

  it('refuses a cursor it did not give out', async () => {
    expect((await get('admin', '?before=yesterday')).status).toBe(400)
  })
})
