/**
 * termPublication.test.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan SIS-1.9, unit cases from 06 §5.
 */
import { describe, it, expect } from 'vitest'
import { isTermPublished, publicationKey, publishedTermKeys, type PublicationReader } from '../termPublication'

interface Row { classId: string; academicYear: string; term: number; status: string; type: 'END_TERM' | 'MID_TERM' }

function reader(rows: Row[]): PublicationReader {
  return {
    exam: {
      async findMany({ where }) {
        const inClass = (id: string) => (typeof where.classId === 'string' ? where.classId === id : where.classId.in.includes(id))
        return rows.filter((r) => r.type === where.type && inClass(r.classId)
          && (where.academicYear === undefined || r.academicYear === where.academicYear)
          && (where.term === undefined || r.term === where.term))
      },
    },
  }
}

const exam = (over: Partial<Row> = {}): Row => ({
  classId: 'a', academicYear: '2026/2027', term: 1, type: 'END_TERM', status: 'RESULTS_RELEASED', ...over,
})

describe('term publication', () => {
  it('is unpublished when the term has no end-of-term exam', async () => {
    expect(await isTermPublished(reader([]), 'a', '2026/2027', 1)).toBe(false)
    expect(await isTermPublished(reader([exam({ type: 'MID_TERM' })]), 'a', '2026/2027', 1)).toBe(false)
  })

  it('is published only when every end-of-term exam is released', async () => {
    expect(await isTermPublished(reader([exam(), exam()]), 'a', '2026/2027', 1)).toBe(true)
    expect(await isTermPublished(reader([exam(), exam({ status: 'MARKS_PENDING' })]), 'a', '2026/2027', 1)).toBe(false)
  })

  it('does not borrow a release from another class, year or term', async () => {
    const db = reader([exam({ classId: 'b' }), exam({ academicYear: '2025/2026' }), exam({ term: 2 })])
    expect(await isTermPublished(db, 'a', '2026/2027', 1)).toBe(false)
  })

  it('answers for several classes and terms in one read', async () => {
    const db = reader([exam(), exam({ term: 2, status: 'RESULTS_APPROVED' }), exam({ classId: 'b', term: 2 })])
    const keys = await publishedTermKeys(db, [{ classId: 'a' }, { classId: 'b' }, { classId: undefined }])
    expect([...keys].sort()).toEqual([publicationKey('a', '2026/2027', 1), publicationKey('b', '2026/2027', 2)].sort())
  })
})
