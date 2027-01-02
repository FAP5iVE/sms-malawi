/**
 * apps/web/src/components/cases/StudentCases.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5.3 and SIS-5.4 (Part 5 §4.8).
 * [PURPOSE]: A student's cases where the student already shows: the line under the profile's risk badge and under
 *   each row of the at-risk list ("Case open · owner", or "Open a case"), and the profile's Cases card. The server
 *   decides which cases come back. None of it prints.
 */
'use client'

import { useState } from 'react'
import { Plus } from 'lucide-react'
import { CaseDrawer } from '@/components/cases/CaseDrawer'
import { OpenCaseDialog, type OpenCaseStudent } from '@/components/cases/OpenCaseDialog'
import { CaseStatusText, caseDay } from '@/components/cases/caseView'
import { useCases } from '@/hooks/useCases'
import { usePermissions } from '@/hooks/usePermissions'
import { CASE_DOMAIN_LABELS } from '@shared/constants/studentCases'
import type { ApiOpenCaseLabel } from '@shared/types/api'

const actionBtn =
  'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-base px-3.5 text-sm font-medium text-body transition-colors hover:bg-page'

/** Enough for one student: at most one open case per area, then the latest closed ones. */
const PAGE_SIZE = 20

function useCaseDialogs() {
  const [opening, setOpening] = useState(false)
  const [viewing, setViewing] = useState<string | null>(null)
  return { opening, setOpening, viewing, setViewing }
}

function CaseDialogs({ student, state }: { student: OpenCaseStudent; state: ReturnType<typeof useCaseDialogs> }) {
  return (
    <>
      {state.opening && (
        <OpenCaseDialog
          student={student}
          onClose={() => state.setOpening(false)}
          onOpened={(id) => { state.setOpening(false); state.setViewing(id) }}
        />
      )}
      {state.viewing && <CaseDrawer caseId={state.viewing} onClose={() => state.setViewing(null)} />}
    </>
  )
}

export function RiskCaseLine({ student, canOpen }: { student: OpenCaseStudent; canOpen: boolean }) {
  const { can } = usePermissions()
  const { data } = useCases({ studentId: student.id, state: 'open', pageSize: PAGE_SIZE })
  const dialogs = useCaseDialogs()
  // Welfare cases are never tied to the risk picture.
  const open = data?.cases.filter((c) => c.domain !== 'WELFARE') ?? []

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 print:hidden">
      {open.map((c) => (
        <button key={c.id} type="button" className={actionBtn} onClick={() => dialogs.setViewing(c.id)}>
          Case open · {c.ownerName} <span className="text-muted">({CASE_DOMAIN_LABELS[c.domain]})</span>
        </button>
      ))}
      {data && open.length === 0 && canOpen && can('student.manageCases') && (
        <button type="button" className={actionBtn} onClick={() => dialogs.setOpening(true)}>
          <Plus className="h-3.5 w-3.5" aria-hidden /> Open a case
        </button>
      )}
      <CaseDialogs student={student} state={dialogs} />
    </div>
  )
}

/** Under a row of the at-risk list. The labels come with the list, so no request is made per student. */
export function AtRiskCaseAction({
  student,
  openCases,
}: {
  student: OpenCaseStudent
  openCases: ApiOpenCaseLabel[]
}) {
  const { can } = usePermissions()
  const dialogs = useCaseDialogs()

  return (
    <div className="flex flex-wrap items-center gap-x-4 print:hidden">
      {openCases.map((c) => (
        <button key={c.id} type="button" className="app-action min-h-11 text-xs" onClick={() => dialogs.setViewing(c.id)}>
          Case open · {c.ownerName} ({CASE_DOMAIN_LABELS[c.domain]})
        </button>
      ))}
      {openCases.length === 0 && can('student.manageCases') && (
        <button type="button" className="app-action min-h-11 text-xs" onClick={() => dialogs.setOpening(true)}>
          Open a case<span className="sr-only"> for {student.name}</span>
        </button>
      )}
      <CaseDialogs student={student} state={dialogs} />
    </div>
  )
}

export function CasesCard({ student, canOpen }: { student: OpenCaseStudent; canOpen: boolean }) {
  const { can } = usePermissions()
  const { data, isLoading, isError, refetch } = useCases({ studentId: student.id, pageSize: PAGE_SIZE })
  const dialogs = useCaseDialogs()

  return (
    <section className="print:hidden">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-heading text-sm font-semibold text-body">Cases</h2>
        {canOpen && can('student.manageCases') && (
          <button type="button" className={actionBtn} onClick={() => dialogs.setOpening(true)}>
            <Plus className="h-3.5 w-3.5" aria-hidden /> Open a case
          </button>
        )}
      </div>
      {isLoading ? (
        <div role="status" aria-label="Loading cases">
          <div className="skeleton h-12 rounded-xl" />
        </div>
      ) : isError ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm">The cases could not be loaded.</p>
          <button type="button" className={actionBtn} onClick={() => void refetch()}>Try again</button>
        </div>
      ) : !data || data.cases.length === 0 ? (
        <p className="text-sm text-muted">No cases recorded.</p>
      ) : (
        <ul className="divide-y divide-base">
          {data.cases.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="block w-full min-h-11 py-2.5 text-left hover:bg-page"
                onClick={() => dialogs.setViewing(c.id)}
              >
                <span className="block text-sm font-medium text-body [overflow-wrap:anywhere]">{c.title}</span>
                <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  <span>{CASE_DOMAIN_LABELS[c.domain]} · {c.ownerName}{c.dueDate ? ` · due ${caseDay(c.dueDate)}` : ''}</span>
                  <CaseStatusText item={c} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <CaseDialogs student={student} state={dialogs} />
    </section>
  )
}
