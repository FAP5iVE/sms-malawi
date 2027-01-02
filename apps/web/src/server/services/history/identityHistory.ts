/**
 * apps/web/src/server/services/history/identityHistory.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.4; Part 2 §5, Part 3 §7, HD-22.
 * [PURPOSE]: Keeps what a student's identity details were before each change, and lists those changes. A revision
 *   holds only the fields that changed. The NRB number is never copied: only that it changed.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import { IDENTITY_FIELDS, IDENTITY_FIELD_LABELS, type IdentityField, type IdentityRevisionView } from '@shared/schemas/history'
import type { HistoryDb } from './contracts'

const LIST_LIMIT = 100

export type IdentitySnapshot = Record<IdentityField, string | null>

const SELECT = Object.fromEntries(IDENTITY_FIELDS.map((field) => [field, true])) as Record<IdentityField, true>

/** The form sends '' for an empty box and a plain day for a date; the database holds null and a timestamp. */
function plain(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return value === null || value === undefined || value === '' ? null : String(value)
}

async function readIdentity(db: HistoryDb, studentId: string): Promise<IdentitySnapshot | null> {
  const row = (await db.student.findUnique({ where: { id: studentId }, select: SELECT })) as Record<string, unknown> | null
  if (!row) return null
  return Object.fromEntries(IDENTITY_FIELDS.map((field) => [field, plain(row[field])])) as IdentitySnapshot
}

/** Writes one revision when an identity field differs; says whether it did. */
export async function captureInTx(
  tx: HistoryDb,
  change: { studentId: string; before: IdentitySnapshot; after: IdentitySnapshot; actorUid: string },
): Promise<boolean> {
  const { studentId, before, after, actorUid } = change
  const changedFields = IDENTITY_FIELDS.filter((field) => before[field] !== after[field])
  if (changedFields.length === 0) return false

  const values = (from: IdentitySnapshot) =>
    Object.fromEntries(changedFields.filter((field) => field !== 'nrbNumber').map((field) => [field, from[field]]))

  await tx.studentIdentityRevision.create({
    data: {
      studentId,
      changedFields,
      before: values(before),
      after: values(after),
      nrbChanged: changedFields.includes('nrbNumber'),
      changedByUid: actorUid,
    },
  })
  return true
}

/**
 * Makes other identity writers of this student wait until the transaction ends. NO KEY UPDATE, so that rows which
 * only refer to the student (marks, attendance, fees) are not held up.
 *
 * A transaction that also writes a guardian row must call this FIRST. A new guardian row holds a share of the
 * student's key, and saving an NRB number (a unique column) needs the whole row, so taken the other way round the two
 * wait for each other.
 */
export async function lockStudent(tx: HistoryDb, studentId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "students" WHERE "id" = ${studentId} FOR NO KEY UPDATE`
}

/**
 * Runs `write` inside the caller's transaction and records what it changed. The student row is locked first, so two
 * edits at once are recorded one after the other.
 */
export async function trackIdentity<T>(
  tx: HistoryDb,
  who: { studentId: string; actorUid: string },
  write: () => Promise<T>,
): Promise<T> {
  await lockStudent(tx, who.studentId)
  const before = await readIdentity(tx, who.studentId)
  const result = await write()
  const after = before ? await readIdentity(tx, who.studentId) : null
  if (before && after) await captureInTx(tx, { ...who, before, after })
  return result
}

/** Newest first. */
export async function listIdentityRevisions(studentId: string): Promise<IdentityRevisionView[]> {
  const rows = await prisma.studentIdentityRevision.findMany({
    where: { studentId },
    orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
    take: LIST_LIMIT,
  })
  if (rows.length === 0) return []
  const [staff, student] = await Promise.all([
    prisma.staffProfile.findMany({
      where: { uid: { in: [...new Set(rows.map((row) => row.changedByUid))] } },
      select: { uid: true, firstName: true, lastName: true },
    }),
    prisma.student.findUnique({ where: { id: studentId }, select: { firebaseUid: true } }),
  ])
  const names = new Map(staff.map((s) => [s.uid, `${s.firstName} ${s.lastName}`]))

  return rows.map((row) => {
    const before = (row.before ?? {}) as Record<string, string | null>
    const after = (row.after ?? {}) as Record<string, string | null>
    return {
      id: row.id,
      at: row.recordedAt.toISOString(),
      by: names.get(row.changedByUid) ?? (row.changedByUid === student?.firebaseUid ? 'The student' : 'A staff member'),
      changes: (row.changedFields as IdentityField[]).map((field) => ({
        field,
        label: IDENTITY_FIELD_LABELS[field] ?? field,
        from: before[field] ?? null,
        to: after[field] ?? null,
      })),
    }
  })
}
