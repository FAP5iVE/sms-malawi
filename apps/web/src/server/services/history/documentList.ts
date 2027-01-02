/**
 * apps/web/src/server/services/history/documentList.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.3.
 * [PURPOSE]: What was issued to a student, and whether each current copy still says what the record says. "Out of
 *   date" is worked out when asked; nothing is flagged in the table.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import { getSignedViewUrl } from '@/lib/storage'
import { getReportCardData } from '@/server/services/reportCardService'
import { getTranscriptData } from '@/server/services/transcriptService'
import { TEMPLATE_VERSION, inputHashOf, parseTermScope, type DocumentKind } from './documentService'

export interface StudentDocumentEntry {
  id: string
  kind: DocumentKind
  academicYear: string | null
  term: number | null
  status: 'CURRENT' | 'SUPERSEDED'
  issuedAt: string
  /** A current copy that no longer says what the record says: it can be issued again. */
  outdated: boolean
  /** The term is reopened or being finalised, so there is nothing to compare with yet. */
  onHold: boolean
  url: string
}

interface Stored { studentId: string; kind: DocumentKind; scopeKey: string; templateVersion: string; inputHash: string }

async function compare(document: Stored): Promise<{ outdated: boolean; onHold: boolean }> {
  const scope = parseTermScope(document.scopeKey)
  try {
    const data = scope
      ? await getReportCardData(document.studentId, scope.term, scope.academicYear)
      : await getTranscriptData(document.studentId)
    if ('provisional' in data && data.provisional) return { outdated: false, onHold: true }
    const outdated = document.templateVersion !== TEMPLATE_VERSION[document.kind]
      || document.inputHash !== inputHashOf(document.kind, data)
    return { outdated, onHold: false }
  } catch (err) {
    if ((err as { code?: string }).code === 'RESULTS_BEING_FINALISED') return { outdated: false, onHold: true }
    throw err
  }
}

export async function listStudentDocuments(
  studentId: string,
  filter: { kind?: DocumentKind; scope?: string } = {},
): Promise<StudentDocumentEntry[]> {
  const rows = await prisma.studentDocument.findMany({
    where: { studentId, ...(filter.kind ? { kind: filter.kind } : {}), ...(filter.scope ? { scopeKey: filter.scope } : {}) },
    orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }],
  })
  const entries: StudentDocumentEntry[] = []
  for (const row of rows) {
    const scope = parseTermScope(row.scopeKey)
    entries.push({
      id: row.id,
      kind: row.kind,
      academicYear: scope?.academicYear ?? null,
      term: scope?.term ?? null,
      status: row.status,
      issuedAt: row.issuedAt.toISOString(),
      ...(row.status === 'CURRENT' ? await compare(row) : { outdated: false, onHold: false }),
      url: await getSignedViewUrl(row.storageKey),
    })
  }
  return entries
}
