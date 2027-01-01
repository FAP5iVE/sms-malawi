/**
 * packages/shared/utils/reportCard.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360, owner decision of 30 Dec 2026: an unreleased report card carries no validation stamp.
 * [PURPOSE]: The one rule the printed PDF and the on-screen preview share. A card with nothing on it to validate is
 *   unreleased too, although it is not marked provisional.
 */
export function showsValidationStamp(
  card: { provisional?: boolean; subjects: readonly unknown[]; manebResult?: unknown },
): boolean {
  return !card.provisional && (card.subjects.length > 0 || card.manebResult !== undefined)
}
