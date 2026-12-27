/**
 * apps/web/src/server/services/studentAccessService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-4.4 (docs/student-360, Part 4 §4, decision D-09).
 * [PURPOSE]: A student's login follows their record. ARCHIVED students are disabled and signed out; every
 *   other status keeps access. Firebase is called after the database has committed, so a failure never undoes
 *   the change: it is written to the audit log, the profile shows it, and an admin can run the sync again.
 */
import 'server-only'

import * as admin from 'firebase-admin'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { getAdminApp } from '@/lib/verifyAuth'
import { clearTokensForUser } from '@/lib/push'
import * as auditService from '@/server/services/auditService'
import * as algolia from '@/server/services/algoliaService'
import type { UserRole } from '@shared/types/roles'

const FAILED = 'student.auth_sync_failed'
const SYNCED = 'student.auth_synced'

/** getUsers() takes at most 100 identifiers per call. */
const AUTH_BATCH = 100

export interface AccessActor {
  uid: string
  role: UserRole
}

export interface LoginSyncResult {
  ok: boolean
  /** false when the student has no login, so there was nothing to change. */
  hasLogin: boolean
  /** The state the record calls for. */
  disabled: boolean
}

/**
 * Applies the state the student's current status implies. Never throws: the caller's change already stands.
 * The status is read here, not passed in, so a later change is never overwritten by an earlier one.
 */
export async function syncLogin(studentId: string, actor: AccessActor): Promise<LoginSyncResult> {
  let uid: string | null = null
  let disabled = false
  try {
    const student = await prisma.student.findUnique({
      where:  { id: studentId },
      select: { status: true, firebaseUid: true },
    })
    uid = student?.firebaseUid ?? null
    disabled = student?.status === 'ARCHIVED'
    if (!uid) return { ok: true, hasLogin: false, disabled }

    const auth = admin.auth(getAdminApp())
    try {
      const account = await auth.getUser(uid)
      const role = account.customClaims?.['role']
      // A record linked to a staff login by mistake must never switch that person off.
      if (role && role !== 'student') throw Object.assign(new Error('The linked login is not a student account.'), { code: 'not-a-student-account' })
      await auth.updateUser(uid, { disabled })
      if (disabled) await auth.revokeRefreshTokens(uid)
    } catch (err) {
      // An account that no longer exists cannot be used, which is all that disabling asks for.
      if (!(disabled && (err as { code?: string }).code === 'auth/user-not-found')) throw err
    }
  } catch (err) {
    await recordFailure(studentId, actor, disabled, err)
    return { ok: false, hasLogin: true, disabled }
  }

  if (disabled) await clearTokensForUser(uid)
  void algolia.updateUserAccount({ objectID: uid, disabled })
  await write(SYNCED, studentId, actor, { disabled })
  return { ok: true, hasLogin: true, disabled }
}

async function recordFailure(studentId: string, actor: AccessActor, disabled: boolean, err: unknown): Promise<void> {
  logger.error({ err, studentId, disabled }, '[studentAccessService] the login could not be synced')
  await write(FAILED, studentId, actor, { disabled, errorCode: (err as { code?: string }).code ?? 'unknown' })
}

async function write(action: string, studentId: string, actor: AccessActor, context: Record<string, unknown>) {
  try {
    await auditService.log({
      action,
      entityType: 'Student',
      entityId:   studentId,
      actorUid:   actor.uid,
      actorRole:  actor.role,
      metadata:   { context },
    })
  } catch (err) {
    logger.error({ err, studentId, action }, '[studentAccessService] the audit entry could not be written')
  }
}

/**
 * true when the last attempt to set this student's login failed, or an archived student's login is on although
 * nothing failed (switched on elsewhere, or archived before logins followed the record). Matches what IC-11 lists,
 * so there is a Re-sync button wherever that check sends the admin.
 */
export async function loginNeedsAttention(studentId: string): Promise<boolean> {
  const [last] = await prisma.auditLog.findMany({
    where:   { entityType: 'Student', entityId: studentId, action: { in: [FAILED, SYNCED] } },
    orderBy: { createdAt: 'desc' },
    take:    1,
    select:  { action: true },
  })
  if (last?.action === FAILED) return true

  const student = await prisma.student.findUnique({ where: { id: studentId }, select: { status: true, firebaseUid: true } })
  if (student?.status !== 'ARCHIVED' || !student.firebaseUid) return false
  try {
    const account = await admin.auth(getAdminApp()).getUser(student.firebaseUid)
    return account.disabled === false
  } catch (err) {
    // Cannot ask, or the account is gone: nothing to show here. IC-11 says when it could not run.
    logger.warn({ err, studentId }, '[studentAccessService] the login state could not be read')
    return false
  }
}

/** IC-11: archived students whose login still works. Asks Firebase in batches; throws if it cannot. */
export async function enabledArchivedStudents(): Promise<Array<{ id: string }>> {
  const archived = await prisma.student.findMany({
    where:   { status: 'ARCHIVED', firebaseUid: { not: null } },
    select:  { id: true, firebaseUid: true },
    orderBy: { id: 'asc' },
  })
  if (archived.length === 0) return []

  const auth = admin.auth(getAdminApp())
  const enabled = new Set<string>()
  for (let i = 0; i < archived.length; i += AUTH_BATCH) {
    const batch = archived.slice(i, i + AUTH_BATCH)
    const { users } = await auth.getUsers(batch.map((s) => ({ uid: s.firebaseUid as string })))
    for (const user of users) if (!user.disabled) enabled.add(user.uid)
  }
  return archived.filter((s) => enabled.has(s.firebaseUid as string)).map(({ id }) => ({ id }))
}
