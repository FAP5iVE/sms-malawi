/**
 * apps/web/src/server/services/__tests__/repairRules.test.ts
 *
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.3). The rule list itself: that it is complete, that every rule is only a
 *   read, and that the entries shown for review balance. (What each query returns against real data is proved by
 *   repairScan.itest.ts, which runs on a Neon branch.)
 */
import { describe, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { ITEM_LIMIT, REPAIR_RULES, REPAIR_RULES_VERSION, paged, proposedBackfill } from '../repairRules'

const EXPECTED_IDS = [
  'RA-1', 'RA-2', 'RA-3', 'RA-4', 'RA-5', 'RA-6', 'RA-7',
  'RB-1', 'RB-2', 'RB-3', 'RB-4', 'RB-5', 'RB-6', 'RB-7', 'RB-8', 'RB-10',
  'RC-1', 'RC-2', 'RC-3', 'RC-4', 'RC-5', 'RC-6', 'RC-7',
]

// A statement that could change data or structure. Word boundaries so column names such as "createdAt" never match.
const WRITES = /\b(insert|update|delete|truncate|drop|alter|create|grant|revoke|merge|copy|call|do|set|lock)\b/i

describe('the rule list', () => {
  it('has the 23 rules the plan names, once each, in order', () => {
    expect(REPAIR_RULES.map((r) => r.id)).toEqual(EXPECTED_IDS)
    expect(new Set(REPAIR_RULES.map((r) => r.id)).size).toBe(REPAIR_RULES.length)
  })

  it('puts each rule in the class its id says', () => {
    for (const rule of REPAIR_RULES) expect(rule.id.startsWith(`R${rule.class}-`)).toBe(true)
  })

  it('gives every rule a title, an action and an owner for the sign-off', () => {
    for (const rule of REPAIR_RULES) {
      expect(rule.title.length).toBeGreaterThan(5)
      expect(rule.action.length).toBeGreaterThan(5)
      expect(['Finance', 'High Rank', 'HR', 'Library', 'Procurement']).toContain(rule.owner)
    }
  })

  it('carries a version number to compare reports by', () => {
    expect(Number.isInteger(REPAIR_RULES_VERSION)).toBe(true)
    expect(REPAIR_RULES_VERSION).toBeGreaterThanOrEqual(1)
  })
})

describe('every rule only reads', () => {
  const sqlRules = REPAIR_RULES.flatMap((r) => (r.kind === 'sql' ? [r] : []))

  it('has SQL rules to check', () => {
    expect(sqlRules.length).toBeGreaterThan(15)
  })

  it.each(sqlRules.map((r) => [r.id, r.query.sql] as const))('%s is one SELECT with no write keyword', (_id, text) => {
    // Quoted literals ('...') and quoted names ("...") are removed first, so words inside them do not count.
    const bare = text.replace(/'(?:[^']|'')*'/g, "''").replace(/"[^"]*"/g, '""')
    expect(bare.trim()).toMatch(/^with\b/i)
    expect(bare).not.toMatch(WRITES)
    expect(bare).not.toContain(';')
  })

  it('has custom rules that name only the record kinds the missing-journal queries cover', () => {
    const custom = REPAIR_RULES.flatMap((r) => (r.kind === 'custom' ? [r] : []))
    expect(custom.map((r) => r.id)).toEqual(['RB-1', 'RC-3'])
    expect(custom[0]!.sources).toEqual(['PAYMENT', 'EXPENSE', 'EXPENSE_PAYMENT', 'PAYROLL_RUN'])
    expect(custom[1]!.sources).toEqual(['LIBRARY_FINE'])
  })
})

describe('paged', () => {
  it('names the columns of the inner query, so single-select rules need no aliases', () => {
    const sql = paged(Prisma.sql`SELECT 'X', 'y', 1, now(), '{}'::jsonb`).sql
    expect(sql).toContain('q ("sourceType", "sourceId", "amount", "occurredAt", "evidence")')
  })

  it('returns the exact total and amount total by window, and only then limits the rows', () => {
    const query = paged(Prisma.sql`SELECT 1`)
    expect(query.sql).toContain('COUNT(*) OVER ()')
    expect(query.sql).toContain('SUM(q."amount") OVER ()')
    expect(query.sql.indexOf('OVER ()')).toBeLessThan(query.sql.indexOf('LIMIT'))
    expect(query.values).toContain(ITEM_LIMIT)
  })

  it('orders the sample the same way every time', () => {
    expect(paged(Prisma.sql`SELECT 1`).sql).toContain('ORDER BY q."occurredAt" NULLS LAST, q."sourceId"')
  })
})

describe('proposedBackfill', () => {
  const at = new Date('2026-03-04T10:00:00Z')

  it.each(['PAYMENT', 'EXPENSE_PAYMENT'] as const)('shows a balanced entry for %s', (source) => {
    const entry = proposedBackfill(source, { amount: '1250.50', happenedAt: at })!
    expect(entry.entryKind).toBe('BACKFILL')
    expect(entry.entryDate).toBe('2026-03-04')
    const debit = entry.lines.reduce((n, l) => n + Number(l.debit ?? 0), 0)
    const credit = entry.lines.reduce((n, l) => n + Number(l.credit ?? 0), 0)
    expect(debit).toBe(1250.5)
    expect(credit).toBe(1250.5)
  })

  it('debits the old cash account for a payment and credits it for a payment out', () => {
    const received = proposedBackfill('PAYMENT', { amount: '10.00', happenedAt: at })!
    const paid = proposedBackfill('EXPENSE_PAYMENT', { amount: '10.00', happenedAt: at })!
    expect(received.lines[0]).toMatchObject({ debit: '10.00' })
    expect(received.lines[1]).toMatchObject({ credit: '10.00' })
    expect(paid.lines[0]).toMatchObject({ accountCode: '2000', debit: '10.00' })
    expect(paid.lines[1]).toMatchObject({ credit: '10.00' })
    expect(received.lines[0]!.accountCode).toBe(paid.lines[1]!.accountCode)
  })

  it('leaves the entry to apply time where the account depends on the record', () => {
    expect(proposedBackfill('EXPENSE', { amount: '5.00', happenedAt: at })).toBeNull()
    expect(proposedBackfill('PAYROLL_RUN', { amount: '5.00', happenedAt: at })).toBeNull()
  })

  it('keeps a missing date as null rather than inventing one', () => {
    expect(proposedBackfill('PAYMENT', { amount: '1.00', happenedAt: null })!.entryDate).toBeNull()
  })
})
