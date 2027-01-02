/**
 * apps/web/src/components/students/ExitRecordCard.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-4.2 (Part 5 §4.4; manifest row 6A-7).
 * [PURPOSE]: Why an archived student left, and what was outstanding then. The server sends only the parts the
 *   viewer may see; the note keeps its old audience and is never printed.
 */
'use client'

import { FactList } from '@/components/students/FactList'
import { ClearanceItems, exitDay } from '@/components/students/ClearanceItems'
import { usePermissions } from '@/hooks/usePermissions'
import { EXIT_REASON_LABELS } from '@shared/constants/malawi'
import type { ApiExitRecord } from '@shared/types/clearance'

export function ExitRecordCard({ record }: { record: ApiExitRecord }) {
  const { can } = usePermissions()
  const maySeeClearance = can('student.viewFeeStatus') || can('student.viewLibraryStatus')
  const reason = record.reason ? EXIT_REASON_LABELS[record.reason as keyof typeof EXIT_REASON_LABELS] : null
  return (
    <section>
      <h2 className="mb-3 font-heading text-sm font-semibold text-body">Exit record</h2>
      <FactList
        rows={[
          ['Reason for leaving', reason],
          ['Date left', record.date ? exitDay(record.date) : null],
          ...(record.note
            ? ([[
                'Note',
                <>
                  <span className="print:hidden">{record.note}</span>
                  <span className="hidden print:inline">Not printed</span>
                </>,
              ]] as const)
            : []),
          ...(record.clearance || maySeeClearance
            ? ([['Outstanding at exit', record.clearance ? <ClearanceItems key="clearance" record={record.clearance} /> : null]] as const)
            : []),
        ]}
      />
    </section>
  )
}
