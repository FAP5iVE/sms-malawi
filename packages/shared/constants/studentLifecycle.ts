/**
 * packages/shared/constants/studentLifecycle.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-2.4 (docs/student-360, Part 3 §3).
 * [PURPOSE]: Which status may follow which. The server enforces it; the "Change status" menu offers the same set,
 *   so the two cannot drift. ACTIVE → AWAITING_MANEB_RESULTS is not listed: only a promotion commit does that.
 */
export type LifecycleStatus = 'ACTIVE' | 'AWAITING_MANEB_RESULTS' | 'GRADUATED' | 'ARCHIVED'

export const ALLOWED_STATUS_CHANGES: Readonly<Record<LifecycleStatus, readonly LifecycleStatus[]>> = {
  ACTIVE:                 ['GRADUATED', 'ARCHIVED'],
  AWAITING_MANEB_RESULTS: ['GRADUATED', 'ACTIVE', 'ARCHIVED'],
  GRADUATED:              ['ACTIVE'],
  ARCHIVED:               ['ACTIVE'],
}
