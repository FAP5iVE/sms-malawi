// @vitest-environment node
/**
 * Historical Continuity HC-2.2 — the versions of a term result, and what changed between two of them. The real
 * examService and history services run against a small in-memory database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { YEAR, seedSchool } from './resultFixture'

const h = vi.hoisted(async () => {
  const { createMemoryDb } = await import('./memoryDb')
  return createMemoryDb()
})

vi.mock('@/lib/prisma', async () => ({ prisma: (await h).client }))
vi.mock('@/server/services/announcementService', () => ({ createAnnouncement: async () => ({ id: 'a1' }) }))

const db = await h
const examService = await import('@/server/services/examService')
const { listResultVersions, compareResultVersions } = await import('@/server/services/history/resultVersions')
const { invalidateGradeCache } = await import('@/server/services/gradeService')

const head = { uid: 'head', role: 'high_rank' as const }
const release = () => examService.releaseTermEndResults(YEAR, 1, head)
const exam = () => db.rows('exam').find((e) => e.id === 'e-math-c1-t1')!

async function reopenAndRemark(mark: number, reason: string) {
  await examService.unlockMarks('e-math-c1-t1', head, { reason })
  db.rows('examMark').find((m) => m.examId === 'e-math-c1-t1' && m.studentId === 's1')!.mark = mark
  exam().status = 'RESULTS_APPROVED'
}

const list = () => listResultVersions('s1', YEAR, 1)
const compare = (from = 1, to = 2) => compareResultVersions('s1', YEAR, 1, from, to)

beforeEach(() => {
  invalidateGradeCache()
  seedSchool(db)
})

describe('the version list', () => {
  it('is empty before anything is released', async () => {
    expect(await list()).toEqual([])
  })

  it('names who finalised each version, newest first, with the reason for a later one', async () => {
    await release()
    await reopenAndRemark(92, 'Script added up wrongly')
    await release()

    const versions = await list()

    expect(versions.map((v) => [v.version, v.current, v.finalisedBy, v.reasons])).toEqual([
      [2, true, 'John Mwale', ['Script added up wrongly']],
      [1, false, 'John Mwale', []],
    ])
    expect(Date.parse(versions[0]!.finalisedAt)).not.toBeNaN()
  })

  it('marks no version current while the results are reopened', async () => {
    await release()
    await reopenAndRemark(92, 'Wrong script')

    expect((await list()).map((v) => v.current)).toEqual([false])
  })

  it('keeps one student apart from another, and one term from another', async () => {
    await release()

    expect(await listResultVersions('s2', YEAR, 1)).toHaveLength(1)
    expect(await listResultVersions('s1', YEAR, 2)).toEqual([])
    expect(await listResultVersions('nobody', YEAR, 1)).toEqual([])
  })
})

describe('comparing two versions', () => {
  it('shows the changed subject, class and grading scale', async () => {
    await release()
    await reopenAndRemark(92, 'Wrong script')
    db.rows('class')[0]!.name = 'Form 3 Blue'
    db.rows('gradingScale').find((g) => g.grade === '1')!.label = 'Distinction'
    await release()

    const diff = await compare()

    expect([diff.from.version, diff.to.version]).toEqual([1, 2])
    expect([diff.from.className, diff.to.className]).toEqual(['Form 3A', 'Form 3 Blue'])
    expect(diff.subjects).toEqual([
      { subject: 'Mathematics', from: expect.stringMatching(/^75%, grade 2/), to: expect.stringMatching(/^92%, grade 1/) },
    ])
    expect(diff.details).toContainEqual({ label: 'Class', from: 'Form 3A', to: 'Form 3 Blue' })
    expect(diff.details.map((d) => d.label)).toContain('Total marks')
    expect(diff.gradingScale).toEqual([
      { grade: '1', from: '80 to 100%, Label 1, pass', to: '80 to 100%, Distinction, pass' },
    ])
    expect(Date.parse(diff.to.scaleRecordedAt!)).not.toBeNaN()
    expect(diff.to.scaleRecordedAt).not.toBe(diff.from.scaleRecordedAt)
  })

  it('shows a comment that was edited after release', async () => {
    await release()
    const { sealCommentEdit } = await import('@/server/services/history/resultSealing')
    const row = db.rows('termResult').find((r) => r.studentId === 's1')!
    await sealCommentEdit(row.id as string, 'HEAD_TEACHER', 'Well done', head)

    const diff = await compare()

    expect(diff.details).toEqual([{ label: "Head teacher's comment", from: null, to: 'Well done' }])
    expect(diff.subjects).toEqual([])
    expect(diff.gradingScale).toEqual([])
  })

  it('refuses a version that does not exist', async () => {
    await release()

    await expect(compare(1, 7)).rejects.toMatchObject({ status: 404 })
    await expect(compareResultVersions('s2', YEAR, 2, 1, 1)).rejects.toMatchObject({ status: 404 })
  })
})
