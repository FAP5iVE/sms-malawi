/**
 * apps/web/src/server/services/history/timelineSources.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.1; contract C1.
 * [PURPOSE]: The timeline sources HC offers Student 360. Each capture task (HC-1, HC-2) adds its source here; INT-1
 *   appends this list to Student 360's. Nothing reads it before then.
 */
import 'server-only'
import { SUPPORT_NEED_LABELS } from '@shared/constants/malawi'
import {
  ATTENDANCE_REASON_LABELS, IDENTITY_FIELD_LABELS, type IdentityField, type SealedTermResult,
} from '@shared/schemas/history'
import { hasPermission } from '@shared/types/permissions'
import type { TimelineSource } from './contracts'
import { parseTermScope } from './documentService'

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

/** "village, phone", keeping the capitals of names such as "NRB number". */
const fieldName = (field: string) => {
  const label = IDENTITY_FIELD_LABELS[field as IdentityField] ?? field
  return /[A-Z].*[A-Z]/.test(label) ? label : label.toLowerCase()
}

/** HC-1.4. Field names only; the values are read on the student's page, under the same permission. */
const identityRevisions: TimelineSource = async ({ db, studentId, viewer, before, limit }) => {
  if (!hasPermission(viewer.role, 'student.edit')) return []
  const rows = await db.studentIdentityRevision.findMany({
    where: { studentId, ...(before ? { recordedAt: { lt: before } } : {}) },
    orderBy: { recordedAt: 'desc' },
    take: limit + 1,
  })
  if (rows.length === 0) return []
  const staff = await db.staffProfile.findMany({
    where: { uid: { in: [...new Set(rows.map((r) => r.changedByUid))] } },
    select: { uid: true, role: true },
  })
  const roles = new Map(staff.map((s) => [s.uid, s.role]))
  return rows.map((r) => {
    const role = roles.get(r.changedByUid)
    return {
      id: `identityRevisions:${r.id}:edited`,
      at: r.recordedAt,
      chapter: 'records',
      type: 'edited',
      title: `Record updated: ${r.changedFields.map(fieldName).join(', ')}`,
      ...(role ? { actor: { role } } : {}),
    }
  })
}

/** HC-1.5. The type of need only: the accommodation, device and reason are read on the student's welfare card. */
const supportNeedsEnded: TimelineSource = async ({ db, studentId, viewer, before, limit }) => {
  if (!hasPermission(viewer.role, 'student.viewWelfare')) return []
  const rows = await db.studentSupportNeed.findMany({
    where: { studentId, endedAt: before ? { lt: before } : { not: null } },
    orderBy: { endedAt: 'desc' },
    take: limit + 1,
    select: { id: true, type: true, endedAt: true, endedByUid: true },
  })
  if (rows.length === 0) return []
  const staff = await db.staffProfile.findMany({
    where: { uid: { in: [...new Set(rows.flatMap((r) => (r.endedByUid ? [r.endedByUid] : [])))] } },
    select: { uid: true, role: true },
  })
  const roles = new Map(staff.map((s) => [s.uid, s.role]))
  return rows.map((r) => {
    const role = r.endedByUid ? roles.get(r.endedByUid) : undefined
    return {
      id: `supportNeedEnded:${r.id}:ended`,
      at: r.endedAt!,
      chapter: 'care',
      type: 'ended',
      title: `Special need ended: ${SUPPORT_NEED_LABELS[r.type]}`,
      ...(role ? { actor: { role } } : {}),
    }
  })
}

const resultSummary = (academicYear: string, sealed: SealedTermResult) => [
  academicYear,
  `Average ${Number(sealed.average).toFixed(1)}`,
  ...(sealed.aggregatePoints !== null ? [`${sealed.aggregatePoints} points`] : []),
  sealed.passStatus ? 'Pass' : 'Not passed',
].join(' · ')

/** HC-2.1. Each published version of a term's results. Reasons for a change are read in the version history. */
const resultRevisions: TimelineSource = async ({ db, studentId, viewer, before, limit }) => {
  if (!hasPermission(viewer.role, 'report.viewAnyStudentPerformance')) return []
  const rows = await db.termResultRevision.findMany({
    where: { studentId, ...(before ? { releasedAt: { lt: before } } : {}) },
    orderBy: { releasedAt: 'desc' },
    take: limit + 1,
    select: {
      id: true, academicYear: true, term: true, revisionNo: true, releasedAt: true, releasedByUid: true, content: true,
    },
  })
  if (rows.length === 0) return []
  const staff = await db.staffProfile.findMany({
    where: { uid: { in: [...new Set(rows.flatMap((r) => (r.releasedByUid ? [r.releasedByUid] : [])))] } },
    select: { uid: true, role: true },
  })
  const roles = new Map(staff.map((s) => [s.uid, s.role]))
  return rows.map((r) => {
    const role = r.releasedByUid ? roles.get(r.releasedByUid) : undefined
    return {
      id: `resultRevisions:${r.id}:published`,
      at: r.releasedAt,
      chapter: 'academics',
      type: 'published',
      title: `Term ${r.term} results published (version ${r.revisionNo})`,
      summary: resultSummary(r.academicYear, r.content as unknown as SealedTermResult),
      ...(role ? { actor: { role } } : {}),
    }
  })
}

/** HC-2.3. When each report card and transcript was issued, under the permission that shows the results themselves. */
const documents: TimelineSource = async ({ db, studentId, viewer, before, limit }) => {
  if (!hasPermission(viewer.role, 'report.viewAnyStudentPerformance')) return []
  const rows = await db.studentDocument.findMany({
    where: { studentId, ...(before ? { issuedAt: { lt: before } } : {}) },
    orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }],
    take: limit + 1,
    select: { id: true, kind: true, scopeKey: true, status: true, issuedAt: true, issuedByUid: true },
  })
  if (rows.length === 0) return []
  const staff = await db.staffProfile.findMany({
    where: { uid: { in: [...new Set(rows.flatMap((r) => (r.issuedByUid ? [r.issuedByUid] : [])))] } },
    select: { uid: true, role: true },
  })
  const roles = new Map(staff.map((s) => [s.uid, s.role]))
  return rows.map((r) => {
    const scope = parseTermScope(r.scopeKey)
    const role = r.issuedByUid ? roles.get(r.issuedByUid) : undefined
    return {
      id: `documents:${r.id}:issued`,
      at: r.issuedAt,
      chapter: 'academics',
      type: 'issued',
      title: scope ? `Report card issued (Term ${scope.term}, ${scope.academicYear})` : 'Transcript issued',
      ...(r.status === 'SUPERSEDED' ? { summary: 'Superseded by a newer issue' } : {}),
      ...(role ? { actor: { role } } : {}),
    }
  })
}

export const historyTimelineSources: TimelineSource[] = [
  attendanceCorrections, identityRevisions, supportNeedsEnded, resultRevisions, documents,
]
