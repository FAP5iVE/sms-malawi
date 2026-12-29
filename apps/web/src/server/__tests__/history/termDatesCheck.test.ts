// @vitest-environment node
/**
 * Historical Continuity HC-1.1 — IC-18 (attendance in a year whose term dates were never entered) and the
 * retention rule for the academic_terms table.
 */
import { describe, expect, it, vi } from 'vitest'
import { historyIntegrityChecks } from '@/server/services/history/integrityChecks'
import { retentionContribution } from '@/server/services/history/retention'
import type { HistoryDb } from '@/server/services/history/contracts'

const db = (attendanceDays: string[], enteredYears: string[]) => ({
  attendance: { groupBy: vi.fn(async () => attendanceDays.map((d) => ({ date: new Date(`${d}T00:00:00.000Z`) }))) },
  academicPolicyRevision: { count: async () => 0 },
  termResultRevision: { count: async () => 0, findMany: async () => [] },
  studentDocument: { count: async () => 0, findMany: async () => [] },
  studentIdentityRevision: { count: async () => 0, findMany: async () => [] },
  attendanceCorrection: { count: async () => 0 },
  studentSupportNeed: { count: async () => 0 },
  academicTerm: {
    findMany: vi.fn(async () => enteredYears.map((academicYear) => ({ academicYear }))),
    count: vi.fn(async () => enteredYears.length),
  },
}) as unknown as HistoryDb

const ic18 = () => historyIntegrityChecks.find((c) => c.code === 'IC-18')!

describe('IC-18 term dates not entered', () => {
  it('is registered as a medium check', () => {
    expect(ic18()).toMatchObject({ severity: 'medium', title: 'Attendance in a year with no term dates' })
  })

  it('reports each academic year that has attendance and no term rows', async () => {
    // September starts the academic year, so 5 May 2025 belongs to 2024/2025.
    await expect(ic18().run(db(['2025-05-05', '2025-09-10', '2026-02-02', '2026-09-07'], ['2025/2026'])))
      .resolves.toEqual({ count: 2, sampleIds: ['2024/2025', '2026/2027'] })
  })

  it('reports nothing when every year with attendance has dates', async () => {
    await expect(ic18().run(db(['2025-09-10'], ['2025/2026']))).resolves.toEqual({ count: 0, sampleIds: [] })
  })
})

describe('retention', () => {
  it('declares term dates as school configuration that is kept', async () => {
    await expect(retentionContribution(db([], ['2025/2026', '2025/2026', '2025/2026']))).resolves.toContainEqual(
      { table: 'academic_terms', rule: 'school configuration: kept', eligibleCount: 0, totalCount: 3 },
    )
  })
})
