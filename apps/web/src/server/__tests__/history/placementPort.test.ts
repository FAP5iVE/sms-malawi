// @vitest-environment node
/**
 * Historical Continuity HC-0.1 — the default placement reader (Part 7 §6 C4): the term result's class, else the
 * annual result's class, else the current class for the current year only, else nothing.
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakePrisma } from '../../../../test/fakePrisma'

const tables = vi.hoisted(() => ({
  termResult: [{ studentId: 's1', academicYear: '2025/2026', term: 1, classId: 'c-term' }],
  annualResult: [{ studentId: 's1', academicYear: '2024/2025', classId: 'c-annual' }],
  studentEnrollment: [
    {
      studentId: 's-moved', academicYear: '2025/2026', classId: 'c-ledger', form: 1,
      startDate: new Date('2025-09-01'), endDate: null as Date | null, createdAt: new Date('2025-09-01'),
    },
  ],
  student: [{ id: 's1', classId: 'c-now' }, { id: 's-noclass', classId: null }, { id: 's-orphan', classId: 'c-now' }],
  class: [{ id: 'c-term', form: 2 }, { id: 'c-annual', form: 1 }, { id: 'c-now', form: 3 }],
}))

vi.mock('@/lib/prisma', () => ({ prisma: makeFakePrisma(tables) }))
vi.mock('@/server/services/settingsService', () => ({
  getCurrentPeriod: async () => ({ academicYear: '2026/2027', term: 1 }),
  get: async () => '2026/2027',
}))

import { defaultPlacementReader as reader, placementReader } from '@/server/services/history/ports'

tables.termResult.push({ studentId: 's-orphan', academicYear: '2026/2027', term: 1, classId: 'c-gone' })

describe('default placement reader', () => {
  it('returns the class and form recorded on that term result', async () => {
    await expect(reader.classForPeriod('s1', '2025/2026', 1)).resolves.toEqual({ classId: 'c-term', form: 2 })
  })

  it('does not borrow another term’s result', async () => {
    await expect(reader.classForPeriod('s1', '2025/2026', 2)).resolves.toBeNull()
  })

  it('falls back to the annual result for that year', async () => {
    await expect(reader.classForPeriod('s1', '2024/2025', 3)).resolves.toEqual({ classId: 'c-annual', form: 1 })
  })

  it('uses the current class only for the current year', async () => {
    await expect(reader.classForPeriod('s1', '2026/2027', 1)).resolves.toEqual({ classId: 'c-now', form: 3 })
    await expect(reader.classForPeriod('s1', '2023/2024', 1)).resolves.toBeNull()
  })

  it('answers null when nothing is known', async () => {
    await expect(reader.classForPeriod('nobody', '2026/2027', 1)).resolves.toBeNull()
    await expect(reader.classForPeriod('s-noclass', '2026/2027', 1)).resolves.toBeNull()
  })

  it('answers null, not the current class, when the recorded class no longer exists', async () => {
    await expect(reader.classForPeriod('s-orphan', '2026/2027', 1)).resolves.toBeNull()
  })
})

describe('placement reader (INT-5)', () => {
  it('takes the class from the placement history over the one on the term result', async () => {
    tables.termResult.push({ studentId: 's-moved', academicYear: '2025/2026', term: 1, classId: 'c-term' })
    await expect(placementReader.classForPeriod('s-moved', '2025/2026', 1))
      .resolves.toMatchObject({ classId: 'c-ledger', form: 1 })
  })

  it('answers as the default reader does where no placement was recorded', async () => {
    await expect(placementReader.classForPeriod('s1', '2025/2026', 1)).resolves.toEqual({ classId: 'c-term', form: 2 })
    await expect(placementReader.classForPeriod('nobody', '2026/2027', 1)).resolves.toBeNull()
  })
})
