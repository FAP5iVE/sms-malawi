/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: apps/web/src/components/finances/LibraryFinesTab.tsx
 * [R-PHASE]: R10 — Finance II: Payroll, Forecasting & the Finance↔Library
 *   Reconciliation (originally R1 — API Client & Query-Key Singleton
 *   Consolidation)
 * [PURPOSE]:
 *   1. Added the fine's associated student name to the display — the
 *      most severe variant of the "raw ID instead of name" defect family
 *      confirmed in this audit: studentId existed on the interface but
 *      was never rendered in any form (absent entirely, not merely
 *      truncated). Uses ApiLibraryFine.student, joined server-side this
 *      phase (finances.ts's GET /library-fines).
 *   2. The single `isFinance` gate (role === 'admin' | 'finance' |
 *      'high_rank') controlled both Pay and Waive actions together, and
 *      was wrong for both: admin holds neither finance.clearLibraryFine
 *      nor finance.waiveFine; library holds both but was excluded
 *      entirely, meaning a library-role user could never see these
 *      actions even though R10's corrected backend now permits library
 *      to use both. Split into two permission-based gates matching the
 *      backend's real, verified authorization exactly:
 *      usePermissions().can('finance.clearLibraryFine') for Pay,
 *      can('finance.waiveFine') for Waive.
 * [DEPENDS ON]: W/lib/api-client.ts, W/hooks/usePermissions.ts
 */
/*
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R15 — UI/UX Polish: Shared Components, Dashboards,
 *   Confirmation Dialogs & Data-Display Consistency
 * [PURPOSE]: The Waive action — one unconfirmed tap permanently writing
 *   off a real receivable — now routes through the shared ConfirmDialog
 *   naming the student, book and amount being waived.
 * [DEPENDS ON]: W/components/shared/ConfirmDialog.tsx (same phase)
 */
/*
 * Finance Hardening Plan
 *   P1-08: paying a fine sends the action's idempotency key.
 *   P1-09: "Waive" became "Request waiver" (the direct waive route is closed);
 *   another person approves the request.
 */
'use client'

import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { formatMWK } from '@shared/constants/malawi'
import { CheckCircle, XCircle, AlertTriangle, Loader2 } from 'lucide-react'
import { usePermissions, useFinanceAccess } from '@/hooks/usePermissions'
import { apiAction, apiFetch, queryKeys } from '@/lib/api-client'
import { RequestWaiverDialog } from '@/components/library/MyLibrary'
import type { ApiLibraryFine } from '@shared/types/api'
import { fineOutstanding } from '@shared/schemas/finance'
import { StatusText } from '@/components/shared/StatusText'
import { statusWord } from '@/lib/hills/statusWord'

function fineStudentName(fine: ApiLibraryFine): string {
  return fine.student ? `${fine.student.firstName} ${fine.student.lastName}` : '—'
}

export function LibraryFinesTab() {
  const qc = useQueryClient()
  const { can } = usePermissions()
  const finance = useFinanceAccess()
  // [P1-10] With finance.v2.permissions off these are the checks used before.
  const canPay   = finance.offers('libraryFine.receive', can('finance.clearLibraryFine'))
  const canWaive = finance.offers('fineWaiver.requestForOthers', can('finance.waiveFine'))
  // The fine a waiver is being requested for (null = dialog closed)
  const [waiverFor, setWaiverFor] = useState<ApiLibraryFine | null>(null)

  const { data: fines = [], isLoading } = useQuery<ApiLibraryFine[]>({
    queryKey: queryKeys.finances.libraryFines(),
    queryFn: () => apiFetch('/finances/library-fines'),
  })

  const markPaid = useMutation({
    meta: { successMessage: 'Fine marked as paid', failureTitle: 'Could not mark the fine as paid' },
    mutationFn: (id: string) => apiAction(`fine-pay:${id}`, `/finances/library-fines/${id}/pay`, { method: 'PATCH' }),
    // Also after a refusal: "already paid" means this list is out of date.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: queryKeys.finances.libraryFines() })
      qc.invalidateQueries({ queryKey: ['library', 'fines'] })
    },
  })

  if (isLoading) return <div className="p-6 text-center text-muted text-sm">Loading fines…</div>

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 mb-4">
        <AlertTriangle className="w-4 h-4 text-tone-amber" />
        <h3 className="font-heading font-semibold text-brand-navy">Library fines</h3>
        <span className="text-xs text-muted ml-auto">
          {fines.filter((f) => fineOutstanding(f) > 0).length} pending
        </span>
      </div>

      {fines.length === 0 ? (
        <p className="text-center text-muted text-sm py-8">No library fines recorded.</p>
      ) : (
        <div className="divide-y divide-base overflow-hidden">
          {fines.map((fine) => (
            <div key={fine.id} className="flex items-center gap-4 px-5 py-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-body truncate">{fineStudentName(fine)}</p>
                <p className="text-xs text-muted truncate">
                  {fine.fineNumber ? `${fine.fineNumber} · ` : ''}{fine.bookTitle} - {fine.reason}
                </p>
              </div>
              <p className="text-sm font-heading font-bold text-brand-navy shrink-0">
                {formatMWK(fine.amount)}
              </p>
              <StatusText tone={fine.status === 'PAID' ? 'success' : fine.status === 'WAIVED' || fine.status === 'CANCELLED' ? 'neutral' : 'warning'} className="shrink-0">{statusWord(fine.status)}</StatusText>
              {fine.status === 'PENDING' && (canPay || canWaive) && (
                <div className="flex gap-2 shrink-0">
                  {canPay && (
                    <button
                      onClick={() => markPaid.mutate(fine.id)}
                      disabled={markPaid.isPending}
                      aria-busy={markPaid.isPending && markPaid.variables === fine.id}
                      className="p-1 text-tone-teal hover:text-brand-teal-light transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center disabled:opacity-50"
                      aria-label="Mark as paid"
                      title="Mark paid"
                    >
                      {markPaid.isPending && markPaid.variables === fine.id
                        ? <Loader2 className="w-4 h-4 animate-spin" />
                        : <CheckCircle className="w-4 h-4" />}
                    </button>
                  )}
                  {canWaive && (
                    <button
                      type="button"
                      onClick={() => setWaiverFor(fine)}
                      className="p-1 text-muted hover:text-body transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center"
                      aria-label="Request waiver"
                      title="Request waiver"
                    >
                      <XCircle className="w-4 h-4" />
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {waiverFor && (
        <RequestWaiverDialog
          fine={{ id: waiverFor.id, borrower: fineStudentName(waiverFor), bookTitle: waiverFor.bookTitle, amount: Number(waiverFor.amount) }}
          onClose={() => setWaiverFor(null)}
        />
      )}
    </div>
  )
}
