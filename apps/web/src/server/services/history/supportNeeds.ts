/**
 * apps/web/src/server/services/history/supportNeeds.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.5; Part 3 §9, contract C5 (Part 7 §6), HD-23.
 * [PURPOSE]: A special need is ended, not deleted: the row stays, saying when it stopped and why. Every reader of
 *   student_support_needs that means "needs the student has now" filters with `activeSupportNeedWhere`.
 */
import 'server-only'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as auditService from '@/server/services/auditService'
import type { EndSupportNeedInput, SupportNeedRecord } from '@shared/schemas/history'
import type { UserRole } from '@shared/types/roles'

export const activeSupportNeedWhere = { endedAt: null } satisfies Prisma.StudentSupportNeedWhereInput

/** The need stops being current. The change and its audit entry commit together; the reason stays out of the audit. */
export async function endSupportNeed(
  studentId: string,
  needId: string,
  input: EndSupportNeedInput,
  actor: { uid: string; role: UserRole },
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // Matching on "still current" means two people ending it at once cannot overwrite each other.
    const { count } = await tx.studentSupportNeed.updateMany({
      where: { ...activeSupportNeedWhere, id: needId, studentId },
      data: { endedAt: new Date(), endedReason: input.endedReason, endedByUid: actor.uid },
    })
    if (count === 0) {
      const past = await tx.studentSupportNeed.findFirst({ where: { id: needId, studentId, endedAt: { not: null } } })
      throw past
        ? Object.assign(new Error('This need has already ended.'), { status: 409 })
        : Object.assign(new Error('Support need not found.'), { status: 404 })
    }
    const row = await tx.studentSupportNeed.findFirst({ where: { id: needId, studentId, endedAt: { not: null } } })
    await auditService.log({
      action: 'student.welfare_edited',
      entityType: 'Student',
      entityId: studentId,
      actorUid: actor.uid,
      actorRole: actor.role,
      metadata: { context: { change: 'supportNeedEnded', supportNeedId: needId, type: row!.type } },
    }, tx)
  })
}

/** Current needs, oldest first; with `includeEnded`, followed by past ones, newest first. */
export async function listSupportNeeds(
  studentId: string,
  { includeEnded }: { includeEnded: boolean },
): Promise<SupportNeedRecord[]> {
  const rows = await prisma.studentSupportNeed.findMany({
    where: includeEnded ? { studentId } : { ...activeSupportNeedWhere, studentId },
    orderBy: [{ endedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'asc' }],
  })
  const enders = [...new Set(rows.flatMap((row) => (row.endedByUid ? [row.endedByUid] : [])))]
  const staff = enders.length === 0
    ? []
    : await prisma.staffProfile.findMany({ where: { uid: { in: enders } }, select: { uid: true, firstName: true, lastName: true } })
  const names = new Map(staff.map((s) => [s.uid, `${s.firstName} ${s.lastName}`]))

  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    accommodation: row.accommodation,
    assistiveDevice: row.assistiveDevice,
    identifiedAt: row.identifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    endedReason: row.endedReason,
    endedBy: row.endedByUid ? (names.get(row.endedByUid) ?? 'A staff member') : null,
  }))
}
