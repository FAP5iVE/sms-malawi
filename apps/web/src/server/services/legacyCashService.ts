/**
 * apps/web/src/server/services/legacyCashService.ts
 *
 * [CHANGE TYPE]: NEW FILE (read by the RB-10 planner, by the apply step and by the opening-balance rules; kept apart so
 *   that openingBalanceService does not import the repair planners).
 * [PLAN]: Finance Hardening Plan P9-05 (PR-29, D-14, Part 6 §5.3 RB-10).
 * [PURPOSE]: How much money may be moved out of legacy cash (account 1000) into one payment account, and why not.
 *   Legacy cash is money the old code never put on a real account. It moves only on a statement or cash count, and every
 *   rule here exists so that the same money is never counted twice. This file only READS.
 */
import 'server-only'
import type { Prisma } from '@prisma/client'
import { gt, money, ZERO } from '@/lib/money'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { endOfSchoolDay, schoolDayOf, todayInSchool } from '@shared/utils/assignment'

export const LEGACY_CASH_SOURCE = 'LEGACY_CASH'

/** One attested figure per account and statement day. A reversed batch frees it again. */
export const legacyMoveId = (financialAccountId: string, asOfDate: string) => `${financialAccountId}:${asOfDate}`

export interface MovableCash {
  account: { id: string; displayName: string; ledgerAccountId: string; ledgerCode: string }
  legacyCode: string
  /** The most that may be moved on this date, as decimal text; '0.00' or less means nothing. */
  movable: string
}

/** Why nothing may be moved; the message is for the person who attested it. */
export class LegacyCashRefused extends Error {
  override name = 'LegacyCashRefused'
}

type Db = Pick<Prisma.TransactionClient, 'financialAccount' | 'journalLine' | 'reconciliation' | 'accountMapping'>

/**
 * Debits less credits of an account over everything posted. With a day, what it held at the end of that day as the books
 * now stand: a reversal is dated when it is made, so an entry reversed since (and its reversal) is left out. Otherwise a
 * move that was reversed would still be missing from the past day, and the money could not be moved again.
 */
export async function ledgerBalance(
  db: Pick<Prisma.TransactionClient, 'journalLine'>, code: string, through?: string,
): Promise<string> {
  const held = await db.journalLine.aggregate({
    where: {
      account: { code },
      journalEntry: {
        isPosted: true,
        ...(through ? { entryDate: { lte: endOfSchoolDay(through) }, reversedAt: null, reversalOfId: null } : {}),
      },
    },
    _sum: { debit: true, credit: true },
  })
  return money(held._sum.debit ?? 0).minus(money(held._sum.credit ?? 0)).toFixed(2)
}

export async function movableLegacyCash(
  db: Db, financialAccountId: string, asOfDate: string, now: Date = new Date(),
): Promise<MovableCash> {
  const account = await db.financialAccount.findUnique({
    where: { id: financialAccountId },
    select: {
      id: true, displayName: true, status: true, currency: true, openingBalanceDate: true, ledgerAccountId: true,
      ledgerAccount: { select: { code: true } },
    },
  })
  if (!account) throw new LegacyCashRefused('That payment account does not exist.')
  const name = account.displayName
  const legacyCode = await createMappingResolver(db).code('ASSET.LEGACY_CASH')
  if (account.status !== 'ACTIVE') throw new LegacyCashRefused(`${name} is not an active account.`)
  if (account.currency !== 'MWK') throw new LegacyCashRefused(`${name} is not an MWK account.`)
  if (account.ledgerAccount.code === legacyCode) throw new LegacyCashRefused(`${name} is the legacy cash account itself.`)
  if (asOfDate > todayInSchool(now)) throw new LegacyCashRefused(`${asOfDate} is in the future.`)

  const opened = account.openingBalanceDate ? schoolDayOf(account.openingBalanceDate) : null
  if (opened && asOfDate <= opened) {
    throw new LegacyCashRefused(
      `${name} has an opening balance on ${opened}, which already holds what it had then. Use a later date.`,
    )
  }
  const signed = await db.reconciliation.findFirst({
    where: {
      financialAccountId, status: { in: ['IN_REVIEW', 'LOCKED'] },
      periodEnd: { gte: new Date(`${asOfDate}T00:00:00.000Z`) },
    },
    select: { reconciliationNumber: true },
  })
  if (signed) {
    throw new LegacyCashRefused(
      `${name} has reconciliation ${signed.reconciliationNumber} covering ${asOfDate}. Use a later date, or reopen it first.`,
    )
  }

  // What legacy cash held on that day, what it holds today, and (for an opened account) what arrived since it opened.
  const limits = [await ledgerBalance(db, legacyCode, asOfDate), await ledgerBalance(db, legacyCode)]
  if (opened) limits.push(money(limits[0]!).minus(money(await ledgerBalance(db, legacyCode, opened))).toFixed(2))
  const movable = limits.reduce((least, next) => (gt(least, next) ? next : least))
  return {
    account: { id: account.id, displayName: name, ledgerAccountId: account.ledgerAccountId, ledgerCode: account.ledgerAccount.code },
    legacyCode,
    movable: gt(movable, ZERO) ? movable : '0.00',
  }
}
