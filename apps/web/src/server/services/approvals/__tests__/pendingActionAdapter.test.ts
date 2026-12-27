/**
 * apps/web/src/server/services/approvals/__tests__/pendingActionAdapter.test.ts
 *
 * [PLAN]: Student 360 SIS-4.2. Which waiting requests the Approvals inbox marks as recording a student as having
 *   left, so the approver is shown what is outstanding.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ findUnique: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {}, PrismaClient: class {} }))
vi.mock('@/server/services/pendingActionService', () => ({ approve: vi.fn(), reject: vi.fn(), cancel: vi.fn() }))
vi.mock('@/server/services/pendingActionExecutor', () => ({ appliesChange: () => true }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    pendingAction: db,
    staffProfile: { findMany: vi.fn(async () => []) },
    student: { findMany: vi.fn(async () => []) },
  },
}))

import { pendingActionAdapter } from '../pendingActionAdapter'

const row = (over: Record<string, unknown>) => ({
  id: 'p1', entityType: 'Student', entityId: 's1', action: 'student.softDelete', description: 'Archive student record',
  status: 'PENDING', requestedByUid: 'u1', requestedByRole: 'lower_rank', targetState: {}, reviewedByUid: null,
  reviewedAt: null, reviewNotes: null, expiresAt: null, createdAt: new Date('2026-12-20T08:00:00Z'), ...over,
})

const exitStudentOf = async (over: Record<string, unknown>) => {
  db.findUnique.mockResolvedValue(row(over))
  return (await pendingActionAdapter.get('p1'))?.exitStudentId
}

describe('pendingActionAdapter: exit requests', () => {
  beforeEach(() => { db.findUnique.mockReset() })

  it('marks an archive request and a status change to archived', async () => {
    expect(await exitStudentOf({})).toBe('s1')
    expect(await exitStudentOf({ action: 'student.statusChange', targetState: { status: 'ARCHIVED' } })).toBe('s1')
  })

  it('leaves every other request unmarked', async () => {
    expect(await exitStudentOf({ action: 'student.statusChange', targetState: { status: 'GRADUATED' } })).toBeUndefined()
    expect(await exitStudentOf({ action: 'student.edit' })).toBeUndefined()
    expect(await exitStudentOf({ entityType: 'Class', action: 'class.softDelete' })).toBeUndefined()
    expect(await exitStudentOf({ status: 'APPROVED' })).toBeUndefined()
  })
})
