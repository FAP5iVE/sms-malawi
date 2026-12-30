/**
 * apps/web/src/server/services/history/entityHistoryService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-3.1 (docs/historical-continuity/03-service-and-workflow-spec.md §10, decision HD-16).
 * [PURPOSE]: The History list of a staff member, a user account or an asset, read from audit entries. Nothing is
 *   passed through from a row: each subject names the actions it shows and the fields it may read from them, so a
 *   row that holds pay or identity data can never leak it.
 *
 *   Two events are written elsewhere and only read here: a student's login following their record
 *   (Student 360, audit entry on the student) and a disposal approved in the fixed-asset register (finance).
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import { queryByEntityPage, type AuditCursor } from '@/server/services/auditService'
import { ROLE_LABELS } from '@shared/types/roles'
import type { EntityHistoryChange, EntityHistoryEntry, EntityHistoryPage } from '@shared/schemas/history'

export interface HistorySubject {
  kind: 'user' | 'staff' | 'asset'
  /** Firebase uid, staff profile id or asset id. */
  id: string
}

const PAGE_SIZE = 20
const BATCH_SIZE = 100

type Values = Record<string, unknown>

/** One stored event before projection. */
interface Event {
  id: string
  createdAt: Date
  action: string
  actorUid: string
  actorRole: string | null
  before: Values | null
  after: Values | null
}

/** Reads events older than the cursor, newest first. */
type Source = (before: AuditCursor | undefined) => Promise<Event[]>

// ─── Fields and their wording ───────────────────────────────────────────────

interface Field { label: string; format: (value: string | number | boolean) => string }

const sentenceCase = (value: unknown) => {
  const words = String(value).replace(/_/g, ' ').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
const asText = (label: string): Field => ({ label, format: (value) => String(value) })
const asWords = (label: string): Field => ({ label, format: sentenceCase })
const asYesNo = (label: string): Field => ({ label, format: (value) => (value ? 'Yes' : 'No') })
const roleLabel = (value: unknown) => ROLE_LABELS[value as keyof typeof ROLE_LABELS] ?? sentenceCase(value)
const asDay = (label: string): Field => ({
  label,
  format: (value) => new Date(String(value)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
})

const FIELDS: Record<HistorySubject['kind'], Record<string, Field>> = {
  user: {
    role: { label: 'Role', format: roleLabel },
    disabled: { label: 'Account', format: (value) => (value ? 'Disabled' : 'Active') },
    requiresPasswordChange: asYesNo('Must change password'),
    subtitle: asText('Account title'),
  },
  staff: {
    jobTitle: asText('Job title'),
    department: asText('Department'),
    role: { label: 'Role', format: roleLabel },
    status: asWords('Employment status'),
    contractExpiry: asDay('Contract end date'),
  },
  asset: {
    condition: asWords('Condition'),
    status: asWords('Status'),
    location: asText('Location'),
  },
}

/**
 * The actions each list shows. A fixed sentence means the event is worth listing even if no value differs, for
 * example a repeated "disable" after the first one could not be recorded. null means it is listed only for what
 * it changed.
 */
const ACTIONS: Record<HistorySubject['kind'], Record<string, string | null>> = {
  user: {
    'user.created': 'Account created',
    'user.role_changed': null,
    'user.suspended': 'Account disabled',
    'user.reactivated': 'Account enabled',
    'user.claims_updated': 'Temporary password replaced',
  },
  staff: {
    'hr.staff_edited': null,
    'hr.staff_terminated': 'Employment ended',
  },
  asset: {
    'asset.create': 'Added to the register',
    'asset.update': null,
    'asset.markCondition': null,
    'asset.allocate': null,
    'asset.return': null,
    'asset.dispose': 'Disposed of',
  },
}

/** Actions whose repeated value is still shown ("Role set to …"). */
const KEEPS_UNCHANGED = new Set(['user.role_changed'])

// ─── Sources ────────────────────────────────────────────────────────────────

const asValues = (value: unknown): Values | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Values) : null

function auditSource(entityType: string, entityId: string, actions: readonly string[], read = (metadata: Values) => metadata): Source {
  return async (before) => {
    const rows = await queryByEntityPage(entityType, entityId, { before, actions, limit: BATCH_SIZE })
    return rows.map((row) => {
      const metadata = read((row.metadata ?? {}) as Values)
      return { ...row, before: asValues(metadata['before']), after: asValues(metadata['after']) }
    })
  }
}

const isOlder = (event: Event, cursor: AuditCursor) =>
  event.createdAt.getTime() < cursor.createdAt.getTime() ||
  (event.createdAt.getTime() === cursor.createdAt.getTime() && event.id < cursor.id)

const newestFirst = (a: Event, b: Event) =>
  b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/** A student's login is switched with their record, and audited on the student, not on the account. */
async function studentLoginSource(uid: string): Promise<Source[]> {
  const student = await prisma.student.findFirst({ where: { firebaseUid: uid }, select: { id: true } })
  if (!student) return []
  return [auditSource('Student', student.id, ['student.auth_synced'], (metadata) => ({
    after: { disabled: asValues(metadata['context'])?.['disabled'] },
  }))]
}

/** A disposal approved in the fixed-asset register changes the asset's status. Read only, and no amounts. */
async function fixedAssetSource(assetId: string): Promise<Source[]> {
  const record = await prisma.fixedAssetRecord.findFirst({ where: { assetId }, select: { id: true } })
  if (!record) return []
  return [async (before) => {
    const rows = await prisma.fixedAssetDisposal.findMany({
      where: { recordId: record.id, status: 'APPROVED' },
      select: { id: true, kind: true, decidedAt: true, decidedByUid: true },
    })
    return rows
      .flatMap((row) => (row.decidedAt ? [{
        id: row.id,
        createdAt: row.decidedAt,
        action: row.kind === 'LOST' ? 'finance.asset_lost' : 'finance.asset_disposed',
        actorUid: row.decidedByUid ?? 'system',
        actorRole: null,
        before: null,
        after: { status: row.kind === 'LOST' ? 'LOST' : 'DISPOSED' },
      }] : []))
      .filter((event) => !before || isOlder(event, before))
      .sort(newestFirst)
  }]
}

async function sourcesFor(subject: HistorySubject): Promise<Source[]> {
  const actions = Object.keys(ACTIONS[subject.kind])
  switch (subject.kind) {
    case 'user':
      return [auditSource('User', subject.id, actions), ...(await studentLoginSource(subject.id))]
    case 'staff':
      return [auditSource('StaffProfile', subject.id, actions)]
    case 'asset':
      return [auditSource('Asset', subject.id, actions), ...(await fixedAssetSource(subject.id))]
  }
}

// ─── Projection ─────────────────────────────────────────────────────────────

const isPlain = (value: unknown): value is string | number | boolean | null =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value)

function changesOf(kind: HistorySubject['kind'], event: Event): EntityHistoryChange[] {
  return Object.entries(FIELDS[kind]).flatMap(([field, { label, format }]) => {
    const after = event.after?.[field]
    if (!isPlain(after)) return []
    const word = (value: string | number | boolean | null) => (value === null || value === '' ? 'Not set' : format(value))
    const to = word(after)
    const before = event.before?.[field]
    const from = isPlain(before) ? word(before) : null
    if (from !== to) return [{ field, label, from, to }]
    return KEEPS_UNCHANGED.has(event.action) ? [{ field, label, from: null, to }] : []
  })
}

const joined = (words: string[]) => `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`

function sentenceFor(kind: HistorySubject['kind'], event: Event, changes: EntityHistoryChange[]): string | null {
  if (event.action === 'student.auth_synced') {
    return event.after?.['disabled'] === true
      ? 'Account disabled because the student left the school'
      : "Account enabled to match the student's record"
  }
  if (event.action === 'finance.asset_lost') return 'Recorded as lost in the fixed-asset register'
  if (event.action === 'finance.asset_disposed') return 'Disposed of in the fixed-asset register'

  const fixed = ACTIONS[kind][event.action]
  if (fixed) return fixed
  const [first, ...rest] = changes
  if (!first) return null
  if (rest.length > 0) return `${joined([first.label, ...rest.map((change) => change.label.toLowerCase())])} changed`
  return first.from === null ? `${first.label} set to ${first.to}` : `${first.label} changed: ${first.from} → ${first.to}`
}

async function actorsOf(subject: HistorySubject, events: Event[]) {
  const uids = [...new Set(events.map((event) => event.actorUid))]
  const staff = uids.length === 0 ? [] : await prisma.staffProfile.findMany({
    where: { uid: { in: uids } },
    select: { uid: true, firstName: true, lastName: true, role: true },
  })
  const byUid = new Map(staff.map((person) => [person.uid, person]))
  return (event: Event) => {
    const person = byUid.get(event.actorUid)
    const role = event.actorRole ?? person?.role ?? null
    const unnamed = event.actorUid === 'system' ? 'The system'
      : subject.kind === 'user' && event.actorUid === subject.id ? 'The account holder'
      : 'A staff member'
    return { by: person ? `${person.firstName} ${person.lastName}` : unnamed, byRole: role ? roleLabel(role) : null }
  }
}

// ─── List ───────────────────────────────────────────────────────────────────

const cursorOf = (event: Event) => `${event.createdAt.toISOString()}_${event.id}`

function parseCursor(text: string): AuditCursor {
  const split = text.indexOf('_')
  return { createdAt: new Date(text.slice(0, split)), id: text.slice(split + 1) }
}

/**
 * Twenty entries, newest first, older than `before`. Rows with nothing to show are passed over, so a page is only
 * short when there is nothing older.
 */
export async function list(subject: HistorySubject, before?: string): Promise<EntityHistoryPage> {
  const sources = await sourcesFor(subject)
  const shown: Array<{ event: Event; sentence: string; changes: EntityHistoryChange[] }> = []
  let cursor = before ? parseCursor(before) : undefined

  // One more than a page is collected, to know whether there is an older one.
  while (shown.length <= PAGE_SIZE) {
    const batch = (await Promise.all(sources.map((source) => source(cursor)))).flat().sort(newestFirst).slice(0, BATCH_SIZE)
    for (const event of batch) {
      const changes = changesOf(subject.kind, event)
      const sentence = sentenceFor(subject.kind, event, changes)
      if (sentence) shown.push({ event, sentence, changes })
      if (shown.length > PAGE_SIZE) break
    }
    if (batch.length < BATCH_SIZE) break
    cursor = batch.at(-1)
  }

  const page = shown.slice(0, PAGE_SIZE)
  const actor = await actorsOf(subject, page.map((entry) => entry.event))
  const entries: EntityHistoryEntry[] = page.map(({ event, sentence, changes }) => ({
    id: event.id, at: event.createdAt.toISOString(), ...actor(event), sentence, changes,
  }))
  return { entries, nextCursor: shown.length > PAGE_SIZE ? cursorOf(page.at(-1)!.event) : null }
}
