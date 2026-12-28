/**
 * apps/web/src/server/services/history/policyRevisions.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.3 (docs/historical-continuity/03-service-and-workflow-spec.md §8, HD-09).
 * [PURPOSE]: Keeps every version of the grading scale, the promotion rules and the continuous-assessment settings.
 *
 * [HOW IT DECIDES]: a change is recorded in the same transaction that makes it. Saving what is already in use records
 *   nothing. When the version in use before the change is not the latest on file (the first change ever, or a change
 *   made outside these screens), that version is put on file first, with no author, so it cannot be lost.
 * [CONCURRENCY]: writers take one advisory lock before reading "what is in use now", so two saves at the same moment
 *   are recorded one after the other, each against what the other left.
 */
import 'server-only'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as auditService from '@/server/services/auditService'
import * as settingsService from '@/server/services/settingsService'
import { SETTING_KEYS, SETTING_META, type SettingKey } from '@shared/types/settings'
import type { PolicyKind, PolicyRevisionView } from '@shared/schemas/history'
import { contentHash } from './canonical'
import { policyChanges, policySections, type PolicyPayloads } from './policyDescriptions'
import type { HistoryDb } from './contracts'

export interface PolicyActor { uid: string; role: string }

/** How many versions of one kind the screen lists. A school changes these a few times a year. */
const LIST_LIMIT = 100

/** Long enough for a full reset of every scale over a slow link; waiting for the lock counts towards it. */
export const POLICY_TRANSACTION = { timeout: 15_000 }

export async function lockAcademicPolicy(tx: HistoryDb): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS "held" FROM (SELECT pg_advisory_xact_lock(hashtextextended('hc:academic-policy', 0))) AS "lock"`
}

interface PolicyWrite<K extends PolicyKind> {
  kind: K
  /** The audit action, e.g. 'grading_scale.updated'. */
  action: string
  before: PolicyPayloads[K]
  after: PolicyPayloads[K]
  reason?: string | null
  actor: PolicyActor
}

/** Call inside the transaction that made the change, after lockAcademicPolicy. False when nothing changed. */
export async function recordPolicyRevision<K extends PolicyKind>(tx: HistoryDb, write: PolicyWrite<K>): Promise<boolean> {
  const { kind, before, after, actor } = write
  const reason = write.reason ?? null
  const beforeHash = contentHash(before)
  const afterHash = contentHash(after)
  if (beforeHash === afterHash) return false

  const latest = await tx.academicPolicyRevision.findFirst({
    where: { kind }, orderBy: { createdAt: 'desc' }, select: { contentHash: true, createdAt: true },
  })
  // Set here, not by the database: two rows written in one transaction would otherwise carry the same time.
  let createdAt = new Date(Math.max(Date.now(), latest ? latest.createdAt.getTime() + 1 : 0))
  if (latest?.contentHash !== beforeHash) {
    await tx.academicPolicyRevision.create({
      data: { kind, payload: before as unknown as Prisma.InputJsonValue, contentHash: beforeHash, reason: null, createdByUid: null, createdAt },
    })
    createdAt = new Date(createdAt.getTime() + 1)
  }
  const revision = await tx.academicPolicyRevision.create({
    data: { kind, payload: after as unknown as Prisma.InputJsonValue, contentHash: afterHash, reason, createdByUid: actor.uid, createdAt },
  })
  await auditService.log({
    action: write.action,
    entityType: 'AcademicPolicy',
    entityId: kind,
    actorUid: actor.uid,
    actorRole: actor.role,
    metadata: { context: { revisionId: revision.id, reason }, changes: policyChanges(kind, before, after) },
  }, tx)
  return true
}

// ─── Promotion rules and continuous assessment (stored as settings: HV-05) ──

const POLICY_SETTING_KEYS = [
  SETTING_KEYS.PROMOTION_MIN_AVERAGE, SETTING_KEYS.PROMOTION_REQUIRED_PASSES,
  SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED, SETTING_KEYS.EXAM_CA_COUNT, SETTING_KEYS.EXAM_CA_WEIGHTS,
]

/** Read on the transaction, never from the settings cache: the cache may be older than the database. */
async function readSettingsPolicies(tx: HistoryDb) {
  const rows = await tx.systemSettings.findMany({ where: { key: { in: POLICY_SETTING_KEYS } } })
  const stored = new Map(rows.map((row) => [row.key, row.value as unknown]))
  const value = <T>(key: SettingKey) => (stored.get(key) ?? SETTING_META[key].defaultValue) as T
  return {
    PROMOTION_RULES: {
      minAverage: value<number>(SETTING_KEYS.PROMOTION_MIN_AVERAGE),
      requiredPasses: value<number>(SETTING_KEYS.PROMOTION_REQUIRED_PASSES),
    },
    CA_CONFIG: {
      enabled: value<boolean>(SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED),
      count: value<number>(SETTING_KEYS.EXAM_CA_COUNT),
      weights: value<number[]>(SETTING_KEYS.EXAM_CA_WEIGHTS),
    },
  }
}

/**
 * Save exam settings, keeping the history of the two policies among them. Takes any setting, so a caller can save
 * its whole form in one transaction; only promotion and continuous-assessment changes make history.
 */
export async function saveExamPolicy(
  updates: Array<{ key: SettingKey; value: unknown }>,
  options: { actor: PolicyActor; reason?: string | null },
): Promise<void> {
  const { actor, reason } = options
  await prisma.$transaction(async (tx) => {
    await lockAcademicPolicy(tx)
    const before = await readSettingsPolicies(tx)
    for (const { key, value } of updates) await settingsService.set(key, value as never, actor.uid, tx)
    const after = await readSettingsPolicies(tx)
    await recordPolicyRevision(tx, {
      kind: 'PROMOTION_RULES', action: 'promotion_rules.updated',
      before: before.PROMOTION_RULES, after: after.PROMOTION_RULES, reason, actor,
    })
    await recordPolicyRevision(tx, {
      kind: 'CA_CONFIG', action: 'ca_config.updated', before: before.CA_CONFIG, after: after.CA_CONFIG, reason, actor,
    })
  }, POLICY_TRANSACTION)
  for (const { key } of updates) await settingsService.invalidate(key)
}

// ─── Reading ────────────────────────────────────────────────────────────────

/** Newest first. */
export async function listPolicyRevisions(kind: PolicyKind): Promise<PolicyRevisionView[]> {
  // One more than is shown, so the oldest one listed can still say what it changed.
  const rows = await prisma.academicPolicyRevision.findMany({ where: { kind }, orderBy: { createdAt: 'desc' }, take: LIST_LIMIT + 1 })
  const uids = [...new Set(rows.flatMap((row) => (row.createdByUid ? [row.createdByUid] : [])))]
  const staff = await prisma.staffProfile.findMany({
    where: { uid: { in: uids } },
    select: { uid: true, firstName: true, lastName: true },
  })
  const names = new Map(staff.map((s) => [s.uid, `${s.firstName} ${s.lastName}`]))
  const payload = (row: (typeof rows)[number]) => row.payload as unknown as PolicyPayloads[typeof kind]

  return rows.slice(0, LIST_LIMIT).map((row, i) => {
    const previous = rows[i + 1]
    const changes = previous ? policyChanges(kind, payload(previous), payload(row)) : []
    return {
      id: row.id,
      at: row.createdAt.toISOString(),
      byName: row.createdByUid ? names.get(row.createdByUid) ?? 'A staff member' : null,
      reason: row.reason,
      changes: changes.map((c) => `${c.field}: ${c.oldValue} to ${c.newValue}`),
      sections: policySections(kind, payload(row)),
    }
  })
}
