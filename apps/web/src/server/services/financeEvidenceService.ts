/**
 * apps/web/src/server/services/financeEvidenceService.ts
 *
 * Files that prove a student payment or back a request to reverse one. A file is stored first and then named by its id
 * in the payment or the request, which writes the evidence row in its own transaction.
 */
import 'server-only'
import crypto from 'node:crypto'
import type { FinancialEvidenceKind } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as storage from '@/lib/storage'
import { FinancialError } from '@/server/lib/financialUnitOfWork'

export const PAYMENT_EVIDENCE_OWNER = 'PAYMENT'
export const REVERSAL_EVIDENCE_OWNER = 'PAYMENT_REVERSAL_REQUEST'

export interface EvidenceFile { buffer: Buffer; originalname: string; mimetype: string }
export interface PreparedEvidence { fileId: string; kind: FinancialEvidenceKind; fileName: string; mimeType: string; sizeBytes: number; sha256: string }

export async function uploadEvidenceFile(file: EvidenceFile): Promise<{ fileId: string }> {
  storage.assertUploadAllowed(storage.FILE_PREFIX.FINANCE_EVIDENCE, { name: file.originalname, mimeType: file.mimetype, sizeBytes: file.buffer.length })
  const stored = await storage.uploadFile(storage.FILE_PREFIX.FINANCE_EVIDENCE, file.buffer, file.originalname, file.mimetype)
  return { fileId: stored.fileId }
}

/** Read the uploaded files once, before the transaction: the checksum needs the bytes, and the transaction must stay short. */
export async function prepareEvidence(
  items: ReadonlyArray<{ fileId: string; kind: string }> | undefined,
): Promise<PreparedEvidence[]> {
  const out: PreparedEvidence[] = []
  for (const item of items ?? []) {
    if (!item.fileId.startsWith(`${storage.FILE_PREFIX.FINANCE_EVIDENCE}_`)) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'Evidence must be a file uploaded to the finance evidence area.')
    }
    let meta: storage.FileMetadata
    let bytes: ArrayBuffer
    try {
      meta = await storage.getFileMetadata(item.fileId)
      bytes = (await storage.streamFile(item.fileId)).buffer
    } catch {
      throw new FinancialError('VALIDATION_ERROR', 422, 'An evidence file could not be found. Upload it again.')
    }
    out.push({
      fileId: item.fileId,
      kind: item.kind as FinancialEvidenceKind,
      fileName: meta.name,
      mimeType: meta.mimeType,
      sizeBytes: meta.sizeBytes,
      sha256: crypto.createHash('sha256').update(Buffer.from(bytes)).digest('hex'),
    })
  }
  return out
}

/** The evidence of a payment, and of any request to reverse it. */
export async function listPaymentEvidence(paymentId: string) {
  const requests = await prisma.paymentReversalRequest.findMany({ where: { paymentId }, select: { id: true } })
  const rows = await prisma.financialEvidence.findMany({
    where: {
      OR: [
        { ownerType: PAYMENT_EVIDENCE_OWNER, ownerId: paymentId },
        { ownerType: REVERSAL_EVIDENCE_OWNER, ownerId: { in: requests.map((r) => r.id) } },
      ],
    },
    orderBy: { uploadedAt: 'desc' },
    select: { id: true, ownerType: true, kind: true, fileName: true, uploadedAt: true, supersededById: true },
  })
  return rows.map((r) => ({
    id: r.id, kind: r.kind, fileName: r.fileName, uploadedAt: r.uploadedAt, current: r.supersededById === null,
    about: r.ownerType === REVERSAL_EVIDENCE_OWNER ? ('Reversal request' as const) : ('Payment' as const),
  }))
}

/** A short-lived link to one payment or reversal-request file; null for any other evidence row. */
export async function paymentEvidenceUrl(evidenceId: string): Promise<string | null> {
  const row = await prisma.financialEvidence.findFirst({
    where: { id: evidenceId, ownerType: { in: [PAYMENT_EVIDENCE_OWNER, REVERSAL_EVIDENCE_OWNER] } },
    select: { fileKey: true },
  })
  return row ? storage.getSignedViewUrl(row.fileKey) : null
}
