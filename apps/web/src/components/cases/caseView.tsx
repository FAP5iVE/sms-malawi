/**
 * apps/web/src/components/cases/caseView.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5.3.
 * [PURPOSE]: How a case's dates, status and form controls look, shared by the case screens.
 */
'use client'

import { StatusText } from '@/components/shared/StatusText'
import { CASE_STATUS_LABELS } from '@shared/constants/studentCases'
import type { ApiStudentCase } from '@shared/types/api'

export const caseLabelCls = 'block text-xs font-heading font-semibold text-muted mb-1.5'
export const caseFieldCls =
  'w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body ' +
  'placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-brand-teal/25 focus:border-brand-teal'

/** "12 Jan 2026" for a calendar day or an instant. A bare day is read in UTC so it never shifts. */
export function caseDay(value: string): string {
  return new Date(value).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
    ...(value.length === 10 ? { timeZone: 'UTC' } : {}),
  })
}

export function CaseStatusText({ item }: { item: Pick<ApiStudentCase, 'status' | 'overdue'> }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <StatusText tone={item.status === 'CLOSED' ? 'neutral' : 'info'}>{CASE_STATUS_LABELS[item.status]}</StatusText>
      {item.overdue && <StatusText tone="warning">Overdue</StatusText>}
    </span>
  )
}
