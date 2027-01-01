// @vitest-environment node
/**
 * Historical Continuity HC-2.1 — published term results are sealed as numbered versions. The real examService,
 * reportCardService and history services run against a small in-memory database whose transactions roll back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Row } from './memoryDb'

const h = vi.hoisted(async () => {
  const { createMemoryDb } = await import('./memoryDb')
  return createMemoryDb()
})

vi.mock('@/lib/prisma', async () => ({ prisma: (await h).client }))
vi.mock('@/server/services/announcementService', () => ({ createAnnouncement: async () => ({ id: 'a1' }) }))

const db = await h
const examService = await import('@/server/services/examService')
const reportCardService = await import('@/server/services/reportCardService')
const { examResultsAdapter } = await import('@/server/services/approvals/academicAdapters')
const { invalidateGradeCache } = await import('@/server/services/gradeService')

const YEAR = '2025/2026'
const officer = { uid: 'officer', role: 'exam_officer' as const }
const head = { uid: 'head', role: 'high_rank' as const }
const teacher = { uid: 'teacher', role: 'teacher' as const }

const release = () => examService.releaseTermEndResults(YEAR, 1, head)
const revisions = (studentId?: string) =>
  db.rows('termResultRevision').filter((r) => !studentId || r.studentId === studentId)
const result = (studentId: string) => db.rows('termResult').find((r) => r.studentId === studentId)!
const content = (row: Row) => row.content as Record<string, never> & {
  className: string
  classForm: number
  classTeacher: { name: string } | null
  headTeacher: { name: string } | null
  comments: { classTeacher: string; headTeacher: string }
  attendance: { daysPresent: number; daysAbsent: number; totalSchoolDays: number }
  subjects: Array<{ subject: string; mark: number; grade: string; remarks: string; points: number | null }>
}

function mark(examId: string, studentId: string, value: number) {
  const row = db.rows('examMark').find((m) => m.examId === examId && m.studentId === studentId)!
  row.mark = value
}

/** Reopen an exam, change a mark, and take it back to approved. */
async function correct(examId: string, studentId: string, value: number, reason: string) {
  await examService.unlockMarks(examId, officer, { reason })
  mark(examId, studentId, value)
  db.rows('exam').find((e) => e.id === examId)!.status = 'RESULTS_APPROVED'
}

beforeEach(() => {
  db.reset()
  invalidateGradeCache()
  db.insert('class', { id: 'c1', name: 'Form 3A', form: 3, teacherId: 'teacher' })
  for (const [id, firstName] of [['s1', 'Chisomo'], ['s2', 'Thandiwe']]) {
    db.insert('student', {
      id, firstName, lastName: 'Banda', registrationNo: `R-${id}`, classId: 'c1', status: 'ACTIVE', sex: 'FEMALE',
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
  for (const [id, subject] of [['e-math', 'Mathematics'], ['e-eng', 'English']]) {
    db.insert('exam', {
      id, subject, title: `${subject} end of term`, classId: 'c1', academicYear: YEAR, term: 1,
      type: 'END_TERM', status: 'RESULTS_APPROVED', maxMark: 100, caSlot: null,
    })
    db.insert('examMark', { examId: id, studentId: 's1', mark: 75, absent: false, isDraft: false })
    db.insert('examMark', { examId: id, studentId: 's2', mark: 55, absent: false, isDraft: false })
  }
  db.insert('attendance', { studentId: 's1', status: 'PRESENT', date: new Date('2025-09-10') })
  db.insert('attendance', { studentId: 's1', status: 'ABSENT', date: new Date('2025-09-11') })
})

describe('releasing results seals them', () => {
  it('seals version 1 for every student and reports it', async () => {
    const response = await release()

    expect(revisions().map((r) => [r.studentId, r.revisionNo])).toEqual([['s1', 1], ['s2', 1]])
    expect(result('s1').currentRevisionId).toBe(revisions('s1')[0]!.id)
    expect(result('s1').releasedAt).toBeInstanceOf(Date)
    expect(response.sealed).toEqual([{ classId: 'c1', className: 'Form 3A', version: 1, students: 2 }])
    expect(response.notSealed).toEqual([])
  })

  it('freezes what the report card prints', async () => {
    await release()

    const sealed = content(revisions('s1')[0]!)
    expect(sealed.className).toBe('Form 3A')
    expect(sealed.classForm).toBe(3)
    expect(sealed.classTeacher?.name).toBe('Mary Phiri')
    expect(sealed.headTeacher?.name).toBe('John Mwale')
    expect(sealed.attendance).toEqual({ daysPresent: 1, daysAbsent: 1, totalSchoolDays: 2 })
    expect(sealed.subjects.map((s) => [s.subject, s.mark, s.grade, s.remarks, s.points])).toEqual([
      ['English', 75, '2', 'Label 2', 2],
      ['Mathematics', 75, '2', 'Label 2', 2],
    ])
    expect(db.rows('academicPolicyRevision').map((r) => r.id)).toContain(revisions('s1')[0]!.policyRevisionId)
  })

  it('changes nothing when Release is pressed again, even after attendance and the class teacher change', async () => {
    await release()
    const before = structuredClone(revisions())
    db.insert('attendance', { studentId: 's1', status: 'PRESENT', date: new Date('2025-09-12') })
    db.rows('class')[0]!.teacherId = 'head'

    const response = await release()

    expect(revisions()).toEqual(before)
    expect(response.sealed).toEqual([])
  })

  it('seals results published before this version as they stand, without recalculating them', async () => {
    await release()
    db.tables.termResultRevision = []
    for (const row of db.rows('termResult')) Object.assign(row, { currentRevisionId: null, releasedAt: null })
    result('s1').average = 12.5 // would be overwritten by a recalculation

    await release()

    expect(result('s1').average).toBe(12.5)
    expect(revisions('s1')).toHaveLength(1)
    expect(result('s1').currentRevisionId).toBe(revisions('s1')[0]!.id)
  })

  it('reports a class that could not be sealed and seals it on the next press', async () => {
    db.failures['termResultRevision.createMany'] = 1

    const first = await release()

    expect(first.notSealed).toEqual([{ classId: 'c1', className: 'Form 3A', reason: expect.any(String) }])
    expect(revisions()).toEqual([])
    expect(result('s1').currentRevisionId).toBeNull()

    const second = await release()

    expect(second.sealed).toEqual([{ classId: 'c1', className: 'Form 3A', version: 1, students: 2 }])
  })
})

describe('reopening published results', () => {
  it('is refused without a reason, and changes nothing', async () => {
    await release()

    await expect(examService.unlockMarks('e-math', officer)).rejects.toMatchObject({ status: 400 })
    await expect(examService.unlockMarks('e-math', officer, { reason: '  ' })).rejects.toMatchObject({ status: 400 })

    expect(db.rows('exam').find((e) => e.id === 'e-math')!.status).toBe('RESULTS_RELEASED')
    expect(result('s1').currentRevisionId).not.toBeNull()
  })

  it('needs no reason before anything was published', async () => {
    await examService.unlockMarks('e-math', officer)

    expect(db.rows('exam').find((e) => e.id === 'e-math')!.status).toBe('MARKS_PENDING')
  })

  it('records the reason and marks the class as not finalised', async () => {
    await release()

    await examService.unlockMarks('e-math', officer, { reason: 'Mathematics script re-marked' })

    const audit = db.rows('auditLog').find((a) => a.action === 'exam.marks_unlocked')!
    expect(audit.metadata).toMatchObject({ context: { reason: 'Mathematics script re-marked' } })
    expect(db.rows('termResult').map((r) => r.currentRevisionId)).toEqual([null, null])
    expect(revisions()).toHaveLength(2) // nothing sealed is ever removed
  })

  it('rolls back entirely when the audit entry cannot be written', async () => {
    await release()
    db.failures['auditLog.create'] = 1

    await expect(examService.unlockMarks('e-math', officer, { reason: 'Re-marked' })).rejects.toThrow()

    expect(db.rows('exam').find((e) => e.id === 'e-math')!.status).toBe('RESULTS_RELEASED')
    expect(result('s1').currentRevisionId).not.toBeNull()
  })

  it('seals version 2 with the reason once the corrected results are released', async () => {
    await release()
    await correct('e-math', 's1', 85, 'Mathematics script re-marked')

    await release()

    const [v1, v2] = revisions('s1')
    expect([v1!.revisionNo, v2!.revisionNo]).toEqual([1, 2])
    expect(v2!.changeReasons).toEqual(['Mathematics script re-marked'])
    expect(v2!.supersedesRevisionId).toBe(v1!.id)
    expect(result('s1').currentRevisionId).toBe(v2!.id)
    expect(content(v1!).subjects.find((s) => s.subject === 'Mathematics')!.mark).toBe(75)
    expect(content(v2!).subjects.find((s) => s.subject === 'Mathematics')!.mark).toBe(85)
  })

  it('keeps a student on their version when nothing about their results changed', async () => {
    await release()
    await correct('e-math', 's1', 85, 'Re-marked')

    await release()

    expect(revisions('s2')).toHaveLength(1)
    expect(result('s2').currentRevisionId).toBe(revisions('s2')[0]!.id)
  })

  it('asks for a reason when a continuous assessment of published results is reopened', async () => {
    await release()
    db.insert('exam', {
      id: 'e-ca', subject: 'Mathematics', title: 'CA 1', classId: 'c1', academicYear: YEAR, term: 1,
      type: 'CAT', status: 'MARKS_FINAL', maxMark: 20, caSlot: 1,
    })

    await expect(examService.unlockMarks('e-ca', officer)).rejects.toMatchObject({ status: 400 })
  })

  it('does not seal stale figures when the recalculation after a reopen fails', async () => {
    await release()
    await correct('e-math', 's1', 85, 'Re-marked')
    db.failures['termResult.upsert'] = 1

    const failed = await release()
    expect(failed.notComputed).toHaveLength(1)
    expect(revisions('s1')).toHaveLength(1)

    await release()

    expect(revisions('s1')).toHaveLength(2)
    expect(revisions('s1')[1]!.changeReasons).toEqual(['Re-marked'])
  })

  it('passes the approvals send-back note through as the reason', async () => {
    db.rows('exam')[0]!.status = 'MARKS_FINAL'

    await examResultsAdapter.return!('e-math', officer, { notes: 'Check question 4' })

    const audit = db.rows('auditLog').find((a) => a.action === 'exam.marks_unlocked')!
    expect(audit.metadata).toMatchObject({ context: { reason: 'Check question 4' } })
  })
})

describe('recalculating', () => {
  it('is refused for published, finalised results', async () => {
    await release()

    await expect(examService.computeTermResults('c1', YEAR, 1, 'officer'))
      .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/reopen/i) })
  })

  it('by hand, for released results that were never finalised, finalises them', async () => {
    db.failures['termResult.upsert'] = 1
    await release()
    expect(revisions()).toEqual([])

    await examService.computeTermResults('c1', YEAR, 1, 'officer', { actorRole: 'exam_officer' })

    expect(revisions().map((r) => r.revisionNo)).toEqual([1, 1])
  })

  it('does not finalise a class whose results are not all released', async () => {
    db.rows('exam')[0]!.status = 'RESULTS_RELEASED'

    await examService.computeTermResults('c1', YEAR, 1, 'officer', { actorRole: 'exam_officer' })

    expect(db.rows('termResult')).toHaveLength(2)
    expect(revisions()).toEqual([])
  })
})

describe('a comment edited after publication', () => {
  const comment = (studentId: string, text: string) => reportCardService.saveComment(
    { studentId, term: 1, academicYear: YEAR, kind: 'CLASS_TEACHER', comment: text }, teacher,
  )

  it('seals a new version of that student only, changing only the comment', async () => {
    await release()
    db.insert('attendance', { studentId: 's1', status: 'PRESENT', date: new Date('2025-09-12') })

    await comment('s1', 'A strong term.')

    const [v1, v2] = revisions('s1')
    expect(v2!.changeReasons).toEqual(['Comment edited after release'])
    expect(content(v2!).comments.classTeacher).toBe('A strong term.')
    expect(content(v2!).attendance).toEqual(content(v1!).attendance)
    expect(revisions('s2')).toHaveLength(1)
    expect(result('s1').currentRevisionId).toBe(v2!.id)
  })

  it('seals nothing when the comment did not change', async () => {
    await release()
    await comment('s1', 'A strong term.')

    await comment('s1', 'A strong term.')

    expect(revisions('s1')).toHaveLength(2)
  })

  it('before publication is simply part of version 1', async () => {
    db.rows('exam').forEach((e) => { e.status = 'RESULTS_RELEASED' })
    db.failures['termResultRevision.createMany'] = 1
    await release()
    await examService.computeTermResults('c1', YEAR, 1, 'officer', { allowReleased: true })
    await comment('s1', 'Keep it up.')
    expect(revisions()).toEqual([])

    await release()

    expect(content(revisions('s1')[0]!).comments.classTeacher).toBe('Keep it up.')
  })
})

describe('after students have changed classes', () => {
  /** s1 and s2 move up; s3, whose results for the term belong to another class, moves into this one. */
  function promote() {
    for (const s of db.rows('student')) s.classId = 'c2'
    db.insert('student', {
      id: 's3', firstName: 'Yamikani', lastName: 'Moyo', registrationNo: 'R-s3', classId: 'c1', status: 'ACTIVE', sex: 'MALE',
    })
    db.insert('termResult', {
      studentId: 's3', classId: 'c0', academicYear: YEAR, term: 1, totalMark: 140, average: 70, grade: '',
      passStatus: true, subjectResults: {}, classTotal: 30,
    })
  }

  it('recalculating an earlier term leaves another class\'s result alone', async () => {
    db.rows('exam').forEach((e) => { e.status = 'RESULTS_RELEASED' })
    promote()

    await examService.computeTermResults('c1', YEAR, 1, 'officer', { actorRole: 'exam_officer' })

    expect(result('s3')).toMatchObject({ classId: 'c0', average: 70, classTotal: 30 })
  })

  it('says that corrected results could not be recalculated, instead of sealing the old figures as new', async () => {
    await release()
    await correct('e-math', 's1', 85, 'Re-marked')
    promote()

    const response = await release()

    expect(response.notSealed).toEqual([{ classId: 'c1', className: 'Form 3A', reason: expect.stringMatching(/no longer in this class/) }])
    expect(response.sealed).toEqual([])
    expect(result('s1').currentRevisionId).toBeNull()
  })
})

describe('results published before versions existed, then reopened', () => {
  it('are recalculated before they are first sealed, even if the first attempt fails', async () => {
    await release()
    db.tables.termResultRevision = []
    for (const row of db.rows('termResult')) Object.assign(row, { currentRevisionId: null, releasedAt: null })
    await correct('e-math', 's1', 85, 'Re-marked')
    db.failures['termResult.upsert'] = 1
    await release()
    expect(revisions()).toEqual([])

    await release()

    expect(content(revisions('s1')[0]!).subjects.find((s) => s.subject === 'Mathematics')!.mark).toBe(85)
  })
})

describe('releasing one exam on its own', () => {
  it('seals the corrected version when it completes results that were published before', async () => {
    await release()
    await correct('e-math', 's1', 85, 'Re-marked')

    await examService.releaseResults('e-math', head)

    expect(revisions('s1')).toHaveLength(2)
    expect(content(revisions('s1')[1]!).subjects.find((s) => s.subject === 'Mathematics')!.mark).toBe(85)
  })

  it('calculates nothing for results that were never published, as before', async () => {
    await examService.releaseResults('e-math', head)
    await examService.releaseResults('e-eng', head)

    expect(db.rows('termResult')).toEqual([])
    expect(revisions()).toEqual([])
  })
})
