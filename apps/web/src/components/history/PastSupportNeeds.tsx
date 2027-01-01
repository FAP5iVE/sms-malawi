'use client'

/**
 * apps/web/src/components/history/PastSupportNeeds.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.5; Part 4 §2, parity rows A8 and B6.
 * [PURPOSE]: "Past needs" on the welfare card: needs that have ended, when, why and by whom. Closed until asked
 *   for, and never printed.
 */
import { useState } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import { usePastSupportNeeds } from '@/components/history/useSupportNeeds'
import { SUPPORT_NEED_LABELS } from '@shared/constants/malawi'

const day = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone })

function PastList({ studentId }: { studentId: string }) {
  const { data: needs, isError, refetch } = usePastSupportNeeds(studentId)

  if (needs === undefined) {
    if (!isError) {
      return (
        <div className="flex items-center gap-2 text-muted text-sm">
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> <span>Loading past needs…</span>
        </div>
      )
    }
    return (
      <div className="space-y-1">
        <p role="alert" className="text-sm text-tone-coral">Past needs could not be loaded.</p>
        <button type="button" className="min-h-11 text-sm font-heading font-semibold text-tone-teal underline" onClick={() => refetch()}>
          Try again
        </button>
      </div>
    )
  }
  if (needs.length === 0) return <p className="text-sm text-muted">No past needs.</p>
  return (
    <ul aria-label="Past needs" className="divide-y divide-base">
      {needs.map((need) => (
        <li key={need.id} className="py-2.5 first:pt-0 last:pb-0 text-sm break-words">
          <p className="font-semibold text-body">{SUPPORT_NEED_LABELS[need.type]}</p>
          {need.accommodation && <p className="text-xs text-muted">Accommodation: {need.accommodation}</p>}
          {need.assistiveDevice && <p className="text-xs text-muted">Device: {need.assistiveDevice}</p>}
          {need.identifiedAt && <p className="text-xs text-muted">{`Identified ${day(need.identifiedAt, 'UTC')}`}</p>}
          <p className="text-xs text-muted">{`Ended ${day(need.endedAt!, 'Africa/Blantyre')} by ${need.endedBy}`}</p>
          {need.endedReason && <p className="text-xs text-muted">Reason: {need.endedReason}</p>}
        </li>
      ))}
    </ul>
  )
}

export function PastSupportNeeds({ studentId }: { studentId: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="print:hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className="min-h-11 flex items-center gap-2 text-sm font-heading font-semibold text-body"
      >
        Past needs
        <ChevronDown className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && <PastList studentId={studentId} />}
    </div>
  )
}
