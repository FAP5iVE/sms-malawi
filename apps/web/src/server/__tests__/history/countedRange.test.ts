/**
 * Historical Continuity HC-1.1 — the words used for the dates an attendance summary counted.
 */
import { describe, expect, it } from 'vitest'
import { formatCountedRange } from '@/lib/reportFormat'

describe('formatCountedRange', () => {
  it('names the first and last day', () => {
    expect(formatCountedRange('2025-09-08', '2025-12-19')).toBe('Counted from 08 Sept 2025 to 19 Dec 2025')
  })

  it('says nothing when a date is missing', () => {
    expect(formatCountedRange(undefined, '2025-12-19')).toBeNull()
    expect(formatCountedRange('2025-09-08', '')).toBeNull()
  })
})
