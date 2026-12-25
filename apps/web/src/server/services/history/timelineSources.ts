/**
 * apps/web/src/server/services/history/timelineSources.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.1; contract C1.
 * [PURPOSE]: The timeline sources HC offers Student 360. Each capture task (HC-1, HC-2) adds its source here; INT-1
 *   appends this list to Student 360's. Nothing reads it before then.
 */
import 'server-only'
import type { TimelineSource } from './contracts'

export const historyTimelineSources: TimelineSource[] = []
