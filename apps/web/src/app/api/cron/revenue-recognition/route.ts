/**
 * apps/web/src/app/api/cron/revenue-recognition/route.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-01 (PR-02)
 * [PURPOSE]: Run the deferred-income release by hand or from a scheduler. The daily-tasks cron runs the same job; a second
 *   call on the same school day does nothing (one run per day).
 */
import { NextResponse } from 'next/server'
import { guardCron } from '@/lib/cronAuth'
import { dailyRevenueRecognitionJob } from '@/server/jobs/revenueRecognitionJob'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  const denied = await guardCron()
  if (denied) return denied
  const result = await dailyRevenueRecognitionJob()
  return NextResponse.json({ ok: true, ran: 'revenue-recognition', ...result, ts: new Date().toISOString() })
}
