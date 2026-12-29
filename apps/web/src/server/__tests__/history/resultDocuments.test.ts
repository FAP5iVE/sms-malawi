// @vitest-environment node
/**
 * Historical Continuity HC-2.4 — report cards and transcripts of published terms are built from the sealed versions.
 * The real reportCardService, transcriptService, examService and history services run against a small in-memory
 * database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Row } from './memoryDb'

const h = vi.hoisted(async () => {
  const { createMemoryDb } = await import('./memoryDb')
  return createMemoryDb()
})

/** PDF pages are compressed, so what a document says is read from the calls that write its text. */
const written = vi.hoisted(() => [] as string[])
vi.mock('@/server/services/pdfBranding', async (original) => {
  const real = await original<typeof import('@/server/services/pdfBranding')>()
  const put: typeof real.put = (...args) => {
    written.push(String(args[1]))
    return real.put(...args)
  }
  return { ...real, put }
})
vi.mock('@/lib/prisma', async () => ({ prisma: (await h).client }))
vi.mock('@/server/services/announcementService', () => ({ createAnnouncement: async () => ({ id: 'a1' }) }))

const db = await h
const examService = await import('@/server/services/examService')
const reportCards = await import('@/server/services/reportCardService')
const transcripts = await import('@/server/services/transcriptService')
const { invalidateGradeCache } = await import('@/server/services/gradeService')

const YEAR = '2025/2026'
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

function seedTerm(term: number, status = 'RESULTS_APPROVED', classId = 'c1') {
  for (const [key, subject] of [['math', 'Mathematics'], ['eng', 'English']]) {
    const id = `e-${key}-${classId}-t${term}`
    db.insert('exam', {
      id, subject, title: `${subject} end of term`, classId, academicYear: YEAR, term,
      type: 'END_TERM', status, maxMark: 100, caSlot: null,
    })
    db.insert('examMark', { examId: id, studentId: 's1', mark: 75, absent: false, isDraft: false })
    db.insert('examMark', { examId: id, studentId: 's2', mark: 55, absent: false, isDraft: false })
  }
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
  invalidateGradeCache()
  db.insert('class', { id: 'c1', name: 'Form 3A', form: 3, teacherId: 'teacher' })
  for (const [id, firstName] of [['s1', 'Chisomo'], ['s2', 'Thandiwe']]) {
    db.insert('student', {
      id, firstName, lastName: 'Banda', registrationNo: `R-${id}`, classId: 'c1', status: 'ACTIVE', sex: 'FEMALE',
      dateOfBirth: new Date('2010-02-03'),
    })
  }
  db.insert('staffProfile', {
    uid: 'teacher', firstName: 'Mary', lastName: 'Phiri', jobTitle: 'Teacher', department: 'Science',
    role: 'teacher', status: 'ACTIVE', departmentRef: null, dateJoined: new Date('2020-01-01'),
  })
  db.insert('staffProfile', {
    uid: 'head', firstName: 'John', lastName: 'Mwale', jobTitle: 'Head Teacher', department: 'Administration',
    role: 'high_rank', status: 'ACTIVE', departmentRef: null, dateJoined: new Date('2019-01-01'),
  })
  for (let grade = 1; grade <= 9; grade++) {
    db.insert('gradingScale', {
      examType: 'INTERNAL_F3F4', grade: String(grade), minPercent: grade === 9 ? 0 : 90 - grade * 10,
      maxPercent: grade === 1 ? 100 : 99 - grade * 10, pass: grade < 9, label: `Label ${grade}`,
      displayOrder: grade, isActive: true,
    })
  }
  seedTerm(1)
  db.insert('attendance', { studentId: 's1', status: 'PRESENT', date: new Date('2025-09-10') })
  db.insert('attendance', { studentId: 's1', status: 'ABSENT', date: new Date('2025-09-11') })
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
    expect((await card()).student.className).toBe('Form 4A')
  })

  it('takes the Term 3 outcome from the year outcome, and prints none without one', async () => {
    seedTerm(3)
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
    seedTerm(2)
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
})
