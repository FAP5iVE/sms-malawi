/**
 * apps/web/src/server/services/userManagementService.ts
 *
 * [CHANGE TYPE]: TARGETED EDIT (two changes)
 * [R-PHASE]: R2 — Auth Session & Login Flow Correctness
 * [PURPOSE]:
 *   (1) New export clearPasswordChangeRequirement(uid) — the server-side
 *       half of the requiresPasswordChange claim lifecycle. createUser()
 *       sets this claim to true at account creation, but no code path
 *       anywhere previously cleared it, permanently locking every new
 *       account out of the app after its first password change. Reads the
 *       user's CURRENT custom claims and merges in requiresPasswordChange:
 *       false — never a bare { requiresPasswordChange: false } call, since
 *       Admin SDK's setCustomUserClaims() replaces the entire claims
 *       object and a bare call would silently wipe the user's role claim.
 *   (2) toggleUserDisabled(uid, disabled, actorUid): when disabling a user,
 *       also clears any FCM tokens registered for that uid, so a disabled
 *       account stops receiving push notifications immediately rather than
 *       until push.ts's removeInvalidTokens() eventually garbage-collects
 *       a send failure.
 * [DEPENDS ON]: none
 *
 * [CHANGE TYPE]: TARGETED EDIT (R4 — Auth/Security Domain), a further edit
 *   on top of R1/R2's changes to this file. createUser() now sets the
 *   subtitle custom claim at creation time, resolved from the linked
 *   StaffProfile's jobTitle when data.staffId is supplied — CreateUserInput
 *   itself carries no title field directly (confirmed by reading
 *   packages/shared/schemas/admin.ts), only the staffId link; StaffProfile
 *   is where jobTitle actually lives (confirmed in schema.prisma).
 *   AuthProvider.tsx has read idTokenResult.claims.subtitle since Phase 1A
 *   with no code path that ever populated it — this is that path.
 *
 * [CHANGE TYPE]: TARGETED EDIT (production fix, 2026-07-26). createUser()
 *   now writes the newly-minted Firebase Auth UID back onto the linked
 *   StaffProfile.uid when data.staffId is supplied. Previously the two
 *   identity records were never connected: the StaffProfile kept whatever
 *   placeholder uid was typed at profile-creation time (CreateStaffSchema.uid
 *   is free-text), while every self-service HR action resolves the caller by
 *   their real Firebase UID (req.user.uid). The mismatch made
 *   POST /hr/loans/request, POST /hr/leave/apply, and GET /hr/loans/mine all
 *   fail with "Staff profile not found." for every staff member. A companion
 *   one-off backfill (apps/web/scripts/backfill-staff-uids.mjs) re-links
 *   staff accounts already created before this fix, matched by email.
 */
import * as admin from 'firebase-admin'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { clearTokensForUser } from '@/lib/push'
import { generateTempPassword } from '@/lib/tempPassword'
import { sendEmail, getSchoolDisplayName } from '@/lib/email'
import { sendResetEmail } from '@/server/services/passwordResetService'
import * as auditService from '@/server/services/auditService'
import * as algolia from '@/server/services/algoliaService'
import type { CreateUserInput, NotificationPrefInput } from '@shared/schemas/admin'
import type { UserRole } from '@shared/types/roles'
import { isSuperUserClaim } from '@shared/constants/superUser'
import { assertRoleChangeAllowed } from '@/lib/roleChangePolicy'

function getAuth() { return admin.auth() }

/**
 * The alpha_admin super user is protected from everyone except itself: no
 * other account — not even another admin — may change its role, disable it,
 * or trigger a password reset for it. Without this, "absolute, non-negotiable
 * access" could be revoked by any admin with one click in User Management.
 * Claims are Admin-SDK-only, so nobody can use this path to *grant*
 * super-user status either (updateUserRole preserves existing claims as-is).
 */
async function assertAccountNotProtected(targetUid: string, actorIsSuperUser: boolean): Promise<void> {
  if (actorIsSuperUser) return
  const target = await getAuth().getUser(targetUid)
  if (isSuperUserClaim(target.customClaims?.['superUser'])) {
    throw Object.assign(
      new Error('This account is protected and can only be managed by itself.'),
      { status: 403 },
    )
  }
}

// ─── ACCOUNT HISTORY [HC-3.2] ────────────────────────────
// Each change is recorded once the sign-in provider has made it. A record that cannot be written is reported, so
// that the change is repeated: the provider calls can be made twice without harm. Nothing is undone, because
// undoing a disable would switch a login back on.

const NOT_RECORDED = 'The change was made, but it could not be saved to the history. Please try again.'
const CREATED_NOT_RECORDED =
  'The account was created, but it could not be saved to the history and no welcome email was sent. '
  + 'Find it in the user list and send a password reset.'

async function recordAccountChange(
  action: string,
  uid: string,
  actor: { uid: string; role: string },
  metadata: auditService.AuditMetadata,
  message = NOT_RECORDED,
): Promise<void> {
  try {
    await auditService.log({ action, entityType: 'User', entityId: uid, actorUid: actor.uid, actorRole: actor.role, metadata })
  } catch (err) {
    logger.error({ err, uid, action }, '[userManagementService] an account change could not be recorded')
    throw Object.assign(new Error(message), { name: 'AccountHistoryError', status: 500 })
  }
}

// ─── CREATE USER ─────────────────────────────────────────
// `actorRole` defaults to the only role these routes admit; the routes pass the caller's own.
export async function createUser(data: CreateUserInput, actorUid: string, actorRole = 'admin') {
  // [Guardian portal] the admin schema already excludes 'parent'; refuse it at
  // runtime as well so a type-level change can never open the door.
  assertRoleChangeAllowed(null, data.role)
  const tempPassword = generateTempPassword()
  // 1. Create Firebase Auth account
  const userRecord = await getAuth().createUser({
    email:        data.email,
    password:     tempPassword,
    displayName:  data.displayName,
    phoneNumber:  data.phone,
    emailVerified: false,
  })

  // 1a. Resolve the subtitle claim from the linked StaffProfile's jobTitle,
  // when one was supplied. CreateUserInput itself carries no title field
  // directly (confirmed by reading packages/shared/schemas/admin.ts — only
  // email/displayName/role/phone/studentId/staffId exist there); staffId is
  // the link to the StaffProfile record that actually holds the title
  // (StaffProfile.jobTitle, confirmed in schema.prisma). AuthProvider.tsx
  // has read idTokenResult.claims.subtitle since Phase 1A with no code path
  // that ever populated it — this is that path.
  let subtitle: string | null = null
  if (data.staffId) {
    const staffProfile = await prisma.staffProfile.findUnique({
      where: { id: data.staffId },
      select: { jobTitle: true },
    })
    subtitle = staffProfile?.jobTitle ?? null

    // Link the StaffProfile to the Firebase Auth account just created:
    // write the real Auth UID onto StaffProfile.uid. Every self-service HR
    // lookup resolves the caller's profile by req.user.uid (loan requests in
    // hr.ts POST /loans/request, leave applications in POST /leave/apply, and
    // GET /loans/mine). Without this write the profile keeps whatever
    // placeholder uid was entered at profile-creation time — which never
    // equals the Firebase Auth UID minted here — so every one of those
    // actions fails with "Staff profile not found." updateMany (not update)
    // is deliberate: a missing/stale staffId is a silent no-op instead of a
    // throw, which would otherwise orphan the Auth account we already created
    // above. userRecord.uid is freshly minted and globally unique, so this
    // can never collide with the StaffProfile.uid @unique constraint.
    await prisma.staffProfile.updateMany({
      where: { id: data.staffId },
      data:  { uid: userRecord.uid },
    })
  }

  // 2. Set custom claims: role + requiresPasswordChange flag + subtitle
  await getAuth().setCustomUserClaims(userRecord.uid, {
    role: data.role,
    requiresPasswordChange: true,
    subtitle,
  })
  await recordAccountChange('user.created', userRecord.uid, { uid: actorUid, role: actorRole }, {
    after: { role: data.role, disabled: false, requiresPasswordChange: true, subtitle },
  }, CREATED_NOT_RECORDED)
  // 3. Send welcome email with temp password via the email.ts singleton.
  //    `from` is deliberately omitted — the singleton applies
  //    EMAIL_FROM_ADDRESS/EMAIL_FROM_NAME from env (FROM_ADDRESS/FROM_NAME in
  //    lib/email.ts), so this never hardcodes a domain again. Same for the
  //    login link, which now reads NEXT_PUBLIC_APP_URL instead of a literal
  //    Vercel preview URL.
  const emailResult = await sendEmail({
    to:      data.email,
    subject: `Welcome to ${await getSchoolDisplayName()} — Your Login Details`,
    html: `<p>Dear ${data.displayName},</p>
      <p>Your account has been created on the School Management System.</p>
      <p><strong>Email:</strong> ${data.email}<br>
         <strong>Temporary Password:</strong> <code>${tempPassword}</code></p>
      <p>You will be required to change your password on first login.</p>
      <p><a href="${process.env.NEXT_PUBLIC_APP_URL ?? ''}/login">Login here</a></p>`,
    tags: [{ name: 'type', value: 'user-welcome' }],
  })
  if (!emailResult.ok) {
    logger.warn(
      { uid: userRecord.uid, email: data.email, reason: emailResult.error },
      '[userManagementService.createUser] welcome email failed to send; temp password still returned to caller',
    )
  }
  logger.info({ event: 'user.created', uid: userRecord.uid, role: data.role, subtitle, actorUid })

  // [ALGOLIA ROLLOUT — Tier 1 item 2] employeeNo/registrationNo aren't known
  // at this point without an extra lookup (data only carries staffId/
  // studentId, not the display identifiers listUsers() later joins in) —
  // fire-and-forget resolve + index rather than blocking account creation
  // on it; a failure here just means this one account is briefly missing
  // from search until the next seed run, same fallback story every other
  // void algolia.* call in this codebase already relies on.
  void (async () => {
    let employeeNo: string | null = null
    let registrationNo: string | null = null
    if (data.staffId) {
      const sp = await prisma.staffProfile.findUnique({ where: { id: data.staffId }, select: { employeeNo: true } })
      employeeNo = sp?.employeeNo ?? null
    }
    if (data.studentId) {
      const st = await prisma.student.findUnique({ where: { id: data.studentId }, select: { registrationNo: true } })
      registrationNo = st?.registrationNo ?? null
    }
    await algolia.indexUserAccount({
      objectID:               userRecord.uid,
      displayName:            data.displayName,
      email:                  data.email,
      role:                   data.role,
      disabled:               false,
      requiresPasswordChange: true,
      createdAt:              userRecord.metadata.creationTime,
      lastSignIn:             userRecord.metadata.lastSignInTime ?? null,
      employeeNo,
      registrationNo,
      staffProfileId:         data.staffId ?? null,
      studentId:              data.studentId ?? null,
    })
  })()

  return { uid: userRecord.uid, email: data.email, role: data.role, subtitle }
}

// ─── LIST USERS ──────────────────────────────────────────
export async function listUsers(pageToken?: string) {
  const result = await getAuth().listUsers(100, pageToken)
  const uids = result.users.map((u) => u.uid)

  // [PRODUCTION FIX 2026-07-28] User Management previously showed only raw
  // Firebase Auth fields — no employment/registration number, even though
  // that's exactly the kind of identifier an admin filters/sorts by. Batch
  // join against StaffProfile/Student by uid rather than N+1 queries.
  // [MOBILE UI AUDIT FIX] Also select each record's own id (not just its
  // display employeeNo/registrationNo) so a user row can link straight to
  // /hr/:id or /students/:id.
  const [staff, students] = await Promise.all([
    prisma.staffProfile.findMany({ where: { uid: { in: uids } }, select: { id: true, uid: true, employeeNo: true } }),
    prisma.student.findMany({ where: { firebaseUid: { in: uids } }, select: { id: true, firebaseUid: true, registrationNo: true } }),
  ])
  const employeeNoByUid = new Map(staff.map((s) => [s.uid, s.employeeNo]))
  const staffIdByUid = new Map(staff.map((s) => [s.uid, s.id]))
  const registrationNoByUid = new Map(students.filter((s) => s.firebaseUid).map((s) => [s.firebaseUid as string, s.registrationNo]))
  const studentIdByUid = new Map(students.filter((s) => s.firebaseUid).map((s) => [s.firebaseUid as string, s.id]))

  return {
    users: result.users.map((u) => ({
      uid:         u.uid,
      email:       u.email,
      displayName: u.displayName,
      role:        u.customClaims?.['role'] as UserRole | undefined,
      superUser:   isSuperUserClaim(u.customClaims?.['superUser']),
      requiresPasswordChange: u.customClaims?.['requiresPasswordChange'] === true,
      disabled:    u.disabled,
      createdAt:   u.metadata.creationTime,
      lastSignIn:  u.metadata.lastSignInTime,
      employeeNo:     employeeNoByUid.get(u.uid) ?? null,
      registrationNo: registrationNoByUid.get(u.uid) ?? null,
      staffProfileId: staffIdByUid.get(u.uid) ?? null,
      studentId:      studentIdByUid.get(u.uid) ?? null,
    })),
    pageToken: result.pageToken,
  }
}

// ─── ALGOLIA BULK SEED ───────────────────────────────────
// [ALGOLIA ROLLOUT — Tier 1 item 2] Deliberately loops every Firebase
// listUsers() page via pageToken until exhausted, rather than the single
// call the Accounts tab's own useUsers() makes — this is the seed path,
// so it must not reproduce the exact "only the first 100" bug this whole
// item exists to fix. Called from the admin seed route (algoliaAdmin.ts),
// same pattern as seed-students/seed-staff/seed-books.
export async function seedAllUserAccountsToAlgolia(): Promise<algolia.BulkIndexResult> {
  let pageToken: string | undefined
  let totalIndexed = 0
  do {
    const page = await listUsers(pageToken)
    const records = page.users.map((u) => ({
      objectID:               u.uid,
      displayName:            u.displayName ?? null,
      email:                  u.email ?? null,
      role:                   u.role ?? null,
      disabled:               u.disabled,
      requiresPasswordChange: u.requiresPasswordChange,
      createdAt:              u.createdAt ?? null,
      lastSignIn:             u.lastSignIn ?? null,
      employeeNo:             u.employeeNo,
      registrationNo:         u.registrationNo,
      staffProfileId:         u.staffProfileId,
      studentId:              u.studentId,
    }))
    const result = await algolia.bulkIndexUserAccounts(records)
    if (!result.configured) return result   // Algolia not configured — bail out on the first page, nothing to gain from looping.
    if (result.error) return result
    totalIndexed += result.indexed
    pageToken = page.pageToken
  } while (pageToken)
  return { indexed: totalIndexed, configured: true }
}

// ─── UPDATE ROLE ─────────────────────────────────────────
export async function updateUserRole(uid: string, role: UserRole, actorUid: string, actorIsSuperUser = false, actorRole = 'admin') {
  await assertAccountNotProtected(uid, actorIsSuperUser)
  const existing = await getAuth().getUser(uid)
  // [Guardian portal] parent accounts are minted only by the claim flow and are
  // never converted, in either direction. Applies to super-users too.
  assertRoleChangeAllowed(existing.customClaims?.['role'], role)
  await getAuth().setCustomUserClaims(uid, { ...existing.customClaims, role })
  logger.info({ event: 'user.role_updated', uid, role, actorUid })
  void algolia.updateUserAccount({ objectID: uid, role })
  await recordAccountChange('user.role_changed', uid, { uid: actorUid, role: actorRole }, {
    before: { role: existing.customClaims?.['role'] ?? null },
    after:  { role },
  })
  return { uid, role }
}

// ─── DISABLE / ENABLE USER ───────────────────────────────
export async function toggleUserDisabled(uid: string, disabled: boolean, actorUid: string, actorIsSuperUser = false, actorRole = 'admin') {
  await assertAccountNotProtected(uid, actorIsSuperUser)
  // Student 360 D-09: an archived student's login stays off; only reactivating the student restores it.
  if (!disabled) {
    const left = await prisma.student.findFirst({ where: { firebaseUid: uid, status: 'ARCHIVED' }, select: { id: true } })
    if (left) {
      throw Object.assign(
        new Error('This student has left the school. Reactivate the student to restore the login.'),
        { status: 409 },
      )
    }
  }
  const wasDisabled = (await getAuth().getUser(uid)).disabled
  await getAuth().updateUser(uid, { disabled })
  if (disabled) {
    // Stop push notifications immediately for a disabled account rather
    // than waiting for push.ts's removeInvalidTokens() to clean up stale
    // tokens after a future failed send.
    await clearTokensForUser(uid)
  }
  logger.info({ event: disabled ? 'user.disabled' : 'user.enabled', uid, actorUid })
  void algolia.updateUserAccount({ objectID: uid, disabled })
  await recordAccountChange(disabled ? 'user.suspended' : 'user.reactivated', uid, { uid: actorUid, role: actorRole }, {
    before: { disabled: wasDisabled },
    after:  { disabled },
  })
}

// ─── CLEAR PASSWORD-CHANGE-REQUIRED FLAG ─────────────────
/**
 * Clears the requiresPasswordChange custom claim for a user, after they
 * have successfully changed their password client-side via
 * updatePassword(). Called by the self-service
 * POST /users/me/clear-password-change-flag route.
 *
 * Merges into the user's EXISTING claims rather than replacing them —
 * setCustomUserClaims() replaces the whole claims object, so a bare
 * { requiresPasswordChange: false } call would silently wipe the user's
 * role (and any other claim) alongside it.
 */
export async function clearPasswordChangeRequirement(uid: string, actorRole: string): Promise<void> {
  const existing = await getAuth().getUser(uid)
  await getAuth().setCustomUserClaims(uid, {
    ...existing.customClaims,
    requiresPasswordChange: false,
  })
  logger.info({ event: 'user.passwordChangeCleared', uid })
  void algolia.updateUserAccount({ objectID: uid, requiresPasswordChange: false })
  await recordAccountChange('user.claims_updated', uid, { uid, role: actorRole }, {
    before: { requiresPasswordChange: existing.customClaims?.['requiresPasswordChange'] === true },
    after:  { requiresPasswordChange: false },
  })
}

// ─── RESET PASSWORD ──────────────────────────────────────
export async function sendPasswordReset(uid: string, actorIsSuperUser = false) {
  await assertAccountNotProtected(uid, actorIsSuperUser)
  const user = await getAuth().getUser(uid)
  if (!user.email) throw new Error('User has no email address.')
  // The link opens the app's own /reset-password page (passwordResetService.ts), not
  // Firebase's plain hosted page. `from` is supplied by the email.ts singleton.
  let sent = false
  try {
    sent = await sendResetEmail(user.email, user.displayName)
  } catch (err) {
    logger.warn({ uid, email: user.email, err }, '[userManagementService.sendPasswordReset] could not build the reset link')
  }
  if (!sent) throw new Error('Failed to send password reset email.')
}

// ─── OWN PROFILE PICTURE ─────────────────────────────────
/**
 * The signed-in user's recorded sex, for choosing the dashboard profile
 * picture. Students are matched on Student.firebaseUid and staff on
 * StaffProfile.uid. Returns null when no record is linked to the account
 * (for example a bootstrap admin with no staff profile) or when staff HR has
 * not recorded it yet; the client then shows an initials badge.
 */
export async function getMySex(uid: string): Promise<'MALE' | 'FEMALE' | null> {
  const student = await prisma.student.findUnique({ where: { firebaseUid: uid }, select: { sex: true } })
  if (student) return student.sex
  const staff = await prisma.staffProfile.findUnique({ where: { uid }, select: { sex: true } })
  return staff?.sex ?? null
}

// ─── NOTIFICATION PREFERENCES ────────────────────────────
export async function getNotificationPrefs(uid: string) {
  return prisma.userNotificationPref.upsert({
    where: { uid },
    create: { uid },   // defaults from schema
    update: {},
  })
}

export async function updateNotificationPrefs(uid: string, data: NotificationPrefInput) {
  return prisma.userNotificationPref.upsert({
    where: { uid },
    create: { uid, ...data },
    update: data,
  })
}