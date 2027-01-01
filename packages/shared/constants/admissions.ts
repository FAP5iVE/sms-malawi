/**
 * [CHANGE TYPE]: NEW FILE
 * [FILE]: packages/shared/constants/admissions.ts
 * [R-PHASE]: R16 — Constants Centralization (Phase 10B Plan)
 * [PURPOSE]: Admissions-domain reference data. GUARDIAN_RELATIONSHIPS is moved
 *   verbatim from apply/page.tsx (kept separate from malawi/ because
 *   guardian-relationship categories are admissions-domain data, not a
 *   Malawi-regional fact).
 * [DEPENDS ON]: @shared/types/api (types only)
 */
import type { ApiDuplicateMatch } from '@shared/types/api'

// ─── GUARDIAN RELATIONSHIPS ──────────────────────────────
export const GUARDIAN_RELATIONSHIPS = [
  'Father',
  'Mother',
  'Guardian',
  'Uncle',
  'Aunt',
  'Grandparent',
  'Elder Sibling',
  'Other Relative',
  'Other',
] as const

export type GuardianRelationship = (typeof GUARDIAN_RELATIONSHIPS)[number]

// ─── RETURNEES AND DUPLICATE PEOPLE (Student 360 SIS-3, D-07) ────────────
// The server and both screens (admitting an applicant, adding a student) read the same rules from here.

/** Typed by a person who creates a second record although an existing one matched. */
export const CREATE_NEW_CONFIRMATION = 'CREATE NEW'

/** Shortest reason accepted for reactivating a record or for creating another one. */
export const DUPLICATE_REASON_MIN = 5

/**
 * What may be done about the records that match a person.
 *  - blockedBy: an NRB number identifies one person, so a match on a student who has not left stops everything.
 *  - canCreateNew: never after an NRB match, because the new record could not keep the number.
 *  - reactivatable: students who left, unless their NRB number says they are someone else. When the NRB
 *    number matches a record, only that record: no other could take the number.
 */
export function duplicateOptions<T extends Pick<ApiDuplicateMatch, 'status' | 'matchedOn' | 'nrbDiffers'>>(
  matches: readonly T[],
): { blockedBy: T | null; canCreateNew: boolean; reactivatable: T[] } {
  const nrbMatches = matches.filter((m) => m.matchedOn.includes('NRB'))
  const blockedBy = nrbMatches.find((m) => m.status !== 'ARCHIVED') ?? null
  return {
    blockedBy,
    canCreateNew: nrbMatches.length === 0,
    reactivatable: blockedBy
      ? []
      : (nrbMatches.length > 0 ? nrbMatches : matches).filter((m) => m.status === 'ARCHIVED' && !m.nrbDiffers),
  }
}
