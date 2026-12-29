/**
 * apps/web/src/server/services/history/publishedResults.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.4 (docs/historical-continuity/03 §5).
 * [PURPOSE]: The sealed version that stands for each published term result. Report cards and transcripts read it.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import type { SealedTermResult } from '@shared/schemas/history'

interface ResultRow { id: string; currentRevisionId: string | null }

export function resultsBeingFinalised() {
  return Object.assign(
    new Error('Results are being finalised. An exam officer can finish this by pressing Release End-of-Term again.'),
    { status: 409, code: 'RESULTS_BEING_FINALISED' },
  )
}

/**
 * The content of each row's version, by term result id. A null pointer on a published term means an exam that does
 * not change the published figures was reopened, or sealing did not finish: the latest version still stands. A row
 * with no version at all is refused rather than rebuilt from today's data.
 */
export async function sealedContentFor(rows: readonly ResultRow[]): Promise<Map<string, SealedTermResult>> {
  const found = await Promise.all(rows.map(async (row) => {
    const revision = row.currentRevisionId
      ? await prisma.termResultRevision.findUnique({ where: { id: row.currentRevisionId }, select: { content: true } })
      : await prisma.termResultRevision.findFirst({
        where: { termResultId: row.id }, orderBy: { revisionNo: 'desc' }, select: { content: true },
      })
    if (!revision) throw resultsBeingFinalised()
    return [row.id, revision.content as unknown as SealedTermResult] as const
  }))
  return new Map(found)
}

/** The version each of these terms is read from, for the terms of this student that have one. */
export async function sealedRevisionIds(
  studentId: string,
  terms: ReadonlyArray<{ academicYear: string; term: number }>,
): Promise<string[]> {
  const rows = await prisma.termResult.findMany({
    where: { studentId }, select: { id: true, academicYear: true, term: true, currentRevisionId: true },
  })
  const wanted = new Set(terms.map((t) => `${t.academicYear}:${t.term}`))
  const ids = await Promise.all(rows.filter((r) => wanted.has(`${r.academicYear}:${r.term}`)).map(async (row) => (
    row.currentRevisionId
    ?? (await prisma.termResultRevision.findFirst({
      where: { termResultId: row.id }, orderBy: { revisionNo: 'desc' }, select: { id: true },
    }))?.id
    ?? null
  )))
  return ids.filter((id): id is string => id !== null).sort()
}
