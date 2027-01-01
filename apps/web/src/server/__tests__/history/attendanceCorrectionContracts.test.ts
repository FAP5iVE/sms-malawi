// @vitest-environment node
/**
 * Historical Continuity HC-1.2 — what attendance corrections hand to Student 360: the IC-17 data check, the
 * retention row and the timeline source (contracts C1 to C3).
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import type { HistoryDb, TimelineSourceContext } from '@/server/services/history/contracts'
import { historyIntegrityChecks } from '@/server/services/history/integrityChecks'
import { retentionContribution } from '@/server/services/history/retention'
import { historyTimelineSources } from '@/server/services/history/timelineSources'
import type { UserRole } from '@shared/types/roles'

describe('IC-17 correction history that does not match the register', () => {
  const ic17 = () => historyIntegrityChecks.find((c) => c.code === 'IC-17')!
  const db = (ids: string[]) => ({ $queryRaw: vi.fn(async () => ids.map((attendanceId) => ({ attendanceId }))) }) as unknown as HistoryDb

  it('is registered as a medium check', () => {
    expect(ic17()).toMatchObject({ severity: 'medium', title: 'Attendance corrections that do not match the register' })
  })

  it('counts every mismatched mark and samples at most ten', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `a${i}`)
    await expect(ic17().run(db(ids))).resolves.toEqual({ count: 12, sampleIds: ids.slice(0, 10) })
    await expect(ic17().run(db([]))).resolves.toEqual({ count: 0, sampleIds: [] })
  })
})

describe('retention', () => {
  it('keeps corrections with the attendance they describe', async () => {
    const db = {
      academicPolicyRevision: { count: async () => 0 },
      termResultRevision: { count: async () => 0, findMany: async () => [] },
      studentDocument: { count: async () => 0, findMany: async () => [] },
      studentIdentityRevision: { count: async () => 0, findMany: async () => [] },
      academicTerm: { count: async () => 0 },
      attendanceCorrection: { count: async () => 4 },
      studentSupportNeed: { count: async () => 0 },
    } as unknown as HistoryDb
    await expect(retentionContribution(db)).resolves.toContainEqual(
      {
        table: 'attendance_corrections',
        rule: 'academic record: kept; the typed note is removed 2 years after exit or graduation',
        eligibleCount: 0, totalCount: 4,
      },
    )
  })
})

describe('timeline source', () => {
  const rows = [{
    id: 'c2', studentId: 's1', date: new Date('2026-10-14T00:00:00Z'), previousStatus: 'ABSENT', newStatus: 'PRESENT',
    correctedByUid: 'u2', reasonCode: 'OTHER', reasonText: 'Private note about the family', correctedAt: new Date('2026-10-17T08:00:00Z'),
  }, {
    id: 'c1', studentId: 's1', date: new Date('2026-10-16T00:00:00Z'), previousStatus: 'PRESENT', newStatus: 'LATE',
    correctedByUid: 'gone', reasonCode: null, reasonText: null, correctedAt: new Date('2026-10-16T09:00:00Z'),
  }]
  const findMany = vi.fn(async () => rows)
  const context = (role: UserRole, before?: Date): TimelineSourceContext => ({
    db: {
      attendanceCorrection: { findMany },
      termResultRevision: { count: async () => 0, findMany: async () => [] },
      studentDocument: { count: async () => 0, findMany: async () => [] },
      studentIdentityRevision: { findMany: async () => [] },
      studentSupportNeed: { findMany: async () => [] },
      staffProfile: { findMany: async () => [{ uid: 'u2', role: 'academic' }] },
    } as unknown as HistoryDb,
    studentId: 's1', viewer: { uid: 'v', role }, limit: 20, ...(before ? { before } : {}),
  })
  const source = async (ctx: TimelineSourceContext) => (await Promise.all(historyTimelineSources.map((s) => s(ctx)))).flat()

  it('tells each correction with the reason’s name, never the note', async () => {
    const events = await source(context('admin'))
    expect(events).toEqual([{
      id: 'attendanceCorrections:c2:corrected', at: new Date('2026-10-17T08:00:00Z'), chapter: 'attendance', type: 'corrected',
      title: 'Attendance corrected: Absent → Present on 14 Oct', summary: 'Other', actor: { role: 'academic' },
    }, {
      id: 'attendanceCorrections:c1:corrected', at: new Date('2026-10-16T09:00:00Z'), chapter: 'attendance', type: 'corrected',
      title: 'Attendance corrected: Present → Late on 16 Oct',
    }])
    expect(JSON.stringify(events)).not.toContain('Private note')
  })

  it('asks for one more than the page, newest first, older than the cursor', async () => {
    findMany.mockClear()
    const before = new Date('2026-10-17T00:00:00Z')
    await source(context('admin', before))
    expect(findMany).toHaveBeenCalledWith({
      where: { studentId: 's1', correctedAt: { lt: before } }, orderBy: { correctedAt: 'desc' }, take: 21,
    })
  })

  it.each(['student', 'parent', 'finance'] as UserRole[])('gives %s nothing and reads nothing', async (role) => {
    findMany.mockClear()
    await expect(source(context(role))).resolves.toEqual([])
    expect(findMany).not.toHaveBeenCalled()
  })
})
