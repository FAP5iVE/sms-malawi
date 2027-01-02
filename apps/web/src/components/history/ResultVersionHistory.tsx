'use client'

/**
 * apps/web/src/components/history/ResultVersionHistory.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-2.2.
 * [PURPOSE]: The finalised versions of one student's results for one term, and what changed between two of them.
 *   Shows nothing to anyone who may not see all students' results.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { usePermissions } from '@/hooks/usePermissions'
import type { ResultComparison, ResultVersion } from '@/server/services/history/resultVersions'

interface Props {
  studentId: string
  academicYear: string
  term: number
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Blantyre' })

const buttonCls = 'min-h-11 rounded-xl border border-base px-3 text-sm font-medium text-body hover:bg-page'

const loading = (text: string) => (
  <p className="flex items-center gap-2 text-sm text-muted">
    <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {text}
  </p>
)

const failed = (text: string, retry: () => unknown) => (
  <div className="space-y-1">
    <p role="alert" className="text-sm text-tone-coral">{text}</p>
    <button type="button" className={buttonCls} onClick={() => retry()}>Try again</button>
  </div>
)

export function ResultVersionHistory(props: Props) {
  const { can } = usePermissions()
  if (!can('exam.viewAllResults') || !props.academicYear) return null
  return <Versions key={`${props.studentId}:${props.academicYear}:${props.term}`} {...props} />
}

const address = ({ studentId, academicYear, term }: Props, path = '', extra = '') =>
  `/students/${studentId}/result-versions${path}?academicYear=${encodeURIComponent(academicYear)}&term=${term}${extra}`

function Versions(props: Props) {
  const { studentId, academicYear, term } = props
  const [comparing, setComparing] = useState<number | null>(null)
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: ['history', 'result-versions', studentId, academicYear, term],
    queryFn: () => apiFetch<ResultVersion[]>(address(props)),
  })

  return (
    <section className="space-y-2 print:hidden" aria-label="Result version history">
      <h2 className="font-heading text-sm font-semibold text-body">{`Result versions, Term ${term}`}</h2>
      {isPending ? loading('Loading versions…')
        : isError ? failed(`The versions could not be loaded. ${error.message}`, refetch)
          : data.length === 0 ? <p className="text-sm text-muted">No finalised results for this term yet.</p>
            : (
              <>
                {!data.some((v) => v.current) && (
                  <p className="text-sm text-tone-amber">Marks were reopened and these results have not been finalised again.</p>
                )}
                <ul className="divide-y divide-base">
                  {data.map((v, i) => {
                    const earlier = data[i + 1]
                    return (
                      <li key={v.version} className="py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm text-body">{`Version ${v.version}${v.current ? ' (current)' : ''}`}</p>
                            <p className="text-xs text-muted">{`${day(v.finalisedAt)} by ${v.finalisedBy}`}</p>
                            {v.reasons.map((reason, n) => <p key={n} className="text-xs text-muted">{`Reason: ${reason}`}</p>)}
                          </div>
                          {earlier && (
                            <button
                              type="button"
                              className={buttonCls}
                              aria-expanded={comparing === v.version}
                              onClick={() => setComparing(comparing === v.version ? null : v.version)}
                            >
                              {`Compare with version ${earlier.version}`}
                            </button>
                          )}
                        </div>
                        {earlier && comparing === v.version && <Comparison {...props} from={earlier.version} to={v.version} />}
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
    </section>
  )
}

function Comparison({ from, to, ...props }: Props & { from: number; to: number }) {
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: ['history', 'result-versions', props.studentId, props.academicYear, props.term, from, to],
    queryFn: () => apiFetch<ResultComparison>(address(props, '/compare', `&from=${from}&to=${to}`)),
  })
  if (isPending) return loading('Comparing…')
  if (isError) return failed(`The versions could not be compared. ${error.message}`, refetch)

  const rows = [
    ...data.subjects.map((s) => ({ label: s.subject, from: s.from, to: s.to })),
    ...data.details,
    ...data.gradingScale.map((g) => ({ label: `Grade ${g.grade} band`, from: g.from, to: g.to })),
  ]
  const scaleDay = (iso: string | null) => (iso ? `scale of ${day(iso)}` : 'scale date not recorded')

  return (
    <div className="mt-2 space-y-2">
      {rows.length === 0 ? <p className="text-sm text-muted">Nothing on the report card differs.</p> : (
        <div className="table-scroll">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-base text-left text-xs text-muted">
                <th className="py-1 pr-3 font-semibold">What changed</th>
                <th className="py-1 pr-3 font-semibold">{`Version ${from}`}</th>
                <th className="py-1 font-semibold">{`Version ${to}`}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-base">
              {rows.map((row) => (
                <tr key={row.label} className="align-top">
                  <th scope="row" className="py-1 pr-3 text-left font-medium text-body">{row.label}</th>
                  <td className="py-1 pr-3 text-muted">{row.from ?? 'None'}</td>
                  <td className="py-1 text-body">{row.to ?? 'None'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted">
        {data.gradingScale.length === 0
          ? 'Same grading scale in both versions.'
          : `Version ${from} used the ${scaleDay(data.from.scaleRecordedAt)}. Version ${to} used the ${scaleDay(data.to.scaleRecordedAt)}.`}
      </p>
    </div>
  )
}
