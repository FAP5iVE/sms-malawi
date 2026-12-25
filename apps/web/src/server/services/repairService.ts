/**
 * apps/web/src/server/services/repairService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.1 principle 1, §5.3, §5.4; D-05; runbook "backup-and-freeze" §4).
 * [PURPOSE]: The historical-repair scan. It READS the books with every rule in repairRules.ts, adds the control accounts as
 *   they stand before any repair, and keeps the result as one immutable report. It posts, links and changes nothing else.
 *   Applying a repair (Class A, then B) is P9-02 and P9-03 and has its own approval step (SoD-12: scanner is not approver).
 *
 *   - The rules are read in ONE repeatable-read transaction, so a report describes a single moment even while people work.
 *   - Each rule runs under its own savepoint: a rule whose query fails is recorded as failed, and the others still run.
 *     (Without it, one failed statement would abort every later one in the transaction.)
 *   - The report row and its audit entry are written together in a second, ordinary transaction. The audit chain takes its
 *     lock and then reads the last row, which a repeatable-read snapshot taken earlier would get wrong.
 *   - The report is hashed over its keys in sorted order. Reading it recomputes the hash and says whether it still matches.
 */
import 'server-only'
import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { add, ZERO } from '@/lib/money'
import { FinancialError, runFinancialTransaction } from '@/server/lib/financialUnitOfWork'
import { recordFinancial } from '@/server/services/auditService'
import { controlAccountReport } from '@/server/services/controlAccountService'
import { MISSING_QUERIES, SCAN_LIMIT, type MissingRow, type MissingSource } from '@/server/services/postingRecoveryService'
import {
  ITEM_LIMIT, REPAIR_RULES, REPAIR_RULES_VERSION, proposedBackfill,
  type CustomRule, type RepairRule, type RuleRow, type SqlRule,
} from '@/server/services/repairRules'
import type {
  RepairClass, RepairItem, RepairRuleResult, RepairScanDetail, RepairScanList, RepairScanReport, RepairScanSummary, RepairScanTotals,
} from '@shared/types/finance-repair'

interface Actor { uid: string; role?: string }

/** What a rule needs from the database: queries and the savepoint statements. */
export type ScanDb = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRawUnsafe'>

const LIST_LIMIT = 50
const SCAN_TIMEOUT_MS = 120_000

// ─── One rule ────────────────────────────────────────────────────────────────────────────────────────────────────────

const empty = (rule: RepairRule): RepairRuleResult => ({
  id: rule.id, class: rule.class, title: rule.title, action: rule.action, owner: rule.owner,
  count: 0, amount: null, breakdown: null, items: [], truncated: false, note: null, failed: false, error: null,
})

async function runSqlRule(db: ScanDb, rule: SqlRule): Promise<RepairRuleResult> {
  const rows = await db.$queryRaw<RuleRow[]>(rule.query)
  const result = empty(rule)
  if (rows.length === 0) return result
  const first = rows[0]!
  result.count = Number(first.total)
  result.amount = first.totalAmount
  result.items = rows.map((r): RepairItem => ({
    sourceType: r.sourceType, sourceId: r.sourceId, amount: r.amount,
    occurredAt: r.occurredAt ? r.occurredAt.toISOString() : null, evidence: r.evidence ?? {},
  }))
  result.truncated = result.count > result.items.length
  return result
}

/** Rules that reuse the P1-07 "no journal entry" queries, one per kind of record. */
async function runMissingRule(db: ScanDb, rule: CustomRule): Promise<RepairRuleResult> {
  const result = empty(rule)
  const all: Array<{ source: MissingSource; row: MissingRow }> = []
  const breakdown: Record<string, number> = {}
  const capped: MissingSource[] = []
  for (const source of rule.sources) {
    const rows = await db.$queryRaw<MissingRow[]>(MISSING_QUERIES[source]())
    if (rows.length > SCAN_LIMIT) capped.push(source)
    const kept = rows.slice(0, SCAN_LIMIT)
    breakdown[source] = kept.length
    for (const row of kept) all.push({ source, row })
  }
  all.sort((a, b) => (a.row.happenedAt?.getTime() ?? Infinity) - (b.row.happenedAt?.getTime() ?? Infinity) || a.row.sourceId.localeCompare(b.row.sourceId))
  result.count = all.length
  result.amount = all.reduce((sum, { row }) => add(sum, row.amount), ZERO).toFixed(2)
  result.breakdown = breakdown
  result.items = all.slice(0, ITEM_LIMIT).map(({ source, row }): RepairItem => {
    const proposed = rule.id === 'RB-1' ? proposedBackfill(source, row) : null
    return {
      sourceType: source, sourceId: row.sourceId, amount: row.amount,
      occurredAt: row.happenedAt ? row.happenedAt.toISOString() : null,
      evidence: { expectedReference: row.reference, ...(rule.id === 'RB-1' && !proposed ? { entryDecidedAtApply: true } : {}) },
      ...(proposed ? { proposed } : {}),
    }
  })
  result.truncated = result.count > result.items.length
  if (capped.length > 0) result.note = `At least this many: the check stops at ${SCAN_LIMIT.toLocaleString('en-GB')} records of each kind (${capped.join(', ')}).`
  return result
}

/** Runs one rule under a savepoint. A failure is recorded in the result; it never stops the scan. */
export async function runRule(db: ScanDb, rule: RepairRule): Promise<RepairRuleResult> {
  await db.$executeRawUnsafe('SAVEPOINT repair_rule')
  try {
    const result = rule.kind === 'sql' ? await runSqlRule(db, rule) : await runMissingRule(db, rule)
    await db.$executeRawUnsafe('RELEASE SAVEPOINT repair_rule')
    return result
  } catch (err) {
    await db.$executeRawUnsafe('ROLLBACK TO SAVEPOINT repair_rule')
    const failed = empty(rule)
    failed.failed = true
    failed.error = (err instanceof Error ? err.message : String(err)).slice(0, 300)
    return failed
  }
}

// ─── The report ─────────────────────────────────────────────────────────────────────────────────────────────────────

export function totalsOf(rules: RepairRuleResult[]): RepairScanTotals {
  const byClass: RepairScanTotals['byClass'] = { A: { rulesWithFindings: 0, records: 0 }, B: { rulesWithFindings: 0, records: 0 }, C: { rulesWithFindings: 0, records: 0 } }
  for (const rule of rules) {
    if (rule.failed || rule.count === 0) continue
    const bucket = byClass[rule.class as RepairClass]
    bucket.rulesWithFindings += 1
    bucket.records += rule.count
  }
  return { rules: rules.length, failed: rules.filter((r) => r.failed).length, byClass }
}

export async function buildReport(db: ScanDb, now: Date = new Date()): Promise<RepairScanReport> {
  const rules: RepairRuleResult[] = []
  for (const rule of REPAIR_RULES) rules.push(await runRule(db, rule))
  const controls = await controlAccountReport(now)
  const legacy = rules.find((r) => r.id === 'RB-10')
  return {
    rulesVersion: REPAIR_RULES_VERSION,
    generatedAt: now.toISOString(),
    itemLimit: ITEM_LIMIT,
    totals: totalsOf(rules),
    rules,
    controlAccountsBefore: {
      cutoverApplied: controls.cutoverApplied,
      differences: controls.ties.map((t) => ({ account: t.accountCode, label: t.accountName, status: t.status, difference: t.difference })),
    },
    legacyCashBalance: legacy?.failed ? null : (legacy?.amount ?? '0.00'),
  }
}

/** JSON with every object's keys in sorted order, so the same report always gives the same text. */
export function canonicalJson(value: unknown): string {
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted)
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sorted(x)]))
    }
    return v
  }
  return JSON.stringify(sorted(value))
}

export const reportHash = (report: unknown): string => createHash('sha256').update(canonicalJson(report)).digest('hex')

// ─── Run, list, read ────────────────────────────────────────────────────────────────────────────────────────────────

async function namesOf(uids: string[]): Promise<Map<string, string>> {
  const people = await prisma.staffProfile.findMany({ where: { uid: { in: [...new Set(uids)] } }, select: { uid: true, firstName: true, lastName: true } })
  return new Map(people.map((p) => [p.uid, `${p.firstName} ${p.lastName}`.trim()]))
}

interface StoredScan { id: string; scanNumber: number; rulesVersion: number; createdByUid: string; createdAt: Date; totals: unknown; report: unknown; reportHash: string }

const summaryOf = (row: Omit<StoredScan, 'report'>, names: Map<string, string>): RepairScanSummary => ({
  id: row.id, scanNumber: row.scanNumber, createdAt: row.createdAt.toISOString(), createdByUid: row.createdByUid,
  createdByName: names.get(row.createdByUid) ?? null, rulesVersion: row.rulesVersion, reportHash: row.reportHash,
  totals: row.totals as RepairScanTotals,
})

/** Scan the books and keep the report. Changes nothing but the report itself. */
export async function runRepairScan(actor: Actor, now: Date = new Date()): Promise<RepairScanDetail> {
  const report = await prisma.$transaction((db) => buildReport(db, now), {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: SCAN_TIMEOUT_MS, maxWait: 10_000,
  })
  const hash = reportHash(report)
  const row = await runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    const created = await tx.repairScanReport.create({
      data: {
        rulesVersion: report.rulesVersion, createdByUid: actor.uid, reportHash: hash,
        totals: report.totals as unknown as Prisma.InputJsonValue, report: report as unknown as Prisma.InputJsonValue,
      },
    })
    await recordFinancial(tx, {
      action: 'finance.repair_scan_run', entityType: 'RepairScanReport', entityId: created.id, actorUid: actor.uid,
      after: { scanNumber: created.scanNumber, rulesVersion: report.rulesVersion, totals: report.totals, reportHash: hash },
    })
    return created
  })
  const names = await namesOf([actor.uid])
  return { ...summaryOf(row, names), report, hashVerified: true }
}

export async function listRepairScans(): Promise<RepairScanList> {
  const rows = await prisma.repairScanReport.findMany({
    orderBy: { scanNumber: 'desc' }, take: LIST_LIMIT,
    select: { id: true, scanNumber: true, rulesVersion: true, createdByUid: true, createdAt: true, totals: true, reportHash: true },
  })
  const names = await namesOf(rows.map((r) => r.createdByUid))
  return { scans: rows.map((r) => summaryOf(r, names)) }
}

export async function getRepairScan(id: string): Promise<RepairScanDetail> {
  const row = await prisma.repairScanReport.findUnique({ where: { id } })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'That repair scan does not exist.')
  const names = await namesOf([row.createdByUid])
  return { ...summaryOf(row, names), report: row.report as unknown as RepairScanReport, hashVerified: reportHash(row.report) === row.reportHash }
}
