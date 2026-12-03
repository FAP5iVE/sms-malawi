/**
 * apps/web/src/server/services/accountMappingService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-02 (D-13; Part 3 §5.2; SoD-13).
 * [PURPOSE]: The posting map. A posting rule names a KEY ("where tuition fee revenue goes"); this service says which
 *   ledger account the key points to, and changes it under control:
 *
 *   resolve   Services ask for the account of a key. While `finance.v2.accountsRegistry` is OFF the answer is the
 *             code the application always used and the database is not read (nothing changes before rollout). While
 *             it is ON the answer is the ACTIVE mapping, checked again each time: a key with no usable account makes
 *             the posting fail with NOT_CONFIGURED instead of guessing. One resolver is made per operation and
 *             remembers what it has read, so a request reads each key at most once.
 *   propose   Finance names a new account for a key, with a reason. The account must be one the key allows.
 *   decide    High Rank approves or rejects. Never the person who proposed it (SoD-13). Approval replaces the live
 *             mapping in one transaction; it affects postings made from then on and never touches entries already posted.
 *
 * Every proposal and decision ends with its financial audit row. Rows are kept for good (the database refuses to delete
 * or rewrite them).
 */

import 'server-only'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { FinancialError, runFinancialTransaction, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { recordFinancial } from '@/server/services/auditService'
import { isFinanceV2 } from '@/server/services/settingsService'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import {
  ACCOUNT_MAPPING_KEYS,
  ACCOUNT_MAPPING_RULES,
  defaultCodeFor,
  isAccountMappingKey,
  mappingGroup,
  mappingTargetProblem,
  type AccountMappingKey,
  type LedgerAccountType,
  type StatementSection,
} from '@shared/constants/chartOfAccounts'

// ─────────────────────────────────────────────────────────────────────────────
// RESOLVER
// ─────────────────────────────────────────────────────────────────────────────

type MappingDb = Pick<Prisma.TransactionClient, 'accountMapping'>

export interface MappingResolver {
  /** The account code the key points to. */
  code(key: AccountMappingKey): Promise<string>
  /** Several keys at once, in one object: `const c = await resolver.codes(['AR.STUDENT', 'REVENUE.FEE.TUITION'])`. */
  codes<K extends AccountMappingKey>(keys: readonly K[]): Promise<Record<K, string>>
}

/**
 * Changes to the chart, the posting map and the payment-accounts registry wait for the registry flag. Reads do not.
 * Shared by the finance-ledger and financial-accounts routes.
 */
export async function assertRegistryOn(): Promise<void> {
  if (!(await isFinanceV2('accountsRegistry'))) {
    throw new FinancialError(
      'NOT_CONFIGURED', 409,
      'The accounts registry is not switched on yet. Ask the owner to turn on "Accounts registry" under Settings → Finance → Rollout.',
    )
  }
}

/**
 * A resolver for one operation (one request, one job run). Pass the transaction client when the operation is inside a
 * transaction, so the mapping it reads is the one that is in force for that transaction.
 */
export function createMappingResolver(db?: MappingDb): MappingResolver {
  const client: MappingDb = db ?? prisma
  let registryOn: Promise<boolean> | undefined
  const seen = new Map<AccountMappingKey, Promise<string>>()

  const read = async (key: AccountMappingKey): Promise<string> => {
    registryOn ??= isFinanceV2('accountsRegistry')
    if (!(await registryOn)) return defaultCodeFor(key)

    const row = await client.accountMapping.findFirst({
      where: { key, status: 'ACTIVE' },
      select: { account: { select: { code: true, type: true, statementSection: true, isActive: true, isPostable: true } } },
    })
    const label = ACCOUNT_MAPPING_RULES[key].label
    if (!row) {
      throw new FinancialError(
        'NOT_CONFIGURED', 409,
        `The posting map has no account for "${label}". Ask Finance to set it under Settings → Finance → Posting Map.`,
        { key },
      )
    }
    const problem = mappingTargetProblem(key, row.account)
    if (problem) {
      throw new FinancialError(
        'NOT_CONFIGURED', 409,
        `The posting map account for "${label}" cannot be used. ${problem} Ask Finance to choose another account under Settings → Finance → Posting Map.`,
        { key },
      )
    }
    return row.account.code
  }

  const code = (key: AccountMappingKey): Promise<string> => {
    const known = seen.get(key)
    if (known) return known
    const asked = read(key)
    seen.set(key, asked)
    // A failure is not remembered: the next ask reads again (the map may have been fixed meanwhile).
    asked.catch(() => { if (seen.get(key) === asked) seen.delete(key) })
    return asked
  }

  return {
    code,
    async codes<K extends AccountMappingKey>(keys: readonly K[]): Promise<Record<K, string>> {
      const entries = await Promise.all(keys.map(async (k) => [k, await code(k)] as const))
      return Object.fromEntries(entries) as Record<K, string>
    },
  }
}

/** The manual-expense key for a category. A category with no key of its own falls back to miscellaneous. */
export function expenseKeyForCategory(category: string): AccountMappingKey {
  if (category === 'SALARIES') return 'EXPENSE.PAYROLL' // as before; P5 stops manual salary expenses (X-32)
  const key = `EXPENSE.CATEGORY.${category}`
  return isAccountMappingKey(key) ? key : 'EXPENSE.CATEGORY.MISCELLANEOUS'
}

const FEE_CATEGORY_KEY: Record<string, AccountMappingKey> = {
  TUITION: 'REVENUE.FEE.TUITION',
  BOARDING: 'REVENUE.FEE.BOARDING',
  TRANSPORT: 'REVENUE.FEE.TRANSPORT',
  UNIFORM: 'REVENUE.FEE.UNIFORM',
  LEVY: 'REVENUE.FEE.LEVY',
  ACTIVITY: 'REVENUE.FEE.ACTIVITY',
  OTHER: 'REVENUE.FEE.OTHER',
}

/** The revenue key a fee item posts to: the one it names, otherwise the key of its category. Used from P3. */
export function revenueKeyForFee(fee: { category: string; revenueMappingKey?: string | null }): AccountMappingKey {
  if (fee.revenueMappingKey && isAccountMappingKey(fee.revenueMappingKey)) return fee.revenueMappingKey
  return FEE_CATEGORY_KEY[fee.category] ?? 'REVENUE.FEE.OTHER'
}

/** The keys a fee item may name (revenue only; discounts and fines have their own). */
export const FEE_REVENUE_KEYS: readonly AccountMappingKey[] = ACCOUNT_MAPPING_KEYS.filter((k) => k.startsWith('REVENUE.FEE.'))

// ─────────────────────────────────────────────────────────────────────────────
// READ
// ─────────────────────────────────────────────────────────────────────────────

export interface MappingAccountRef {
  mappingId: string
  accountId: string
  code: string
  name: string
}

export interface MappingRow {
  key: AccountMappingKey
  group: string
  label: string
  expectedType: LedgerAccountType
  expectedSections: readonly StatementSection[] | null
  /** The account the key points to now; null when the map has none. */
  current: (MappingAccountRef & { since: string | null }) | null
  /** Why the current account cannot be used (the key would refuse postings), when that is so. */
  currentProblem: string | null
  pending: (MappingAccountRef & { proposedByUid: string; proposedByName: string | null; proposedAt: string; reason: string | null }) | null
}

export async function listMappings(): Promise<MappingRow[]> {
  const rows = await prisma.accountMapping.findMany({
    where: { status: { in: ['ACTIVE', 'PENDING'] } },
    include: { account: { select: { id: true, code: true, name: true, type: true, statementSection: true, isActive: true, isPostable: true } } },
  })
  const uids = [...new Set(rows.filter((r) => r.status === 'PENDING').map((r) => r.proposedByUid))]
  const staff = uids.length
    ? await prisma.staffProfile.findMany({ where: { uid: { in: uids } }, select: { uid: true, firstName: true, lastName: true } })
    : []
  const nameOf = new Map(staff.map((s) => [s.uid, `${s.firstName} ${s.lastName}`.trim()]))

  return ACCOUNT_MAPPING_KEYS.map((key) => {
    const rule = ACCOUNT_MAPPING_RULES[key]
    const active = rows.find((r) => r.key === key && r.status === 'ACTIVE')
    const pending = rows.find((r) => r.key === key && r.status === 'PENDING')
    return {
      key,
      group: mappingGroup(key),
      label: rule.label,
      expectedType: rule.type,
      expectedSections: 'sections' in rule ? rule.sections : null,
      current: active
        ? {
            mappingId: active.id, accountId: active.account.id, code: active.account.code, name: active.account.name,
            since: active.decidedAt ? active.decidedAt.toISOString() : null,
          }
        : null,
      currentProblem: active ? mappingTargetProblem(key, active.account) : 'No account is set for this key.',
      pending: pending
        ? {
            mappingId: pending.id, accountId: pending.account.id, code: pending.account.code, name: pending.account.name,
            proposedByUid: pending.proposedByUid, proposedByName: nameOf.get(pending.proposedByUid) ?? null,
            proposedAt: pending.proposedAt.toISOString(), reason: pending.proposalReason,
          }
        : null,
    }
  })
}

export interface MappingHistoryRow {
  id: string
  status: string
  code: string
  name: string
  proposedByUid: string
  proposedAt: string
  proposalReason: string | null
  decidedByUid: string | null
  decidedAt: string | null
  decisionNote: string | null
}

export async function getMappingHistory(key: string): Promise<MappingHistoryRow[]> {
  if (!isAccountMappingKey(key)) throw new FinancialError('NOT_FOUND', 404, 'That posting-map key does not exist.')
  const rows = await prisma.accountMapping.findMany({
    where: { key },
    include: { account: { select: { code: true, name: true } } },
    orderBy: { proposedAt: 'desc' },
  })
  return rows.map((r) => ({
    id: r.id, status: r.status, code: r.account.code, name: r.account.name,
    proposedByUid: r.proposedByUid, proposedAt: r.proposedAt.toISOString(), proposalReason: r.proposalReason,
    decidedByUid: r.decidedByUid, decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null, decisionNote: r.decisionNote,
  }))
}

/** The accounts a key may point to: right type and section, active, postable. */
export async function listCandidates(key: string): Promise<Array<{ id: string; code: string; name: string }>> {
  if (!isAccountMappingKey(key)) throw new FinancialError('NOT_FOUND', 404, 'That posting-map key does not exist.')
  const rule = ACCOUNT_MAPPING_RULES[key]
  const accounts = await prisma.chartOfAccount.findMany({
    where: {
      type: rule.type, isActive: true, isPostable: true,
      ...('sections' in rule ? { statementSection: { in: [...rule.sections] } } : {}),
    },
    select: { id: true, code: true, name: true },
    orderBy: { code: 'asc' },
  })
  return accounts
}

// ─────────────────────────────────────────────────────────────────────────────
// PROPOSE AND DECIDE
// ─────────────────────────────────────────────────────────────────────────────

const REASON_MAX = 500

function cleanReason(text: string | null | undefined, label: string): string {
  const value = (text ?? '').trim()
  if (!value) throw new FinancialError('VALIDATION_ERROR', 400, `${label} is required.`)
  if (value.length > REASON_MAX) throw new FinancialError('VALIDATION_ERROR', 400, `${label} must be at most ${REASON_MAX} characters.`)
  return value
}

export async function proposeMapping(
  input: { key: string; accountId: string; reason: string },
  actorUid: string,
): Promise<{ id: string }> {
  if (!isAccountMappingKey(input.key)) throw new FinancialError('NOT_FOUND', 404, 'That posting-map key does not exist.')
  const key: AccountMappingKey = input.key
  const reason = cleanReason(input.reason, 'A reason')

  return runFinancialTransaction({ actorUid }, async (tx) => {
    const account = await tx.chartOfAccount.findUnique({ where: { id: input.accountId } })
    if (!account) throw new FinancialError('VALIDATION_ERROR', 422, 'That account does not exist.')
    const problem = mappingTargetProblem(key, account)
    if (problem) throw new FinancialError('VALIDATION_ERROR', 422, problem)

    const current = await tx.accountMapping.findFirst({ where: { key, status: 'ACTIVE' }, select: { accountId: true } })
    if (current?.accountId === account.id) {
      throw new FinancialError('STATE_CONFLICT', 409, `"${ACCOUNT_MAPPING_RULES[key].label}" already points to account ${account.code}.`)
    }
    if (await tx.accountMapping.findFirst({ where: { key, status: 'PENDING' }, select: { id: true } })) {
      throw new FinancialError('STATE_CONFLICT', 409, `A change to "${ACCOUNT_MAPPING_RULES[key].label}" is already waiting for approval.`)
    }

    let created
    try {
      created = await tx.accountMapping.create({
        data: { key, accountId: account.id, status: 'PENDING', proposedByUid: actorUid, proposalReason: reason },
      })
    } catch (err) {
      // The unique index (one proposal waiting per key) is the second guard.
      if ((err as { code?: string }).code === 'P2002') {
        throw new FinancialError('STATE_CONFLICT', 409, `A change to "${ACCOUNT_MAPPING_RULES[key].label}" is already waiting for approval.`)
      }
      throw err
    }
    await recordFinancial(tx, {
      action: 'mapping.proposed', entityType: 'AccountMapping', entityId: created.id, actorUid, reason,
      after: { key, accountCode: account.code, accountName: account.name },
    })
    return { id: created.id }
  })
}

export async function decideMapping(
  mappingId: string,
  decision: 'APPROVE' | 'REJECT',
  note: string | null | undefined,
  actorUid: string,
): Promise<{ id: string; status: 'ACTIVE' | 'REJECTED' }> {
  const why = decision === 'REJECT' ? cleanReason(note, 'A reason for rejecting') : (note ?? '').trim().slice(0, REASON_MAX) || null

  return runFinancialTransaction({ actorUid }, async (tx: FinancialTx) => {
    const pending = await tx.accountMapping.findUnique({
      where: { id: mappingId },
      include: { account: true },
    })
    if (!pending) throw new FinancialError('NOT_FOUND', 404, 'Proposal not found.')
    if (pending.status !== 'PENDING') {
      throw new FinancialError('STATE_CONFLICT', 409, 'That proposal has already been decided.')
    }
    if (!isAccountMappingKey(pending.key)) throw new FinancialError('STATE_CONFLICT', 409, 'That posting-map key no longer exists.')
    const key: AccountMappingKey = pending.key

    // SoD-13, for everyone including the super user.
    assertSegregation(
      'SoD-13', await resolvePerson(tx, actorUid), await resolvePerson(tx, pending.proposedByUid),
      'You proposed this change, so another approver must decide it.',
    )

    const decided = { decidedByUid: actorUid, decidedAt: new Date(), decisionNote: why }

    if (decision === 'REJECT') {
      const claim = await tx.accountMapping.updateMany({ where: { id: mappingId, status: 'PENDING' }, data: { status: 'REJECTED', ...decided } })
      if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'That proposal has already been decided.')
      await recordFinancial(tx, {
        action: 'mapping.rejected', entityType: 'AccountMapping', entityId: mappingId, actorUid, reason: why,
        after: { key, accountCode: pending.account.code },
      })
      return { id: mappingId, status: 'REJECTED' as const }
    }

    // The account may have changed since it was proposed: check it again.
    const problem = mappingTargetProblem(key, pending.account)
    if (problem) throw new FinancialError('VALIDATION_ERROR', 422, `This proposal can no longer be approved. ${problem}`)

    const current = await tx.accountMapping.findFirst({ where: { key, status: 'ACTIVE' }, include: { account: { select: { code: true } } } })
    // Supersede first: only one row per key may be ACTIVE at a time.
    if (current) {
      await tx.accountMapping.updateMany({ where: { id: current.id, status: 'ACTIVE' }, data: { status: 'SUPERSEDED' } })
    }
    const claim = await tx.accountMapping.updateMany({ where: { id: mappingId, status: 'PENDING' }, data: { status: 'ACTIVE', ...decided } })
    // Losing the race rolls the whole transaction back, including the supersede above.
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'That proposal has already been decided.')

    await recordFinancial(tx, {
      action: 'mapping.approved', entityType: 'AccountMapping', entityId: mappingId, actorUid, reason: why,
      before: { key, accountCode: current?.account.code ?? null },
      after: { key, accountCode: pending.account.code },
    })
    return { id: mappingId, status: 'ACTIVE' as const }
  })
}
