'use client'

/**
 * apps/web/src/hooks/useEvidence.ts
 *
 * The files behind a money record: list them, open one, and upload one before it is named in a payment or request.
 */
import { useRef } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiFetch, ApiError, queryKeys } from '@/lib/api-client'
import { openPdfPreview, PdfPreviewError } from '@/lib/pdfPreview'

export interface EvidenceRow {
  id: string
  kind: string
  fileName: string
  uploadedAt: string
  current: boolean
  /** Set where one list holds the files of more than one thing. */
  about?: string
}

export function useEvidenceList(listPath: string) {
  return useQuery({
    queryKey: [...queryKeys.finances.all(), 'evidence', listPath],
    queryFn: () => apiFetch<EvidenceRow[]>(listPath),
  })
}

/** Open a stored file. `path` is an API path that answers with `{ url }`. */
export function useOpenFile() {
  return useMutation({
    meta: { feedback: 'manual' },
    mutationFn: (path: string) => openPdfPreview(async () => (await apiFetch<{ url: string }>(path)).url),
    onError: (err) => toast.error(
      err instanceof ApiError || err instanceof PdfPreviewError ? err.message : 'Could not open this file.',
    ),
  })
}

/**
 * Upload a payment evidence file and get its id. The same chosen file is uploaded once, so sending a payment again
 * (after a warning, or a lost connection) names the same file.
 */
export function useUploadPaymentEvidence() {
  const uploaded = useRef(new WeakMap<File, string>())
  return async (file: File): Promise<string> => {
    const known = uploaded.current.get(file)
    if (known) return known
    const form = new FormData()
    form.append('file', file)
    const { fileId } = await apiFetch<{ fileId: string }>('/finances/payment-evidence', { method: 'POST', body: form })
    uploaded.current.set(file, fileId)
    return fileId
  }
}
