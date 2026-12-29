// @vitest-environment node
/**
 * Historical Continuity HC-2.1 — the data check, retention row and timeline events for sealed results (contracts C1
 * to C3), run against the in-memory database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(async () => {
  const { createMemoryDb } = await import('./memoryDb')
  return createMemoryDb()
})

vi.mock('@/lib/prisma', async () => ({ prisma: (await h).client }))

const db = await h
const { historyIntegrityChecks } = await import('@/server/services/history/integrityChecks')
const { retentionContribution } = await import('@/server/services/history/retention')
const { historyTimelineSources } = await import('@/server/services/history/timelineSources')
const { prisma } = await import('@/lib/prisma')

const check = () => historyIntegrityChecks.find((c) => c.code === 'IC-15')!.run(prisma)

function result(id: string, patch: Record<string, unknown> = {}) {
  db.insert('termResult', {
    id, studentId: id, classId: 'c1', academicYear: '2025/2026', term: 1, releasedAt: new Date('2025-12-01'),
    currentRevisionId: `rev-${id}`, ...patch,
  })
}
function version(termResultId: string, revisionNo: number) {
  db.insert('termResultRevision', {
    id: `${termResultId}-v${revisionNo}`, termResultId, studentId: 's1', academicYear: '2025/2026', term: 1,
    revisionNo, releasedAt: new Date(Date.UTC(2025, 11, revisionNo)), releasedByUid: 'head', content: {},
  })
}

beforeEach(() => {
  db.reset()
  db.insert('exam', { classId: 'c1', academicYear: '2025/2026', term: 1, type: 'END_TERM', status: 'RESULTS_RELEASED' })
  db.insert('staffProfile', { uid: 'head', role: 'high_rank' })
})

describe('IC-15: released results with no sealed version', () => {
  it('passes when every released result is sealed and numbered without gaps', async () => {
    result('a')
    version('a', 1)
    version('a', 2)

    await expect(check()).resolves.toEqual({ count: 0, sampleIds: [] })
  })

  it('reports a published result that is not finalised', async () => {
    result('a', { currentRevisionId: null })

    await expect(check()).resolves.toEqual({ count: 1, sampleIds: ['a'] })
  })

  it('ignores a result whose exams are reopened, or that was never published', async () => {
    result('a', { currentRevisionId: null })
    result('b', { currentRevisionId: null, releasedAt: null })
    db.rows('exam')[0]!.status = 'MARKS_PENDING'

    await expect(check()).resolves.toEqual({ count: 0, sampleIds: [] })
  })

  it('reports a gap in the version numbers', async () => {
    result('a')
    version('a', 1)
    version('a', 3)

    await expect(check()).resolves.toEqual({ count: 1, sampleIds: ['a'] })
  })
})

describe('retention', () => {
  it('counts sealed versions and keeps every one', async () => {
    version('a', 1)
    db.insert('academicPolicyRevision', { kind: 'GRADING_SCALE' })

    const rows = await retentionContribution(prisma)

    expect(rows.find((r) => r.table === 'term_result_revisions'))
      .toEqual({ table: 'term_result_revisions', rule: 'permanent academic record: kept', eligibleCount: 0, totalCount: 1 })
  })
})

describe('timeline', () => {
  const events = async (role: 'high_rank' | 'parent') => (await Promise.all(historyTimelineSources.map((source) =>
    source({ db: prisma, studentId: 's1', viewer: { uid: 'v', role }, limit: 10 })))).flat()
    .filter((e) => e.chapter === 'academics')

  it('shows each published version, newest first', async () => {
    version('a', 1)
    version('a', 2)

    expect((await events('high_rank')).map((e) => [e.id, e.title, e.actor?.role])).toEqual([
      ['resultRevisions:a-v2:published', 'Term 1 results published (version 2)', 'high_rank'],
      ['resultRevisions:a-v1:published', 'Term 1 results published (version 1)', 'high_rank'],
    ])
  })

  it('shows nothing to a viewer who may not look up student performance', async () => {
    version('a', 1)

    expect(await events('parent')).toEqual([])
  })
})
