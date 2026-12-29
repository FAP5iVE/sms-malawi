// @vitest-environment node
/**
 * Historical Continuity HC-2.3 — issued report cards and transcripts are kept. The real reportCardService,
 * transcriptService, examService and history services run against a small in-memory database; only storage is faked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { YEAR, seedSchool, seedTerm } from './resultFixture'

const h = vi.hoisted(async () => {
  const { createMemoryDb } = await import('./memoryDb')
  return createMemoryDb()
})
const stored = vi.hoisted(() => [] as { key: string; bytes: number }[])

vi.mock('@/lib/prisma', async () => ({ prisma: (await h).client }))
vi.mock('@/server/services/announcementService', () => ({ createAnnouncement: async () => ({ id: 'a1' }) }))
vi.mock('@/lib/storage', async (original) => ({
  ...(await original<typeof import('@/lib/storage')>()),
  uploadFile: async (prefix: string, buffer: Buffer) => {
    const key = `${prefix}_${stored.length + 1}`
    stored.push({ key, bytes: buffer.length })
    return { fileId: key, url: `/api/files/${key}` }
  },
  getSignedViewUrl: async (key: string) => `/api/files/${key}`,
}))

const db = await h
const examService = await import('@/server/services/examService')
const reportCards = await import('@/server/services/reportCardService')
const transcripts = await import('@/server/services/transcriptService')
const { listStudentDocuments } = await import('@/server/services/history/documentList')
const { historyTimelineSources } = await import('@/server/services/history/timelineSources')
const { historyIntegrityChecks } = await import('@/server/services/history/integrityChecks')
const { retentionContribution } = await import('@/server/services/history/retention')
const { invalidateGradeCache } = await import('@/server/services/gradeService')

const head = { uid: 'head', role: 'high_rank' as const }
const release = (term = 1) => examService.releaseTermEndResults(YEAR, term, head)
const issue = (term: 1 | 2 | 3 = 1) => reportCards.generateSingleReportCard('s1', term, YEAR, 'officer')
const issueTranscript = () => transcripts.generateAndUploadTranscript('s1', 'officer')
const documents = () => db.rows('studentDocument')
const statuses = () => documents().map((d) => d.status)
const pointer = () => db.rows('termResult').find((r) => r.studentId === 's1' && r.term === 1)!.reportCardKey
const rename = (lastName: string) => { db.rows('student').find((s) => s.id === 's1')!.lastName = lastName }
const ic16 = () => historyIntegrityChecks.find((c) => c.code === 'IC-16')!.run(db.client as never)
const listed = () => listStudentDocuments('s1')

beforeEach(() => {
  db.reset()
  stored.length = 0
  invalidateGradeCache()
  seedSchool(db)
})

describe('issuing a report card', () => {
  it('keeps one document for two identical requests', async () => {
    await release()

    const first = await issue()
    const second = await issue()

    expect(second.fileId).toBe(first.fileId)
    expect(stored).toHaveLength(1)
    expect(statuses()).toEqual(['CURRENT'])
    expect(pointer()).toBe(first.fileId)
    expect(documents()[0]).toMatchObject({
      studentId: 's1', kind: 'REPORT_CARD', scopeKey: `TERM:${YEAR}:1`, storageKey: first.fileId,
      issuedByUid: 'officer', sizeBytes: stored[0]!.bytes,
    })
    expect(documents()[0]!.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(documents()[0]!.sourceRevisionIds).toEqual([db.rows('termResult')[0]!.currentRevisionId])
  })

  it('issues a new copy when what it says changes, and keeps the old file', async () => {
    await release()
    const first = await issue()

    rename('Banda-Phiri')
    const second = await issue()

    expect(second.fileId).not.toBe(first.fileId)
    expect(statuses()).toEqual(['SUPERSEDED', 'CURRENT'])
    expect(documents()[0]).toMatchObject({ storageKey: first.fileId, supersededById: documents()[1]!.id })
    expect(documents()[0]!.supersededAt).toBeInstanceOf(Date)
    expect(pointer()).toBe(second.fileId)
  })

  it('brings back the earlier copy when a change is undone', async () => {
    await release()
    const first = await issue()
    rename('Banda-Phiri')
    await issue()

    rename('Banda')
    const third = await issue()

    expect(third.fileId).toBe(first.fileId)
    expect(stored).toHaveLength(2)
    expect(statuses()).toEqual(['CURRENT', 'SUPERSEDED'])
    expect(pointer()).toBe(first.fileId)
  })

  it('is not disturbed by changes the card does not print from', async () => {
    await release()
    const first = await issue()

    db.rows('class').find((c) => c.id === 'c1')!.name = 'Form 3 Blue'
    db.rows('gradingScale')[0]!.label = 'Changed'
    invalidateGradeCache()

    expect((await issue()).fileId).toBe(first.fileId)
  })

  it('does not record a provisional preview, or let it replace the issued copy', async () => {
    db.rows('exam').find((e) => e.id === 'e-math-c1-t1')!.status = 'RESULTS_RELEASED'
    await examService.computeTermResults('c1', YEAR, 1, 'officer')

    const preview = await issue()

    expect(preview.fileId).toBeDefined()
    expect(documents()).toEqual([])
    expect(pointer()).toBeNull()
  })

  it('leaves no record when saving fails, and the retry succeeds', async () => {
    await release()
    db.failures['studentDocument.create'] = 1

    expect((await issue()).error).toBeDefined()
    expect(documents()).toEqual([])
    expect(pointer()).toBeNull()

    expect((await issue()).error).toBeUndefined()
    expect(statuses()).toEqual(['CURRENT'])
  })

  it('serves the same documents from a class batch', async () => {
    await release()
    const single = await issue()

    const batch = await reportCards.batchGenerateReportCards('c1', 1, YEAR, 'officer')

    expect(batch.find((r) => r.studentId === 's1')!.fileId).toBe(single.fileId)
    expect(documents()).toHaveLength(2)
  })
})

describe('issuing a transcript', () => {
  it('keeps one document until a new term is published', async () => {
    await release()
    const first = await issueTranscript()
    expect((await issueTranscript()).fileId).toBe(first.fileId)

    seedTerm(db, 2)
    await release(2)
    const later = await issueTranscript()

    expect(later.fileId).not.toBe(first.fileId)
    const rows = documents().filter((d) => d.kind === 'TRANSCRIPT')
    expect(rows.map((d) => d.status)).toEqual(['SUPERSEDED', 'CURRENT'])
    expect(rows[1]!.sourceRevisionIds).toHaveLength(2)
    expect(db.rows('student').find((s) => s.id === 's1')!.transcriptKey).toBe(later.fileId)
  })
})

describe('listing what was issued', () => {
  it('marks a copy out of date only while it no longer says what the record says', async () => {
    await release()
    await issue()
    await issueTranscript()
    expect((await listed()).map((d) => [d.kind, d.status, d.outdated])).toEqual([
      ['TRANSCRIPT', 'CURRENT', false],
      ['REPORT_CARD', 'CURRENT', false],
    ])

    rename('Banda-Phiri')
    expect((await listed()).map((d) => d.outdated)).toEqual([true, true])

    await issue()
    expect((await listed()).map((d) => [d.kind, d.status, d.outdated])).toEqual([
      ['REPORT_CARD', 'CURRENT', false],
      ['TRANSCRIPT', 'CURRENT', true],
      ['REPORT_CARD', 'SUPERSEDED', false],
    ])
  })

  it('says a report card is on hold while its term is reopened', async () => {
    await release()
    await issue()

    await examService.unlockMarks('e-math-c1-t1', head, { reason: 'A mark was wrong' })

    expect(await listed()).toMatchObject([{ outdated: false, onHold: true, academicYear: YEAR, term: 1 }])
  })

  it('gives each copy a link', async () => {
    await release()
    const first = await issue()

    expect((await listed())[0]!.url).toBe(`/api/files/${first.fileId}`)
  })
})

describe('what reads the documents', () => {
  const timeline = (role: 'high_rank' | 'exam_officer') => Promise.all(historyTimelineSources.map((source) =>
    source({ db: db.client as never, studentId: 's1', viewer: { uid: 'x', role: role as never }, limit: 20 }),
  )).then((all) => all.flat().filter((e) => e.id.startsWith('documents:')))

  it('puts each issue on the timeline, for those who may see results', async () => {
    await release()
    await issue()
    rename('Banda-Phiri')
    await issue()

    const events = await timeline('high_rank')
    expect(events.map((e) => [e.title, e.summary])).toEqual([
      [`Report card issued (Term 1, ${YEAR})`, undefined],
      [`Report card issued (Term 1, ${YEAR})`, 'Superseded by a newer issue'],
    ])
    expect(events.every((e) => e.chapter === 'academics')).toBe(true)
    expect(await timeline('exam_officer')).toEqual([])
  })

  it('IC-16 finds a pointer to a replaced copy and a copy built from a replaced version', async () => {
    await release()
    const first = await issue()
    expect((await ic16()).count).toBe(0)

    rename('Banda-Phiri')
    await issue()
    db.rows('termResult').find((r) => r.studentId === 's1')!.reportCardKey = first.fileId
    expect((await ic16()).count).toBe(1)

    await issue()
    rename('Banda')
    await issue()
    expect((await ic16()).count).toBe(0)

    const revision = db.rows('termResultRevision').find((r) => r.studentId === 's1')!
    db.insert('termResultRevision', { ...revision, id: 'v2', revisionNo: 2, supersedesRevisionId: revision.id })
    expect((await ic16()).count).toBe(1)
  })

  it('declares the retention rule of the new table', async () => {
    await release()
    await issue()

    const rows = await retentionContribution(db.client as never)

    expect(rows.find((r) => r.table === 'student_documents')).toMatchObject({ eligibleCount: 0, totalCount: 1 })
  })
})
