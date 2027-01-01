/**
 * apps/web/src/components/history/StatementAsAt.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-4.1; the as-at picker INT-4 places on the Accounts statement.
 * [PURPOSE]: A term statement as it stood at the end of a chosen day. Shown to someone who may already print
 *   statements, once the new receivables rules are on; the server checks both again.
 */
'use client'

import { useState } from 'react'
import { FileText } from 'lucide-react'
import { AcademicYearSelect } from '@/components/shared/AcademicYearSelect'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { useReceivablesV2 } from '@/hooks/useReceivables'
import { useEffectiveViewingPeriod } from '@/hooks/useViewingPeriod'
import { notifyError } from '@/lib/feedback'
import { openFinancePdf } from '@/lib/openFinancePdf'
import { todayInSchool } from '@shared/utils/assignment'

const fieldCls = 'w-full min-h-11 border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25'
const labelCls = 'block text-xs font-heading font-semibold text-muted mb-1.5'

export function StatementAsAt({ studentId }: { studentId: string }) {
  const receivablesV2 = useReceivablesV2() === true
  const finance = useFinanceAccess()
  if (!receivablesV2 || !finance.can('balance.view')) return null
  return <Picker studentId={studentId} />
}

function Picker({ studentId }: { studentId: string }) {
  const viewing = useEffectiveViewingPeriod()
  const today = todayInSchool()
  const [day, setDay] = useState(today)
  // Until one is picked here, the year and term follow the period being viewed.
  const [pickedYear, setYear] = useState<string | null>(null)
  const [pickedTerm, setTerm] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const academicYear = pickedYear ?? viewing.academicYear
  const term = pickedTerm ?? viewing.term
  const notYet = day > today

  async function open() {
    setBusy(true)
    try {
      const query = `academicYear=${encodeURIComponent(academicYear)}&term=${term}&asAt=${day}`
      await openFinancePdf(`/finances/statements/${encodeURIComponent(studentId)}?${query}`)
    } catch (err) {
      notifyError('Could not open the statement', err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-4">
      <p className="text-sm text-muted">The fee statement as it stood at the end of a day you choose.</p>
      <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label htmlFor="statement-as-at" className={labelCls}>As at</label>
          <input
            id="statement-as-at" type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)}
            aria-invalid={notYet} className={fieldCls}
          />
        </div>
        <div>
          <label htmlFor="statement-year" className={labelCls}>Academic year</label>
          <AcademicYearSelect id="statement-year" value={academicYear} onChange={(e) => setYear(e.target.value)} className={fieldCls} />
        </div>
        <div>
          <label htmlFor="statement-term" className={labelCls}>Term</label>
          <select id="statement-term" value={term} onChange={(e) => setTerm(Number(e.target.value))} className={fieldCls}>
            {[1, 2, 3].map((t) => <option key={t} value={t}>Term {t}</option>)}
          </select>
        </div>
      </div>
      {notYet && <p role="alert" className="mt-2 text-sm text-tone-coral">Choose today or an earlier day.</p>}
      <button
        type="button" onClick={() => void open()} disabled={busy || !day || notYet}
        className="mt-3 inline-flex items-center gap-1.5 border border-base rounded-lg px-3.5 py-2 text-sm font-medium text-body hover:bg-page min-h-11 disabled:opacity-40"
      >
        <FileText className="w-4 h-4" aria-hidden /> {busy ? 'Opening…' : 'Statement on this date (PDF)'}
      </button>
    </div>
  )
}
