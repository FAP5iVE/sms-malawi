/**
 * apps/web/src/server/services/goLiveService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-06 (Part 6 §3 and §7: the go-live gate).
 * [PURPOSE]: What still stands between the books and go-live, read live, and the UAT sign-off by Finance then High Rank.
 *   Readiness changes nothing. A sign-off is refused while any blocker stands, keeps a copy of the checks it was made
 *   against, is never edited, and can only be withdrawn.
 */
import 'server-only'
import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { FinancialError, runFinancialTransaction } from '@/server/lib/financialUnitOfWork'
import * as auditService from '@/server/services/auditService'
import { canonicalJson } from '@/server/services/auditService'
import { peekIntegrity } from '@/server/services/integrityMonitorService'
import { createMappingResolver, listMappings } from '@/server/services/accountMappingService'
import { getCutoverStatus } from '@/server/services/accrualCutoverService'
import * as settingsService from '@/server/services/settingsService'
import { todayInSchool } from '@shared/utils/assignment'
import { money } from '@/lib/money'
import { FINANCE_V2_MODULES } from '@shared/types/settings'
import { uatScriptsFor, type GoLiveCheck, type GoLiveRole, type GoLiveSignoffView, type GoLiveStatus } from '@shared/types/finance-control'
import type { GoLiveSignInput } from '@shared/schemas/finance'

const blocker = (id: string, label: string, ok: boolean, detail: string): GoLiveCheck => ({ id, label, level: 'blocker', ok, detail })
const warning = (id: string, label: string, ok: boolean, detail: string): GoLiveCheck => ({ id, label, level: 'warning', ok, detail })

/** A check that cannot be read counts as not passed: the screen must never say "ready" on a failed read. */
async function guarded(id: string, label: string, read: () => Promise<GoLiveCheck>): Promise<GoLiveCheck> {
  try {
    return await read()
  } catch {
    return blocker(id, label, false, 'This check could not run. Try again.')
  }
}

async function integrityChecks(now: Date): Promise<GoLiveCheck[]> {
  const label = 'The integrity checks find no errors'
  try {
    const peek = await peekIntegrity(now)
    const serious = peek.findings.filter((f) => f.found > 0 && (f.severity === 'CRITICAL' || f.severity === 'ERROR'))
    const minor = peek.findings.filter((f) => f.found > 0 && f.severity !== 'CRITICAL' && f.severity !== 'ERROR')
    const list = (rows: typeof peek.findings) => rows.map((f) => `${f.id} (${f.found})`).join(', ')
    return [
      blocker('integrity', label, serious.length === 0 && peek.failed.length === 0,
        peek.failed.length > 0 ? `Could not run: ${peek.failed.join(', ')}.` : serious.length > 0 ? list(serious) : `${peek.rulesChecked} checks run.`),
      warning('integrity-warnings', 'No integrity warnings are open', minor.length === 0, minor.length === 0 ? 'None.' : list(minor)),
    ]
  } catch {
    return [blocker('integrity', label, false, 'This check could not run. Try again.')]
  }
}

export async function goLiveChecks(now: Date = new Date()): Promise<GoLiveCheck[]> {
  const today = new Date(`${todayInSchool(now)}T00:00:00.000Z`)
  const constraints = guarded('constraints', 'Every database rule is enforced on old rows too', async () => {
    const rows = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT "conname"::text AS "name" FROM "pg_constraint"
      WHERE NOT "convalidated" AND "contype" IN ('c', 'f') AND "connamespace" = current_schema()::regnamespace ORDER BY 1`
    return blocker('constraints', 'Every database rule is enforced on old rows too', rows.length === 0,
      rows.length === 0 ? 'All rules are validated.' : `Old rows still break: ${rows.map((r) => r.name).join(', ')}.`)
  })
  const accounts = guarded('accounts', 'A payment account can receive student fees', async () => {
    const count = await prisma.financialAccount.count({ where: { status: 'ACTIVE', allowedUses: { has: 'RECEIVE_STUDENT_PAYMENTS' } } })
    return blocker('accounts', 'A payment account can receive student fees', count > 0,
      count > 0 ? `${count} active.` : 'Finance adds one under Payment accounts and High Rank activates it. Until then no payment can be recorded.')
  })
  const periods = guarded('period', 'This month is set up and open', async () => {
    const period = await prisma.financialPeriod.findFirst({ where: { startDate: { lte: today }, endDate: { gte: today } }, select: { status: true } })
    return blocker('period', 'This month is set up and open', period?.status === 'OPEN',
      !period ? 'No month is set up for today.' : period.status === 'OPEN' ? 'Open.' : 'This month is closed or being closed.')
  })
  const mapping = guarded('mapping', 'Every posting has a ledger account', async () => {
    const broken = (await listMappings()).filter((m) => m.currentProblem)
    return blocker('mapping', 'Every posting has a ledger account', broken.length === 0,
      broken.length === 0 ? 'The posting map is complete.' : `Not usable: ${broken.map((m) => m.key).join(', ')}.`)
  })
  const people = guarded('people', 'Finance and High Rank staff are active', async () => {
    const [finance, highRank] = await Promise.all((['finance', 'high_rank'] as const).map((role) =>
      prisma.staffProfile.count({ where: { role, status: 'ACTIVE' } })))
    return blocker('people', 'Finance and High Rank staff are active', finance! > 0 && highRank! > 0,
      `${finance} Finance, ${highRank} High Rank.`)
  })
  const flags = guarded('flags', 'The new finance rules are switched on', async () => {
    const on = await settingsService.getFinanceV2Flags()
    const off = FINANCE_V2_MODULES.filter((m) => !on[m])
    return blocker('flags', 'The new finance rules are switched on', off.length === 0, off.length === 0 ? 'All modules are on.' : `Off: ${off.join(', ')}.`)
  })
  const batches = guarded('repair-batches', 'No repair batch is waiting', async () => {
    const count = await prisma.repairBatch.count({ where: { status: { in: ['PENDING_APPROVAL', 'APPROVED'] } } })
    return blocker('repair-batches', 'No repair batch is waiting', count === 0, count === 0 ? 'None.' : `${count} still to be applied, rejected or cancelled.`)
  })
  const cutover = guarded('cutover', 'Old invoices are in the ledger', async () => {
    const label = 'Old invoices are in the ledger'
    const status = await getCutoverStatus(undefined, now)
    if (status.applied) return blocker('cutover', label, true, `Brought across by batch ${status.applied.batchNumber}, dated ${status.applied.cutoverDate}.`)
    const waiting = await prisma.invoice.count({ where: { recognitionStatus: 'NOT_POSTED', status: { not: 'VOID' } } })
    return blocker('cutover', label, waiting === 0,
      waiting === 0 ? 'Nothing needs bringing across.' : `${waiting} invoices are not posted. Finance prepares the accrual cutover under Historical repair; High Rank approves it.`)
  })
  const policies = guarded('policies', 'Asset and stock policies are confirmed', async () => {
    const [asset, stock] = await Promise.all([
      prisma.fixedAssetPolicy.findFirst({ where: { status: 'ACTIVE' }, select: { revision: true } }),
      prisma.inventoryPolicy.findFirst({ where: { status: 'ACTIVE' }, select: { revision: true } }),
    ])
    const starting = [(!asset || asset.revision <= 1) && 'fixed assets', (!stock || stock.revision <= 1) && 'stock valuation'].filter(Boolean)
    return warning('policies', 'Asset and stock policies are confirmed', starting.length === 0,
      starting.length === 0 ? 'Confirmed.' : `Still on the starting policy, not confirmed by an accountant: ${starting.join(', ')}.`)
  })
  const budgets = guarded('budget-lines', 'Each budget line exists once', async () => {
    const rows = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS "count" FROM (
        SELECT 1 FROM "budgets" WHERE "approvalStatus"::text <> 'REJECTED'
        GROUP BY "academicYear", "term", "department", "category" HAVING COUNT(*) > 1) d`
    const count = rows[0]?.count ?? 0
    return warning('budget-lines', 'Each budget line exists once', count === 0, count === 0 ? 'No duplicates.' : `${count} line(s) appear twice.`)
  })
  const legacyCash = guarded('legacy-cash', 'No money is left in the old cash account', async () => {
    const code = await createMappingResolver().code('ASSET.LEGACY_CASH')
    const account = await prisma.chartOfAccount.findUnique({ where: { code }, select: { balance: true } })
    const balance = money(account?.balance ?? 0)
    return warning('legacy-cash', 'No money is left in the old cash account', balance.isZero(),
      balance.isZero() ? 'Nothing left.' : `MWK ${balance.toFixed(2)} still to be moved to a payment account.`)
  })
  const review = guarded('review', 'No record is waiting for a manual decision', async () => {
    const open = await prisma.repairReviewItem.count({ where: { status: 'OPEN' } })
    return warning('review', 'No record is waiting for a manual decision', open === 0, open === 0 ? 'None.' : `${open} on the manual-review list.`)
  })

  const [integrity, ...rest] = await Promise.all([
    integrityChecks(now), constraints, accounts, periods, mapping, people, flags, batches, cutover, policies, budgets, legacyCash, review,
  ])
  return [...integrity, ...rest]
}

const isReady = (checks: GoLiveCheck[]) => checks.every((c) => c.ok || c.level === 'warning')

async function activeSignoffs(): Promise<GoLiveSignoffView[]> {
  const rows = await prisma.goLiveSignoff.findMany({ where: { withdrawnAt: null }, orderBy: { signedAt: 'asc' } })
  const staff = rows.length
    ? await prisma.staffProfile.findMany({ where: { uid: { in: rows.map((r) => r.signedByUid) } }, select: { uid: true, firstName: true, lastName: true } })
    : []
  const names = new Map(staff.map((s) => [s.uid, `${s.firstName} ${s.lastName}`.trim()]))
  return rows.map((r) => ({
    id: r.id, role: r.role as GoLiveRole, signedByUid: r.signedByUid, signedByName: names.get(r.signedByUid) ?? null,
    signedAt: r.signedAt.toISOString(), backupReference: r.backupReference, note: r.note,
  }))
}

export async function getGoLiveStatus(now: Date = new Date()): Promise<GoLiveStatus> {
  const [checks, signoffs] = await Promise.all([goLiveChecks(now), activeSignoffs()])
  const ready = isReady(checks)
  return { generatedAt: now.toISOString(), checks, ready, signoffs, live: ready && signoffs.length === 2 }
}

const signerRole = (role: string): GoLiveRole => {
  if (role === 'finance' || role === 'high_rank') return role
  throw new FinancialError('FORBIDDEN', 403, 'Only Finance and High Rank sign off go-live.')
}

export async function signGoLive(input: GoLiveSignInput, actorUid: string, actorRole: string, now: Date = new Date()) {
  const role = signerRole(actorRole)
  const missing = uatScriptsFor(role).filter((s) => !input.scripts.includes(s.id))
  if (missing.length > 0) {
    throw new FinancialError('VALIDATION_ERROR', 422, `Confirm every UAT script for your role first. Missing: ${missing.map((s) => s.title).join(', ')}.`)
  }
  const checks = await goLiveChecks(now)
  if (!isReady(checks)) {
    throw new FinancialError('STATE_CONFLICT', 409, `Go-live is still blocked: ${checks.filter((c) => !c.ok && c.level === 'blocker').map((c) => c.label).join('; ')}.`)
  }
  const json = checks as unknown as Prisma.InputJsonValue
  const checksHash = createHash('sha256').update(canonicalJson(json)).digest('hex')

  try {
    await runFinancialTransaction({ actorUid }, async (tx) => {
      const standing = await tx.goLiveSignoff.findMany({ where: { withdrawnAt: null }, select: { role: true, signedByUid: true } })
      if (standing.some((s) => s.role === role)) throw new FinancialError('STATE_CONFLICT', 409, 'Your role has already signed. Withdraw that sign-off first.')
      if (role === 'high_rank') {
        const finance = standing.find((s) => s.role === 'finance')
        if (!finance) throw new FinancialError('STATE_CONFLICT', 409, 'Finance signs first.')
        if (finance.signedByUid === actorUid) throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You signed for Finance, so someone else must sign for High Rank.')
      }
      const row = await tx.goLiveSignoff.create({
        data: {
          role, signedByUid: actorUid, signedAt: now, scripts: input.scripts, backupReference: input.backupReference,
          note: input.note ?? null, checks: json, checksHash,
        },
      })
      await auditService.recordFinancial(tx, {
        action: 'finance.golive.signed', entityType: 'GoLiveSignoff', entityId: row.id, actorUid, actorRole,
        after: { role, scripts: input.scripts, backupReference: input.backupReference, checksHash },
        reason: input.note ?? null,
      })
    })
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') throw new FinancialError('STATE_CONFLICT', 409, 'Your role has already signed.')
    throw err
  }
  return getGoLiveStatus(now)
}

/** The signer, or High Rank, withdraws. Withdrawing Finance's also withdraws High Rank's, which was given on top of it. */
export async function withdrawGoLive(id: string, reason: string, actorUid: string, actorRole: string, now: Date = new Date()) {
  const role = signerRole(actorRole)
  await runFinancialTransaction({ actorUid }, async (tx) => {
    const row = await tx.goLiveSignoff.findUnique({ where: { id }, select: { id: true, role: true, signedByUid: true, withdrawnAt: true } })
    if (!row) throw new FinancialError('NOT_FOUND', 404, 'That sign-off does not exist.')
    if (row.withdrawnAt) throw new FinancialError('STATE_CONFLICT', 409, 'That sign-off was already withdrawn.')
    if (row.signedByUid !== actorUid && role !== 'high_rank') {
      throw new FinancialError('FORBIDDEN', 403, 'Only the person who signed, or High Rank, can withdraw it.')
    }
    const also = row.role === 'finance'
      ? await tx.goLiveSignoff.findMany({ where: { role: 'high_rank', withdrawnAt: null }, select: { id: true, role: true } })
      : []
    for (const target of [row, ...also]) {
      await tx.goLiveSignoff.update({ where: { id: target.id }, data: { withdrawnAt: now, withdrawnByUid: actorUid, withdrawnReason: reason } })
      await auditService.recordFinancial(tx, {
        action: 'finance.golive.withdrawn', entityType: 'GoLiveSignoff', entityId: target.id, actorUid, actorRole,
        before: { role: target.role }, reason,
      })
    }
  })
  return getGoLiveStatus(now)
}
