/**
 * apps/web/src/server/services/history/retention.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.1; contract C3.
 * [PURPOSE]: Which Student 360 retention rule each HC table follows, for INT-6 to feed into the retention review.
 *   It only counts; nothing here (or anywhere in either plan) deletes. No HC table exists yet, so there are no rows.
 */
import 'server-only'
import type { RetentionContribution } from './contracts'

export const retentionContribution: RetentionContribution = async () => []
