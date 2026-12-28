// @vitest-environment node
/**
 * reconciliationService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-02 (T-12; SM-20; PR-27, PR-30; A1-§10F, A2-MC-01).
 *
 * In-memory rows. What the database itself refuses (CHECKs, the guard triggers, the unique indexes) is proven by the
 * migration run and by __integration__/reconciliation.itest.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({
  on: true,
  tx: {} as Record<string, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  accounts: new Map<string, Record<string, unknown>>(),
  imports: new Map<string, Record<string, any>>(), // eslint-disable-line @typescript-eslint/no-explicit-any
  lines: new Map<string, Record<string, any>>(), // eslint-disable-line @typescript-eslint/no-explicit-any
  matches: [] as Array<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  adjustments: [] as Array<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  movements: [] as Array<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  payments: new Map<string, Record<string, any>>(), // eslint-disable-line @typescript-eslint/no-explicit-any
  paymentUpdates: [] as Array<Record<string, unknown>>,
  /** [P7-03] Sign-offs that hold a statement: { statementImportId, status, reconciliationNumber }. */
  signOffs: [] as Array<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  seq: 0,
  recordAndPost: vi.fn(),
  reverseAndPost: vi.fn(),
  audit: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => {
  const flat = (part: unknown): { text: string; values: unknown[] } => {
    const p = part as { strings?: string[]; values?: unknown[]; join?: unknown[] }
    if (p?.join) return { text: '?', values: [p.join] }
    if (!p?.strings) return { text: '?', values: [part] }
    let text = ''
    const values: unknown[] = []
    p.strings.forEach((s, i) => {
      text += s
      if (i < (p.values?.length ?? 0)) {
        const inner = p.values![i] as { strings?: string[] } | undefined
        if (inner && typeof inner === 'object' && ('strings' in inner || 'join' in inner)) {
          const f = flat(inner); text += f.text; values.push(...f.values)
        } else { text += '?'; values.push(p.values![i]) }
      }
    })
    return { text, values }
  }
  return {
    Prisma: {
      sql: (strings: string[], ...values: unknown[]) => ({ strings: [...strings], values }),
      join: (items: unknown[]) => ({ join: items }),
      empty: { strings: [''], values: [] },
      __flat: flat,
    },
  }
})
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance_evidence' }, uploadFile: h.upload, deleteFile: h.remove,
}))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost, reverseAndPost: h.reverseAndPost }))
vi.mock('@/server/services/settingsService', () => ({ get: vi.fn(async () => 3), isFinanceV2: vi.fn(async () => h.on) }))
vi.mock('@/server/services/approvals/helpers', () => ({ lookupNames: vi.fn(async () => new Map([['finance-1', 'Grace Banda']])) }))
vi.mock('@/server/services/accountTransferService', () => ({
  assertCashControlOn: vi.fn(async () => {
    if (!h.on) throw Object.assign(new Error('Cash control is off.'), { code: 'NOT_CONFIGURED' })
  }),
}))
vi.mock('@/server/services/accountMappingService', async () => {
  const { defaultCodeFor } = await import('@shared/constants/chartOfAccounts')
  return { createMappingResolver: () => ({ code: async (k: string) => defaultCodeFor(k as never) }) }
})
vi.mock('@/server/lib/financialUnitOfWork', async () => {
  const actual = await vi.importActual<typeof import('../../lib/financialUnitOfWork')>('../../lib/financialUnitOfWork')
  return { ...actual, runFinancialTransaction: (_o: unknown, fn: (tx: unknown) => unknown) => fn(h.tx) }
})

import {
  adjustLine, excludeLine, getImport, importStatement, listLines, matchLine, reconciliationSummary, rematchImport, removeImport,
  restoreLine, reverseAdjustment, splitLine, unmatchLine,
} from '../reconciliationService'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import type { StatementColumnMapping } from '@shared/schemas/finance'

const NOW = new Date('2026-12-14T08:00:00.000Z')
const MAPPING: StatementColumnMapping = {
  date: 'Date', description: 'Details', reference: 'Ref', moneyIn: 'Credit', moneyOut: 'Debit', balance: 'Balance', dateOrder: 'DMY',
}
const HEADER = 'Date,Details,Ref,Debit,Credit,Balance'
const file = (name: string, ...rows: string[]) => ({ originalname: name, buffer: Buffer.from([HEADER, ...rows].join('\n')) })
const input = (over: Row = {}) => ({
  financialAccountId: 'bank', periodStart: '2026-11-01', periodEnd: '2026-11-30', openingBalance: '1000.00', closingBalance: '1475.50',
  mapping: MAPPING, ...over,
})
const STATEMENT = () => file('nov.csv', '03/11/2026,Deposit,RCT-0007,,500.00,1500.00', '05/11/2026,Charges,,24.50,,1475.50')

const move = (id: string, net: string, over: Row = {}) => ({
  id, transactionNumber: `FT-${id}`, type: 'STUDENT_PAYMENT', sourceType: 'PAYMENT', sourceId: `pay-${id}`, eventKey: 'RECEIPT',
  occurredAt: new Date('2026-10-20T08:00:00.000Z'), status: 'POSTED', reversalOfId: null, net, amount: net.replace('-', ''),
  journalEntryId: `je-${id}`, direction: net.startsWith('-') ? 'OUT' : 'IN', ...over,
})

const matchesOf = (txId: string) => h.matches.filter((m) => m.financialTransactionId === txId)
const matchedSum = (txId: string) => matchesOf(txId).reduce((s, m) => s + Number(m.amount), 0)

const fits = (row: Row, where: Row = {}): boolean => Object.entries(where).every(([key, want]) => {
  const have = row[key]
  if (want && typeof want === 'object' && !(want instanceof Date) && !(want instanceof Decimal)) {
    const w = want as Row
    if ('in' in w) return w.in.includes(have)
    if ('not' in w) return have !== w.not
    if ('lte' in w) return have <= w.lte
    if ('gte' in w) return have >= w.gte
    if ('lt' in w) return have < w.lt
    return true
  }
  return have === want
})
const apply = (row: Row, data: Row) => {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && 'increment' in (value as Row)) row[key] = (row[key] ?? 0) + (value as Row).increment
    else row[key] = value
  }
}

function installDb() {
  h.on = true; h.seq = 0
  for (const store of [h.accounts, h.imports, h.lines, h.payments] as Array<Map<string, unknown>>) store.clear()
  h.signOffs.length = 0; h.matches.length = 0; h.adjustments.length = 0; h.movements.length = 0; h.paymentUpdates.length = 0
  for (const fn of [h.recordAndPost, h.reverseAndPost, h.audit, h.upload, h.remove]) fn.mockReset()
  h.remove.mockResolvedValue(undefined)
  h.upload.mockResolvedValue({ fileId: 'finance_evidence_file-1', fileSize: 10, mimeType: 'text/csv' })
  h.audit.mockResolvedValue({ seq: 1, hash: 'h' })
  h.recordAndPost.mockResolvedValue({ transactionId: 'adj-tx', transactionNumber: 'FT-ADJ', journalEntryId: 'je-adj' })
  h.reverseAndPost.mockResolvedValue({ transactionId: 'rev-tx', transactionNumber: 'FT-REV', journalEntryId: 'je-rev' })
  h.accounts.set('bank', {
    id: 'bank', displayName: 'National Bank', category: 'BANK', status: 'ACTIVE', currency: 'MWK', statementMapping: null,
    ledgerAccountId: 'led-bank', ledgerAccount: { code: '1010' },
  })
  h.accounts.set('cash', { id: 'cash', displayName: 'Cash box', category: 'CASH', status: 'ACTIVE', ledgerAccountId: 'led-cash', ledgerAccount: { code: '1000' } })

  const lineWithMatches = (l: Row) => ({ ...l, matches: h.matches.filter((m) => m.statementLineId === l.id) })
  Object.assign(h.tx, {
    $queryRaw: vi.fn(async (strings: string[], ...values: unknown[]) => {
      const text = strings.join('?')
      if (text.includes('pg_advisory')) return [{ held: 1 }]
      if (text.includes('AS "balance"')) return [{ balance: h.tx.bookBalance ?? '0' }]
      if (text.includes('CASE WHEN sl."credit"')) return [{ net: '0' }]
      const wanted = values.flatMap((v) => (Array.isArray(v) ? v : []))
      return h.movements
        .filter((m) => wanted.length === 0 || wanted.includes(m.id))
        .map((m) => ({ ...m, matched: String(matchedSum(m.id)) }))
    }),
    financialAccount: {
      findUnique: vi.fn(async ({ where }: Row) => h.accounts.get(where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: Row) => h.accounts.get(where.id)),
      findMany: vi.fn(async () => [...h.accounts.values()]),
      update: vi.fn(async ({ where, data }: Row) => { apply(h.accounts.get(where.id) as Row, data); return h.accounts.get(where.id) }),
    },
    statementImport: {
      findFirst: vi.fn(async ({ where }: Row) => {
        const all = [...h.imports.values()].filter((i) => i.status === where.status && i.financialAccountId === where.financialAccountId)
        if (where.fileHash) return all.find((i) => i.fileHash === where.fileHash) ?? null
        if (where.periodStart) return all.find((i) => i.periodStart <= where.periodStart.lte && i.periodEnd >= where.periodEnd.gte) ?? null
        return all.filter((i) => i.periodEnd < where.periodEnd.lt).sort((a, b) => +b.periodEnd - +a.periodEnd)[0] ?? null
      }),
      create: vi.fn(async ({ data }: Row) => {
        const row = { id: `imp-${++h.seq}`, status: 'IMPORTED', removedReason: null, ...data }
        h.imports.set(row.id, row)
        return { ...row }
      }),
      findUnique: vi.fn(async ({ where, include }: Row) => {
        const row = h.imports.get(where.id)
        if (!row) return null
        return include?.financialAccount ? { ...row, financialAccount: { displayName: 'National Bank' } } : { ...row }
      }),
      findUniqueOrThrow: vi.fn(async ({ where, include }: Row) => {
        const row = h.imports.get(where.id) as Row
        return include?.lines ? { ...row, lines: [...h.lines.values()].filter((l) => l.importId === row.id).map((l) => ({ id: l.id })) } : { ...row }
      }),
      findMany: vi.fn(async () => [...h.imports.values()].map((r) => ({ ...r, financialAccount: { displayName: 'National Bank' } }))),
      count: vi.fn(async () => h.imports.size),
      updateMany: vi.fn(async ({ where, data }: Row) => {
        const row = h.imports.get(where.id)
        if (!row || row.status !== where.status) return { count: 0 }
        apply(row, data)
        return { count: 1 }
      }),
    },
    statementLine: {
      createMany: vi.fn(async ({ data }: Row) => {
        for (const d of data) {
          const id = `l-${++h.seq}`
          h.lines.set(id, {
            id, parentLineId: null, matchStatus: 'UNMATCHED', isSplit: false, version: 0, excludeReason: null,
            excludedByUid: null, excludedAt: null, ...d,
            debit: new Decimal(d.debit), credit: new Decimal(d.credit),
            runningBalance: d.runningBalance == null ? null : new Decimal(d.runningBalance),
          })
        }
        return { count: data.length }
      }),
      findMany: vi.fn(async ({ where, include }: Row) => [...h.lines.values()]
        .filter((l) => fits(l, where)).sort((a, b) => +a.lineDate - +b.lineDate || a.lineNumber - b.lineNumber)
        .map((l) => (include?.matches ? lineWithMatches(l) : { ...l }))),
      findUnique: vi.fn(async ({ where, include }: Row) => {
        const row = h.lines.get(where.id)
        if (!row) return null
        let out: Row = include?.matches ? lineWithMatches(row) : { ...row }
        if (include?.import) out = { ...out, import: h.imports.get(row.importId) }
        return out
      }),
      findUniqueOrThrow: vi.fn(async ({ where, include }: Row) => {
        const row = h.lines.get(where.id) as Row
        return include?.import ? { ...row, import: h.imports.get(row.importId) } : { ...row }
      }),
      updateMany: vi.fn(async ({ where, data }: Row) => {
        const rows = [...h.lines.values()].filter((l) => fits(l, where))
        for (const row of rows) apply(row, data)
        return { count: rows.length }
      }),
      count: vi.fn(async ({ where }: Row) => [...h.lines.values()].filter((l) => fits(l, where)).length),
      groupBy: vi.fn(async () => {
        const groups = new Map<string, number>()
        for (const l of h.lines.values()) if (!l.isSplit) groups.set(`${l.importId}|${l.matchStatus}`, (groups.get(`${l.importId}|${l.matchStatus}`) ?? 0) + 1)
        return [...groups].map(([key, n]) => ({ importId: key.split('|')[0], matchStatus: key.split('|')[1], _count: { _all: n } }))
      }),
    },
    reconciliationMatch: {
      createMany: vi.fn(async ({ data }: Row) => { for (const d of data) h.matches.push({ id: `m-${++h.seq}`, ...d }); return { count: data.length } }),
      create: vi.fn(async ({ data }: Row) => { h.matches.push({ id: `m-${++h.seq}`, ...data }); return data }),
      findMany: vi.fn(async ({ where }: Row) => h.matches.filter((m) => fits(m, where))),
      deleteMany: vi.fn(async ({ where }: Row) => {
        const keep = h.matches.filter((m) => !fits(m, where))
        const count = h.matches.length - keep.length
        h.matches.splice(0, h.matches.length, ...keep)
        return { count }
      }),
      groupBy: vi.fn(async ({ where }: Row) => where.financialTransactionId.in.map((id: string) => ({
        financialTransactionId: id, _sum: { amount: matchedSum(id) },
      }))),
    },
    reconciliationAdjustment: {
      create: vi.fn(async ({ data }: Row) => { h.adjustments.push({ reversedAt: null, ...data }); return data }),
      findFirst: vi.fn(async ({ where }: Row) => h.adjustments.find((a) => a.statementLineId === where.statementLineId && a.reversedAt === null) ?? null),
      findMany: vi.fn(async ({ where }: Row) => h.adjustments.filter((a) => where.statementLineId.in.includes(a.statementLineId) && a.reversedAt === null)),
      count: vi.fn(async ({ where }: Row) => h.adjustments.filter((a) => where.statementLineId.in.includes(a.statementLineId) && a.reversedAt === null).length),
      updateMany: vi.fn(async ({ where, data }: Row) => {
        const row = h.adjustments.find((a) => a.id === where.id && a.reversedAt === null)
        if (!row) return { count: 0 }
        apply(row, data)
        return { count: 1 }
      }),
    },
    financialTransaction: {
      findMany: vi.fn(async ({ where }: Row) => h.movements.filter((m) => where.id.in.includes(m.id) && m.sourceType === where.sourceType && m.type === where.type)
        .map((m) => ({ id: m.id, sourceId: m.sourceId, amount: m.amount }))),
      findUniqueOrThrow: vi.fn(async () => ({ journalEntryId: 'je-adj', direction: h.recordAndPost.mock.calls[0]?.[1]?.direction ?? 'OUT' })),
    },
    reconciliation: {
      findFirst: vi.fn(async ({ where }: Row) => h.signOffs.find((r) => r.statementImportId === where.statementImportId && where.status.in.includes(r.status)) ?? null),
    },
    expensePayment: { findMany: vi.fn(async () => []) },
    payment: {
      findMany: vi.fn(async ({ where }: Row) => where.id.in.map((id: string) => h.payments.get(id)).filter(Boolean)),
      updateMany: vi.fn(async (args: Row) => { h.paymentUpdates.push(args); return { count: 1 } }),
    },
  })
}

const bankErr = async (p: Promise<unknown>) => { try { await p } catch (e) { return e as FinancialError } return undefined }

beforeEach(installDb)

describe('importing a statement', () => {
  it('stores the file, keeps the lines and the column choice, and matches what is beyond doubt', async () => {
    h.movements.push(move('t1', '500.00'))
    h.payments.set('pay-t1', { id: 'pay-t1', reference: 'rct 0007', paymentNumber: 'PMT-2026-000001', receiptNumber: null, payerName: 'A Banda' })

    const result = await importStatement(input(), STATEMENT(), 'finance-1', 'finance', { now: NOW })

    expect(result).toMatchObject({ lineCount: 2, autoMatched: 1, skippedRows: 0, counts: { MATCHED: 1, UNMATCHED: 1, SUGGESTED: 0 } })
    expect(h.upload).toHaveBeenCalledWith('finance_evidence', expect.any(Buffer), 'nov.csv', 'text/csv')
    expect(h.accounts.get('bank')!.statementMapping).toEqual(MAPPING)
    expect(h.matches).toEqual([expect.objectContaining({ financialTransactionId: 't1', amount: '500.00', method: 'AUTO' })])
    // A matched receipt is verified.
    expect(h.paymentUpdates[0]).toMatchObject({ where: { id: { in: ['pay-t1'] }, verificationStatus: 'UNVERIFIED' }, data: { verificationStatus: 'MATCHED' } })
    // The audit row is the last thing written.
    expect(h.audit).toHaveBeenCalledWith(h.tx, expect.objectContaining({ action: 'finance.statement_imported', entityType: 'StatementImport' }))
    expect(h.audit.mock.invocationCallOrder[0]!).toBeGreaterThan(h.tx.reconciliationMatch.createMany.mock.invocationCallOrder[0]!)
    expect(h.remove).not.toHaveBeenCalled()
  })

  it('refuses lines that do not add up to the closing balance and stores nothing (T-12)', async () => {
    const err = await bankErr(importStatement(input({ closingBalance: '1475.49' }), STATEMENT(), 'finance-1', 'finance', { now: NOW }))
    expect(err).toMatchObject({ code: 'VALIDATION_ERROR', status: 422 })
    expect(err!.message).toMatch(/do not add up.*difference of MWK 0\.01/)
    expect(h.upload).not.toHaveBeenCalled()
    expect(h.imports.size).toBe(0)
  })

  it('refuses the same file again and removes the copy it had just stored (T-12)', async () => {
    await importStatement(input(), STATEMENT(), 'finance-1', 'finance', { now: NOW })
    const err = await bankErr(importStatement(input(), STATEMENT(), 'finance-1', 'finance', { now: NOW }))
    expect(err).toMatchObject({ code: 'DUPLICATE', status: 409 })
    expect(err!.message).toMatch(/already imported/)
    expect(h.remove).toHaveBeenCalledWith('finance_evidence_file-1')
    expect(h.imports.size).toBe(1)
  })

  it('refuses another file for days a statement already covers, and a removed statement frees them', async () => {
    await importStatement(input(), STATEMENT(), 'finance-1', 'finance', { now: NOW })
    const other = () => file('nov-part.csv', '20/11/2026,Deposit,RCT-0007,,500.00,1500.00', '25/11/2026,Charges,,24.50,,1475.50')
    const later = input({ periodStart: '2026-11-15', periodEnd: '2026-11-30' })
    const err = await bankErr(importStatement(later, other(), 'finance-1', 'finance', { now: NOW }))
    expect(err).toMatchObject({ code: 'DUPLICATE' })
    expect(err!.message).toMatch(/2026-11-01 to 2026-11-30 is already imported/)
    await removeImport('imp-1', 'Wrong period', 'finance-1', 'finance', { now: NOW })
    await expect(importStatement(later, other(), 'finance-1', 'finance', { now: NOW })).resolves.toMatchObject({ lineCount: 2 })
  })

  it('warns, without refusing, when the opening balance is not where the last statement ended', async () => {
    await importStatement(input(), STATEMENT(), 'finance-1', 'finance', { now: NOW })
    const december = file('dec.csv', '03/12/2026,Deposit,X1,,100.00,1000.00')
    const result = await importStatement(
      input({ periodStart: '2026-12-03', periodEnd: '2026-12-10', openingBalance: '900.00', closingBalance: '1000.00' }),
      december, 'finance-1', 'finance', { now: NOW },
    )
    expect(result.warnings).toHaveLength(2)
    expect(result.warnings[0]).toMatch(/not the closing balance of the statement ending 2026-11-30 \(1475\.50\)/)
    expect(result.warnings[1]).toMatch(/between 2026-11-30 and 2026-12-03/)
  })

  it('refuses cash, a period in the future, and a switched-off feature', async () => {
    expect(await bankErr(importStatement(input({ financialAccountId: 'cash' }), STATEMENT(), 'finance-1', 'finance', { now: NOW })))
      .toMatchObject({ code: 'ACCOUNT_INCOMPATIBLE' })
    expect(await bankErr(importStatement(input({ periodEnd: '2026-12-20' }), STATEMENT(), 'finance-1', 'finance', { now: NOW })))
      .toMatchObject({ code: 'VALIDATION_ERROR' })
    h.on = false
    expect(await bankErr(importStatement(input(), STATEMENT(), 'finance-1', 'finance', { now: NOW }))).toMatchObject({ code: 'NOT_CONFIGURED' })
    expect(h.upload).not.toHaveBeenCalled()
  })
})

async function withLines() {
  await importStatement(input(), STATEMENT(), 'finance-1', 'finance', { now: NOW })
  const [deposit, charge] = [...h.lines.values()]
  return { deposit: deposit!, charge: charge! }
}

describe('matching by hand', () => {
  it('matches a line to a movement, verifies a paid-in student payment, and unmatching undoes both', async () => {
    h.movements.push(move('t1', '500.00', { eventKey: 'RECEIPT' }))
    const { deposit } = await withLines()
    // It has something to suggest, and nothing beyond doubt.
    expect(deposit.matchStatus).toBe('SUGGESTED')

    const matched = await matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance')
    expect(matched).toMatchObject({ matchStatus: 'MATCHED', matches: [expect.objectContaining({ transactionId: 't1', amount: '500.00', method: 'MANUAL' })] })
    expect(h.paymentUpdates.at(-1)).toMatchObject({ data: { verificationStatus: 'MATCHED' } })

    const back = await unmatchLine(deposit.id, 'finance-1', 'finance')
    expect(back.matchStatus).toBe('UNMATCHED')
    expect(h.matches).toHaveLength(0)
    expect(h.paymentUpdates.at(-1)).toMatchObject({ where: { id: { in: ['pay-t1'] }, verificationStatus: 'MATCHED' }, data: { verificationStatus: 'UNVERIFIED' } })
    expect(h.audit).toHaveBeenLastCalledWith(h.tx, expect.objectContaining({ action: 'finance.statement_line_unmatched' }))
  })

  it('makes the chosen amounts equal the line (T-12: a difference must be explained)', async () => {
    h.movements.push(move('t1', '300.00'), move('t2', '150.00'))
    const { deposit } = await withLines()
    const err = await bankErr(matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '300.00' }, { transactionId: 't2', amount: '150.00' }] }, 'finance-1', 'finance'))
    expect(err).toMatchObject({ code: 'UNBALANCED', status: 422 })
    expect(err!.message).toMatch(/add up to 450\.00, and this line is 500\.00/)
    expect(h.matches).toHaveLength(0)
    expect((await matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '300.00' }, { transactionId: 't2', amount: '150.00' }, { transactionId: 't3', amount: '50.00' }] }, 'finance-1', 'finance').catch((e) => e)))
      .toMatchObject({ code: 'NOT_FOUND' })
  })

  it('matches one line to several movements when they add up', async () => {
    h.movements.push(move('t1', '300.00'), move('t2', '200.00'))
    const { deposit } = await withLines()
    const matched = await matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '300.00' }, { transactionId: 't2', amount: '200.00' }] }, 'finance-1', 'finance')
    expect(matched.matches).toHaveLength(2)
    expect(matched.matchStatus).toBe('MATCHED')
  })

  it('does not match more than is left of a movement, or money in against money out', async () => {
    h.movements.push(move('t1', '500.00'), move('out', '-500.00', { type: 'EXPENSE_PAYMENT', sourceType: 'EXPENSE_PAYMENT' }))
    const { deposit } = await withLines()
    expect(await bankErr(matchLine(deposit.id, { items: [{ transactionId: 'out', amount: '500.00' }] }, 'finance-1', 'finance')))
      .toMatchObject({ code: 'VALIDATION_ERROR' })
    h.matches.push({ id: 'x', statementLineId: 'other', financialTransactionId: 't1', financialAccountId: 'bank', amount: '200.00' })
    const err = await bankErr(matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance'))
    expect(err).toMatchObject({ code: 'OVER_LIMIT' })
    expect(err!.message).toMatch(/Only 300\.00 of FT-t1 is still unmatched/)
  })

  it('a movement already used up cannot be matched to a second line', async () => {
    h.movements.push(move('t1', '500.00'))
    const { deposit } = await withLines()
    await matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance')
    const second = file('dec.csv', '04/12/2026,Deposit again,,,500.00,500.00')
    await importStatement(input({ periodStart: '2026-12-01', periodEnd: '2026-12-10', openingBalance: '0.00', closingBalance: '500.00' }), second, 'finance-1', 'finance', { now: NOW })
    const again = [...h.lines.values()].find((l) => l.description === 'Deposit again')!
    expect(await bankErr(matchLine(again.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance')))
      .toMatchObject({ code: 'OVER_LIMIT' })
  })

  it('refuses a line someone else changed in the meantime', async () => {
    h.movements.push(move('t1', '500.00'))
    const { deposit } = await withLines()
    h.tx.statementLine.updateMany.mockResolvedValueOnce({ count: 0 })
    expect(await bankErr(matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance')))
      .toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(h.matches).toHaveLength(0)
  })

  it('a line that is matched cannot be matched again, excluded, or divided', async () => {
    h.movements.push(move('t1', '500.00'))
    const { deposit } = await withLines()
    await matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance')
    for (const attempt of [
      matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance'),
      excludeLine(deposit.id, 'Not ours', 'finance-1', 'finance'),
      splitLine(deposit.id, { parts: [{ amount: '250.00' }, { amount: '250.00' }] }, 'finance-1', 'finance'),
    ]) expect(await bankErr(attempt)).toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('splitting, excluding and restoring', () => {
  it('divides a line into parts that add up, each of which can be matched on its own', async () => {
    h.movements.push(move('t1', '300.00'), move('t2', '200.00'))
    const { deposit } = await withLines()
    expect(await bankErr(splitLine(deposit.id, { parts: [{ amount: '300.00' }, { amount: '100.00' }] }, 'finance-1', 'finance')))
      .toMatchObject({ code: 'UNBALANCED' })
    const parts = await splitLine(deposit.id, { parts: [{ amount: '300.00', note: 'Term fees' }, { amount: '200.00' }] }, 'finance-1', 'finance')
    expect(parts).toHaveLength(2)
    expect(parts.map((p) => [p.credit, p.debit, p.isPart])).toEqual([['300.00', '0.00', true], ['200.00', '0.00', true]])
    expect(h.lines.get(deposit.id)).toMatchObject({ isSplit: true })
    expect(new Set([...h.lines.values()].map((l) => l.lineHash)).size).toBe(h.lines.size)
    await matchLine(parts[0]!.id, { items: [{ transactionId: 't1', amount: '300.00' }] }, 'finance-1', 'finance')
    // The divided line itself is no longer worked on.
    expect(await bankErr(matchLine(deposit.id, { items: [{ transactionId: 't2', amount: '500.00' }] }, 'finance-1', 'finance'))).toMatchObject({ code: 'STATE_CONFLICT' })
    const { rows, total } = await listLines('imp-1', { page: 1, pageSize: 50 })
    expect(total).toBe(h.lines.size - 1)
    expect(rows.map((r) => r.id)).not.toContain(deposit.id)
  })

  it('excludes a line with its reason and brings it back', async () => {
    const { charge } = await withLines()
    const excluded = await excludeLine(charge.id, 'Belongs to another school account', 'finance-1', 'finance', { now: NOW })
    expect(excluded).toMatchObject({ matchStatus: 'EXCLUDED', excludeReason: 'Belongs to another school account' })
    expect(await bankErr(excludeLine(charge.id, 'again', 'finance-1', 'finance'))).toMatchObject({ code: 'STATE_CONFLICT' })
    const restored = await restoreLine(charge.id, 'finance-1', 'finance')
    expect(restored).toMatchObject({ matchStatus: 'UNMATCHED', excludeReason: null })
    expect(h.audit).toHaveBeenLastCalledWith(h.tx, expect.objectContaining({ action: 'finance.statement_line_restored' }))
  })
})

describe('booking what only the statement knows (PR-27, PR-30)', () => {
  it('books a bank charge as expense out of the bank, on the day of the line, and ties the line to it', async () => {
    const { charge } = await withLines()
    const line = await adjustLine(charge.id, { kind: 'BANK_CHARGE', reason: 'Monthly SMS charges' }, 'finance-1', 'finance', { now: NOW })

    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({ type: 'RECONCILIATION_ADJUSTMENT', sourceType: 'RECONCILIATION', direction: 'OUT', amount: '24.50', financialAccountId: 'bank' })
    expect(plan.lines).toEqual([
      expect.objectContaining({ accountCode: defaultCodeFor('EXPENSE.BANK_CHARGES'), debit: 24.5 }),
      expect.objectContaining({ accountCode: '1010', credit: 24.5, financialAccountId: 'bank' }),
    ])
    expect(line).toMatchObject({ matchStatus: 'ADJUSTED', booked: { kind: 'BANK_CHARGE', reason: 'Monthly SMS charges' } })
    expect(h.adjustments[0]).toMatchObject({ amount: '24.50', financialTransactionId: 'adj-tx', statementLineId: charge.id })
    expect(h.matches).toEqual([expect.objectContaining({ financialTransactionId: 'adj-tx', amount: '24.50' })])
    expect(h.audit).toHaveBeenLastCalledWith(h.tx, expect.objectContaining({ action: 'finance.reconciliation_adjustment_booked', financialTransactionId: 'adj-tx' }))
  })

  it('books an unidentified receipt into suspense, and only a receipt', async () => {
    const { deposit, charge } = await withLines()
    expect(await bankErr(adjustLine(deposit.id, { kind: 'BANK_CHARGE', reason: 'Wrong kind' }, 'finance-1', 'finance'))).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await bankErr(adjustLine(charge.id, { kind: 'UNIDENTIFIED_RECEIPT', reason: 'Wrong kind' }, 'finance-1', 'finance'))).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(h.recordAndPost).not.toHaveBeenCalled()

    await adjustLine(deposit.id, { kind: 'UNIDENTIFIED_RECEIPT', reason: 'Nobody has claimed it' }, 'finance-1', 'finance', { now: NOW })
    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({ direction: 'IN', amount: '500.00' })
    expect(plan.lines).toEqual([
      expect.objectContaining({ accountCode: '1010', debit: 500 }),
      expect.objectContaining({ accountCode: defaultCodeFor('LIAB.SUSPENSE'), credit: 500 }),
    ])
  })

  it('undoes a booking by reversal, leaving the line open to match the receipt once it is recorded', async () => {
    const { deposit } = await withLines()
    await adjustLine(deposit.id, { kind: 'UNIDENTIFIED_RECEIPT', reason: 'Nobody has claimed it' }, 'finance-1', 'finance', { now: NOW })
    const line = await reverseAdjustment(deposit.id, 'The parent has now paid in at the office', 'finance-1', 'finance', { now: NOW })

    expect(h.reverseAndPost).toHaveBeenCalledWith(h.tx, expect.objectContaining({
      originalTransactionId: 'adj-tx', journalEntryId: 'je-adj', reason: 'The parent has now paid in at the office',
    }))
    expect(line).toMatchObject({ matchStatus: 'UNMATCHED', booked: null, matches: [] })
    expect(h.adjustments[0]).toMatchObject({ reversalTransactionId: 'rev-tx', reversalReason: 'The parent has now paid in at the office' })
    expect(await bankErr(reverseAdjustment(deposit.id, 'twice', 'finance-1', 'finance'))).toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('taking a statement out', () => {
  it('is refused while something is booked from it, and otherwise releases every match', async () => {
    h.movements.push(move('t1', '500.00'))
    const { deposit, charge } = await withLines()
    await matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance')
    await adjustLine(charge.id, { kind: 'BANK_CHARGE', reason: 'Monthly SMS charges' }, 'finance-1', 'finance', { now: NOW })

    const refused = await bankErr(removeImport('imp-1', 'Wrong columns', 'finance-1', 'finance', { now: NOW }))
    expect(refused).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(refused!.message).toMatch(/1 entry was booked from this statement/)

    await reverseAdjustment(charge.id, 'Booked in error', 'finance-1', 'finance', { now: NOW })
    const removed = await removeImport('imp-1', 'Wrong columns', 'finance-1', 'finance', { now: NOW })
    expect(removed).toMatchObject({ status: 'REMOVED', removedReason: 'Wrong columns' })
    expect(h.matches).toHaveLength(0)
    expect(h.paymentUpdates.at(-1)).toMatchObject({ data: { verificationStatus: 'UNVERIFIED' } })
    expect(await bankErr(removeImport('imp-1', 'again', 'finance-1', 'finance'))).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(await getImport('imp-1')).toMatchObject({ status: 'REMOVED' })
  })
})

describe('a statement under sign-off (P7-03)', () => {
  it('cannot be changed while it waits for approval or after it is locked, and can again once it is released', async () => {
    h.movements.push(move('t1', '500.00'))
    const { deposit, charge } = await withLines()
    h.signOffs.push({ statementImportId: 'imp-1', status: 'IN_REVIEW', reconciliationNumber: 'REC-2026-001' })

    const matchErr = await bankErr(matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance'))
    expect(matchErr).toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(matchErr!.message).toMatch(/REC-2026-001.*Withdraw/)
    expect(await bankErr(excludeLine(charge.id, 'Not ours', 'finance-1', 'finance'))).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(await bankErr(rematchImport('imp-1', 'finance-1', 'finance'))).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(await bankErr(removeImport('imp-1', 'Wrong columns', 'finance-1', 'finance'))).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.matches).toHaveLength(0)

    h.signOffs[0]!.status = 'LOCKED'
    const locked = await bankErr(matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance'))
    expect(locked!.message).toMatch(/REC-2026-001.*reopen/)

    // Rejected, withdrawn or reopened: the statement is open again.
    h.signOffs[0]!.status = 'REOPENED'
    await expect(matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance')).resolves.toMatchObject({ matchStatus: 'MATCHED' })
  })
})

describe('the summary', () => {
  it('explains the statement balance by what is in transit, not yet recorded, or excluded (difference zero)', async () => {
    // The books: 1000.00 opening plus a 500.00 receipt, a 200.00 cheque payment not yet on the statement.
    h.movements.push(move('t1', '500.00'), move('chq', '-200.00', { type: 'EXPENSE_PAYMENT', sourceType: 'EXPENSE_PAYMENT', occurredAt: new Date('2026-11-29T08:00:00.000Z') }))
    h.tx.bookBalance = '1300.00'
    const { deposit } = await withLines()
    await matchLine(deposit.id, { items: [{ transactionId: 't1', amount: '500.00' }] }, 'finance-1', 'finance')
    // The 24.50 charge is on the statement and not yet in the books. Statement 1475.50 + 0 deposits in transit - 200.00 payments in transit
    // must equal books 1300.00 + 0 in - 24.50 out not yet recorded: 1275.50 = 1275.50.
    const summary = await reconciliationSummary('imp-1')
    expect(summary).toMatchObject({
      statementBalance: '1475.50', paymentsNotOnStatement: '200.00', depositsNotOnStatement: '0.00',
      bookBalance: '1300.00', unrecordedOut: '24.50', unrecordedIn: '0.00', excludedNet: '0.00', difference: '0.00',
    })
  })

  it('shows a difference when the two sides do not agree', async () => {
    h.tx.bookBalance = '1300.00'
    await withLines()
    const summary = await reconciliationSummary('imp-1')
    // Nothing matched: the 500.00 deposit and 24.50 charge are both "not recorded".
    expect(summary.difference).not.toBe('0.00')
  })
})
