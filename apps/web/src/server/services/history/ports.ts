/**
 * apps/web/src/server/services/history/ports.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.1; contract C4 (07-parallel-delivery-contract.md §6).
 * [PURPOSE]: HC's own answer to "which class was this student in that term". INT-5 swaps the default for Student 360's
 *   enrollmentService.classForPeriod; until then, and afterwards as the fallback, it reads the records that exist today.
 *
 *   Order: the term result's class, else the annual result's class, else the student's current class when the year is
 *   the current one, else null. A recorded class whose row is gone answers null: showing today's class in its place
 *   would put the wrong class on an old document.
 *
 *   INT-5: `placementReader` is what callers use. It asks Student 360's placement ledger first (SIS D-14) and keeps
 *   `defaultPlacementReader` as the fallback.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import { getCurrentPeriod } from '@/server/services/settingsService'
import { classForPeriod as ledgerClassForPeriod } from '@/server/services/enrollmentService'

export interface Placement {
  classId: string
  form: number
}

export interface PlacementReader {
  classForPeriod(studentId: string, academicYear: string, term: number): Promise<Placement | null>
}

async function recordedClassId(studentId: string, academicYear: string, term: number): Promise<string | null> {
  const termResult = await prisma.termResult.findFirst({
    where: { studentId, academicYear, term },
    select: { classId: true },
  })
  if (termResult) return termResult.classId

  const annualResult = await prisma.annualResult.findFirst({
    where: { studentId, academicYear },
    select: { classId: true },
  })
  if (annualResult) return annualResult.classId

  const current = await getCurrentPeriod()
  if (academicYear !== current.academicYear) return null

  const student = await prisma.student.findUnique({ where: { id: studentId }, select: { classId: true } })
  return student?.classId ?? null
}

export const defaultPlacementReader: PlacementReader = {
  async classForPeriod(studentId, academicYear, term) {
    const classId = await recordedClassId(studentId, academicYear, term)
    if (!classId) return null
    const found = await prisma.class.findUnique({ where: { id: classId }, select: { form: true } })
    return found ? { classId, form: found.form } : null
  },
}

export const placementReader: PlacementReader = {
  async classForPeriod(studentId, academicYear, term) {
    return (await ledgerClassForPeriod(studentId, academicYear, term))
      ?? defaultPlacementReader.classForPeriod(studentId, academicYear, term)
  },
}
