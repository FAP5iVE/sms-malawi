// @vitest-environment node
/**
 * Historical Continuity HC-2.4 — report cards and transcripts of published terms are built from the sealed versions.
 * The real reportCardService, transcriptService, examService and history services run against a small in-memory
 * database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Row } from './memoryDb'
import { YEAR, seedSchool, seedTerm } from './resultFixture'

const h = vi.hoisted(async () => {
  const { createMemoryDb } = await import('./memoryDb')
  return createMemoryDb()
})

/** PDF pages are compressed, so what a document says is read from the calls that write its text. */
const written = vi.hoisted(() => [] as string[])
const stamps = vi.hoisted(() => [] as unknown[])
vi.mock('@/server/services/pdfBranding', async (original) => {
  const real = await original<typeof import('@/server/services/pdfBranding')>()
  const put: typeof real.put = (...args) => {
    written.push(String(args[1]))
    return real.put(...args)
  }
  const drawStamp: typeof real.drawStamp = (...args) => {
    stamps.push(args[1])
    return real.drawStamp(...args)
  }
  return { ...real, put, drawStamp }
})
vi.mock('@/lib/prisma', async () => ({ prisma: (await h).client }))
vi.mock('@/server/services/announcementService', () => ({ createAnnouncement: async () => ({ id: 'a1' }) }))

const db = await h
const examService = await import('@/server/services/examService')
const reportCards = await import('@/server/services/reportCardService')
const transcripts = await import('@/server/services/transcriptService')
const { invalidateGradeCache } = await import('@/server/services/gradeService')

const officer = { uid: 'officer', role: 'exam_officer' as const }
const head = { uid: 'head', role: 'high_rank' as const }

const release = (term = 1) => examService.releaseTermEndResults(YEAR, term, head)
const card = async (studentId = 's1', term: 1 | 2 | 3 = 1) => {
  const { issueDate: _issued, ...data } = await reportCards.getReportCardData(studentId, term, YEAR)
  return data
}
const transcript = async (studentId = 's1') => {
  const { generatedAt: _made, ...data } = await transcripts.getTranscriptData(studentId)
  return data
}

/** One subject out, the other still in review: results can be calculated but the term is not published. */
async function partlyReleased(term = 1) {
  db.rows('exam').find((e) => e.id === `e-math-c1-t${term}`)!.status = 'RESULTS_RELEASED'
  await examService.computeTermResults('c1', YEAR, term, 'officer')
}

/** What a school changes over a year without touching the term that was published. */
function moveOn() {
  const klass = db.rows('class').find((c) => c.id === 'c1')!
  Object.assign(klass, { name: 'Form 3 Blue', teacherId: 'head' })
  for (const s of db.rows('gradingScale')) s.label = `New ${s.grade as string}`
  db.insert('class', { id: 'c2', name: 'Form 4A', form: 4, teacherId: 'head' })
  db.rows('student').find((s) => s.id === 's1')!.classId = 'c2'
  db.insert('attendance', { studentId: 's1', status: 'PRESENT', date: new Date('2025-09-12') })
  Object.assign(db.rows('staffProfile').find((p) => p.uid === 'head')!, { firstName: 'Grace' })
  invalidateGradeCache()
}

beforeEach(() => {
  db.reset()
  written.length = 0
  stamps.length = 0
  invalidateGradeCache()
  seedSchool(db)
})

describe('report card of a published term', () => {
  it('reads the same after the class, teacher, scale, head teacher and attendance change', async () => {
    await release()
    const before = await card()

    moveOn()

    expect(await card()).toEqual(before)
    expect(before.student.className).toBe('Form 3A')
    expect(before.classTeacher).toBe('Mary Phiri')
    expect(before.headTeacher).toBe('John Mwale')
    expect(before.daysPresent).toBe(1)
    expect(before.subjects.map((s) => [s.subject, s.total, s.grade, s.remarks, s.points])).toEqual([
      ['English', 75, '2', 'Label 2', 2],
      ['Mathematics', 75, '2', 'Label 2', 2],
    ])
    expect(before.provisional).toBeUndefined()
  })

  it("shows the student's name as it is now", async () => {
    await release()
    db.rows('student').find((s) => s.id === 's1')!.lastName = 'Banda-Phiri'

    expect((await card()).student.lastName).toBe('Banda-Phiri')
  })

  it('is refused while a published result has no sealed version', async () => {
    db.failures['termResultRevision.createMany'] = 1
    await release()

    await expect(card()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('being finalised') })
  })

  it('refuses to generate one student\'s PDF with the same 409, not a generic failure', async () => {
    db.failures['termResultRevision.createMany'] = 1
    await release()

    await expect(reportCards.generateSingleReportCard('s1', 1, YEAR, 'officer')).rejects.toMatchObject({ status: 409 })
  })

  it('keeps the last sealed version while only a continuous assessment is reopened', async () => {
    await release()
    db.insert('exam', {
      id: 'ca', subject: 'English', classId: 'c1', academicYear: YEAR, term: 1, type: 'MID_TERM',
      status: 'RESULTS_RELEASED', maxMark: 100,
    })
    await examService.unlockMarks('ca', officer, { reason: 'Wrong script' })
    moveOn()

    expect((await card()).student.className).toBe('Form 3A')
  })

  it('is live and marked provisional before release', async () => {
    await partlyReleased()

    const data = await card()

    expect(data.provisional).toBe(true)
    moveOn()
    // Live, so the class's new name shows; still the class the term was sat in, not the one held today (INT-5).
    const after = await card()
    expect(after.student.className).toBe('Form 3 Blue')
    expect(after.classTeacher).toBe('Grace Mwale')
  })

  it('takes the class of an unpublished term from the placement history (INT-5)', async () => {
    await partlyReleased()
    moveOn()
    db.insert('studentEnrollment', {
      studentId: 's1', academicYear: YEAR, classId: 'c2', form: 4,
      startDate: new Date('2025-09-01'), endDate: null, createdAt: new Date('2025-09-01'),
    })

    expect(await card()).toMatchObject({ classForm: 4, student: { className: 'Form 4A' } })
  })

  it('takes the Term 3 outcome from the year outcome, and prints none without one', async () => {
    seedTerm(db, 3)
    await release(3)
    db.insert('annualResult', { studentId: 's1', classId: 'c1', academicYear: YEAR, promoted: true })

    expect(await card('s1', 3)).toMatchObject({ promotionStatus: null, nextClass: undefined })

    db.insert('studentYearOutcome', { studentId: 's1', academicYear: YEAR, form: 3, outcome: 'PROMOTED' })
    moveOn()
    expect(await card('s1', 3)).toMatchObject({ promotionStatus: 'PASS_AND_PROCEED', nextClass: 'Form 4' })

    db.rows('studentYearOutcome')[0]!.outcome = 'REPEATED'
    expect(await card('s1', 3)).toMatchObject({ promotionStatus: 'REPEAT', nextClass: undefined })
  })

  it('shows a MANEB term with the class the student sat it in', async () => {
    db.insert('class', { id: 'f2', name: 'Form 2A', form: 2, teacherId: 'teacher' })
    db.insert('annualResult', { studentId: 's1', classId: 'f2', academicYear: '2024/2025', promoted: true })
    db.insert('manebRecord', {
      studentId: 's1', examType: 'JCE', academicYear: '2024/2025', candidateNo: 'C1', centerNo: '01',
      centerName: 'Zomba', subjectGrades: { English: 'A' }, status: 'CERTIFIED',
    })

    const data = await reportCards.getReportCardData('s1', 3, '2024/2025')

    expect(data.student.className).toBe('Form 2A')
    expect(data.classForm).toBe(2)
    expect(data.manebResult?.examType).toBe('JCE')
  })

  it('finds a past MANEB term from the MANEB record when no class was recorded for that year', async () => {
    db.insert('manebRecord', {
      studentId: 's1', examType: 'JCE', academicYear: '2023/2024', candidateNo: 'C2', centerNo: '01',
      centerName: 'Zomba', subjectGrades: { English: 'B' }, status: 'CERTIFIED',
    })

    const data = await reportCards.getReportCardData('s1', 3, '2023/2024')

    expect(data.manebResult?.candidateNo).toBe('C2')
    expect(data.classForm).toBe(2)
    expect(data.student.className).toBe('—')
  })
})

describe('transcript', () => {
  it('builds published terms from their sealed versions', async () => {
    await release()
    const before = await transcript()

    moveOn()

    expect((await transcript()).records).toEqual(before.records)
    expect(before.records).toEqual([expect.objectContaining({
      academicYear: YEAR, term: 1, className: 'Form 3A', daysPresent: 1, daysAbsent: 1, classPosition: 1, classTotal: 2,
    })])
    expect(before.records[0]!.gradeScale?.map((g) => g.label)).toContain('Label 2')
  })

  it('still leaves out a term that is not released', async () => {
    await release()
    seedTerm(db, 2)
    await partlyReleased(2)

    const data = await transcript()

    expect(data.records.map((r) => r.term)).toEqual([1])
    expect(data.withheldTerms).toBe(1)
  })

  it('is refused while any published term has no sealed version', async () => {
    db.failures['termResultRevision.createMany'] = 1
    await release()

    await expect(transcript()).rejects.toMatchObject({ status: 409 })
  })

  it('includes MANEB results that have been received, and the outcome of each year', async () => {
    await release()
    const maneb = { studentId: 's1', centerNo: '01', centerName: 'Zomba' }
    db.insert('manebRecord', {
      ...maneb, examType: 'JCE', academicYear: '2023/2024', candidateNo: 'C1', status: 'CERTIFIED',
      subjectGrades: { Mathematics: 'B', English: 'A' }, overallGrade: 'PASS', aggregatePoints: null,
    })
    db.insert('manebRecord', {
      ...maneb, examType: 'MSCE', academicYear: YEAR, candidateNo: 'C9', status: 'SITTING', subjectGrades: {},
    })
    db.insert('studentYearOutcome', { studentId: 's1', academicYear: '2024/2025', form: 2, outcome: 'PROMOTED' })

    const data = await transcript()

    expect(data.maneb).toEqual([{
      examType: 'JCE', academicYear: '2023/2024', candidateNo: 'C1', result: 'PASS', points: null,
      subjects: [{ subject: 'English', grade: 'A' }, { subject: 'Mathematics', grade: 'B' }],
    }])
    expect(data.outcomes).toEqual([{ academicYear: '2024/2025', form: 2, outcome: 'PROMOTED' }])

    transcripts.generateTranscriptPDF(await transcripts.getTranscriptData('s1'))
    const page = written.join('\n')
    expect(page).toContain('MANEB JCE  ·  2023/2024  ·  PASS')
    expect(page).toContain('Promoted')
  })
})

describe('provisional report card PDF', () => {
  it('says so on the page', async () => {
    await partlyReleased()
    const data = await reportCards.getReportCardData('s1', 1, YEAR)

    reportCards.generateReportCardPDF(data)
    expect(written.join('\n')).toContain('Provisional, results not yet released')

    db.rows('exam').find((e) => e.id === 'e-eng-c1-t1')!.status = 'RESULTS_APPROVED'
    await release()
    const published: Row = await reportCards.getReportCardData('s1', 1, YEAR) as unknown as Row
    expect(published.provisional).toBeUndefined()
  })

  it('carries no validation stamp until the results are released', async () => {
    await partlyReleased()
    reportCards.generateReportCardPDF(await reportCards.getReportCardData('s1', 1, YEAR))
    expect(stamps).toEqual([])

    db.rows('exam').find((e) => e.id === 'e-eng-c1-t1')!.status = 'RESULTS_APPROVED'
    await release()
    reportCards.generateReportCardPDF(await reportCards.getReportCardData('s1', 1, YEAR))
    expect(stamps).toHaveLength(1)
  })
})
