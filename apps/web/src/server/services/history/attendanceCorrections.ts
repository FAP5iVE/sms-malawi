/**
 * apps/web/src/server/services/history/attendanceCorrections.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.2 (docs/historical-continuity/03-service-and-workflow-spec.md §2; decision HD-17).
 * [PURPOSE]: The one writer of attendance marks, so that no mark can change without leaving a record:
 *     - first mark of a student for a day: the row is created, no correction;
 *     - same mark again: nothing is written, so whoever first marked it stays on the row;
 *     - different mark: the row changes and one AttendanceCorrection keeps the previous mark and marker.
 *   Changing a mark on a past day (in Malawi) needs a reason. Without one, nothing in the save is written.
 * [DEPENDS ON]: @shared/utils/leave (todayInMalawi), @shared/schemas/history.
 */
import 'server-only'

import { prisma } from '@/lib/prisma'
import { todayInMalawi } from '@shared/utils/leave'
import type { AttendanceCorrectionDay, AttendanceMark, CorrectionReason, ReasonRequiredBody } from '@shared/schemas/history'
import type { Prisma } from '@prisma/client'

const toDateOnly = (date: string) => new Date(`${date}T00:00:00.000Z`)

export class ReasonRequiredError extends Error {
  readonly status = 422
  readonly code = 'REASON_REQUIRED'
  constructor(readonly changes: ReasonRequiredBody['changes']) {
    super('A reason is needed to change attendance for a past day.')
    this.name = 'ReasonRequiredError'
  }
}

export async function recordMarks(
  classId: string,
  date: string,
  entries: Array<{ studentId: string; status: AttendanceMark }>,
  markedBy: string,
  reason: CorrectionReason = {},
): Promise<void> {
  const day = toDateOnly(date)
  // A student listed twice gets the last mark listed.
  const wanted = new Map(entries.map((e) => [e.studentId, e.status]))

  await prisma.$transaction(async (tx) => {
    // One save at a time per class and day, so "previous mark" is always the mark it really replaced.
    const key = `attendance:${classId}:${date}`
    await tx.$queryRaw`SELECT 1 AS "held" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))) AS "lock"`

    const existing = await tx.attendance.findMany({
      where: { classId, date: day, studentId: { in: [...wanted.keys()] } },
      select: { id: true, studentId: true, status: true, markedBy: true },
    })
    const changed = existing.flatMap((row) => {
      const to = wanted.get(row.studentId)!
      return to === row.status ? [] : [{ row, to }]
    })
    if (changed.length > 0 && !reason.reasonCode && day < todayInMalawi()) {
      throw new ReasonRequiredError(changed.map(({ row, to }) => ({ studentId: row.studentId, from: row.status, to })))
    }

    const marked = new Set(existing.map((row) => row.studentId))
    const first = [...wanted].filter(([studentId]) => !marked.has(studentId))
    if (first.length > 0) {
      await tx.attendance.createMany({
        data: first.map(([studentId, status]) => ({ studentId, classId, date: day, status, markedBy })),
      })
    }
    if (changed.length === 0) return

    for (const status of new Set(changed.map((c) => c.to))) {
      await tx.attendance.updateMany({
        where: { id: { in: changed.filter((c) => c.to === status).map((c) => c.row.id) } },
        data: { status, markedBy },
      })
    }
    await tx.attendanceCorrection.createMany({
      data: changed.map(({ row, to }) => ({
        attendanceId: row.id,
        studentId: row.studentId,
        classId,
        date: day,
        previousStatus: row.status,
        newStatus: to,
        previousMarkedByUid: row.markedBy,
        correctedByUid: markedBy,
        reasonCode: reason.reasonCode ?? null,
        reasonText: reason.reasonText ?? null,
      })),
    })
  })
}

// ─── Reading ────────────────────────────────────────────────────────────────

type CorrectionRow = Prisma.AttendanceCorrectionGetPayload<object>

async function toDays(corrections: CorrectionRow[]): Promise<AttendanceCorrectionDay[]> {
  if (corrections.length === 0) return []

  const byRow = new Map<string, CorrectionRow[]>()
  for (const c of corrections) byRow.set(c.attendanceId, [...(byRow.get(c.attendanceId) ?? []), c])

  const rows = await prisma.attendance.findMany({
    where: { id: { in: [...byRow.keys()] } },
    select: { id: true, markedBy: true, createdAt: true },
  })
  const rowById = new Map(rows.map((r) => [r.id, r]))

  const uids = new Set([
    ...corrections.flatMap((c) => [c.correctedByUid, ...(c.previousMarkedByUid ? [c.previousMarkedByUid] : [])]),
    ...rows.map((r) => r.markedBy),
  ])
  const staff = await prisma.staffProfile.findMany({
    where: { uid: { in: [...uids] } },
    select: { uid: true, firstName: true, lastName: true },
  })
  const names = new Map(staff.map((s) => [s.uid, `${s.firstName} ${s.lastName}`]))
  const nameOf = (uid: string | null | undefined) => (uid && names.get(uid)) || 'A staff member'

  return [...byRow].map(([attendanceId, changes]) => {
    const [earliest] = changes as [CorrectionRow, ...CorrectionRow[]]
    const row = rowById.get(attendanceId)
    return {
      attendanceId,
      studentId: earliest.studentId,
      date: earliest.date.toISOString().slice(0, 10),
      original: {
        status: earliest.previousStatus,
        byName: nameOf(earliest.previousMarkedByUid ?? row?.markedBy),
        at: row?.createdAt.toISOString() ?? null,
      },
      changes: changes.map((c) => ({
        id: c.id,
        from: c.previousStatus,
        to: c.newStatus,
        byName: nameOf(c.correctedByUid),
        at: c.correctedAt.toISOString(),
        reasonCode: c.reasonCode,
        reasonText: c.reasonText,
      })),
    }
  })
}

/** The corrected marks of one class register. */
export async function getClassDayCorrections(classId: string, date: string): Promise<AttendanceCorrectionDay[]> {
  const rows = await prisma.attendance.findMany({ where: { classId, date: toDateOnly(date) }, select: { id: true } })
  if (rows.length === 0) return []
  return toDays(await prisma.attendanceCorrection.findMany({
    where: { attendanceId: { in: rows.map((r) => r.id) } },
    orderBy: { correctedAt: 'asc' },
  }))
}

/** One student's corrected days inside a date range, newest day first. */
export async function getStudentCorrections(studentId: string, range: { start: Date; end: Date }): Promise<AttendanceCorrectionDay[]> {
  const days = await toDays(await prisma.attendanceCorrection.findMany({
    where: { studentId, date: { gte: range.start, lte: range.end } },
    orderBy: { correctedAt: 'asc' },
  }))
  return days.sort((a, b) => b.date.localeCompare(a.date))
}
