/**
 * apps/web/src/server/services/cutoverState.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-04.
 * [PURPOSE]: The one question the rest of the system asks about the accrual cutover. On its own so that services the
 *   cutover itself uses can ask it too.
 */
import 'server-only'
import type { Prisma } from '@prisma/client'
import { schoolDayOf } from '@shared/utils/assignment'

export interface StandingCutover {
  id: string
  batchNumber: number
  cutoverDate: string
  appliedAt: Date
}

/** The cutover that is applied and not reversed, if there is one. */
export async function standingCutover(db: Pick<Prisma.TransactionClient, 'repairBatch'>): Promise<StandingCutover | null> {
  const batch = await db.repairBatch.findFirst({
    where: { repairClass: 'CUTOVER', status: 'APPLIED' }, select: { id: true, batchNumber: true, cutoverDate: true, appliedAt: true },
  })
  return batch ? { id: batch.id, batchNumber: batch.batchNumber, cutoverDate: schoolDayOf(batch.cutoverDate!), appliedAt: batch.appliedAt! } : null
}
