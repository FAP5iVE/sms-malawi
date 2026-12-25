/**
 * apps/web/src/components/history/attendanceCorrectionText.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.2.
 * [PURPOSE]: The words the correction screens use. Days and times are school time (Africa/Blantyre), whatever the
 *   viewer's device is set to.
 */
import { ATTENDANCE_REASON_LABELS, type AttendanceCorrectionDay, type AttendanceMark } from '@shared/schemas/history'
import { SCHOOL_TIME_ZONE } from '@shared/utils/assignment'

export const MARK_LABEL: Record<AttendanceMark, string> = { PRESENT: 'Present', ABSENT: 'Absent', LATE: 'Late' }

function parts(at: Date, options: Intl.DateTimeFormatOptions) {
  const out = new Intl.DateTimeFormat('en-GB', { timeZone: SCHOOL_TIME_ZONE, ...options }).formatToParts(at)
  return Object.fromEntries(out.map((p) => [p.type, p.value]))
}

/** "Fri 16 Oct", from "2026-10-16" or an instant. */
export function formatRegisterDay(value: string): string {
  const p = parts(new Date(value.length === 10 ? `${value}T12:00:00Z` : value), { weekday: 'short', day: 'numeric', month: 'short' })
  return `${p['weekday']} ${p['day']} ${p['month']}`
}

/** "Fri 16 Oct, 08:05" */
function formatMoment(iso: string): string {
  const p = parts(new Date(iso), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return `${formatRegisterDay(iso)}, ${p['hour']}:${p['minute']}`
}

type Change = AttendanceCorrectionDay['changes'][number]

/** " · Arrived late", or nothing when no reason was needed. */
const reasonSuffix = ({ reasonCode, reasonText }: Change) =>
  reasonCode ? ` · ${ATTENDANCE_REASON_LABELS[reasonCode]}${reasonText ? `: ${reasonText}` : ''}` : ''

export const firstMarkLine = ({ original }: AttendanceCorrectionDay) =>
  `First marked ${MARK_LABEL[original.status]} by ${original.byName}${original.at ? `, ${formatMoment(original.at)}` : ''}`

export const changeLine = (change: Change) =>
  `Changed to ${MARK_LABEL[change.to]} by ${change.byName}, ${formatMoment(change.at)}${reasonSuffix(change)}`

export const termChangeLine = (day: AttendanceCorrectionDay, change: Change) =>
  `${formatRegisterDay(day.date)}: ${MARK_LABEL[change.from]} → ${MARK_LABEL[change.to]} by ${change.byName}${reasonSuffix(change)}`
