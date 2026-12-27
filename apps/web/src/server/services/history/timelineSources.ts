/**
 * apps/web/src/server/services/history/timelineSources.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.1; contract C1.
 * [PURPOSE]: The timeline sources HC offers Student 360. Each capture task (HC-1, HC-2) adds its source here; INT-1
 *   appends this list to Student 360's. Nothing reads it before then.
 */
import 'server-only'
import { ATTENDANCE_REASON_LABELS } from '@shared/schemas/history'
import { hasPermission } from '@shared/types/permissions'
import type { TimelineSource } from './contracts'

const MARK = { PRESENT: 'Present', ABSENT: 'Absent', LATE: 'Late' } as const
const shortDay = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/** HC-1.2. The free-text note stays on the attendance page; the timeline carries the reason's name only. */
const attendanceCorrections: TimelineSource = async ({ db, studentId, viewer, before, limit }) => {
  if (!hasPermission(viewer.role, 'student.viewAttendance')) return []
  const rows = await db.attendanceCorrection.findMany({
    where: { studentId, ...(before ? { correctedAt: { lt: before } } : {}) },
    orderBy: { correctedAt: 'desc' },
    take: limit + 1,
  })
  if (rows.length === 0) return []
  const staff = await db.staffProfile.findMany({
    where: { uid: { in: [...new Set(rows.map((r) => r.correctedByUid))] } },
    select: { uid: true, role: true },
  })
  const roles = new Map(staff.map((s) => [s.uid, s.role]))
  return rows.map((r) => {
    const role = roles.get(r.correctedByUid)
    return {
      id: `attendanceCorrections:${r.id}:corrected`,
      at: r.correctedAt,
      chapter: 'attendance',
      type: 'corrected',
      title: `Attendance corrected: ${MARK[r.previousStatus]} → ${MARK[r.newStatus]} on ${shortDay(r.date)}`,
      ...(r.reasonCode ? { summary: ATTENDANCE_REASON_LABELS[r.reasonCode] } : {}),
      ...(role ? { actor: { role } } : {}),
    }
  })
}

export const historyTimelineSources: TimelineSource[] = [attendanceCorrections]
