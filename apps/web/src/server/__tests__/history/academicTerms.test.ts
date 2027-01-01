// @vitest-environment node
/**
 * Historical Continuity HC-1.1 — the term calendar for each academic year: what is in effect,
 * what may be saved, and which date range an attendance summary counts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface TermRow { id: string; academicYear: string; term: number; startDate: Date; endDate: Date }

const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  audit: [] as unknown[],
  failCommitWith: null as string | null,
  isolation: undefined as string | undefined,
  attendance: [] as Array<{ studentId: string; date: Date; status: string }>,
}))

vi.mock('@/lib/prisma', () => {
  const rows = () => state.rows as TermRow[]
  const academicTerm = {
    findMany: async ({ where }: { where: { academicYear: string } }) =>
      rows().filter((r) => r.academicYear === where.academicYear).sort((a, b) => a.term - b.term),
    findUnique: async ({ where }: { where: { academicYear_term: { academicYear: string; term: number } } }) =>
      rows().find((r) => r.academicYear === where.academicYear_term.academicYear && r.term === where.academicYear_term.term) ?? null,
    deleteMany: async ({ where }: { where: { academicYear: string; term?: { notIn: number[] } } }) => {
      state.rows = rows().filter((r) => r.academicYear !== where.academicYear || (where.term?.notIn.includes(r.term) ?? false))
      return { count: 0 }
    },
    upsert: async ({ where, create, update }: {
      where: { academicYear_term: { academicYear: string; term: number } }
      create: Omit<TermRow, 'id'>
      update: Partial<TermRow>
    }) => {
      const found = rows().find((r) => r.academicYear === where.academicYear_term.academicYear && r.term === where.academicYear_term.term)
      if (found) return Object.assign(found, update)
      const row = { id: `t${rows().length + 1}`, ...create }
      state.rows.push(row)
      return row
    },
  }
  const prisma = {
    academicTerm,
    attendance: {
      // The per-student total counts one mark per day (SIS-1.6), so it reads the rows.
      findMany: async ({ where }: { where: { studentId: string; date: { gte: Date; lte: Date } } }) =>
        state.attendance.filter((a) => a.studentId === where.studentId && a.date >= where.date.gte && a.date <= where.date.lte),
      groupBy: async ({ where }: { where: { studentId: string; date: { gte: Date; lte: Date } } }) => {
        const hit = state.attendance.filter((a) => a.studentId === where.studentId && a.date >= where.date.gte && a.date <= where.date.lte)
        return [...new Set(hit.map((a) => a.status))].map((status) => ({ status, _count: { _all: hit.filter((a) => a.status === status).length } }))
      },
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>, options?: { isolationLevel?: string }) => {
      state.isolation = options?.isolationLevel
      const out = await fn(prisma)
      if (state.failCommitWith) throw Object.assign(new Error('commit failed'), { code: state.failCommitWith })
      return out
    },
  }
  return { prisma }
})

vi.mock('@/server/services/auditService', () => ({
  log: async (entry: unknown) => { state.audit.push(entry) },
}))

import { AcademicTermsSaveSchema } from '@shared/schemas/history'
import { getTermCalendar, saveTermCalendar } from '@/server/services/history/academicTerms'
import { getAttendanceSummaryForTerm } from '@/server/services/attendanceService'

const actor = { uid: 'u1', role: 'admin' }
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
const row = (term: number, start: string, end: string, academicYear = '2025/2026'): TermRow =>
  ({ id: `r${term}-${academicYear}`, academicYear, term, startDate: day(start), endDate: day(end) })
const input = <T extends number>(term: T, startDate: string, endDate: string) => ({ term, startDate, endDate })
const parse = (terms: unknown[], academicYear = '2025/2026') => AcademicTermsSaveSchema.safeParse({ academicYear, terms, expected: [] })
const problems = (terms: unknown[], academicYear?: string) => {
  const r = parse(terms, academicYear)
  return r.success ? [] : r.error.issues.map((i) => i.message)
}

beforeEach(() => {
  state.rows = []
  state.audit = []
  state.attendance = []
  state.failCommitWith = null
  state.isolation = undefined
})

describe('what may be saved', () => {
  it('accepts three terms in order', () => {
    expect(problems([
      input(1, '2025-09-08', '2025-12-19'),
      input(2, '2026-01-05', '2026-04-03'),
      input(3, '2026-04-27', '2026-07-31'),
    ])).toEqual([])
  })

  it('accepts an empty list, which returns the year to the default dates', () => {
    expect(problems([])).toEqual([])
  })

  it('rejects a term that ends on or before the day it starts', () => {
    expect(problems([input(1, '2025-09-08', '2025-09-08')])).toEqual(['Term 1 must end after it starts.'])
  })

  it('rejects two entered terms that overlap', () => {
    expect(problems([input(1, '2025-09-01', '2026-01-20'), input(2, '2026-01-20', '2026-04-10')]))
      .toEqual(['Term 2 must start after Term 1 ends (20 Jan 2026).'])
  })

  it('rejects an entered term that overlaps a term still on default dates', () => {
    // Term 2 defaults to 10 January, so a Term 1 running to 20 January would count those days twice.
    expect(problems([input(1, '2025-09-01', '2026-01-20')]))
      .toEqual(['Term 2 (default dates) must start after Term 1 ends (20 Jan 2026). Enter Term 2 as well.'])
  })

  it('rejects a term number other than 1, 2 or 3', () => {
    expect(parse([input(4, '2026-05-01', '2026-06-01')]).success).toBe(false)
  })

  it('rejects the same term twice', () => {
    expect(problems([input(1, '2025-09-01', '2025-10-01'), input(1, '2025-10-02', '2025-12-01')]))
      .toContain('Term 1 is listed more than once.')
  })

  it('rejects a date that does not exist', () => {
    expect(parse([input(2, '2026-02-30', '2026-04-03')]).success).toBe(false)
  })

  it('rejects a date outside the two calendar years of the academic year', () => {
    expect(problems([input(3, '2062-04-27', '2062-07-31')]))
      .toContain('Term 3 dates must fall in 2025 or 2026.')
  })

  it('rejects an academic year that is not two consecutive years', () => {
    expect(parse([], '2025/2027').success).toBe(false)
    expect(parse([], '2025-2026').success).toBe(false)
  })
})

describe('getTermCalendar', () => {
  it('shows the default dates for a year with nothing entered', async () => {
    const calendar = await getTermCalendar('2025/2026')
    expect(calendar.terms.map((t) => [t.term, t.startDate, t.endDate, t.source])).toEqual([
      [1, '2025-09-01', '2025-12-15', 'default'],
      [2, '2026-01-10', '2026-04-15', 'default'],
      [3, '2026-05-05', '2026-07-25', 'default'],
    ])
  })

  it('shows entered terms beside the defaults for the rest', async () => {
    state.rows = [row(2, '2026-01-05', '2026-04-03'), row(1, '2024-09-02', '2024-12-13', '2024/2025')]
    const calendar = await getTermCalendar('2025/2026')
    expect(calendar.terms.map((t) => [t.startDate, t.source])).toEqual([
      ['2025-09-01', 'default'], ['2026-01-05', 'entered'], ['2026-05-05', 'default'],
    ])
    expect(calendar.terms[1]).toMatchObject({ defaultStartDate: '2026-01-10', defaultEndDate: '2026-04-15' })
  })
})

describe('saveTermCalendar', () => {
  it('stores the entered terms and audits before and after in one serializable transaction', async () => {
    const saved = await saveTermCalendar({ academicYear: '2025/2026', terms: [input(1, '2025-09-08', '2025-12-19')], expected: [] }, actor)

    expect(saved.terms[0]).toMatchObject({ startDate: '2025-09-08', endDate: '2025-12-19', source: 'entered' })
    expect(state.isolation).toBe('Serializable')
    expect(state.audit).toEqual([{
      action: 'academic_terms.updated',
      entityType: 'AcademicTerm',
      entityId: '2025/2026',
      actorUid: 'u1',
      actorRole: 'admin',
      metadata: { before: { terms: [] }, after: { terms: [input(1, '2025-09-08', '2025-12-19')] } },
    }])
  })

  it('edits a term in place and removes the ones left out', async () => {
    state.rows = [row(1, '2025-09-08', '2025-12-19'), row(2, '2026-01-05', '2026-04-03')]
    const expected = [input(1, '2025-09-08', '2025-12-19'), input(2, '2026-01-05', '2026-04-03')]
    await saveTermCalendar({ academicYear: '2025/2026', terms: [input(1, '2025-09-09', '2025-12-19')], expected }, actor)
    expect((state.rows as TermRow[]).map((r) => [r.id, r.term, r.startDate.toISOString().slice(0, 10)]))
      .toEqual([['r1-2025/2026', 1, '2025-09-09']])
  })

  it('leaves other years alone', async () => {
    state.rows = [row(1, '2024-09-02', '2024-12-13', '2024/2025')]
    await saveTermCalendar({ academicYear: '2025/2026', terms: [], expected: [] }, actor)
    expect(state.rows).toHaveLength(1)
  })

  it('writes no audit entry when nothing changed', async () => {
    state.rows = [row(1, '2025-09-08', '2025-12-19')]
    await saveTermCalendar({ academicYear: '2025/2026', terms: [input(1, '2025-09-08', '2025-12-19')], expected: [] }, actor)
    expect(state.audit).toEqual([])
  })

  it.each(['P2034', 'P2002'])('answers 409 when another save got there first (%s)', async (code) => {
    state.failCommitWith = code
    await expect(saveTermCalendar({ academicYear: '2025/2026', terms: [], expected: [] }, actor))
      .rejects.toMatchObject({ status: 409 })
  })
})

describe('saving beside other years and other people', () => {
  const save = (terms: ReturnType<typeof input<1 | 2 | 3>>[], expected: ReturnType<typeof input<1 | 2 | 3>>[] = []) =>
    saveTermCalendar({ academicYear: '2025/2026', terms, expected }, actor)

  it('rejects a Term 1 that reaches back into the year before', async () => {
    // A mistyped year: January 2025 instead of September 2025.
    await expect(save([input(1, '2025-01-08', '2025-12-19')])).rejects.toMatchObject({
      status: 400,
      message: 'Term 1 of 2025/2026 must start after Term 3 of 2024/2025 ends (25 Jul 2025).',
    })
    expect(state.rows).toHaveLength(0)
  })

  it('rejects a Term 3 that runs into the next year, and says what to enter first', async () => {
    await expect(save([input(3, '2026-05-05', '2026-09-12')])).rejects.toMatchObject({
      status: 400,
      message: 'Term 1 of 2026/2027 must start after Term 3 of 2025/2026 ends (12 Sept 2026). Enter Term 1 of 2026/2027 first.',
    })
  })

  it('accepts that Term 3 once the next year has been entered to start later', async () => {
    state.rows = [row(1, '2026-09-21', '2026-12-18', '2026/2027')]
    await expect(save([input(3, '2026-05-05', '2026-09-12')])).resolves.toBeDefined()
  })

  it('will not return a term to default dates that would overlap an entered neighbour', async () => {
    state.rows = [row(3, '2025-05-05', '2025-09-12', '2024/2025'), row(1, '2025-09-22', '2025-12-19')]
    await expect(save([], [input(1, '2025-09-22', '2025-12-19')])).rejects.toMatchObject({ status: 400 })
  })

  it('answers 409 when the terms changed since the screen was loaded', async () => {
    state.rows = [row(2, '2026-01-05', '2026-04-03')]
    await expect(save([input(1, '2025-09-08', '2025-12-19')], [])).rejects.toMatchObject({ status: 409 })
    expect((state.rows as TermRow[]).map((r) => r.term)).toEqual([2])
  })
})

describe('attendance summary range', () => {
  beforeEach(() => {
    state.attendance = [
      { studentId: 's1', date: day('2025-09-03'), status: 'PRESENT' },
      { studentId: 's1', date: day('2025-09-10'), status: 'PRESENT' },
      { studentId: 's1', date: day('2025-12-19'), status: 'ABSENT' },
    ]
  })

  it('uses the default dates for a year with no rows', async () => {
    await expect(getAttendanceSummaryForTerm('s1', '2025/2026', 1)).resolves.toMatchObject({
      daysPresent: 2, daysAbsent: 0, totalDays: 2, periodStart: '2025-09-01', periodEnd: '2025-12-15',
    })
  })

  it('follows the entered term dates, counting the last day', async () => {
    state.rows = [row(1, '2025-09-08', '2025-12-19')]
    await expect(getAttendanceSummaryForTerm('s1', '2025/2026', 1)).resolves.toMatchObject({
      daysPresent: 1, daysAbsent: 1, totalDays: 2, periodStart: '2025-09-08', periodEnd: '2025-12-19',
    })
  })

  it('still rejects a term that does not exist', async () => {
    await expect(getAttendanceSummaryForTerm('s1', '2025/2026', 4)).rejects.toMatchObject({ status: 400 })
  })
})
