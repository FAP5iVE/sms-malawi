/**
 * termPublication.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan SIS-1.9.
 *
 * [PURPOSE]: The one rule for whether a term's results may be shown to a learner
 *   or their guardian, taken from the parent portal so both read it from here.
 *
 *   A (class, year, term) is published when at least one end-of-term exam exists
 *   for it and every one of them is RESULTS_RELEASED. Anything we cannot tell is
 *   unpublished, and unlocking one exam hides the term again until re-release.
 *
 *   This does not replace the fee gate: both apply. Staff reads are not filtered.
 */
import 'server-only'

interface PublicationExam {
  classId: unknown
  academicYear: unknown
  term: unknown
  status: unknown
}

/** Only what is read here, so Prisma and the parent portal's database seam both fit. */
export interface PublicationReader {
  exam: {
    findMany(args: {
      where: { type: 'END_TERM'; classId: string | { in: string[] }; academicYear?: string; term?: number }
    }): PromiseLike<readonly PublicationExam[]>
  }
}

export const publicationKey = (classId: unknown, academicYear: unknown, term: unknown): string =>
  `${String(classId)}|${String(academicYear)}|${Number(term)}`

/** The published (class, year, term) keys among the classes named by these result rows. */
export async function publishedTermKeys(
  db: PublicationReader,
  rows: ReadonlyArray<{ classId?: unknown }>,
): Promise<Set<string>> {
  const classIds = [...new Set(rows.map((r) => r.classId).filter((c): c is string => typeof c === 'string'))]
  if (classIds.length === 0) return new Set()

  const exams = await db.exam.findMany({ where: { type: 'END_TERM', classId: { in: classIds } } })
  const allReleased = new Map<string, boolean>()
  for (const e of exams) {
    const key = publicationKey(e.classId, e.academicYear, e.term)
    allReleased.set(key, (allReleased.get(key) ?? true) && e.status === 'RESULTS_RELEASED')
  }
  return new Set([...allReleased].filter(([, released]) => released).map(([key]) => key))
}

export async function isTermPublished(
  db: PublicationReader, classId: string, academicYear: string, term: number,
): Promise<boolean> {
  const exams = await db.exam.findMany({ where: { type: 'END_TERM', classId, academicYear, term } })
  return exams.length > 0 && exams.every((e) => e.status === 'RESULTS_RELEASED')
}
