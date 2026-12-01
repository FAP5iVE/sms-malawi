// @vitest-environment node
/**
 * financialAudit.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-11 (X-17; Part 3 §14, INV-29; V-02).
 *
 * The financial audit log: each row is chained to the one before it, sensitive values are stored masked, the chain
 * check finds a changed, missing or rewritten row, and the general entry written after commit cannot fail a request.
 * Prisma is a stand-in here. The database side (append-only triggers, concurrency, rollback) is proven in
 * `server/__integration__/financialAudit.itest.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({ auditCreate: vi.fn(), error: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { auditLog: { create: h.auditCreate } } }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: h.error } }))
vi.mock('@/lib/redis', () => ({ getRedis: () => null }))
vi.mock('@prisma/client', () => ({ Prisma: { JsonNull: null } }))

import {
  FINANCIAL_AUDIT_GENESIS,
  canonicalJson,
  createAuditContext,
  financialAuditHash,
  logAfterCommit,
  maskForAudit,
  recordFinancial,
  runWithAuditContext,
  settleAuditWrites,
  verifyFinancialAuditChain,
  type FinancialAuditInput,
  type FinancialAuditRow,
} from '../auditService'

type Tx = Parameters<typeof recordFinancial>[0]
type Db = NonNullable<Parameters<typeof verifyFinancialAuditChain>[0]>

/** A table in memory that answers the three calls the service makes, and records their order. */
function fakeLog() {
  const rows: FinancialAuditRow[] = []
  const calls: string[] = []
  const financialAuditLog = {
    findFirst: async () => {
      calls.push('read-last')
      const last = rows[rows.length - 1]
      return last ? { seq: last.seq, hash: last.hash } : null
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      calls.push('insert')
      // A column left out of the insert reads back as NULL.
      rows.push(structuredClone({ before: null, after: null, ...data }) as unknown as FinancialAuditRow)
      return { seq: data['seq'] }
    },
    findMany: async ({ where, take }: { where: { seq: { gt: number } }; take: number }) =>
      structuredClone(rows.filter((r) => r.seq > where.seq.gt).sort((a, b) => a.seq - b.seq).slice(0, take)),
  }
  const $queryRaw = async (parts: TemplateStringsArray) => {
    calls.push(parts.join('?').includes('pg_advisory_xact_lock') ? 'lock' : 'query')
    return [{ held: 1 }]
  }
  const client = { financialAuditLog, $queryRaw } as unknown as Tx & Db
  return { rows, calls, client }
}

const entry = (over: Partial<FinancialAuditInput> = {}): FinancialAuditInput => ({
  action: 'finance.expense_approved', entityType: 'Expense', entityId: 'e1', actorUid: 'u1', actorRole: 'finance',
  ...over,
})

beforeEach(() => vi.clearAllMocks())

describe('recordFinancial', () => {
  it('starts the chain at 1 and links each row to the one before it', async () => {
    const log = fakeLog()
    const first = await recordFinancial(log.client, entry())
    const second = await recordFinancial(log.client, entry({ entityId: 'e2' }))

    expect(log.rows.map((r) => r.seq)).toEqual([1, 2])
    expect(log.rows[0]!.prevHash).toBe(FINANCIAL_AUDIT_GENESIS)
    expect(log.rows[1]!.prevHash).toBe(first.hash)
    expect(log.rows[1]!.hash).toBe(second.hash)
    const { hash, ...content } = log.rows[1]!
    expect(financialAuditHash(content)).toBe(hash)
  })

  it('takes the chain lock before it reads the last row', async () => {
    const log = fakeLog()
    await recordFinancial(log.client, entry())
    expect(log.calls).toEqual(['lock', 'read-last', 'insert'])
  })

  it('stores the register row, the reason and the values before and after', async () => {
    const log = fakeLog()
    await recordFinancial(log.client, entry({
      financialTransactionId: 'ft1', reason: 'Within the term budget',
      before: { status: 'PENDING' },
      after: { status: 'APPROVED', amount: new Decimal('250.50'), at: new Date('2026-11-30T08:00:00.000Z') },
    }))
    expect(log.rows[0]).toMatchObject({
      financialTransactionId: 'ft1', reason: 'Within the term budget',
      before: { status: 'PENDING' },
      after: { status: 'APPROVED', amount: '250.5', at: '2026-11-30T08:00:00.000Z' },
    })
  })

  it('leaves before and after empty when there is nothing to store', async () => {
    const log = fakeLog()
    await recordFinancial(log.client, entry({ before: null }))
    expect(log.rows[0]).toMatchObject({ before: null, after: null, reason: null, financialTransactionId: null })
    await expect(verifyFinancialAuditChain(log.client)).resolves.toEqual({ ok: true, checked: 1 })
  })

  it('records where the request came from and the role of the signed-in actor', async () => {
    const log = fakeLog()
    const context = createAuditContext()
    context.requestId = 'req-1'
    context.ipAddress = '203.0.113.7'
    context.currentActor = () => ({ uid: 'u1', role: 'high_rank' })
    await runWithAuditContext(context, async () => {
      await recordFinancial(log.client, entry({ actorRole: undefined }))
      // Someone else's uid does not borrow the signed-in person's role.
      await recordFinancial(log.client, entry({ actorUid: 'scheduler', actorRole: undefined }))
      await recordFinancial(log.client, entry({ actorRole: 'admin' }))
    })
    expect(log.rows.map((r) => r.actorRole)).toEqual(['high_rank', 'system', 'admin'])
    expect(log.rows[0]).toMatchObject({ requestId: 'req-1', ipAddress: '203.0.113.7' })
  })

  it('outside a request the role is "system" and there is no request detail', async () => {
    const log = fakeLog()
    await recordFinancial(log.client, entry({ actorRole: undefined }))
    expect(log.rows[0]).toMatchObject({ actorRole: 'system', requestId: null, ipAddress: null })
  })

  it('fails when the row cannot be written, so the caller\'s transaction fails with it', async () => {
    const log = fakeLog()
    const broken = {
      ...(log.client as unknown as Record<string, unknown>),
      financialAuditLog: { findFirst: async () => null, create: async () => { throw new Error('write refused') } },
    } as unknown as Tx
    await expect(recordFinancial(broken, entry())).rejects.toThrow('write refused')
  })
})

describe('what is stored', () => {
  it('masks account numbers, phone numbers, identity numbers and secrets, wherever they sit', () => {
    expect(maskForAudit({
      bankAccountNumber: '1001234567', accountNo: 12345678, nested: [{ phone: '0991234567', nationalId: 'AB12' }],
      apiToken: 'abcdef', password: { hidden: true }, pin: '', tpin: null,
    })).toEqual({
      bankAccountNumber: '****4567', accountNo: '****5678', nested: [{ phone: '****4567', nationalId: '****' }],
      apiToken: '****cdef', password: '****', pin: '', tpin: null,
    })
  })

  it('leaves record ids, notes and money alone', () => {
    const value = { bankAccountId: 'ba_123456', accountNotes: 'Paid at the counter', accountCode: '1000', amount: 1500 }
    expect(maskForAudit(value)).toEqual(value)
  })

  it('removes characters PostgreSQL cannot store, which would otherwise undo the money change', () => {
    const lone = String.fromCharCode(0xd800)
    const nul = String.fromCharCode(0)
    expect(maskForAudit({ [`no${nul}te`]: `a${nul}b${lone}c` })).toEqual({ note: `ab${String.fromCharCode(0xfffd)}c` })
    // A complete pair is a real character and is kept.
    expect(maskForAudit('🎓')).toBe('🎓')
  })

  it('hashes the same row the same way whatever order its keys come back in', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: null }], skipped: undefined }))
      .toBe(canonicalJson({ a: [{ c: null, d: 2 }], b: 1 }))
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: '1' }))
  })
})

describe('verifyFinancialAuditChain', () => {
  async function chain(length: number) {
    const log = fakeLog()
    for (let n = 1; n <= length; n++) {
      await recordFinancial(log.client, entry({ entityId: `e${n}`, after: { amount: n * 100 } }))
    }
    return log
  }

  it('accepts an empty log and an untouched one, across batches', async () => {
    await expect(verifyFinancialAuditChain(fakeLog().client)).resolves.toEqual({ ok: true, checked: 0 })
    const log = await chain(5)
    await expect(verifyFinancialAuditChain(log.client, 2)).resolves.toEqual({ ok: true, checked: 5 })
  })

  it('finds a changed value', async () => {
    const log = await chain(4)
    log.rows[2]!.after = { amount: 3 }
    await expect(verifyFinancialAuditChain(log.client, 2))
      .resolves.toEqual({ ok: false, checked: 2, brokenAt: 3, reason: 'CONTENT' })
  })

  it('finds a missing row', async () => {
    const log = await chain(4)
    log.rows.splice(1, 1)
    await expect(verifyFinancialAuditChain(log.client))
      .resolves.toEqual({ ok: false, checked: 1, brokenAt: 2, reason: 'GAP' })
  })

  it('finds a row that was rewritten with a fresh hash, at the row after it', async () => {
    const log = await chain(3)
    const { hash: _old, ...content } = { ...log.rows[1]!, after: { amount: 1 } }
    log.rows[1] = { ...content, hash: financialAuditHash(content) }
    await expect(verifyFinancialAuditChain(log.client))
      .resolves.toEqual({ ok: false, checked: 2, brokenAt: 3, reason: 'LINK' })
  })
})

describe('logAfterCommit (V-02)', () => {
  const general = { action: 'finance.payment_recorded', entityType: 'Invoice', entityId: 'i1', actorUid: 'u1', actorRole: 'finance' as const }

  it('writes the general entry', async () => {
    h.auditCreate.mockResolvedValue({ id: 'a1' })
    await logAfterCommit(general)
    expect(h.auditCreate).toHaveBeenCalledTimes(1)
    expect(h.error).not.toHaveBeenCalled()
  })

  it('does not throw when that write fails: the money has already moved', async () => {
    h.auditCreate.mockRejectedValue(new Error('connection lost'))
    const context = createAuditContext()
    await runWithAuditContext(context, async () => {
      await expect(logAfterCommit(general)).resolves.toBeUndefined()
      await settleAuditWrites(context)
    })
    expect(h.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'finance.payment_recorded', entityId: 'i1' }), expect.any(String),
    )
  })
})
