/**
 * apps/web/src/server/services/history/documentService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.3 (docs/historical-continuity/03-service-and-workflow-spec.md §5).
 * [PURPOSE]: The one way a report card or transcript is saved. The same content gives back the same file; changed
 *   content gives a new file and marks the earlier one superseded. Nothing is overwritten or deleted. A preview of
 *   results that are not released is saved but not registered, so it never replaces the issued copy.
 * [CONCURRENCY]: the register row is written while the student's row is locked. Two requests at once may both save a
 *   file, and one of the two files is then left unused.
 */
import 'server-only'
import { createHash } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { FILE_PREFIX, uploadFile } from '@/lib/storage'
import type { ReportCardData } from '@/components/shared/PrintableReportCard'
import type { TranscriptData } from '@/server/services/transcriptService'
import { contentHash } from './canonical'
import { sealedRevisionIds } from './publishedResults'

export type DocumentKind = 'REPORT_CARD' | 'TRANSCRIPT'

/** Raise the number when a layout changes, so stored copies count as out of date. */
export const TEMPLATE_VERSION: Record<DocumentKind, string> = { REPORT_CARD: '1', TRANSCRIPT: '1' }

export const TRANSCRIPT_SCOPE = 'TRANSCRIPT'
export const termScope = (academicYear: string, term: number) => `TERM:${academicYear}:${term}`

export function parseTermScope(scopeKey: string): { academicYear: string; term: 1 | 2 | 3 } | null {
  const [kind, academicYear, term] = scopeKey.split(':')
  return kind === 'TERM' && academicYear && term ? { academicYear, term: Number(term) as 1 | 2 | 3 } : null
}

/**
 * What a document says about the learner. The date it was made, the letterhead and the signature pictures are left
 * out: they change without the record changing. So is the transcript's certifying head teacher and its colour key,
 * which are read live.
 */
const NOT_COMPARED = new Set([
  'issueDate', 'generatedAt', 'schoolName', 'schoolMotto', 'schoolAddress', 'schoolPhone', 'schoolEmail',
  'schoolLogoUrl', 'schoolLogoDataUri', 'schoolPlace', 'timezone', 'classTeacherSignature', 'headTeacherSignature',
])
const NOT_COMPARED_ON_TRANSCRIPT = new Set(['headTeacher', 'gradeScales'])

export function inputHashOf(kind: DocumentKind, data: object): string {
  return contentHash(Object.fromEntries(Object.entries(data).filter(
    ([key]) => !NOT_COMPARED.has(key) && !(kind === 'TRANSCRIPT' && NOT_COMPARED_ON_TRANSCRIPT.has(key)),
  )))
}

interface DocumentRequest {
  studentId: string
  kind: DocumentKind
  scopeKey: string
  inputHash: string
  sourceRevisionIds: string[]
  /** The date printed on the document. */
  issuedAt: Date
  actorUid: string | null
  fileName: string
  render: () => Buffer
}

/** Existing readers open a document through the key on the term result or the student. */
async function pointAt(db: Pick<typeof prisma, 'termResult' | 'student'>, studentId: string, scopeKey: string, storageKey: string) {
  const term = parseTermScope(scopeKey)
  if (term) await db.termResult.updateMany({ where: { studentId, ...term }, data: { reportCardKey: storageKey } })
  else await db.student.update({ where: { id: studentId }, data: { transcriptKey: storageKey } })
}

async function save(request: Pick<DocumentRequest, 'kind' | 'fileName' | 'render'>) {
  const buffer = request.render()
  const { fileId } = await uploadFile(FILE_PREFIX[request.kind], buffer, request.fileName, 'application/pdf')
  return { storageKey: fileId, sha256: createHash('sha256').update(buffer).digest('hex'), sizeBytes: buffer.length }
}

/** The key of the stored file that says exactly this, saving one first if there is none. */
async function issue(request: DocumentRequest): Promise<string> {
  const { studentId, kind, scopeKey, inputHash } = request
  const same = { studentId, kind, scopeKey, templateVersion: TEMPLATE_VERSION[kind], inputHash }
  const existing = await prisma.studentDocument.findFirst({ where: same })
  if (existing?.status === 'CURRENT') {
    await pointAt(prisma, studentId, scopeKey, existing.storageKey)
    return existing.storageKey
  }
  // Saved before the row is written: a crash can leave an unused file, never a row without one.
  const file = existing ? null : await save(request)

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "students" WHERE "id" = ${studentId} FOR NO KEY UPDATE`
    const found = await tx.studentDocument.findFirst({ where: same })
    let document = found
    if (!document) {
      document = await tx.studentDocument.create({
        data: {
          ...same, ...file!, sourceRevisionIds: request.sourceRevisionIds,
          status: 'CURRENT', issuedAt: request.issuedAt, issuedByUid: request.actorUid,
        },
      })
    } else if (document.status !== 'CURRENT') {
      // The record is back to what an earlier copy says.
      document = await tx.studentDocument.update({
        where: { id: document.id }, data: { status: 'CURRENT', supersededById: null, supersededAt: null },
      })
    }
    await tx.studentDocument.updateMany({
      where: { studentId, kind, scopeKey, status: 'CURRENT', id: { not: document.id } },
      data: { status: 'SUPERSEDED', supersededById: document.id, supersededAt: new Date() },
    })
    await pointAt(tx, studentId, scopeKey, document.storageKey)
    return document.storageKey
  })
}

export async function issueReportCard(request: {
  studentId: string
  data: ReportCardData
  actorUid: string | null
  render: () => Buffer
}): Promise<string> {
  const { studentId, data, actorUid, render } = request
  const { academicYear, term } = data
  const fileName = `report-card-${studentId}-${academicYear.replace('/', '-')}-t${term}.pdf`
  // Read after the card was built: if a new version slipped in between, the copy shows as out of date.
  const revisionIds = data.provisional ? [] : await sealedRevisionIds(studentId, [{ academicYear, term }])
  if (revisionIds.length === 0 && !data.manebResult) {
    return (await save({ kind: 'REPORT_CARD', fileName, render })).storageKey
  }
  return issue({
    studentId, kind: 'REPORT_CARD', scopeKey: termScope(academicYear, term), inputHash: inputHashOf('REPORT_CARD', data),
    sourceRevisionIds: revisionIds, issuedAt: new Date(data.issueDate), actorUid, fileName, render,
  })
}

export async function issueTranscript(request: {
  data: TranscriptData
  actorUid: string | null
  render: () => Buffer
}): Promise<string> {
  const { data, actorUid, render } = request
  return issue({
    studentId: data.studentId, kind: 'TRANSCRIPT', scopeKey: TRANSCRIPT_SCOPE, inputHash: inputHashOf('TRANSCRIPT', data),
    sourceRevisionIds: await sealedRevisionIds(data.studentId, data.records),
    issuedAt: new Date(data.generatedAt), actorUid,
    fileName: `transcript-${data.studentId}.pdf`, render,
  })
}
