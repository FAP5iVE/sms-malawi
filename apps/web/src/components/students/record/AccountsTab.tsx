/**
 * apps/web/src/components/students/record/AccountsTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-6.3 (row 6A-20).
 * [PURPOSE]: What finance and the library hold about this student. Read only: each block links to the page that owns
 *   it. A block the viewer may not see is absent from the server's answer and is not drawn.
 */
'use client'

import { StatementAsAt } from '@/components/history/StatementAsAt' // [HC-4.1]
import { AwardAndCreditLinks, ModuleLink } from '@/components/students/ClearanceItems'
import { placementDay } from '@/components/students/ClassHistoryCard'
import { FactList } from '@/components/students/FactList'
import { SectionError, SectionLoading, sectionHeading } from '@/components/students/record/SectionState'
import { useStudentAccounts } from '@/hooks/useStudents'
import { usePermissions } from '@/hooks/usePermissions'
import { formatMWK } from '@shared/constants/malawi'
import type { ApiStudent360Accounts } from '@shared/types/api'

const money = (text: string) => formatMWK(Number(text))

function Fees({ studentId, fees }: { studentId: string; fees: NonNullable<ApiStudent360Accounts['fees']> }) {
  const { can } = usePermissions()
  return (
    <>
      <section>
        <h2 className={sectionHeading}>Fee statement</h2>
        <FactList
          rows={[
            ['Outstanding balance', money(fees.outstanding)],
            ['Credit not yet used', money(fees.unappliedCredit)],
            ['Owed by sponsors', money(fees.sponsorBalances)],
          ]}
        />
        <StatementAsAt studentId={studentId} />
      </section>

      <section>
        <h2 className={sectionHeading}>Open invoices</h2>
        {fees.openInvoices.length === 0 ? (
          <p className="text-sm text-muted">No open invoices.</p>
        ) : (
          <ul className="divide-y divide-base">
            {fees.openInvoices.map((i) => (
              <li key={i.id} className="py-2.5 first:pt-0">
                <p className="text-sm font-medium text-body [overflow-wrap:anywhere]">
                  {i.invoiceNumber} <span className="font-normal text-muted">· {i.academicYear} Term {i.term}</span>
                </p>
                <p className="text-xs text-muted">
                  {money(i.balance)} left of {money(i.totalAmount)} · due {placementDay(i.dueDate)}
                </p>
              </li>
            ))}
          </ul>
        )}
        {can('finance.viewInvoices') && <ModuleLink href="/finances?tab=invoices" label="View invoices" />}
      </section>

      <section>
        <h2 className={sectionHeading}>Scholarships and sponsors</h2>
        {fees.scholarships.length === 0 ? (
          <p className="text-sm text-muted">No active scholarship.</p>
        ) : (
          <ul className="divide-y divide-base">
            {fees.scholarships.map((s) => (
              <li key={s.id} className="py-2.5 first:pt-0">
                <p className="text-sm font-medium text-body [overflow-wrap:anywhere]">{s.name}</p>
                <p className="text-xs text-muted">{s.academicYear}{s.sponsorName ? ` · sponsored by ${s.sponsorName}` : ''}</p>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-x-4">
          <AwardAndCreditLinks scholarship credit />
        </div>
      </section>
    </>
  )
}

function LibraryBlock({ library }: { library: NonNullable<ApiStudent360Accounts['library']> }) {
  const { can } = usePermissions()
  return (
    <section>
      <h2 className={sectionHeading}>Library loans and fines</h2>
      {library.activeLoans.length === 0 ? (
        <p className="text-sm text-muted">No books on loan.</p>
      ) : (
        <ul className="divide-y divide-base">
          {library.activeLoans.map((loan, i) => (
            <li key={`${i}-${loan.bookTitle}`} className="py-2.5 first:pt-0">
              <p className="text-sm font-medium text-body [overflow-wrap:anywhere]">{loan.bookTitle}</p>
              <p className="text-xs text-muted">Due {placementDay(loan.dueDate)}{loan.overdue ? ' · overdue' : ''}</p>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-sm text-muted">
        {library.unpaidFines === 0
          ? 'No unpaid fines.'
          : `${money(library.unpaidFineAmount)} in unpaid fines (${library.unpaidFines}).`}
      </p>
      {can('library.viewBorrowingHistory') && <ModuleLink href="/library?tab=borrowings" label="View library loans" />}
    </section>
  )
}

export function AccountsTab({ studentId }: { studentId: string }) {
  const { data, isLoading, refetch } = useStudentAccounts(studentId)

  if (isLoading) return <SectionLoading label="Loading accounts" />
  if (!data) return <SectionError message="The accounts could not be loaded." onRetry={() => void refetch()} />

  return (
    <div className="space-y-6 [&>*+*]:border-t [&>*+*]:border-base [&>*+*]:pt-6">
      {data.fees && <Fees studentId={studentId} fees={data.fees} />}
      {data.library && <LibraryBlock library={data.library} />}
      {!data.fees && !data.library && <p className="text-sm text-muted">Nothing here that you can see.</p>}
    </div>
  )
}
