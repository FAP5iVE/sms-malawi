/**
 * apps/web/src/server/services/history/academicTerms.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.1; decision HD-08.
 * [PURPOSE]: The dates of each term, kept per academic year, so that last year's figures are counted over last year's
 *   terms. A term with no row uses the built-in ACADEMIC_TERMS dates.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import * as auditService from '@/server/services/auditService'
import { getTermDatesForYear, parseAcademicYear, type TermNumber } from '@shared/constants/malawi/academic'
import { formatTermDay, type AcademicTermCalendar, type AcademicTermInput, type AcademicTermsSave, type AcademicTermView } from '@shared/schemas/history'
import type { HistoryDb } from './contracts'

const toDay = (date: Date) => date.toISOString().slice(0, 10)
const fromDay = (day: string) => new Date(`${day}T00:00:00.000Z`)

export async function getTermCalendar(academicYear: string, db: HistoryDb = prisma): Promise<AcademicTermCalendar> {
  const rows = await db.academicTerm.findMany({ where: { academicYear }, orderBy: { term: 'asc' } })
  return {
    academicYear,
    terms: getTermDatesForYear(academicYear).map((d) => {
      const row = rows.find((r) => r.term === d.term)
      return {
        term: d.term,
        startDate: row ? toDay(row.startDate) : d.start,
        endDate: row ? toDay(row.endDate) : d.end,
        source: row ? ('entered' as const) : ('default' as const),
        defaultStartDate: d.start,
        defaultEndDate: d.end,
      }
    }),
  }
}

/** The entered date range of one term, from the first moment of its start day to the last of its end day. */
export async function findTermRange(
  academicYear: string,
  term: number,
  db: HistoryDb = prisma,
): Promise<{ start: Date; end: Date } | null> {
  const row = await db.academicTerm.findUnique({
    where: { academicYear_term: { academicYear: academicYear.trim(), term } },
  })
  if (!row) return null
  return { start: row.startDate, end: new Date(`${toDay(row.endDate)}T23:59:59.999Z`) }
}

const enteredOnly = (calendar: AcademicTermCalendar): AcademicTermInput[] =>
  calendar.terms
    .filter((t) => t.source === 'entered')
    .map((t) => ({ term: t.term, startDate: t.startDate, endDate: t.endDate }))

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status })
const changedElsewhere = () => httpError(409, 'Someone else changed these term dates. Reload and try again.')

/**
 * Terms must not overlap across the year boundary either, or a day would be counted in two academic years. Only
 * pairs where a school has entered at least one side are compared.
 */
async function assertClearOfNeighbours(academicYear: string, terms: AcademicTermInput[], db: HistoryDb) {
  const { startYear, endYear } = parseAcademicYear(academicYear)
  const previousYear = `${startYear - 1}/${startYear}`
  const nextYear = `${endYear}/${endYear + 1}`
  const [previous, next] = await Promise.all([getTermCalendar(previousYear, db), getTermCalendar(nextYear, db)])

  const mine = (term: TermNumber): AcademicTermView => {
    const own = terms.find((t) => t.term === term)
    const fallback = getTermDatesForYear(academicYear).find((d) => d.term === term)!
    return {
      term,
      startDate: own?.startDate ?? fallback.start,
      endDate: own?.endDate ?? fallback.end,
      source: own ? 'entered' : 'default',
      defaultStartDate: fallback.start,
      defaultEndDate: fallback.end,
    }
  }

  const boundaries = [
    { earlier: previous.terms[2]!, earlierYear: previousYear, later: mine(1), laterYear: academicYear, other: null },
    { earlier: mine(3), earlierYear: academicYear, later: next.terms[0]!, laterYear: nextYear, other: nextYear },
  ]
  for (const { earlier, earlierYear, later, laterYear, other } of boundaries) {
    if (later.startDate > earlier.endDate || (earlier.source === 'default' && later.source === 'default')) continue
    const enterFirst = other && later.source === 'default' ? ` Enter Term 1 of ${other} first.` : ''
    throw httpError(400,
      `Term 1 of ${laterYear} must start after Term 3 of ${earlierYear} ends (${formatTermDay(earlier.endDate)}).${enterFirst}`)
  }
}

/** Prisma's codes for "another transaction got there first". */
const CONFLICT_CODES = new Set(['P2002', 'P2034'])

/**
 * Replaces the year's entered terms with `input.terms` (already validated by AcademicTermsSaveSchema). Refused with
 * 409 when the stored terms are no longer `input.expected`. The change and its audit entry commit together.
 * Serializable, so two saves at the same moment cannot merge into overlapping terms.
 */
export async function saveTermCalendar(
  input: AcademicTermsSave,
  actor: { uid: string; role: string },
): Promise<AcademicTermCalendar> {
  const { academicYear } = input
  const byTerm = (list: AcademicTermInput[]) =>
    JSON.stringify([...list].sort((a, b) => a.term - b.term).map(({ term, startDate, endDate }) => ({ term, startDate, endDate })))
  const terms = [...input.terms].sort((a, b) => a.term - b.term)

  try {
    return await prisma.$transaction(async (tx) => {
      const before = enteredOnly(await getTermCalendar(academicYear, tx))
      if (byTerm(before) === byTerm(terms)) return getTermCalendar(academicYear, tx)
      if (byTerm(before) !== byTerm(input.expected)) throw changedElsewhere()
      await assertClearOfNeighbours(academicYear, terms, tx)

      const kept: TermNumber[] = terms.map((t) => t.term)
      await tx.academicTerm.deleteMany({ where: { academicYear, term: { notIn: kept } } })
      for (const t of terms) {
        const dates = { startDate: fromDay(t.startDate), endDate: fromDay(t.endDate) }
        await tx.academicTerm.upsert({
          where: { academicYear_term: { academicYear, term: t.term } },
          create: { academicYear, term: t.term, ...dates },
          update: dates,
        })
      }
      await auditService.log({
        action: 'academic_terms.updated',
        entityType: 'AcademicTerm',
        entityId: academicYear,
        actorUid: actor.uid,
        actorRole: actor.role,
        metadata: { before: { terms: before }, after: { terms } },
      }, tx)
      return getTermCalendar(academicYear, tx)
    }, { isolationLevel: 'Serializable' })
  } catch (err) {
    if (CONFLICT_CODES.has((err as { code?: string }).code ?? '')) {
      throw changedElsewhere()
    }
    throw err
  }
}
