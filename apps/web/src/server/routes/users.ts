/**
 * apps/web/src/server/routes/users.ts
 *
 * [CHANGE TYPE]: TARGETED EDIT — added one route
 * [R-PHASE]: R2 — Auth Session & Login Flow Correctness
 * [PURPOSE]: Adds POST /users/me/clear-password-change-flag, following this
 *   file's existing /me/notification-prefs self-service convention (no
 *   requireRole gate — any authenticated user may clear only their own
 *   requiresPasswordChange claim, a strict narrowing of ability that grants
 *   nothing, so self-service with no role gate is the correct posture).
 *   Called by change-password/page.tsx immediately after updatePassword()
 *   succeeds — previously nothing in the codebase ever called the Admin SDK
 *   to clear this claim, permanently locking new accounts out after their
 *   first password change.
 * [DEPENDS ON]: R1 (this route is called via the R1-consolidated apiFetch
 *   from change-password/page.tsx)
 */
import { Router, type Response } from 'express'
import { z } from 'zod'
import { verifyAuth, requireRole } from '@/lib/verifyAuth'
import { CreateUserSchema, UpdateUserRoleSchema, NotificationPrefSchema } from '@shared/schemas/admin'
import * as userService from '@/server/services/userManagementService'
import { sendError } from '@/server/lib/sendError'
import type { UserRole } from '@shared/types/roles'

export const usersRouter = Router()

/**
 * [HC-3.2] A change that was made but not recorded is a 500 whose message the admin must see, so that they repeat
 * it. Every other error goes on to the app's error handler as before.
 */
function answerHistoryFailure(res: Response, err: unknown) {
  if (!(err instanceof Error) || err.name !== 'AccountHistoryError') throw err
  return sendError(res, err, { publicMessage: err.message, tags: { module: 'users', route: 'account-history' } })
}

// GET /users — list all Firebase Auth users (admin only)
usersRouter.get('/', verifyAuth, requireRole(['admin']),
  async (req, res) => {
    const { pageToken } = req.query as { pageToken?: string }
    return res.json(await userService.listUsers(pageToken))
  })

// POST /users — create user, send temp password email (admin only)
usersRouter.post('/', verifyAuth, requireRole(['admin']),
  async (req, res) => {
    const parsed = CreateUserSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      return res.status(201).json(await userService.createUser(parsed.data, req.user!.uid, req.user!.role))
    } catch (err: unknown) {
      const e = err as Error & { code?: string }
      if (e.code === 'auth/email-already-exists')
        return res.status(409).json({ error: 'A user with this email already exists.' })
      return answerHistoryFailure(res, e)
    }
  })

// PATCH /users/role — change a user's role
usersRouter.patch('/role', verifyAuth, requireRole(['admin']),
  async (req, res) => {
    const parsed = UpdateUserRoleSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      return res.json(await userService.updateUserRole(parsed.data.uid, parsed.data.role as UserRole, req.user!.uid, req.user!.superUser === true, req.user!.role))
    } catch (err: unknown) {
      return answerHistoryFailure(res, err)
    }
  })

// PATCH /users/:uid/disable
usersRouter.patch('/:uid/disable', verifyAuth, requireRole(['admin']),
  async (req, res) => {
    // [Issue 7] Runtime-validate the flag — a TypeScript cast lets the string "false" through as truthy.
    const parsedBody = z.object({ disabled: z.boolean() }).strict().safeParse(req.body)
    if (!parsedBody.success) return res.status(400).json({ error: '"disabled" must be true or false.' })
    try {
      await userService.toggleUserDisabled(String(req.params.uid), parsedBody.data.disabled, req.user!.uid, req.user!.superUser === true, req.user!.role)
    } catch (err: unknown) {
      return answerHistoryFailure(res, err)
    }
    return res.json({ success: true })
  })

// POST /users/:uid/reset-password
usersRouter.post('/:uid/reset-password', verifyAuth, requireRole(['admin']),
  async (req, res) => {
    await userService.sendPasswordReset(String(req.params.uid), req.user!.superUser === true)
    return res.json({ success: true })
  })

// GET /users/me/sex — self-service only: the caller's own recorded sex, used
// to pick their dashboard profile picture. Returns { sex: null } when none
// is recorded. No requireRole gate, same reasoning as clear-password-change-flag.
usersRouter.get('/me/sex', verifyAuth,
  async (req, res) => res.json({ sex: await userService.getMySex(req.user!.uid) }))

// GET /users/me/notification-prefs
usersRouter.get('/me/notification-prefs', verifyAuth,
  async (req, res) => res.json(await userService.getNotificationPrefs(req.user!.uid)))

// PATCH /users/me/notification-prefs
usersRouter.patch('/me/notification-prefs', verifyAuth,
  async (req, res) => {
    const parsed = NotificationPrefSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.json(await userService.updateNotificationPrefs(req.user!.uid, parsed.data))
  })

// POST /users/me/clear-password-change-flag — self-service only, clears the
// caller's own requiresPasswordChange claim. No requireRole gate: narrowing
// an ability to "only your own account" grants nothing extra.
usersRouter.post('/me/clear-password-change-flag', verifyAuth,
  async (req, res) => {
    try {
      await userService.clearPasswordChangeRequirement(req.user!.uid, req.user!.role)
    } catch (err: unknown) {
      return answerHistoryFailure(res, err)
    }
    return res.json({ ok: true })
  })