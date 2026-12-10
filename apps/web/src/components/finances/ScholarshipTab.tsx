/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: apps/web/src/components/finances/ScholarshipTab.tsx
 * [R-PHASE]: R9 — Finance I: Invoicing, Fees & the Accounting Ledger
 *   Reconnection (previously R1 — API Client & Query-Key Singleton
 *   Consolidation)
 * [PURPOSE]:
 *   1. "Student ID" column now shows the joined student name
 *      (s.student.firstName/lastName, added to ApiScholarship this phase)
 *      instead of `s.studentId.slice(-8)`.
 *   2. The free-text "Full student Neon ID" input is replaced with a
 *      searchable student picker (autocomplete against the existing
 *      GET /students?search= endpoint via useStudents()'s new `search`
 *      param) — staff no longer need to already know a student's raw
 *      database ID to award a scholarship.
 * [DEPENDS ON]: W/lib/api-client.ts, W/hooks/useFinances.ts,
 *   W/hooks/useStudents.ts (search param, added this phase)
 *
 * [CHANGE TYPE]: TARGETED EDIT (production fix, 2026-08-27).
 * [PURPOSE]: The Academic Year field was a free-text `<input
 *   placeholder="2025/2026">` — a typo'd format here would break
 *   parseAcademicYear() wherever this scholarship's academicYear is later
 *   read. Replaced with the shared <AcademicYearSelect> (apps/web/src/
 *   components/shared/AcademicYearSelect.tsx). `value={academicYearValue}`
 *   (read via useWatch) is passed alongside the register spread so the
 *   select's out-of-window safety net can see the incoming `academicYear`
 *   prop's value (from the parent finances/page.tsx tab), in case it ever
 *   falls outside the computed default window.
 * [DEPENDS ON (added)]: apps/web/src/components/shared/AcademicYearSelect.tsx (new)
 */
'use client'

import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useScholarships, useScholarshipAction, useSponsors, useUploadScholarshipAgreement } from '@/hooks/useFinances' // [P3-08]
import { useReceivablesV2 } from '@/hooks/useReceivables' // [P3-08]
import { useAuthStore } from '@/store/authStore' // [P3-08]
import { StatusText } from '@/components/shared/StatusText' // [P3-08]
import { useStudents } from '@/hooks/useStudents'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { CreateScholarshipSchema } from '@shared/schemas/finance'
import type { CreateScholarshipInput } from '@shared/schemas/finance'
import type { ApiScholarship, ApiStudent } from '@shared/types/api'
import { formatMWK, SPONSOR_TYPES, SPONSOR_TYPE_LABELS } from '@shared/constants/malawi'
import { AcademicYearSelect } from '@/components/shared/AcademicYearSelect'
import { PlusCircle, GraduationCap, Loader2, X, Search } from 'lucide-react'
import { apiFetch, queryKeys } from '@/lib/api-client'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'

function scholarshipStudentName(s: ApiScholarship): string {
  return s.student ? `${s.student.firstName} ${s.student.lastName}` : '—'
}

// [P3-08] How far an award has got. Awards from before are Approved.
const AWARD_WORD: Record<NonNullable<ApiScholarship['approvalStatus']>, string> = {
  DRAFT: 'Draft', PENDING: 'Waiting for approval', APPROVED: 'Approved', REJECTED: 'Rejected',
}

function AwardStatus({ s }: { s: ApiScholarship }) {
  const status = s.approvalStatus ?? 'APPROVED'
  if (status === 'APPROVED') {
    return <StatusText tone={s.isActive ? 'success' : 'neutral'}>{s.isActive ? 'Approved' : 'Ended'}</StatusText>
  }
  return (
    <div>
      <StatusText tone={status === 'REJECTED' ? 'neutral' : 'warning'}>{AWARD_WORD[status]}</StatusText>
      {status === 'REJECTED' && s.decisionNotes && <span className="block text-xs text-muted mt-0.5">{s.decisionNotes}</span>}
    </div>
  )
}

/** The buttons for one award, by who the signed-in person is and where the award stands. */
function AwardActions({ s, uid, canSubmit, canApprove }: { s: ApiScholarship; uid: string | undefined; canSubmit: boolean; canApprove: boolean }) {
  const act = useScholarshipAction()
  const upload = useUploadScholarshipAgreement()
  const [ask, setAsk] = useState<'reject' | 'end' | null>(null)
  const [text, setText] = useState('')
  const status = s.approvalStatus ?? 'APPROVED'
  const mine = uid !== undefined && s.createdByUid === uid
  const needsAgreement = s.fundingType === 'SPONSOR'
  const busy = act.isPending || upload.isPending
  const btn = 'app-action text-xs disabled:opacity-50'

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {status === 'DRAFT' && canSubmit && needsAgreement && (
          <label className={`${btn} cursor-pointer`}>
            {s.agreementFileName ? 'Replace agreement' : 'Add agreement'}
            <input
              type="file" accept="application/pdf,image/png,image/jpeg" className="sr-only" disabled={busy}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate({ id: s.id, file: f }); e.target.value = '' }}
            />
          </label>
        )}
        {status === 'DRAFT' && canSubmit && (
          <button type="button" className={btn} disabled={busy || (needsAgreement && !s.agreementFileName)} onClick={() => act.mutate({ id: s.id, action: 'submit' })}>
            Send for approval
          </button>
        )}
        {(status === 'DRAFT' || status === 'PENDING') && mine && (
          <button type="button" className={`${btn} text-muted`} disabled={busy} onClick={() => act.mutate({ id: s.id, action: 'withdraw' })}>Withdraw</button>
        )}
        {status === 'PENDING' && canApprove && !mine && (
          <>
            <button type="button" className={btn} disabled={busy} onClick={() => act.mutate({ id: s.id, action: 'approve' })}>Approve</button>
            <button type="button" className={`${btn} text-tone-coral`} disabled={busy} onClick={() => { setAsk('reject'); setText('') }}>Reject</button>
          </>
        )}
        {status === 'APPROVED' && s.isActive && canSubmit && (
          <button type="button" className={`${btn} text-muted`} disabled={busy} onClick={() => { setAsk('end'); setText('') }}>End award</button>
        )}
      </div>
      {needsAgreement && s.agreementFileName && status !== 'APPROVED' && (
        <p className="text-xs text-muted">Agreement: {s.agreementFileName}</p>
      )}
      {status === 'PENDING' && mine && <p className="text-xs text-muted">A different person has to approve this.</p>}
      {ask && (
        <div className="rounded-lg border border-base app-tint p-2 space-y-2 text-xs">
          <label className="block">
            <span className="text-muted">{ask === 'reject' ? 'Why is it rejected?' : 'Why does the award end?'}</span>
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={500} className="mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body" />
          </label>
          <div className="flex gap-3">
            <button
              type="button" className={btn} disabled={busy || text.trim().length < (ask === 'end' ? 5 : 1)}
              onClick={() => act.mutate(
                ask === 'reject' ? { id: s.id, action: 'reject', notes: text.trim() } : { id: s.id, action: 'end', reason: text.trim() },
                { onSuccess: () => setAsk(null) },
              )}
            >
              {ask === 'reject' ? 'Reject award' : 'End award'}
            </button>
            <button type="button" className="text-muted app-action text-xs" onClick={() => setAsk(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

export function ScholarshipTab({ academicYear }: { academicYear: string }) {
  const qc = useQueryClient()
  const [showForm, setShowForm] = useState(false)
  const { data: scholarships = [], isLoading } = useScholarships()
  // [P1-10] Under finance.v2.permissions only roles that may award scholarships get the button.
  const finance = useFinanceAccess()
  const canAward = finance.offers('scholarship.manage', true)
  // [P3-08] With the new receivables rules on, an award is a draft that someone else approves, and can be paid for by a sponsor.
  const receivablesV2 = useReceivablesV2() === true
  const canSubmit = finance.offers('scholarship.submit', true)
  const canApprove = finance.offers('scholarship.approve', false)
  const uid = useAuthStore((st) => st.user?.uid)
  const { data: sponsorList = [] } = useSponsors(receivablesV2)
  const [fundingType, setFundingType] = useState<'SCHOOL' | 'SPONSOR'>('SCHOOL')
  const [sponsorId, setSponsorId] = useState('')

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    control,
    formState: { errors },
  } = useForm<CreateScholarshipInput>({
    resolver: zodResolver(CreateScholarshipSchema),
    defaultValues: { academicYear, discountType: 'PERCENTAGE', studentId: '' },
  })

  const studentId = useWatch({ control, name: 'studentId' })
  const academicYearValue = useWatch({ control, name: 'academicYear' })
  const [studentQuery, setStudentQuery] = useState('')
  const [selectedStudentLabel, setSelectedStudentLabel] = useState('')
  const [showResults, setShowResults] = useState(false)
  const { data: searchResults, isLoading: isSearching } = useStudents({ search: studentQuery })

  function selectStudent(s: ApiStudent) {
    setValue('studentId', s.id, { shouldValidate: true })
    setSelectedStudentLabel(`${s.firstName} ${s.lastName} (${s.registrationNo})`)
    setStudentQuery('')
    setShowResults(false)
  }

  function closeAndReset() {
    reset()
    setStudentQuery('')
    setSelectedStudentLabel('')
    setFundingType('SCHOOL')
    setSponsorId('')
    setShowForm(false)
  }

  const { mutate: create, isPending } = useMutation({
    mutationFn: (data: CreateScholarshipInput) => {
      // [P3-08] The sponsor is chosen from the sponsor list, not typed in.
      const { sponsorType: _t, sponsorName: _n, ...rest } = data
      const payload = receivablesV2 ? { ...rest, fundingType, ...(fundingType === 'SPONSOR' ? { sponsorId } : {}) } : data
      return apiFetch<ApiScholarship>('/finances/scholarships', { method: 'POST', body: JSON.stringify(payload) })
    },
    onSuccess: () => {
      closeAndReset()
      void qc.invalidateQueries({ queryKey: queryKeys.finances.scholarships() })
    },
  })

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <GraduationCap className="w-5 h-5 text-tone-teal" />
          <h3 className="font-heading font-semibold text-sm text-brand-navy">
            Scholarship and bursary registry
          </h3>
        </div>
        {canAward && (
          <button
            onClick={() => setShowForm(true)}
            className="flex items-center gap-1.5 bg-btn-brand text-btn-brand-fg px-3 py-2 rounded-lg text-sm font-semibold hover:bg-brand-teal-light transition-colors"
            type="button"
          >
            <PlusCircle className="w-4 h-4" /> Add scholarship
          </button>
        )}
      </div>

      {/* Table */}
      <div className="table-scroll">
        <table className="w-full text-sm min-w-140">
          <thead>
            <tr className="border-b border-base bg-page">
              <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">
                Name
              </th>
              <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">
                Student
              </th>
              <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">
                Sponsor
              </th>
              <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">
                Type
              </th>
              <th className="text-right px-4 py-3 font-heading text-xs text-muted font-semibold">
                Value
              </th>
              <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">
                Status
              </th>
              {receivablesV2 && <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">Next step</th>}
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              Array.from({ length: 3 }).map((_, i) => (
                <tr key={i} className="border-b border-base">
                  {Array.from({ length: receivablesV2 ? 7 : 6 }).map((__, j) => (
                    <td key={j} className="px-4 py-3">
                      <div className="skeleton h-4 rounded w-3/4" />
                    </td>
                  ))}
                </tr>
              ))
            ) : scholarships.length === 0 ? (
              <tr>
                <td colSpan={receivablesV2 ? 7 : 6} className="px-4 py-10 text-center text-sm text-muted">
                  No scholarships registered
                </td>
              </tr>
            ) : (
              scholarships.map((s: ApiScholarship) => (
                <tr key={s.id} className="border-b border-base hover:bg-page">
                  <td className="px-4 py-3 font-medium">{s.name}</td>
                  <td className="px-4 py-3 text-sm">{scholarshipStudentName(s)}</td>
                  <td className="px-4 py-3 text-xs">
                    {s.sponsorType ? SPONSOR_TYPE_LABELS[s.sponsorType] : <span className="text-muted">-</span>}
                    {s.sponsorName && <span className="block text-muted">{s.sponsorName}</span>}
                    {s.fundingType === 'SPONSOR' && <span className="block text-muted">Sponsor pays</span>}
                  </td>
                  <td className="px-4 py-3 text-muted text-xs">
                    {s.discountType.replace('_', ' ')}
                  </td>
                  <td className="px-4 py-3 text-right tabular font-semibold text-tone-teal">
                    {s.discountType === 'PERCENTAGE' ? `${s.value}%` : formatMWK(s.value)}
                  </td>
                  <td className="px-4 py-3">
                    {receivablesV2 ? (
                      <AwardStatus s={s} />
                    ) : (
                      <span
                        className={`inline-flex text-xs font-semibold ${s.isActive ? 'text-tone-teal' : 'text-muted'}`}
                      >
                        {s.isActive ? 'Active' : 'Inactive'}
                      </span>
                    )}
                  </td>
                  {receivablesV2 && (
                    <td className="px-4 py-3"><AwardActions s={s} uid={uid} canSubmit={canSubmit} canApprove={canApprove} /></td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Add scholarship modal */}
      {showForm && (
        <Modal
          title="Add scholarship"
          onClose={closeAndReset}
          size="m"
          onSubmit={handleSubmit((d) => create(d))}
          busy={isPending}
          bodyClassName="space-y-3"
          footer={
            <>
              <button
                type="button"
                onClick={closeAndReset}
                className={MODAL_BTN_SECONDARY}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isPending || !studentId || (receivablesV2 && fundingType === 'SPONSOR' && !sponsorId)}
                className={MODAL_BTN_PRIMARY}
              >
                {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                Save scholarship
              </button>
            </>
          }
        >
          <div>
            <label className="block text-sm font-medium mb-1">Scholarship name</label>
            <input
              {...register('name')}
              type="text"
              placeholder="Government Bursary"
              className="input w-full"
            />
            {errors.name && (
              <p className="text-xs text-tone-coral mt-1">{errors.name.message}</p>
            )}
          </div>

          {/* [R9] Student picker — replaces the free-text raw-ID input */}
          <div className="relative">
            <label className="block text-sm font-medium mb-1">Student</label>
            {selectedStudentLabel ? (
              <div className="flex items-center justify-between input w-full">
                <span className="text-sm">{selectedStudentLabel}</span>
                <button
                  type="button"
                  onClick={() => {
                    setValue('studentId', '', { shouldValidate: true })
                    setSelectedStudentLabel('')
                  }}
                  aria-label="Clear selected student"
                  className="text-muted hover:text-tone-coral"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="relative">
                <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={studentQuery}
                  onChange={(e) => {
                    setStudentQuery(e.target.value)
                    setShowResults(true)
                  }}
                  onFocus={() => setShowResults(true)}
                  type="text"
                  placeholder="Search by name or registration no…"
                  className="input w-full pl-9"
                  aria-label="Search for a student"
                />
                {showResults && studentQuery.length >= 2 && (
                  <div className="absolute z-10 mt-1 w-full bg-surface border border-base rounded-lg shadow-lg max-h-48 overflow-y-auto">
                    {isSearching ? (
                      <div className="px-3 py-2 text-xs text-muted flex items-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Searching…
                      </div>
                    ) : (searchResults?.students.length ?? 0) === 0 ? (
                      <div className="px-3 py-2 text-xs text-muted">No students found</div>
                    ) : (
                      searchResults?.students.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => selectStudent(s)}
                          className="w-full text-left px-3 py-2 text-sm hover:bg-page"
                        >
                          {s.firstName} {s.lastName}{' '}
                          <span className="text-xs text-muted">({s.registrationNo})</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
            {errors.studentId && !studentId && (
              <p className="text-xs text-tone-coral mt-1">{errors.studentId.message}</p>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Academic year</label>
            <AcademicYearSelect
              value={academicYearValue}
              {...register('academicYear')}
              className="input w-full"
            />
            {errors.academicYear && (
              <p className="text-xs text-tone-coral mt-1">{errors.academicYear.message}</p>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Discount type</label>
            <select
              {...register('discountType')}
              className="input w-full"
              aria-label="Discount type"
            >
              <option value="PERCENTAGE">Percentage (%)</option>
              <option value="FIXED_AMOUNT">Fixed amount (MWK)</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Value (% or MWK)</label>
            <input
              {...register('value', { valueAsNumber: true })}
              type="number"
              step="0.01"
              min="0"
              className="input w-full"
              placeholder="50 for 50% or 50000 for MWK 50,000"
            />
          </div>

          {receivablesV2 ? (
            <>
              <div>
                <label className="block text-sm font-medium mb-1">Who pays for this award?</label>
                <select
                  value={fundingType}
                  onChange={(e) => { setFundingType(e.target.value === 'SPONSOR' ? 'SPONSOR' : 'SCHOOL'); setSponsorId('') }}
                  className="input w-full"
                  aria-label="Who pays"
                >
                  <option value="SCHOOL">The school (a discount)</option>
                  <option value="SPONSOR">A sponsor (the sponsor is billed)</option>
                </select>
              </div>
              {fundingType === 'SPONSOR' && (
                <div>
                  <label className="block text-sm font-medium mb-1">Sponsor</label>
                  <select value={sponsorId} onChange={(e) => setSponsorId(e.target.value)} className="input w-full" aria-label="Sponsor">
                    <option value="">Choose a sponsor…</option>
                    {sponsorList.filter((sp) => sp.isActive).map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
                  </select>
                  <p className="text-xs text-muted mt-1">Add sponsors on the Sponsors screen. You will attach the sponsor&apos;s agreement before sending the award for approval.</p>
                </div>
              )}
            </>
          ) : (
            <>
          <div>
            <label className="block text-sm font-medium mb-1">Sponsor</label>
            <select
              {...register('sponsorType', { setValueAs: (v) => (v === '' ? undefined : v) })}
              className="input w-full"
              aria-label="Sponsor type"
            >
              <option value="">Not specified</option>
              {SPONSOR_TYPES.map((t) => (
                <option key={t} value={t}>{SPONSOR_TYPE_LABELS[t]}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Sponsor name</label>
            <input
              {...register('sponsorName')}
              className="input w-full"
              placeholder="CDSS Bursary, Catholic Diocese of Mzuzu"
            />
          </div>
            </>
          )}
        </Modal>
      )}
    </div>
  )
}