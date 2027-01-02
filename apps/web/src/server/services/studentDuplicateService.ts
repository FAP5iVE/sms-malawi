/**
 * apps/web/src/server/services/studentDuplicateService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-3.4 (docs/student-360, Part 1 D-07, Part 4 §5).
 * [PURPOSE]: "Is this person already a student?" for admitting an applicant and for adding a student by hand.
 *   A match is the same NRB number, or the same first name, last name and date of birth. Reads only: what may be
 *   done about a match is decided by duplicateOptions() (@shared/constants/admissions) and by the callers.
 */
import 'server-only'

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { ApiDuplicateCode, ApiDuplicateMatch } from '@shared/types/api'

export interface PersonToMatch {
  firstName: string
  lastName: string
  dateOfBirth: Date | string
  nrbNumber?: string | null
}

export interface FeeViewer {
  seesFeeStatus: boolean
  seesAmounts: boolean
}

/** Case, spaces at the ends and doubled spaces do not make two people. */
const nameKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()
const nrbKey = (value: string | null | undefined) => value?.trim().toUpperCase() || null

function birthDay(value: Date | string): { gte: Date; lt: Date } | null {
  const start = new Date(typeof value === 'string' ? `${value.slice(0, 10)}T00:00:00.000Z` : value)
  if (Number.isNaN(start.getTime())) return null
  start.setUTCHours(0, 0, 0, 0)
  return { gte: start, lt: new Date(start.getTime() + 24 * 60 * 60 * 1000) }
}

const SELECT = {
  id: true, registrationNo: true, firstName: true, lastName: true, dateOfBirth: true,
  status: true, nrbNumber: true, exitDate: true, exitReason: true,
} as const

/**
 * Held until the transaction ends, so two admissions of one person cannot both find no match. Take it, then
 * call findDuplicateStudents() again inside the same transaction.
 */
export async function lockPerson(tx: Prisma.TransactionClient, person: PersonToMatch): Promise<void> {
  const day = birthDay(person.dateOfBirth)?.gte.toISOString().slice(0, 10) ?? ''
  const key = `student.person:${nameKey(person.firstName)}|${nameKey(person.lastName)}|${day}`
  await tx.$queryRaw`SELECT 1 AS "held" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))) AS "lock"`
}

/** Every matching student, NRB matches first. Fee fields are complete here: pass the result through forViewer(). */
export async function findDuplicateStudents(
  person: PersonToMatch,
  db: Pick<Prisma.TransactionClient, 'student' | 'invoice'> = prisma,
): Promise<ApiDuplicateMatch[]> {
  const nrb = nrbKey(person.nrbNumber)
  const day = birthDay(person.dateOfBirth)
  const [bornThatDay, sameNumber] = await Promise.all([
    day ? db.student.findMany({ where: { dateOfBirth: day }, select: SELECT }) : [],
    nrb
      ? db.student.findMany({ where: { nrbNumber: { equals: nrb, mode: 'insensitive' } }, select: SELECT })
      : [],
  ])

  const first = nameKey(person.firstName)
  const last = nameKey(person.lastName)
  const found = new Map<string, { row: (typeof bornThatDay)[number]; matchedOn: ApiDuplicateMatch['matchedOn'] }>()
  // The database comparison reads "_" and "%" as wildcards, so the number is compared again here.
  for (const row of sameNumber) {
    if (nrbKey(row.nrbNumber) === nrb) found.set(row.id, { row, matchedOn: ['NRB'] })
  }
  for (const row of bornThatDay) {
    if (nameKey(row.firstName) !== first || nameKey(row.lastName) !== last) continue
    const already = found.get(row.id)
    if (already) already.matchedOn.push('NAME_AND_BIRTH_DATE')
    else found.set(row.id, { row, matchedOn: ['NAME_AND_BIRTH_DATE'] })
  }
  if (found.size === 0) return []

  const owed = await db.invoice.groupBy({
    by:    ['studentId'],
    where: { studentId: { in: [...found.keys()] }, status: { not: 'VOID' }, balance: { gt: 0 } },
    _sum:  { balance: true },
  })
  const balances = new Map(owed.map((o) => [o.studentId, o._sum.balance]))

  return [...found.values()]
    .map(({ row, matchedOn }): ApiDuplicateMatch => {
      const balance = balances.get(row.id) ?? null
      const held = nrbKey(row.nrbNumber)
      return {
        studentId:          row.id,
        registrationNo:     row.registrationNo,
        firstName:          row.firstName,
        lastName:           row.lastName,
        dateOfBirth:        row.dateOfBirth.toISOString().slice(0, 10),
        status:             row.status,
        matchedOn,
        nrbDiffers:         Boolean(nrb && held && nrb !== held),
        exitDate:           row.exitDate ? row.exitDate.toISOString().slice(0, 10) : null,
        exitReason:         row.exitReason,
        hasOutstandingFees: balance !== null,
        outstandingBalance: balance === null ? null : balance.toFixed(2),
      }
    })
    .sort((a, b) =>
      Number(b.matchedOn.includes('NRB')) - Number(a.matchedOn.includes('NRB')) ||
      a.registrationNo.localeCompare(b.registrationNo))
}

/** A role that may not see money never receives it. */
export function forViewer(matches: ApiDuplicateMatch[], viewer: FeeViewer): ApiDuplicateMatch[] {
  return matches.map((m) => ({
    ...m,
    hasOutstandingFees: viewer.seesFeeStatus || viewer.seesAmounts ? m.hasOutstandingFees : null,
    outstandingBalance: viewer.seesAmounts ? m.outstandingBalance : null,
  }))
}

export const describeMatch = (m: ApiDuplicateMatch) => `${m.registrationNo} ${m.firstName} ${m.lastName}`

export function duplicateError(message: string, code: ApiDuplicateCode, duplicates: ApiDuplicateMatch[]) {
  return Object.assign(new Error(message), { status: 409, code, duplicates })
}
