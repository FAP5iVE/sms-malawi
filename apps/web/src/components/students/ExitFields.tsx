/**
 * apps/web/src/components/students/ExitFields.tsx
 *
 * [CHANGE TYPE]: NEW FILE (moved out of students/page.tsx's Archive dialog)
 * [PLAN]: Student 360 SIS-2.10. The reason, date and note asked whenever a student leaves, shared by the list's
 *   Archive dialog and the profile's "Request exit" dialog so the two cannot drift. SIS-4.2 extends both.
 */
'use client'

import { EXIT_REASONS, EXIT_REASON_LABELS } from '@shared/constants/malawi'

const labelCls = 'block text-xs font-heading font-semibold text-muted mb-1.5'
const controlCls = 'w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body'

export interface ExitFieldsValue {
  exitReason: string
  exitDate: string
  exitNote: string
}

export function ExitFields({ value, onChange }: { value: ExitFieldsValue; onChange: (next: ExitFieldsValue) => void }) {
  return (
    <>
      <div>
        <label className={labelCls} htmlFor="exit-reason">Reason for leaving</label>
        <select
          id="exit-reason"
          value={value.exitReason}
          onChange={(e) => onChange({ ...value, exitReason: e.target.value })}
          className={controlCls}
        >
          <option value="">Select…</option>
          {EXIT_REASONS.map((r) => <option key={r} value={r}>{EXIT_REASON_LABELS[r]}</option>)}
        </select>
      </div>
      <div>
        <label className={labelCls} htmlFor="exit-date">Date left</label>
        <input
          id="exit-date"
          type="date"
          value={value.exitDate}
          max={new Date().toISOString().slice(0, 10)}
          onChange={(e) => onChange({ ...value, exitDate: e.target.value })}
          className={controlCls}
        />
      </div>
      <div>
        <label className={labelCls} htmlFor="exit-note">Note (optional)</label>
        <textarea
          id="exit-note"
          rows={2}
          value={value.exitNote}
          maxLength={500}
          onChange={(e) => onChange({ ...value, exitNote: e.target.value })}
          className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body"
          placeholder="Visible only to admin, headteacher and HR"
        />
      </div>
    </>
  )
}
