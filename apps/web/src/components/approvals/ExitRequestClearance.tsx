/**
 * apps/web/src/components/approvals/ExitRequestClearance.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-4.2.
 * [PURPOSE]: For whoever decides an exit request: what is outstanding now, read live. The request's own text
 *   only says what was there when it was made.
 */
'use client'

import { Loader2 } from 'lucide-react'
import { ClearanceItems, clearanceWarningBox } from '@/components/students/ClearanceItems'
import { MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import type { useExitClearances } from '@/hooks/useStudents'
import type { ApprovalItem } from '@shared/constants/approvals'

interface Props {
  /** Only requests that would record a student as having left, in the order of `clearances`. */
  items: ApprovalItem[]
  clearances: ReturnType<typeof useExitClearances>
  /** More than one request is being decided, so say whose items these are. */
  named?: boolean
}

/** The same rule approval applies: items the requester never confirmed stop it, except for a death. */
const unconfirmed = (item: ApprovalItem) =>
  item.payload?.['clearanceAck'] !== true && item.payload?.['exitReason'] !== 'DECEASED'

const REFUSAL = 'The requester was not asked to confirm these, so approval will be refused. Reject it and ask them to submit it again.'

export function ExitRequestClearance({ items, clearances, named = false }: Props) {
  if (items.length === 0) return null

  if (clearances.some((q) => q.isLoading)) {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Checking what is outstanding…
      </p>
    )
  }
  if (clearances.some((q) => q.isError)) {
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm text-tone-coral">What is outstanding could not be checked.</p>
        <button type="button" className={MODAL_BTN_SECONDARY} onClick={() => clearances.forEach((q) => void q.refetch())}>
          Try again
        </button>
      </div>
    )
  }

  const outstanding = items.flatMap((item, i) => {
    const snapshot = clearances[i]?.data
    return snapshot && !snapshot.clear ? [{ item, snapshot }] : []
  })
  const many = items.length > 1
  if (outstanding.length === 0) {
    return <p className="text-sm text-muted">{many ? 'No student has outstanding items now.' : 'Nothing outstanding now.'}</p>
  }

  return (
    <div className={clearanceWarningBox}>
      <p className="mb-1 font-semibold">
        {many ? `${outstanding.length} of ${items.length} students have outstanding items now` : 'Outstanding now'}
      </p>
      <ul className="space-y-2">
        {outstanding.map(({ item, snapshot }) => (
          <li key={item.key}>
            {/* The request's text without its older list of items, so the student is named. */}
            {(many || named) && <p className="break-words font-medium">{item.summary?.split(' — outstanding:')[0] ?? item.title}</p>}
            <ClearanceItems record={snapshot} links={!many && !named} />
            {unconfirmed(item) && <p className="mt-1 text-tone-coral">{REFUSAL}</p>}
          </li>
        ))}
      </ul>
    </div>
  )
}
