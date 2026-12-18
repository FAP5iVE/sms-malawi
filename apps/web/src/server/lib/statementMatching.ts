/**
 * apps/web/src/server/lib/statementMatching.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-02 (Part 4 §11.3; A2-MC-01).
 * [PURPOSE]: Which recorded movement a statement line is, with no database. In the order the plan gives:
 *   1. the same reference and the same amount;
 *   2. the same amount and direction within a few days;
 *   3. otherwise ranked suggestions for a person to choose from.
 * [WHY NEW]: pure rules that decide what gets verified without a person looking, so they are tested on their own.
 *
 * A line is matched without a person only when exactly one movement fits it AND it is the only line that movement fits.
 * Amounts are whole tambala with a sign: plus is money into the account, minus is money out.
 */
import 'server-only'

export interface MatchableLine {
  id: string
  date: string
  cents: number
  reference: string | null
  description: string
}

export interface MatchableMovement {
  id: string
  date: string
  /** What no statement line accounts for yet, with its sign. */
  cents: number
  references: readonly string[]
  /** The movement was undone, or it is the undoing of another: never matched on amount alone. */
  reversalPair: boolean
}

export type SuggestionReason = 'REFERENCE' | 'REFERENCE_IN_DESCRIPTION' | 'AMOUNT_AND_DATE' | 'AMOUNT'

export interface Suggestion {
  movementId: string
  score: number
  reason: SuggestionReason
}

/** A reference shorter than this turns up inside ordinary words and numbers, so it is not looked for in a description. */
const MIN_EMBEDDED_REFERENCE = 6

export function daysApart(a: string, b: string): number {
  return Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000))
}

const lettersAndDigits = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '')

function sameReference(line: MatchableLine, movement: MatchableMovement): boolean {
  return line.reference !== null && movement.references.includes(line.reference)
}

/** Both carry a reference and none agrees: they may still be the same money, but a person has to say so. */
function referencesDisagree(line: MatchableLine, movement: MatchableMovement): boolean {
  return line.reference !== null && movement.references.length > 0 && !movement.references.includes(line.reference)
}

export function suggestionsFor(
  line: MatchableLine,
  movements: readonly MatchableMovement[],
  windowDays: number,
  limit = 5,
): Suggestion[] {
  const description = lettersAndDigits(line.description)
  const ranked: Array<Suggestion & { apart: number }> = []
  for (const movement of movements) {
    if (movement.cents === 0 || Math.sign(movement.cents) !== Math.sign(line.cents)) continue
    const apart = daysApart(line.date, movement.date)
    let found: Omit<Suggestion, 'movementId'> | null = null
    if (sameReference(line, movement)) found = { score: movement.cents === line.cents ? 110 : 100, reason: 'REFERENCE' }
    else if (movement.references.some((ref) => ref.length >= MIN_EMBEDDED_REFERENCE && description.includes(ref))) {
      found = { score: movement.cents === line.cents ? 90 : 80, reason: 'REFERENCE_IN_DESCRIPTION' }
    } else if (movement.cents === line.cents) {
      found = apart <= windowDays
        ? { score: 60 - Math.min(apart, 29), reason: 'AMOUNT_AND_DATE' }
        : { score: 30, reason: 'AMOUNT' }
    }
    if (found) ranked.push({ movementId: movement.id, ...found, apart })
  }
  ranked.sort((a, b) => b.score - a.score || a.apart - b.apart || a.movementId.localeCompare(b.movementId))
  return ranked.slice(0, limit).map(({ movementId, score, reason }) => ({ movementId, score, reason }))
}

/** Which lines have anything to suggest, without ranking every movement against every line. */
export function linesWithSuggestions(
  lines: readonly MatchableLine[],
  movements: readonly MatchableMovement[],
): Set<string> {
  const amounts = new Set<number>()
  const references = new Set<string>()
  const embedded = { in: new Set<string>(), out: new Set<string>() }
  for (const movement of movements) {
    if (movement.cents === 0) continue
    const side = movement.cents > 0 ? 'in' : 'out'
    amounts.add(movement.cents)
    for (const reference of movement.references) {
      references.add(`${side}:${reference}`)
      if (reference.length >= MIN_EMBEDDED_REFERENCE) embedded[side].add(reference)
    }
  }
  const found = new Set<string>()
  for (const line of lines) {
    const side = line.cents > 0 ? 'in' : 'out'
    if (amounts.has(line.cents) || (line.reference !== null && references.has(`${side}:${line.reference}`))) {
      found.add(line.id)
      continue
    }
    const description = lettersAndDigits(line.description)
    if (description && [...embedded[side]].some((reference) => description.includes(reference))) found.add(line.id)
  }
  return found
}

export interface AutoMatch {
  lineId: string
  movementId: string
}

/** Pairs that are unambiguous both ways under one rule. */
function uniquePairs(
  lines: readonly MatchableLine[],
  movements: readonly MatchableMovement[],
  fits: (line: MatchableLine, movement: MatchableMovement) => boolean,
): AutoMatch[] {
  const byCents = new Map<number, MatchableMovement[]>()
  for (const movement of movements) {
    const list = byCents.get(movement.cents)
    if (list) list.push(movement)
    else byCents.set(movement.cents, [movement])
  }
  const only = new Map<string, string>() // line → its one movement
  const claims = new Map<string, number>() // movement → how many lines it fits
  for (const line of lines) {
    const candidates = (byCents.get(line.cents) ?? []).filter((movement) => fits(line, movement))
    for (const movement of candidates) claims.set(movement.id, (claims.get(movement.id) ?? 0) + 1)
    if (candidates.length === 1) only.set(line.id, (candidates[0] as MatchableMovement).id)
  }
  return [...only].filter(([, movementId]) => claims.get(movementId) === 1).map(([lineId, movementId]) => ({ lineId, movementId }))
}

export function autoMatch(
  lines: readonly MatchableLine[],
  movements: readonly MatchableMovement[],
  windowDays: number,
): AutoMatch[] {
  const byReference = uniquePairs(lines, movements, sameReference)
  const usedLines = new Set(byReference.map((pair) => pair.lineId))
  const usedMovements = new Set(byReference.map((pair) => pair.movementId))
  const byAmount = uniquePairs(
    lines.filter((line) => !usedLines.has(line.id)),
    movements.filter((movement) => !usedMovements.has(movement.id)),
    (line, movement) =>
      !movement.reversalPair && !referencesDisagree(line, movement) && daysApart(line.date, movement.date) <= windowDays,
  )
  return [...byReference, ...byAmount]
}
