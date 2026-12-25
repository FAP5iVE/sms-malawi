// @vitest-environment node
/**
 * Historical Continuity HC-1.1 — an attendance summary says which dates it counted, to students and to parents
 * (Part 6 row A2).
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/server/services/attendanceService', () => ({
  getAttendanceSummaryForTerm: async () => ({
    daysPresent: 8, daysAbsent: 1, daysLate: 1, totalDays: 10, periodStart: '2025-09-08', periodEnd: '2025-12-19',
  }),
  getTermDateRange: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { getOwnAttendanceSummary } from '@/server/services/analyticsService'
import { toAttendanceSummaryDto } from '@/server/lib/guardian/parentDto'

describe('the counted range', () => {
  it('reaches the student summary', async () => {
    await expect(getOwnAttendanceSummary('s1', '2025/2026', 1))
      .resolves.toMatchObject({ periodStart: '2025-09-08', periodEnd: '2025-12-19', attendanceRate: 90 })
  })

  it('reaches the parent summary', () => {
    expect(toAttendanceSummaryDto({ daysPresent: 8, periodStart: '2025-09-08', periodEnd: '2025-12-19' }))
      .toMatchObject({ periodStart: '2025-09-08', periodEnd: '2025-12-19' })
  })

  it('is left out of the parent summary when it is unknown', () => {
    expect(toAttendanceSummaryDto({ daysPresent: 8 })).not.toHaveProperty('periodStart')
  })
})
