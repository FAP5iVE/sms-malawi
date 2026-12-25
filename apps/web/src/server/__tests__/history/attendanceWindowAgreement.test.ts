// @vitest-environment node
/**
 * Historical Continuity HC-1.1 — every attendance figure for a term counts the same days: student summaries and
 * report cards, the student dashboard, school and class reports, at-risk lists and risk flags.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ windows: [] as string[] }))

vi.mock('@/lib/prisma', () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
  const entered: Record<string, [string, string]> = {
    '2025/2026#1': ['2025-09-08', '2025-12-19'],
    '2024/2025#3': ['2025-05-12', '2025-08-01'],
  }
  const some: Record<string, unknown[]> = {
    class: [{ id: 'c1', name: '1A', form: 1, _count: { students: 1 } }],
    student: [{ id: 's1', firstName: 'A', lastName: 'B', classId: 'c1', class: { name: '1A', form: 1 } }],
  }
  const answer = (model: string, method: string, args?: { where?: Record<string, unknown> }): unknown => {
    if (model === 'academicTerm') {
      const key = args?.where?.['academicYear_term'] as { academicYear: string; term: number }
      const hit = entered[`${key.academicYear}#${key.term}`]
      return hit ? { startDate: day(hit[0]), endDate: day(hit[1]) } : null
    }
    if (model === 'attendance') {
      const date = args?.where?.['date'] as { gte: Date; lte: Date } | undefined
      if (date) h.windows.push(`${date.gte.toISOString().slice(0, 10)}..${date.lte.toISOString().slice(0, 10)}`)
      return []
    }
    if (method === 'findMany') return some[model] ?? []
    if (method === 'groupBy') return []
    if (method === 'count') return 0
    if (method === 'aggregate') return { _sum: {}, _avg: {}, _count: 0, _max: {}, _min: {} }
    return null
  }
  const prisma: unknown = new Proxy({}, {
    get: (_t, model: string) => model === '$transaction'
      ? async (work: Promise<unknown>[] | ((tx: unknown) => unknown)) => (Array.isArray(work) ? Promise.all(work) : work(prisma))
      : new Proxy({}, {
      // No `then`, or awaiting a model would wait for ever.
      get: (_m, method: string) => method === 'then' ? undefined : async (args?: { where?: Record<string, unknown> }) => answer(model, method, args),
    }),
  })
  return { prisma }
})

// Settings, grading scales and teaching assignments are not what is being tested here.
vi.mock('@/server/services/settingsService', () => ({ get: async () => '' }))
vi.mock('@/server/services/gradeService', () => ({
  getPassMarkThreshold: async () => 35, getPassingGrades: async () => [], isPassingClassification: () => true, isDistinctionGrade: () => false,
}))
vi.mock('@/server/services/classService', () => ({ getTeacherSubjectAssignments: async () => [] }))
vi.mock('@/lib/redis', () => ({ getRedis: () => null }))

import { getSchoolAttendanceSummary } from '@/server/services/analyticsService'
import { getStudentAttention } from '@/server/services/analytics/academicAnalytics'
import { getAttendanceReport } from '@/server/services/analytics/attendanceAnalytics'
import { getStudentAttendance } from '@/server/services/analytics/studentAnalytics'
import { getAttendanceSummaryForTerm } from '@/server/services/attendanceService'
import { assessStudents } from '@/server/services/riskService'

const THIS_TERM = '2025-09-08..2025-12-19'
const PREVIOUS_TERM = '2025-05-12..2025-08-01'

beforeEach(() => { h.windows = [] })

describe('one term, one set of days', () => {
  it.each([
    ['report card and student summary', () => getAttendanceSummaryForTerm('s1', '2025/2026', 1)],
    ['student dashboard', () => getStudentAttendance('s1', '2025/2026', 1)],
    ['school summary', () => getSchoolAttendanceSummary('2025/2026', 1)],
    ['teacher at-risk list', () => getStudentAttention('t1', '2025/2026', 1)],
    ['risk flags', () => assessStudents(['s1'], { academicYear: '2025/2026', term: 1 })],
  ])('%s counts the entered dates', async (_name, run) => {
    await run()
    expect(h.windows.length).toBeGreaterThan(0)
    expect([...new Set(h.windows)]).toEqual([THIS_TERM])
  })

  it('attendance report counts the entered dates, for this term and the one before', async () => {
    await getAttendanceReport('2025/2026', 1, { kind: 'school' })
    expect([...new Set(h.windows)].sort()).toEqual([PREVIOUS_TERM, THIS_TERM])
  })
})
