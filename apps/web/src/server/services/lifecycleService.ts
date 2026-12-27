/**
 * apps/web/src/server/services/lifecycleService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-2.4 (docs/student-360, Part 3 §3, Part 4 §2).
 * [PURPOSE]: The status state machine and the only writer of Student.status and the exit columns. One change is one
 *   transaction: status, placement ledger, graduation outcome and audit entry all happen, or none does.
 *   The list, the profile, the edit route and the approvals executor all end here. Admitting a returnee
 *   (SIS-3.5) makes the same change inside its own transaction through changeStatusInTx.
 *   An exit (SIS-4) carries the clearance snapshot: it must have been acknowledged when something is
 *   outstanding, and is kept on the closing enrollment row and in the audit entry. A death is never held up.
 */
import 'server-only'

import type { Prisma, StudentStatus } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as auditService from '@/server/services/auditService'
import * as settingsService from '@/server/services/settingsService'
import * as enrollmentService from '@/server/services/enrollmentService'
import * as studentClearanceService from '@/server/services/studentClearanceService'
import * as studentAccessService from '@/server/services/studentAccessService'
import { logger } from '@/lib/logger'
import type { ClearanceSnapshot } from '@shared/types/clearance'
import { SETTING_KEYS } from '@shared/types/settings'
import { STUDENT_STATUS_LABELS, type StudentExitInput } from '@shared/schemas/student'
import { ALLOWED_STATUS_CHANGES } from '@shared/constants/studentLifecycle'
import type { UserRole } from '@shared/types/roles'

type Tx = Prisma.TransactionClient

/** Graduation, reactivation and corrections are reviewers' decisions. */
const REVIEWERS: readonly UserRole[] = ['admin', 'high_rank']
const FINAL_FORM = 4

export interface StatusChangeInput {
  studentId: string
  to: StudentStatus
  actor: enrollmentService.Actor
  /** Required when `to` is ARCHIVED. */
  exit?: StudentExitInput
  /** Required for reactivation, corrections and graduating a student who is not in the final form. */
  reason?: string | null
  /** Coming back to ACTIVE: the class to go into, when not the one already on the record. */
  classId?: string | null
  /** The audit action; the archive route keeps its own name. */
  auditAction?: 'student.status_changed' | 'student.archive'
  /** Coming back to ACTIVE with no class: do not fall back to the one already on the record. */
  withoutClass?: boolean
  /** A second academic year the class may belong to (the year of the application a returnee is admitted by). */
  alsoYear?: string | null
  /** The application that brought the student back, for the audit entry. */
  applicationId?: string
}

const fail = (status: number, message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { status, ...extra })

/** A graduate completed their final year: the promotion's AWAITING_MANEB row, or one for this year. */
async function recordGraduation(tx: Tx, studentId: string, form: number | null): Promise<void> {
  const awaiting = await tx.studentYearOutcome.findFirst({
    where:   { studentId, outcome: 'AWAITING_MANEB' },
    orderBy: { academicYear: 'desc' },
    select:  { id: true },
  })
  if (awaiting) {
    await tx.studentYearOutcome.update({ where: { id: awaiting.id }, data: { outcome: 'GRADUATED' } })
    return
  }
  const academicYear = await settingsService.get(SETTING_KEYS.CURRENT_ACADEMIC_YEAR)
  await tx.studentYearOutcome.upsert({
    where:  { studentId_academicYear: { studentId, academicYear } },
    create: { studentId, academicYear, form: form ?? FINAL_FORM, outcome: 'GRADUATED' },
    update: { outcome: 'GRADUATED' },
  })
}

/** A graduation entered by mistake: give the year back what the promotion run had recorded, or drop it. */
async function revertGraduation(tx: Tx, studentId: string): Promise<void> {
  const graduated = await tx.studentYearOutcome.findFirst({
    where:   { studentId, outcome: 'GRADUATED' },
    orderBy: { academicYear: 'desc' },
    select:  { id: true, promotionRunId: true },
  })
  if (!graduated) return
  if (graduated.promotionRunId) {
    await tx.studentYearOutcome.update({ where: { id: graduated.id }, data: { outcome: 'AWAITING_MANEB' } })
  } else {
    await tx.studentYearOutcome.delete({ where: { id: graduated.id } })
  }
}

function assertMayChange(input: StatusChangeInput, from: StudentStatus, form: number | null): void {
  const { to, actor, exit } = input
  if (from === to) {
    if (to === 'ARCHIVED') throw fail(400, 'Student is already archived.')
    throw fail(409, `This student is already ${STUDENT_STATUS_LABELS[to].toLowerCase()}.`, {
      allowed: ALLOWED_STATUS_CHANGES[from],
    })
  }
  if (!ALLOWED_STATUS_CHANGES[from].includes(to)) {
    const allowed = ALLOWED_STATUS_CHANGES[from]
    throw fail(
      409,
      `A student who is ${STUDENT_STATUS_LABELS[from].toLowerCase()} cannot be changed to ` +
      `${STUDENT_STATUS_LABELS[to].toLowerCase()}. Allowed: ${allowed.map((s) => STUDENT_STATUS_LABELS[s]).join(', ')}.`,
      { allowed },
    )
  }
  if (to === 'ARCHIVED' && !exit) {
    throw fail(400, 'An exit reason and exit date are required to archive a student.')
  }
  if (to === 'GRADUATED' || to === 'ACTIVE') {
    if (!REVIEWERS.includes(actor.role)) throw fail(403, 'Only an administrator can make this status change.')
  }
  const reason = input.reason?.trim()
  if (to === 'ACTIVE' && !reason) throw fail(400, 'Give a reason for this change.')
  if (to === 'GRADUATED' && from === 'ACTIVE' && form !== FINAL_FORM && !reason) {
    throw fail(400, `Give a reason to graduate a student who is not in Form ${FINAL_FORM}.`)
  }
}

export interface StatusChangeResult {
  from: StudentStatus
  to: StudentStatus
  /** The login could not be disabled or re-enabled; the profile shows it and an admin can re-sync. */
  loginSyncFailed?: boolean
}

const needsAcknowledgement = (exit: StudentExitInput, clearance: ClearanceSnapshot | null) =>
  exit.exitReason !== 'DECEASED' && clearance !== null && !clearance.clear && exit.clearanceAck !== true

/** The clearance an exit is decided on. For a death it may be missing: a failed read never holds it up (D-08). */
async function clearanceForExit(studentId: string, exit: StudentExitInput): Promise<ClearanceSnapshot | null> {
  try {
    return await studentClearanceService.compute(studentId)
  } catch (err) {
    if (exit.exitReason !== 'DECEASED' || (err as { status?: number }).status === 404) throw err
    logger.error({ err, studentId }, '[lifecycleService] clearance could not be read; the exit goes ahead')
    return null
  }
}

/** Refuses, with the snapshot, when something is outstanding and the person has not confirmed they saw it. */
function assertAcknowledged(exit: StudentExitInput, clearance: ClearanceSnapshot | null): void {
  if (!needsAcknowledgement(exit, clearance)) return
  throw fail(409, `This student still has outstanding items: ${clearance!.holds.join('; ')}. Confirm you have seen them.`, {
    code: 'CLEARANCE_ACK_REQUIRED',
    clearance,
  })
}

/** For a request that waits for approval: the requester sees and confirms the outstanding items now. */
export async function checkExitClearance(studentId: string, exit: StudentExitInput): Promise<ClearanceSnapshot | null> {
  const clearance = await clearanceForExit(studentId, exit)
  assertAcknowledged(exit, clearance)
  return clearance
}

export async function changeStatus(input: StatusChangeInput): Promise<StatusChangeResult> {
  // Read before the transaction: a failed read inside it would abort the whole change.
  const clearance = input.to === 'ARCHIVED' && input.exit ? await clearanceForExit(input.studentId, input.exit) : null
  const result = await prisma.$transaction((tx) => changeStatusInTx(tx, input, clearance), { timeout: 15_000 })
  // D-09: after the commit, access is taken away on an exit and given back on a return.
  if (result.to !== 'ARCHIVED' && result.from !== 'ARCHIVED') return result
  const login = await studentAccessService.syncLogin(input.studentId, input.actor)
  return login.ok ? result : { ...result, loginSyncFailed: true }
}

/** The same change inside a transaction the caller already holds. An exit must go through changeStatus. */
export async function changeStatusInTx(
  tx: Tx,
  input: StatusChangeInput,
  clearance: ClearanceSnapshot | null = null,
): Promise<StatusChangeResult> {
  const { studentId, to, actor, exit } = input

  const student = await tx.student.findUnique({
    where:  { id: studentId },
    select: { status: true, classId: true, registrationNo: true, class: { select: { form: true } } },
  })
  if (!student) throw fail(404, 'Student not found.')

  const from = student.status
  const form = student.class?.form ?? null
  assertMayChange(input, from, form)
  if (to === 'ARCHIVED' && exit) assertAcknowledged(exit, clearance)

  // Where the student goes when they become active again.
  let classId = student.classId
  if (to === 'ACTIVE') {
    classId = input.classId ?? (input.withoutClass ? null : student.classId)
    // A returnee needs a class that can take students now. A correction puts the record back as it was,
    // so only a class chosen now has to pass.
    if (classId && (from === 'ARCHIVED' || classId !== student.classId)) {
      await enrollmentService.assertPlaceableClass(tx, classId, input.alsoYear)
    }
  }

  // The student row is written first, on the state just read: it locks the student and refuses a stale change.
  const claimed = await tx.student.updateMany({
    where: { id: studentId, status: from, classId: student.classId },
    data:  {
      status: to,
      ...(classId !== student.classId ? { classId } : {}),
      ...(to === 'ARCHIVED' && exit
        ? {
            exitReason: exit.exitReason,
            exitDate:   enrollmentService.dateOnly(exit.exitDate),
            exitNote:   exit.exitNote?.trim() || null,
          }
        : {}),
      // Exit columns describe a current exit only; the ledger and the audit log keep the past ones.
      ...(from === 'ARCHIVED' ? { exitReason: null, exitDate: null, exitNote: null } : {}),
    },
  })
  if (claimed.count === 0) throw fail(409, enrollmentService.RECORD_CHANGED)

  // An active or awaiting student with a class has an open row; closing nothing means the ledger is wrong.
  const hadOpenRow = (from === 'ACTIVE' || from === 'AWAITING_MANEB_RESULTS') && student.classId !== null
  const close = async (args: Omit<Parameters<typeof enrollmentService.closePlacement>[1], 'studentId' | 'actorUid'>) => {
    const closed = await enrollmentService.closePlacement(tx, { studentId, actorUid: actor.uid, ...args })
    if (hadOpenRow && !closed) throw enrollmentService.missingPlacement()
  }

  if (to === 'ARCHIVED' && exit) {
    await close({
      reason:     'EXITED',
      endDate:    enrollmentService.dateOnly(exit.exitDate),
      exitReason: exit.exitReason,
      exitNote:   exit.exitNote?.trim() || null,
      ...(clearance ? { exitSnapshot: clearance as unknown as Prisma.InputJsonValue } : {}),
    })
  } else if (to === 'GRADUATED') {
    await close({ reason: 'GRADUATED' })
    await recordGraduation(tx, studentId, form)
  } else if (to === 'ACTIVE') {
    if (from !== 'ARCHIVED') await close({ reason: 'CORRECTION' })
    if (from === 'GRADUATED') await revertGraduation(tx, studentId)
    if (classId) {
      await enrollmentService.openPlacement(tx, {
        studentId,
        classId,
        reason:   from === 'ARCHIVED' ? 'REACTIVATION' : 'CORRECTION',
        actorUid: actor.uid,
      })
    }
  }

  const reason = input.reason?.trim() || null
  await auditService.log({
    action:     input.auditAction ?? 'student.status_changed',
    entityType: 'Student',
    entityId:   studentId,
    actorUid:   actor.uid,
    actorRole:  actor.role,
    metadata: {
      before: { status: from, ...(classId !== student.classId ? { classId: student.classId } : {}) },
      after:  {
        status: to,
        ...(classId !== student.classId ? { classId } : {}),
        ...(to === 'ARCHIVED' && exit ? { exitReason: exit.exitReason, exitDate: exit.exitDate } : {}),
      },
      context: {
        registrationNo: student.registrationNo,
        ...(reason ? { reason } : {}),
        ...(input.applicationId ? { applicationId: input.applicationId } : {}),
        ...(to === 'ARCHIVED' && clearance
          ? { clearance, clearanceAcknowledged: !clearance.clear && exit?.clearanceAck === true }
          : {}),
      },
    },
  }, tx)

  return { from, to }
}
