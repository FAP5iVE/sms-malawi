// @vitest-environment node
/**
 * Historical Continuity HC-1.6 — rejecting or cancelling a pending request, and its audit entry, happen together.
 * The real pendingActionService and auditService run against a small in-memory database whose transactions roll back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const h = vi.hoisted(() => {
  const data = { actions: [] as Row[], audit: [] as Array<{ entry: Row; inTransaction: boolean }> }
  const flags = { auditFails: false, approvedAfterRead: false }
  const matches = (row: Row, where: Row) => Object.entries(where).every(([key, want]) => row[key] === want)

  const db = (inTransaction: boolean) => ({
    pendingAction: {
      findUnique: async ({ where }: { where: Row }) => {
        const row = data.actions.find((a) => matches(a, where))
        const seen = row ? { ...row } : null
        // Someone else approves the request between this read and the caller's next write.
        if (row && flags.approvedAfterRead) row.status = 'APPROVED'
        return seen
      },
      findUniqueOrThrow: async ({ where }: { where: Row }) => ({ ...data.actions.find((a) => matches(a, where))! }),
      update: async ({ where, data: patch }: { where: Row; data: Row }) =>
        ({ ...Object.assign(data.actions.find((a) => matches(a, where))!, patch) }),
      updateMany: async ({ where, data: patch }: { where: Row; data: Row }) => {
        const rows = data.actions.filter((a) => matches(a, where))
        rows.forEach((a) => Object.assign(a, patch))
        return { count: rows.length }
      },
    },
    auditLog: {
      create: async ({ data: entry }: { data: Row }) => {
        if (flags.auditFails) throw new Error('audit unavailable')
        data.audit.push({ entry, inTransaction })
        return { id: `audit${data.audit.length}` }
      },
    },
  })
  const prisma = {
    ...db(false),
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const actions = data.actions.map((a) => ({ ...a }))
      const audit = [...data.audit]
      try {
        return await run(db(true))
      } catch (err) {
        data.actions = actions
        data.audit = audit
        throw err
      }
    },
  }
  return { data, flags, prisma }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma, withRetry: (run: () => unknown) => run() }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/server/services/notificationService', () => ({ sendPendingActionCreated: vi.fn() }))
vi.mock('@/server/services/pendingActionExecutor', () => ({ applyApproved: vi.fn() }))

import * as auditService from '@/server/services/auditService'
import * as pendingActions from '@/server/services/pendingActionService'

const pending = (): Row => ({
  id: 'p1', entityType: 'Student', entityId: 's1', action: 'student.softDelete', description: 'Remove a student',
  requestedByUid: 'uid-lower', requestedByRole: 'lower_rank', targetState: null, status: 'PENDING',
  reviewedByUid: null, reviewedAt: null, reviewNotes: null, expiresAt: null,
  createdAt: new Date('2026-12-01T08:00:00Z'), updatedAt: new Date('2026-12-01T08:00:00Z'),
})

const queued = vi.spyOn(auditService, 'logAsync')

const decisions = [
  {
    name: 'reject',
    run: () => pendingActions.reject({ id: 'p1', reviewedByUid: 'uid-head', reviewedByRole: 'high_rank', notes: 'Not yet' }),
    status: 'REJECTED',
    context: { pendingActionId: 'p1', pendingAction: 'student.softDelete', reviewNotes: 'Not yet' },
    actor: { actorUid: 'uid-head', actorRole: 'high_rank' },
  },
  {
    name: 'cancel',
    run: () => pendingActions.cancel('p1', 'uid-lower', 'lower_rank'),
    status: 'CANCELLED',
    context: { pendingActionId: 'p1', cancelledBy: 'uid-lower' },
    actor: { actorUid: 'uid-lower', actorRole: 'lower_rank' },
  },
]

beforeEach(() => {
  h.data.actions = [pending()]
  h.data.audit = []
  h.flags.auditFails = false
  h.flags.approvedAfterRead = false
  queued.mockClear()
})

describe.each(decisions)('$name', ({ run, status, context, actor }) => {
  it('saves the decision and its audit entry together, without queueing', async () => {
    const row = await run()

    expect(row.status).toBe(status)
    expect(h.data.audit).toEqual([{
      entry: {
        action: 'student.pending_action_rejected', entityType: 'Student', entityId: 's1', ...actor,
        metadata: { context },
      },
      inTransaction: true,
    }])
    expect(queued).not.toHaveBeenCalled()
  })

  it('leaves the request pending when the audit entry cannot be written', async () => {
    h.flags.auditFails = true

    await expect(run()).rejects.toThrow('audit unavailable')
    expect(h.data.actions[0]!.status).toBe('PENDING')
    expect(h.data.actions[0]!.reviewedByUid).toBeNull()
  })

  it('does not overwrite a decision made while it was running', async () => {
    h.flags.approvedAfterRead = true

    await expect(run()).rejects.toMatchObject({ status: 409 })
    expect(h.data.actions[0]!.status).toBe('APPROVED')
    expect(h.data.audit).toEqual([])
  })
})
