/**
 * apps/web/src/server/services/history/integrityChecks.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.1; contract C2.
 * [PURPOSE]: IC-15 to IC-18. Each check is added by the task that creates the table it reads; INT-3 adapts this list
 *   to Student 360's Data checks page.
 */
import 'server-only'
import type { IntegrityCheck } from './contracts'

export const historyIntegrityChecks: IntegrityCheck[] = []
