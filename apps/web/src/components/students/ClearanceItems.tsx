/**
 * apps/web/src/components/students/ClearanceItems.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-4.2 (Part 5 §4.3, §4.4).
 * [PURPOSE]: A clearance snapshot as a short list, shared by the Leave school dialog (read live) and the profile's
 *   Exit record (as stored). A part the viewer may not see is simply absent from `record`.
 */
'use client'

import Link from 'next/link'
import { useFinanceAccess, usePermissions } from '@/hooks/usePermissions'
import { useAuthStore } from '@/store/authStore'
import { formatMWK } from '@shared/constants/malawi'
import type { ClearanceRecord } from '@shared/types/clearance'

const linkCls = 'app-action inline-flex min-h-11 items-center text-sm'

/** Around outstanding items that someone has to take into account before deciding. */
export const clearanceWarningBox = 'rounded-xl border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-body'

export const exitDay = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
const money = (text: string) => formatMWK(Number(text))

/** Opens beside the dialog, so what was typed into it is not lost. */
export function ModuleLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} target="_blank" rel="noopener noreferrer" className={linkCls}>
      {label}
      <span className="sr-only"> (opens in a new tab)</span>
    </Link>
  )
}

/** Only offered to someone whose finance page has the tab. Its own component: it asks the server which rules apply. */
export function AwardAndCreditLinks({ scholarship, credit }: { scholarship: boolean; credit: boolean }) {
  const finance = useFinanceAccess()
  const before = useAuthStore((s) => s.role) === 'admin'
  return (
    <>
      {scholarship && finance.offers('scholarship.view', before) && (
        <ModuleLink href="/finances?tab=scholarships" label="View scholarships" />
      )}
      {credit && finance.offers('refund.view', before) && (
        <ModuleLink href="/finances?tab=credits" label="View credit" />
      )}
    </>
  )
}

export function ClearanceItems({ record, links = false }: { record: ClearanceRecord; links?: boolean }) {
  const { can } = usePermissions()
  const { fees, schol, library } = record
  const lines: string[] = []

  const owes = fees !== undefined && Number(fees.outstanding) > 0
  if (fees && owes) lines.push(`${money(fees.outstanding)} in unpaid fees (${plural(fees.openInvoices, 'invoice')})`)
  if (fees && Number(fees.unappliedCredit) > 0) {
    lines.push(`${money(fees.unappliedCredit)} of credit not yet used or refunded`)
  }
  if (schol && schol.activeScholarships > 0) lines.push(plural(schol.activeScholarships, 'active scholarship'))
  for (const loan of library?.activeLoans ?? []) {
    lines.push(`“${loan.bookTitle}” not returned, due ${exitDay(loan.dueDate)}${loan.overdue ? ' (overdue)' : ''}`)
  }
  if (library && library.unpaidFines > 0) {
    lines.push(`${money(library.unpaidFineAmount)} in unpaid library fines (${plural(library.unpaidFines, 'fine')})`)
  }

  const sponsors = schol && Number(schol.sponsorBalances) > 0 ? money(schol.sponsorBalances) : null
  const awarded = schol !== undefined && schol.activeScholarships > 0
  const credit = fees !== undefined && Number(fees.unappliedCredit) > 0
  const libraryOpen = library !== undefined && (library.activeLoans.length > 0 || library.unpaidFines > 0)
  const seesAll = Boolean(fees && schol && library)

  return (
    <div className="space-y-1">
      {lines.length === 0 ? (
        <p>{seesAll ? 'Nothing outstanding.' : 'Nothing outstanding in the parts you can see.'}</p>
      ) : (
        <ul className="list-disc space-y-1 pl-4">
          {lines.map((line, i) => <li key={`${i}-${line}`}>{line}</li>)}
        </ul>
      )}
      {sponsors && <p className="text-muted">Sponsors still owe {sponsors}. This is not the student’s debt.</p>}
      {links && (owes || libraryOpen || awarded || credit) && (
        <div className="flex flex-wrap gap-x-4">
          {owes && can('finance.viewInvoices') && <ModuleLink href="/finances?tab=invoices" label="View invoices" />}
          {(awarded || credit) && <AwardAndCreditLinks scholarship={awarded} credit={credit} />}
          {libraryOpen && can('library.viewBorrowingHistory') && (
            <ModuleLink href="/library?tab=borrowings" label="View library loans" />
          )}
        </div>
      )}
    </div>
  )
}
