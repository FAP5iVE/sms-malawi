/**
 * apps/web/src/lib/businessDay.ts
 *
 * [CHANGE TYPE]: NEW FILE (moved out of paymentV2Service so refunds can use the same rules without loading the payment service)
 * [PLAN]: Finance Hardening Plan P3-02 / P3-07.
 * [PURPOSE]: Turning a business date typed by a person into the instant that is stored, and counting days back.
 */

import { schoolDayOf } from '@shared/utils/assignment'

/**
 * The instant stored for a business date. Today keeps the real time; another day is noon in school time (10:00 UTC),
 * which is that day in every time zone from UTC-10 to UTC+13.
 */
export function paidAtInstant(day: string | undefined, now: Date): Date {
  if (!day || day === schoolDayOf(now)) return now
  return new Date(`${day}T10:00:00.000Z`)
}

/** Whole days from `day` to `today` (both YYYY-MM-DD). Positive = in the past. */
export function daysBefore(today: string, day: string): number {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000)
}
