/**
 * apps/web/src/server/services/accrualRestatement.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-04 (follow-on of the accrual cutover).
 * [PURPOSE]: Money taken before the cutover went straight to income. Reversing such a receipt afterwards mirrors that old
 *   entry, which takes the money back out of income and leaves the books without the amount that is owed again. This
 *   posts the difference: what the reversal puts back on the person's account (a receivable, or the student credit that
 *   goes away), against the same income accounts the old entry used.
 *
 *   For a receipt taken under accrual the old entry already names those accounts, so there is no difference and nothing
 *   is posted.
 */
import 'server-only'
import type { PartyType } from '@prisma/client'
import { allocate, gt, lt, min, money, sub, sum, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import { FinancialError, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'

export interface RestatementLeg {
  /** The balance-sheet account the reversed money belongs back on. */
  accountCode: string
  amount: MoneyLike
  description: string
}

export interface Restatement {
  /** The journal entry of the receipt being reversed. */
  journalEntryId: string
  legs: RestatementLeg[]
  sourceType: 'PAYMENT' | 'LIBRARY_FINE'
  sourceId: string
  eventKey: string
  reference: string
  party: { partyType?: PartyType; partyId?: string }
  actorUid: string
  actorRole?: string
  now: Date
}

/** Returns true when something had to be posted. */
export async function restateReversedReceipt(tx: FinancialTx, input: Restatement): Promise<boolean> {
  const original = await tx.journalLine.findMany({
    where: { journalEntryId: input.journalEntryId, credit: { gt: 0 } },
    select: { credit: true, account: { select: { code: true } } },
    orderBy: { id: 'asc' },
  })
  const short = input.legs.map((leg) => {
    const carried = sum(original.filter((l) => l.account.code === leg.accountCode).map((l) => l.credit ?? ZERO))
    const missing = sub(leg.amount, min(money(leg.amount), carried))
    return { ...leg, amount: missing }
  }).filter((leg) => gt(leg.amount, ZERO))
  if (short.length === 0) return false

  const total = sum(short.map((l) => l.amount))
  const balanceSheet = new Set(input.legs.map((l) => l.accountCode))
  const income = original.filter((l) => !balanceSheet.has(l.account.code))
  if (income.length === 0 || lt(sum(income.map((l) => l.credit ?? ZERO)), total)) {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      'The ledger entry of this receipt does not show where the money went, so it cannot be reversed here. Ask Finance to check it.',
    )
  }
  const shares = allocate(total, income.map((l) => l.credit ?? ZERO))

  await financialRegister.recordAndPost(tx, {
    type: 'ACCRUAL_TRANSITION', sourceType: input.sourceType, sourceId: input.sourceId, eventKey: input.eventKey,
    direction: 'NONE', amount: total, occurredAt: input.now, actorUid: input.actorUid, actorRole: input.actorRole,
    approvedByUid: input.actorUid, ...input.party,
  }, {
    reference: input.reference,
    description: `Owed again after ${input.reference}: the receipt was taken before accrual`,
    entryKind: 'TRANSITION',
    lines: [
      ...short.map((l) => ({ accountCode: l.accountCode, debit: toNumber(l.amount), ...input.party, description: l.description })),
      ...income.map((l, i) => ({ account: l.account.code, share: shares[i] ?? ZERO }))
        .filter((l) => gt(l.share, ZERO))
        .map((l) => ({ accountCode: l.account, credit: toNumber(l.share), description: 'Income restated' })),
    ],
  })
  return true
}
