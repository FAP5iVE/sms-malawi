/**
 * apps/web/src/server/lib/selfReview.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PURPOSE]: One shared separation-of-duties guard (Issue 7, authorization
 *   parity). The Approvals Hub already blocks a reviewer from deciding their
 *   OWN request (APPROVAL_SOURCE_META[*].blockSelfReview), but the original
 *   per-module endpoints (PATCH /hr/leave/requests/:id/review,
 *   /hr/loans/:id/approve, /finances/expenses/:id/approve, /payroll/runs/:id/approve,
 *   /library/fine-waivers/:id/approve, /assets/requests/:id/approve ...) are
 *   independently invocable, so the same decision could be taken there and
 *   the Hub's rule bypassed. Each of those services now calls this guard so
 *   every entry point enforces the same rule.
 *
 *   The rule applies to the super user too (matching approvals/types.ts:
 *   "alpha_admin passes every approval gate (self-review blocking still
 *   applies)").
 */
import 'server-only'
import type { Prisma } from '@prisma/client'

export class SelfReviewError extends Error {
  readonly status = 403
  constructor(what: string) {
    super(`You cannot review your own ${what}. Another authorised person must decide it.`)
    this.name = 'SelfReviewError'
  }
}

/**
 * Throws a 403 SelfReviewError when the reviewer is the person who raised /
 * prepared the item. A missing requester uid (legacy rows) is not blocked —
 * there is nothing to compare, and failing closed would strand those rows.
 */
export function assertNotSelfReview(
  requesterUid: string | null | undefined,
  actorUid: string,
  what: string,
): void {
  if (requesterUid && requesterUid === actorUid) throw new SelfReviewError(what)
}

// ─── SEGREGATION OF DUTIES [P1-10] (plan Part 5 §1.4) ────
//
// The rules are checked on the server, inside the transaction that does the
// work, against the real signed-in person: the super user is not exempt
// (SoD-15). A person is compared by Firebase uid AND by staff profile.
// New checks apply when `finance.v2.permissions` is on; assertNotSelfReview
// above applies always. Rules whose workflow a later phase builds are listed
// here so each is enforced under one identifier when it arrives.

export const SOD_RULES = {
  'SoD-01': 'The person who created an item cannot approve it.',
  'SoD-02': 'The person who recorded a payment cannot approve its reversal.',
  'SoD-03': 'A refund is requested, approved and paid by different people.',
  'SoD-04': 'The person who prepared an expense payment cannot approve it.',
  'SoD-05': 'A staff loan is requested, approved and disbursed by different people.',
  'SoD-06': 'The person who submitted or approved a payroll run cannot take the next step on it.',
  'SoD-07': 'A library fine is not waived by the person who assessed it, or received by the person who owes it.',
  'SoD-08': 'The person who recorded an advance cannot reconcile it or write it off.',
  'SoD-09': 'The person who prepared a reconciliation cannot approve it.',
  'SoD-10': 'The person who started a transfer cannot approve it.',
  'SoD-11': 'A period is not closed or reopened by the person who prepared the open work in it.',
  'SoD-12': 'The person who scanned a historical repair cannot approve it.',
  'SoD-13': 'The person who proposed an account mapping cannot approve it.',
  'SoD-14': 'Nobody approves or processes something they are the beneficiary of.',
  'SoD-15': 'The super user is not exempt from these rules.',
} as const

export type SodRule = keyof typeof SOD_RULES

export class SegregationError extends Error {
  readonly status = 403
  readonly code = 'SEGREGATION_VIOLATION'
  readonly details: { rule: SodRule }
  constructor(rule: SodRule, message?: string) {
    super(message ?? 'You cannot approve or process your own record. Ask another authorised user.')
    this.name = 'SegregationError'
    this.details = { rule }
  }
}

export interface Person {
  uid?: string | null | undefined
  staffId?: string | null | undefined
}

/** Reads staff_profiles only, so it can run on the transaction client. */
type PersonLookup = Pick<Prisma.TransactionClient, 'staffProfile'>

/** The signed-in person with their staff profile, if they have one. */
export async function resolvePerson(db: PersonLookup, uid: string): Promise<Person> {
  const profile = await db.staffProfile.findUnique({ where: { uid }, select: { id: true } })
  return { uid, staffId: profile?.id ?? null }
}

/** True when either identifier matches. Missing identifiers never match. */
export function isSamePerson(a: Person, b: Person): boolean {
  return Boolean((a.uid && b.uid && a.uid === b.uid) || (a.staffId && b.staffId && a.staffId === b.staffId))
}

/** Throws a 403 SEGREGATION_VIOLATION when `actor` is the person `other` describes. */
export function assertSegregation(rule: SodRule, actor: Person, other: Person, message?: string): void {
  if (isSamePerson(actor, other)) throw new SegregationError(rule, message)
}
