// @vitest-environment node
/**
 * Historical Continuity HC-1.2 — attendance corrections: what a save writes, when a reason is needed,
 * and how the first mark stays recoverable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Row { id: string; studentId: string; classId: string; date: Date; status: string; markedBy: string; createdAt: Date; updatedAt: Date }
type Correction = Record<string, unknown> & {
  id: string; attendanceId: string; studentId: string; classId: string; date: Date; correctedAt: Date
}

const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  corrections: [] as unknown[],
  audit: [] as Array<Record<string, unknown>>,
  locks: [] as string[],
  staff: [] as Array<{ uid: string; firstName: string; lastName: string }>,
}))

vi.mock('@/lib/prisma', () => {
  const rows = () => state.rows as Row[]
  const corrections = () => state.corrections as Correction[]
  const matches = (value: unknown, filter: unknown): boolean => {
    if (filter && typeof filter === 'object' && 'in' in filter) return (filter as { in: unknown[] }).in.includes(value)
    if (filter && typeof filter === 'object' && 'gte' in filter) {
      const f = filter as { gte: Date; lte: Date }
      return (value as Date) >= f.gte && (value as Date) <= f.lte
    }
    if (filter instanceof Date) return (value as Date).getTime() === filter.getTime()
    return value === filter
  }
  const where = <T>(list: T[], filter: Record<string, unknown>) =>
    list.filter((item) => Object.entries(filter).every(([k, v]) => matches((item as Record<string, unknown>)[k], v)))

  const prisma = {
    attendance: {
      findMany: async (args: { where: Record<string, unknown> }) => where(rows(), args.where).map((r) => ({ ...r })),
      createMany: async ({ data }: { data: Array<Omit<Row, 'id' | 'createdAt' | 'updatedAt'>> }) => {
        for (const d of data) rows().push({ id: `a${rows().length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...d })
        return { count: data.length }
      },
      updateMany: async (args: { where: Record<string, unknown>; data: Partial<Row> }) => {
        const hit = where(rows(), args.where)
        hit.forEach((r) => Object.assign(r, args.data, { updatedAt: new Date() }))
        return { count: hit.length }
      },
    },
    attendanceCorrection: {
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
        for (const d of data) corrections().push({ id: `c${corrections().length + 1}`, correctedAt: new Date(), reasonCode: null, reasonText: null, ...d } as unknown as Correction)
        return { count: data.length }
      },
      findMany: async (args: { where: Record<string, unknown> }) =>
        where(corrections(), args.where).sort((a, b) => a.correctedAt.getTime() - b.correctedAt.getTime()),
    },
    staffProfile: {
      findMany: async (args: { where: Record<string, unknown> }) => where(state.staff, args.where),
    },
    $queryRaw: async (_sql: TemplateStringsArray, key: string) => { state.locks.push(key); return [] },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  }
  return { prisma }
})

// The register's class-list check (SIS-1.5) has its own tests; here everyone is in the class.
vi.mock('@/server/services/enrollmentService', () => ({ notInClassOn: async () => [] }))

vi.mock('@/server/services/auditService', () => ({
  log: async (entry: Record<string, unknown>) => { state.audit.push(entry) },
}))

import { MarkAttendanceSchema } from '@shared/schemas/student'
import { markAttendance } from '@/server/services/attendanceService'
import { getClassDayCorrections, getStudentCorrections } from '@/server/services/history/attendanceCorrections'

const rows = () => state.rows as Row[]
const corrections = () => state.corrections as Correction[]
/** A moment written in Malawi time. */
const at = (local: string) => vi.setSystemTime(new Date(`${local}+02:00`))
const present = (studentId: string) => ({ studentId, status: 'PRESENT' as const })
const absent = (studentId: string) => ({ studentId, status: 'ABSENT' as const })
const late = (studentId: string) => ({ studentId, status: 'LATE' as const })
const mark = (date: string, entries: Array<{ studentId: string; status: 'PRESENT' | 'ABSENT' | 'LATE' }>, uid = 'teacher1', reason?: Parameters<typeof markAttendance>[5]) =>
  markAttendance('class1', date, entries, uid, 'academic', reason)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  state.rows = []
  state.corrections = []
  state.audit = []
  state.locks = []
  state.staff = [
    { uid: 'teacher1', firstName: 'Grace', lastName: 'Banda' },
    { uid: 'teacher2', firstName: 'John', lastName: 'Phiri' },
  ]
  at('2026-10-16T08:05:00')
})
afterEach(() => vi.useRealTimers())

describe('what a save writes', () => {
  it('records no correction the first time a student is marked, even for a past day', async () => {
    await mark('2026-10-14', [absent('s1')])
    expect(rows()).toMatchObject([{ studentId: 's1', status: 'ABSENT', markedBy: 'teacher1' }])
    expect(corrections()).toEqual([])
  })

  it('needs no reason to change a mark on the same day, and keeps the correction', async () => {
    await mark('2026-10-16', [absent('s1')])
    at('2026-10-16T09:30:00')
    await mark('2026-10-16', [present('s1')], 'teacher2')

    expect(rows()).toMatchObject([{ status: 'PRESENT', markedBy: 'teacher2' }])
    expect(corrections()).toMatchObject([{
      attendanceId: 'a1', studentId: 's1', classId: 'class1',
      previousStatus: 'ABSENT', newStatus: 'PRESENT',
      previousMarkedByUid: 'teacher1', correctedByUid: 'teacher2', reasonCode: null,
    }])
  })

  it('writes nothing when the same marks are saved again, so the first marker stays', async () => {
    await mark('2026-10-14', [absent('s1'), present('s2')])
    await mark('2026-10-14', [absent('s1'), present('s2')], 'teacher2')

    expect(rows().map((r) => r.markedBy)).toEqual(['teacher1', 'teacher1'])
    expect(corrections()).toEqual([])
  })

  it('corrects only the students whose mark changed', async () => {
    await mark('2026-10-14', [absent('s1'), present('s2')])
    await mark('2026-10-14', [present('s1'), present('s2'), late('s3')], 'teacher2', { reasonCode: 'ARRIVED_LATE' })

    expect(corrections()).toMatchObject([{ studentId: 's1', reasonCode: 'ARRIVED_LATE' }])
    expect(corrections()).toHaveLength(1)
    expect(rows().map((r) => [r.studentId, r.status, r.markedBy])).toEqual([
      ['s1', 'PRESENT', 'teacher2'], ['s2', 'PRESENT', 'teacher1'], ['s3', 'LATE', 'teacher2'],
    ])
  })

  it('takes the last mark when one student is listed twice', async () => {
    await mark('2026-10-16', [absent('s1'), late('s1')])
    expect(rows()).toMatchObject([{ studentId: 's1', status: 'LATE' }])
    expect(rows()).toHaveLength(1)
  })

  it('saves one at a time per class and day, and still writes the class audit entry', async () => {
    await mark('2026-10-16', [absent('s1')])
    expect(state.locks).toEqual(['attendance:class1:2026-10-16'])
    expect(state.audit).toMatchObject([{ action: 'attendance.marked', entityId: 'class1:2026-10-16' }])
  })
})

describe('changing a past day', () => {
  it('is refused without a reason, naming the changes, and nothing is written', async () => {
    await mark('2026-10-14', [absent('s1'), present('s2')])
    state.audit = []

    await expect(mark('2026-10-14', [present('s1'), present('s2'), late('s3')])).rejects.toMatchObject({
      status: 422,
      code: 'REASON_REQUIRED',
      changes: [{ studentId: 's1', from: 'ABSENT', to: 'PRESENT' }],
    })
    expect(rows().map((r) => [r.studentId, r.status])).toEqual([['s1', 'ABSENT'], ['s2', 'PRESENT']])
    expect(corrections()).toEqual([])
    expect(state.audit).toEqual([])
  })

  it('counts the day in Malawi, not in UTC', async () => {
    await mark('2026-10-16', [absent('s1')])
    at('2026-10-17T00:30:00') // still 16 October in UTC
    await expect(mark('2026-10-16', [present('s1')])).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
  })

  it('stores the reason, with the note only for "Other"', async () => {
    await mark('2026-10-14', [absent('s1')])
    await mark('2026-10-14', [present('s1')], 'teacher1', { reasonCode: 'OTHER', reasonText: 'Was at the clinic desk' })
    expect(corrections()).toMatchObject([{ reasonCode: 'OTHER', reasonText: 'Was at the clinic desk' }])
  })
})

describe('the request', () => {
  const body = (extra: object) => MarkAttendanceSchema.safeParse({ date: '2026-10-14', entries: [present('s1')], ...extra })

  it('takes a save with no reason, or with a listed reason', () => {
    expect(body({}).success).toBe(true)
    expect(body({ reasonCode: 'MARKED_IN_ERROR' }).success).toBe(true)
  })

  it('wants a note with "Other", of at most 200 characters, and no note with any other reason', () => {
    expect(body({ reasonCode: 'OTHER' }).success).toBe(false)
    expect(body({ reasonCode: 'OTHER', reasonText: '   ' }).success).toBe(false)
    expect(body({ reasonCode: 'OTHER', reasonText: 'x'.repeat(201) }).success).toBe(false)
    expect(body({ reasonCode: 'OTHER', reasonText: 'Sent home early' }).success).toBe(true)
    expect(body({ reasonCode: 'ARRIVED_LATE', reasonText: 'note' }).success).toBe(false)
    expect(body({ reasonText: 'note' }).success).toBe(false)
    expect(body({ reasonCode: 'BECAUSE' }).success).toBe(false)
  })
})

describe('reading the history', () => {
  async function markThenCorrectTwice() {
    at('2026-10-16T08:05:00')
    await mark('2026-10-16', [absent('s1'), present('s2')])
    at('2026-10-17T10:00:00')
    await mark('2026-10-16', [present('s1')], 'teacher2', { reasonCode: 'ARRIVED_LATE' })
    at('2026-10-18T10:00:00')
    await mark('2026-10-16', [late('s1')], 'teacher1', { reasonCode: 'MARKED_IN_ERROR' })
  }

  it('gives the first mark, who made it and when, then each change in order', async () => {
    await markThenCorrectTwice()

    await expect(getClassDayCorrections('class1', '2026-10-16')).resolves.toEqual([{
      attendanceId: 'a1',
      studentId: 's1',
      date: '2026-10-16',
      original: { status: 'ABSENT', byName: 'Grace Banda', at: '2026-10-16T06:05:00.000Z' },
      changes: [
        { id: 'c1', from: 'ABSENT', to: 'PRESENT', byName: 'John Phiri', at: '2026-10-17T08:00:00.000Z', reasonCode: 'ARRIVED_LATE', reasonText: null },
        { id: 'c2', from: 'PRESENT', to: 'LATE', byName: 'Grace Banda', at: '2026-10-18T08:00:00.000Z', reasonCode: 'MARKED_IN_ERROR', reasonText: null },
      ],
    }])
  })

  it('names someone without a staff profile plainly, never by their account id', async () => {
    await mark('2026-10-16', [absent('s1')], 'gone')
    await mark('2026-10-16', [present('s1')], 'gone')
    const [day] = await getClassDayCorrections('class1', '2026-10-16')
    expect(day!.original.byName).toBe('A staff member')
    expect(JSON.stringify(day)).not.toContain('gone')
  })

  it('lists one student’s corrected days inside a date range, newest day first', async () => {
    await markThenCorrectTwice()
    at('2026-10-20T08:00:00')
    await mark('2026-10-20', [absent('s1')])
    await mark('2026-10-20', [present('s1')])

    const all = await getStudentCorrections('s1', { start: new Date('2026-09-01T00:00:00Z'), end: new Date('2026-12-18T23:59:59Z') })
    expect(all.map((d) => d.date)).toEqual(['2026-10-20', '2026-10-16'])
    const none = await getStudentCorrections('s2', { start: new Date('2026-09-01T00:00:00Z'), end: new Date('2026-12-18T23:59:59Z') })
    expect(none).toEqual([])
  })
})
