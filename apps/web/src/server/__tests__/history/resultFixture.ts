/**
 * apps/web/src/server/__tests__/history/resultFixture.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.
 * [PURPOSE]: One class of two students with one approved term, shared by the report card and document tests.
 *   Test code only.
 */
import type { createMemoryDb } from './memoryDb'

type Db = ReturnType<typeof createMemoryDb>

export const YEAR = '2025/2026'

export function seedTerm(db: Db, term: number, status = 'RESULTS_APPROVED', classId = 'c1') {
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

/** The school as each test starts. The caller resets its own caches. */
export function seedSchool(db: Db) {
  db.reset()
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
  seedTerm(db, 1)
  db.insert('attendance', { studentId: 's1', status: 'PRESENT', date: new Date('2025-09-10') })
  db.insert('attendance', { studentId: 's1', status: 'ABSENT', date: new Date('2025-09-11') })
}
