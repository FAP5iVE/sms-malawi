/**
 * [CHANGE TYPE]: TARGETED EDIT (output in full — the list rendering is
 *   replaced end-to-end)
 * [FILE]: apps/web/src/app/(auth)/applications/page.tsx
 * [R-PHASE]: R5 — Academics I: Admissions & Student Records
 * [PURPOSE]: Replaces the local STATUSES array with a derivation from
 *   ApplicationStatusSchema (@shared/schemas/student), the bespoke raw
 *   <table> with the shared DataTable (mobile card view, column-priority
 *   responsiveness, and per-row mobileActions bottom sheet come for free),
 *   and the bespoke status-pill buttons with ModuleTabs — consistent with
 *   every other list view in the app (sms-erp-frontend Rule 2).
 * [DEPENDS ON]: @shared/schemas/student (ApplicationStatusSchema),
 *   apps/web/src/components/shared/DataTable.tsx,
 *   apps/web/src/components/shared/ModuleTabs.tsx
 */
/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R15 — UI/UX Polish: Shared Components, Dashboards,
 *   Confirmation Dialogs & Data-Display Consistency
 * [PURPOSE]: Real pagination — useApplications() now returns the
 *   paginated { applications, total, page, pages } envelope (route/
 *   service paginated the same phase), wired to DataTable's existing
 *   pagination prop; switching status tabs resets to page 1. The empty
 *   state below predates this phase (R5) and already satisfies R15's
 *   considered-empty-state criterion.
 * [DEPENDS ON]: W/hooks/useApplications.ts (paginated, same phase)
 */
'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { ApiApplication } from '@shared/types/api'
import { ApplicationStatusSchema, type DuplicateResolution } from '@shared/schemas/student'
import { toast } from 'sonner'
import {
  useApplications,
  useUpdateApplicationStatus,
  useConvertToStudent,
} from '@/hooks/useApplications'
import { RoleGuard } from '@/components/shared/RoleGuard'
import { ModuleSurface } from '@/components/shared/ModuleSurface'
import { DataTable } from '@/components/shared/DataTable'
import type { DataColumn, MobileAction } from '@/components/shared/DataTable'
import { ModuleTabs } from '@/components/shared/ModuleTabs'
import type { TabItem } from '@/components/shared/ModuleTabs'
import { usePermissions } from '@/hooks/usePermissions'
import { AdmitStudentDialog } from '@/components/applications/AdmitStudentDialog'
import type { AdmissionTypeValue } from '@shared/constants/malawi'
import { CheckCircle, XCircle, UserPlus, Inbox } from 'lucide-react'

type ApplicationStatusValue = (typeof ApplicationStatusSchema.options)[number]

// Sentence case for the visible word (R4): "Awaiting admission", not "AWAITING ADMISSION".
function statusWord(s: string): string {
  const w = s.replace(/_/g, ' ').toLowerCase()
  return w.charAt(0).toUpperCase() + w.slice(1)
}

const STATUS_TABS: TabItem<ApplicationStatusValue>[] = ApplicationStatusSchema.options.map(
  (s) => ({ id: s, label: statusWord(s) })
)

export default function ApplicationsPage() {
  return (
    <RoleGuard allowed={['admin', 'high_rank', 'lower_rank']}>
      <ApplicationsContent />
    </RoleGuard>
  )
}

function ApplicationsContent() {
  const router = useRouter()
  const { can } = usePermissions()
  // [PRODUCTION FIX] Approve/Deny/Admit were rendered unconditionally for
  // every role this page's RoleGuard admits (admin, high_rank, lower_rank).
  // The backend (PATCH /applications/:id/status, POST /applications/:id/
  // convert) only grants application.approve/deny/convertToStudent to
  // high_rank — lower_rank holds only application.review and admin holds
  // neither — so lower_rank previously saw working-looking buttons that
  // always 403'd. Gate rendering to match the real backend grant, the same
  // fix pattern already applied to exams/page.tsx and hr/page.tsx.
  const canApprove = can('application.approve')
  const canDeny    = can('application.deny')
  const canConvert = can('application.convertToStudent')
  const [activeStatus, setActiveStatus] = useState<ApplicationStatusValue>('PENDING')
  const [page, setPage]                 = useState(1)
  const [actionError, setActionError]   = useState<string | null>(null)
  const { data, isLoading }             = useApplications(activeStatus, page)
  const apps                            = data?.applications ?? []
  const { mutate: updateStatus, isPending: updating } = useUpdateApplicationStatus()
  const { mutate: convert, isPending: converting }     = useConvertToStudent()

  function handleUpdateStatus(id: string, status: 'APPROVED' | 'DENIED') {
    setActionError(null)
    updateStatus(
      { id, status },
      {
        onError: (err) => setActionError(err instanceof Error ? err.message : 'Failed to update application status.'),
      }
    )
  }

  // The application being admitted; set by the Admit button, cleared when the dialog closes.
  const [admitting, setAdmitting] = useState<ApiApplication | null>(null)

  function handleConvert(id: string, classId: string | undefined, admissionType: AdmissionTypeValue, resolution?: DuplicateResolution) {
    setActionError(null)
    // Universal credential flow: admitting an applicant provisions their login
    // from the email on their application — a generated password is emailed and
    // must be reset on first sign-in. If the applicant has no email on file the
    // backend returns a clear 400, surfaced below.
    convert(
      { id, classId, admissionType, createLoginAccount: true, ...(resolution ? { resolution } : {}) },
      {
        onSuccess: (result) => {
          setAdmitting(null)
          // The old record is kept as it was: nothing on this application is copied over it.
          if (result.reactivated) toast.info('Record reactivated. Check their health, support, guardian and contact details.')
        },
        onError: (err) => setActionError(err instanceof Error ? err.message : 'Failed to admit applicant as student.'),
      }
    )
  }

  const columns: DataColumn<ApiApplication>[] = [
    {
      key:      'firstName',
      label:    'Applicant',
      sortable: true,
      priority: 'critical',
      render: (app) => (
        <span className="font-medium">
          {app.firstName} {app.lastName}
        </span>
      ),
    },
    {
      key:      'dateOfBirth',
      label:    'Date of birth',
      priority: 'important',
      render: (app) => new Date(app.dateOfBirth).toLocaleDateString(),
    },
    {
      key:      'applyingForForm',
      label:    'Form',
      priority: 'important',
      render: (app) => `Form ${app.applyingForForm}`,
    },
    {
      key:      'guardianName',
      label:    'Guardian',
      priority: 'optional',
    },
    {
      key:      'actions',
      label:    'Actions',
      priority: 'important',
      render: (app) => (
        // The whole row opens the application (onRowClick). Without this stop, pressing Admit, Approve or Deny
        // also navigated to the application page, which closed the admit dialog a moment after it opened.
        <div className="flex items-center justify-end gap-2" onClick={(e) => e.stopPropagation()}>
          {activeStatus === 'PENDING' && (canApprove || canDeny) && (
            <>
              {canApprove && (
                <button
                  onClick={() => handleUpdateStatus(app.id, 'APPROVED')}
                  disabled={updating}
                  className="flex items-center gap-1 text-xs font-semibold border border-status-success/60 text-status-success px-2.5 py-1 rounded-lg hover:bg-status-success/10 transition-colors disabled:opacity-60 min-h-[44px] sm:min-h-0"
                  aria-label={`Approve application from ${app.firstName} ${app.lastName}`}
                >
                  <CheckCircle className="w-3.5 h-3.5" aria-hidden /> Approve
                </button>
              )}
              {canDeny && (
                <button
                  onClick={() => handleUpdateStatus(app.id, 'DENIED')}
                  disabled={updating}
                  className="flex items-center gap-1 text-xs font-semibold border border-status-danger/60 text-status-danger px-2.5 py-1 rounded-lg hover:bg-status-danger/10 transition-colors disabled:opacity-60 min-h-[44px] sm:min-h-0"
                  aria-label={`Deny application from ${app.firstName} ${app.lastName}`}
                >
                  <XCircle className="w-3.5 h-3.5" aria-hidden /> Deny
                </button>
              )}
            </>
          )}
          {(activeStatus === 'APPROVED' || activeStatus === 'AWAITING_ADMISSION') && canConvert && (
            <button
              onClick={() => { setActionError(null); setAdmitting(app) }}
              disabled={converting}
              className="flex items-center gap-1 text-xs font-semibold border border-status-success/60 text-status-success px-2.5 py-1 rounded-lg hover:bg-status-success/10 transition-colors disabled:opacity-60 min-h-[44px] sm:min-h-0"
              aria-label={`Admit ${app.firstName} ${app.lastName} as a student`}
            >
              <UserPlus className="w-3.5 h-3.5" aria-hidden />
              Admit as student
            </button>
          )}
          {activeStatus === 'PENDING' && !canApprove && !canDeny && (
            <span className="text-xs text-muted">Awaiting reviewer</span>
          )}
        </div>
      ),
    },
  ]

  const mobileActions: MobileAction<ApiApplication>[] = [
    ...(activeStatus === 'PENDING' && canApprove
      ? [
          {
            label:   'Approve',
            icon:    CheckCircle,
            variant: 'default' as const,
            onClick: (row: ApiApplication) => handleUpdateStatus(row.id, 'APPROVED'),
          },
        ]
      : []),
    ...(activeStatus === 'PENDING' && canDeny
      ? [
          {
            label:   'Deny',
            icon:    XCircle,
            variant: 'danger' as const,
            onClick: (row: ApiApplication) => handleUpdateStatus(row.id, 'DENIED'),
          },
        ]
      : []),
    ...((activeStatus === 'APPROVED' || activeStatus === 'AWAITING_ADMISSION') && canConvert
      ? [
          {
            label:   'Admit as student',
            icon:    UserPlus,
            variant: 'default' as const,
            onClick: (row: ApiApplication) => { setActionError(null); setAdmitting(row) },
          },
        ]
      : []),
  ]

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-heading text-2xl font-bold text-brand-navy">Applications</h1>
        <p className="text-sm text-muted mt-0.5">Student admission applications</p>
      </div>

      <ModuleSurface>
      {/* [PRODUCTION FIX] Was variant="pill" — in light mode the active
         chip's navy background rendered behind the page (see
         ModuleTabs.tsx), leaving white active-tab text invisible against
         the white page. Switched to the transparent underline variant
         already used by Finance/HR/Placements, which has no such issue. */}
      <ModuleTabs<ApplicationStatusValue>
        id="applications-status"
        tabs={STATUS_TABS}
        active={activeStatus}
        onChange={(status) => {
          setActiveStatus(status)
          setPage(1)
        }}
      />

      {actionError && !admitting && (
        <p
          role="alert"
          className="text-sm text-tone-coral bg-brand-coral/8 rounded-xl px-4 py-3"
        >
          {actionError}
        </p>
      )}

      {apps.length === 0 && !isLoading ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <Inbox className="w-8 h-8 text-muted" aria-hidden />
          <div>
            <p className="font-heading font-semibold text-body">No applications found</p>
            <p className="text-sm text-muted mt-1">
              There are no applications with the status &ldquo;{statusWord(activeStatus).toLowerCase()}&rdquo; right now.
            </p>
          </div>
        </div>
      ) : (
        <DataTable<ApiApplication>
          data={apps}
          isLoading={isLoading}
          columns={columns}
          rowKey="id"
          mobileActions={mobileActions}
          onRowClick={(row) => router.push(`/applications/${row.id}`)}
          pagination={{
            page,
            pages: data?.pages ?? 1,
            onPageChange: setPage,
          }}
          emptyMessage="No applications found for this status."
          bordered={false}
        />
      )}
      {admitting && (
        <AdmitStudentDialog
          application={admitting}
          busy={converting}
          error={actionError}
          onClose={() => { if (!converting) setAdmitting(null) }}
          onConfirm={(classId, admissionType, resolution) => handleConvert(admitting.id, classId, admissionType, resolution)}
        />
      )}
      </ModuleSurface>
    </div>
  )
}