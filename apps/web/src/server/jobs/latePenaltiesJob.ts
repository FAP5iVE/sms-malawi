import { applyLatePenalties } from '@/server/services/feeService'
import { runJobOnce } from '@/server/lib/financialUnitOfWork'
import { todayInSchool } from '@shared/utils/assignment'
import { logger } from '@/lib/logger'

// [P1-08] One run per school day: the daily-tasks cron and the single-task route share this lock, so a second call
// the same day does nothing. A run that fails gives its claim back and can be started again.
export async function dailyLatePenaltiesJob(): Promise<{ count: number; skipped?: boolean }> {
  const outcome = await runJobOnce('late-penalties', todayInSchool(), async () => ({ count: await applyLatePenalties() }))
  if (!outcome.ran) {
    logger.info({ event: 'late_penalties.skipped', reason: 'already run or running today' })
    return { count: 0, skipped: true }
  }
  return outcome.result
}