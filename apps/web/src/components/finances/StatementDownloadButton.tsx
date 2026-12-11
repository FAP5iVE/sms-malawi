/**
 * apps/web/src/components/finances/StatementDownloadButton.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3 follow-up, I-165 (printable statement of account for one term).
 * [PURPOSE]: One button that opens the term statement PDF in a new tab. The student's own page and the staff invoice page both use it.
 *   The server decides whose statement it is: a student always gets their own, whatever id is sent.
 */
'use client'

import { useState } from 'react'
import { FileText } from 'lucide-react'
import { notifyError } from '@/lib/feedback'
import { openFinancePdf } from '@/lib/openFinancePdf'

export function StatementDownloadButton({ studentId, academicYear, term, className }: {
  studentId: string
  academicYear: string
  term: number
  className?: string
}) {
  const [busy, setBusy] = useState(false)
  async function open() {
    setBusy(true)
    try {
      await openFinancePdf(`/finances/statements/${encodeURIComponent(studentId)}?academicYear=${encodeURIComponent(academicYear)}&term=${term}`)
    } catch (err) {
      notifyError('Could not open the statement', err)
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button" onClick={() => void open()} disabled={busy} data-testid="statement-download"
      className={className ?? 'inline-flex items-center gap-1.5 border border-base rounded-lg px-3.5 py-2 text-sm font-medium text-body hover:bg-page min-h-11 disabled:opacity-40'}
    >
      <FileText className="w-4 h-4" /> {busy ? 'Opening…' : 'Term statement (PDF)'}
    </button>
  )
}
