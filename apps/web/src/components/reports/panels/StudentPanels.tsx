'use client'

/**
 * Student ("my") report tabs. Every endpoint is self-only on the server. Results
 * for a term are shown only while that term's fee gate is open: held-back terms
 * are named, never described, and no figures are shown for them.
 */
import Link from 'next/link'
import { Lock } from 'lucide-react'
import { Chart } from '@/components/shared/chart'
import { ChartCard } from '@/components/shared/ChartCard'
import {
  useMyAssignments, useMyAttendance, useMyAttention, useMyFees, useMyLibrary, useMyOverview, useMyPlacementReport, useMyProgress,
} from '@/hooks/reporting/useStudentReporting'
import type {
  ApiStudentAssignmentRow, ApiStudentFineKind, ApiStudentFineRow, ApiStudentLoanRow, ApiStudentPlacementState, ApiStudentSubjectRow, StudentAssignmentStatus,
} from '@shared/types/reporting-student'
import { formatCount, formatDate, formatMwk, formatPercent, formatScore } from '@/lib/reportFormat'
import { ReportCard } from '../ui/ReportCard'
import { ReportTable } from '../ui/ReportTable'
import { QueryState } from '../ui/ReportStates'
import { ReportKpiStrip } from '../ui/ReportKpiStrip'
import { kpiTile } from './kpiHelpers'
import { AttentionCard, OverviewSection, PanelStack, TwoUp } from './common'

interface Period {
  academicYear: string
  term: number
}

const STATUS_LABEL: Record<StudentAssignmentStatus, string> = {
  SUBMITTED: 'Submitted',
  LATE: 'Submitted late',
  PENDING: 'Due',
  OVERDUE: 'Overdue',
}

export function StudentOverviewTab({ academicYear, term }: Period) {
  const overview = useMyOverview({ academicYear, term })
  const attention = useMyAttention({ academicYear, term })
  return (
    <PanelStack>
      <OverviewSection query={overview} label="My overview" placeholders={5} />
      <AttentionCard query={attention} title="For you to look at" />
    </PanelStack>
  )
}

export function StudentProgressTab({ academicYear, term }: Period) {
  const q = useMyProgress({ academicYear, term })
  const d = q.data
  return (
    <PanelStack>
      {d?.currentWithheld ? (
        <div role="status" className="flex items-start gap-3 rounded-xl app-tint p-4 text-sm text-brand-navy">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
          <p>
            Results for this term are being held back because of an outstanding fee balance. They will show here as soon as the balance is cleared,             see the Fees tab for what is owed.
          </p>
        </div>
      ) : null}
      {d?.currentUnpublished ? (
        <p role="status" className="rounded-xl app-tint p-4 text-sm text-brand-navy">
          Results for this term have not been published yet.
        </p>
      ) : null}
      <ReportKpiStrip
        isLoading={q.isLoading}
        kpis={d && d.current ? [
          kpiTile('average', 'Term average', d.current.average, 'score', 'Mean score across all your subjects this term.', d.current.passStatus ? 'healthy' : 'critical'),
          kpiTile('grade', 'Overall grade', d.current.grade, 'text', 'Your grade for the term.'),
          kpiTile('position', 'Class position', d.current.position === null ? null : `${d.current.position} of ${d.current.classTotal ?? '-'}`, 'text', 'Where you rank in your class this term.'),
          kpiTile('class', 'Class average', d.classAverage, 'score', 'The average for your whole class, for comparison.'),
        ] : undefined}
      />
      <TwoUp>
        <ChartCard title="My average over time" sub={d ? `Pass mark ${d.passMark}` : undefined} isLoading={q.isLoading} height={260}>
          <Chart
            type="line"
            data={(d?.terms ?? []).map((t) => ({ x: t.label, average: t.average }))}
            series={[{ key: 'average', label: 'Average' }]}
            height={260}
            emptyStateMessage="No released results yet."
            ariaLabel="My average score by term"
          />
        </ChartCard>
        <ChartCard title="Subjects this term" sub="Score in each subject" isLoading={q.isLoading} height={260}>
          <Chart
            type="bar"
            data={(d?.subjects ?? []).map((s) => ({ x: s.subject, score: s.score }))}
            series={[{ key: 'score', label: 'Score' }]}
            height={260}
            emptyStateMessage={d?.currentWithheld ? 'Results are being held back.' : d?.currentUnpublished ? 'Results are not published yet.' : 'No results for this term yet.'}
            ariaLabel="My score in each subject this term"
          />
        </ChartCard>
      </TwoUp>
      <ReportCard title="Subject results" sub="Weakest first: distance from the pass mark shows how close you are">
        <QueryState isLoading={q.isLoading} isError={q.isError} onRetry={() => void q.refetch()}>
          <ReportTable<ApiStudentSubjectRow>
            rows={d?.subjects}
            rowKey={(r) => r.subject}
            exportLabel="My subject results"
            emptyMessage={d?.currentWithheld ? 'Results are being held back.' : d?.currentUnpublished ? 'Results are not published yet.' : 'No results for this term yet.'}
            defaultSort={{ key: 'score', direction: 'asc' }}
            columns={[
              { key: 'subject', label: 'Subject', sortValue: (r) => r.subject },
              { key: 'score', label: 'Score', align: 'right', sortValue: (r) => r.score, cell: (r) => formatScore(r.score), exportValue: (r) => r.score },
              { key: 'grade', label: 'Grade', align: 'right', sortValue: (r) => r.grade },
              { key: 'change', label: 'Since last term', align: 'right', hideOnMobile: true, sortValue: (r) => r.change, cell: (r) => (r.change === null ? 'N/A' : `${r.change > 0 ? '+' : ''}${Math.round(r.change * 10) / 10}`), exportValue: (r) => r.change },
              { key: 'distance', label: 'From pass mark', align: 'right', sortValue: (r) => r.distanceFromPass, cell: (r) => `${r.distanceFromPass >= 0 ? '+' : ''}${Math.round(r.distanceFromPass * 10) / 10}`, exportValue: (r) => r.distanceFromPass },
              { key: 'pass', label: 'Result', sortValue: (r) => (r.pass ? 1 : 0), cell: (r) => (r.pass ? 'Pass' : 'Below pass mark'), exportValue: (r) => (r.pass ? 'Pass' : 'Fail') },
            ]}
          />
        </QueryState>
      </ReportCard>
      {d && d.withheldTerms.length > 0 ? (
        <p role="note" className="rounded-lg border border-base bg-page px-3 py-2 text-xs text-muted">
          Results for {d.withheldTerms.map((t) => `Term ${t.term}, ${t.academicYear}`).join('; ')} are held back until the fee balance is cleared.
        </p>
      ) : null}
    </PanelStack>
  )
}

export function StudentAssignmentsTab({ academicYear, term }: Period) {
  const q = useMyAssignments({ academicYear, term })
  const d = q.data
  return (
    <PanelStack>
      <ReportKpiStrip
        isLoading={q.isLoading}
        kpis={d ? [
          kpiTile('total', 'Assignments', d.totals.total, 'count', 'Assignments set for your class this term.'),
          kpiTile('done', 'Submitted', d.totals.submitted + d.totals.late, 'count', 'Handed in, on time or late.', 'neutral', `${formatCount(d.totals.late)} late`),
          kpiTile('pending', 'Still due', d.totals.pending, 'count', 'Not yet handed in and not yet past the due date.'),
          kpiTile('overdue', 'Overdue', d.totals.overdue, 'count', 'Past the due date and not handed in.', d.totals.overdue > 0 ? 'critical' : 'healthy'),
        ] : undefined}
      />
      <ReportCard title="My assignments" sub="Overdue and due soonest first">
        <QueryState isLoading={q.isLoading} isError={q.isError} onRetry={() => void q.refetch()}>
          <ReportTable<ApiStudentAssignmentRow>
            rows={d?.rows}
            rowKey={(r) => r.assignmentId}
            exportLabel="My assignments"
            emptyMessage="No assignments this term."
            columns={[
              { key: 'title', label: 'Assignment', sortValue: (r) => r.title },
              { key: 'subject', label: 'Subject', sortValue: (r) => r.subject },
              { key: 'due', label: 'Due', sortValue: (r) => r.dueDate, cell: (r) => formatDate(r.dueDate), exportValue: (r) => formatDate(r.dueDate) },
              { key: 'status', label: 'Status', sortValue: (r) => r.status, cell: (r) => STATUS_LABEL[r.status], exportValue: (r) => STATUS_LABEL[r.status] },
              { key: 'at', label: 'Handed in', hideOnMobile: true, sortValue: (r) => r.submittedAt ?? '', cell: (r) => (r.submittedAt ? formatDate(r.submittedAt) : '-'), exportValue: (r) => (r.submittedAt ? formatDate(r.submittedAt) : '') },
            ]}
          />
        </QueryState>
      </ReportCard>
    </PanelStack>
  )
}

const FINE_KIND_LABEL: Record<ApiStudentFineKind, string> = {
  LATE: 'Late return',
  DAMAGED: 'Damaged book',
  LOST: 'Lost book',
  OTHER: 'Other',
}

const FINE_STATUS_LABEL: Record<ApiStudentFineRow['status'], string> = {
  PENDING: 'To pay',
  PARTIALLY_PAID: 'Part paid',
  PAID: 'Paid',
  WAIVED: 'Waived',
  CANCELLED: 'Cancelled',
}

export function StudentLibraryTab({ academicYear, term }: Period) {
  const q = useMyLibrary({ academicYear, term })
  const d = q.data
  return (
    <PanelStack>
      <ReportKpiStrip
        isLoading={q.isLoading}
        kpis={d ? [
          kpiTile('active', 'Books borrowed now', d.activeLoans, 'count', 'Books you currently have out.'),
          kpiTile('overdue', 'Overdue', d.overdueLoans, 'count', 'Books past their due date.', d.overdueLoans > 0 ? 'critical' : 'healthy'),
          kpiTile('year', 'Borrowed this year', d.borrowedThisYear, 'count', 'Books you have borrowed in this academic year.'),
          kpiTile('fines', 'Library fines owed', d.finesPendingAmount, 'mwk', 'Unpaid library fines.', d.finesPendingAmount > 0 ? 'watch' : 'healthy', d.finesPendingCount > 0 ? `${d.finesPendingCount} fine${d.finesPendingCount === 1 ? '' : 's'}` : undefined),
          ...(d.accruedLateFeeTotal > 0
            ? [kpiTile('accruing', 'Late fee building up', d.accruedLateFeeTotal, 'mwk', `Not charged yet. Late books cost MWK ${d.finePerDay.toLocaleString('en-GB')} per day and the fee is added when the book is returned.`, 'critical')]
            : []),
        ] : undefined}
      />
      <ReportCard title="My library fines" sub="Every charge, what it was for, and whether it is paid">
        <QueryState isLoading={q.isLoading} isError={q.isError} onRetry={() => void q.refetch()}>
          <ReportTable<ApiStudentFineRow>
            rows={d?.fines}
            rowKey={(r) => r.id}
            exportLabel="My library fines"
            emptyMessage="You have no library fines."
            columns={[
              { key: 'date', label: 'Date', sortValue: (r) => r.createdAt, cell: (r) => formatDate(r.createdAt), exportValue: (r) => formatDate(r.createdAt) },
              { key: 'kind', label: 'Reason', sortValue: (r) => FINE_KIND_LABEL[r.kind], cell: (r) => FINE_KIND_LABEL[r.kind], exportValue: (r) => FINE_KIND_LABEL[r.kind] },
              { key: 'book', label: 'Book', sortValue: (r) => r.bookTitle },
              { key: 'detail', label: 'Details', hideOnMobile: true, sortValue: (r) => r.reason },
              { key: 'amount', label: 'Amount', align: 'right', sortValue: (r) => r.amount, cell: (r) => formatMwk(r.amount), exportValue: (r) => r.amount },
              { key: 'status', label: 'Status', sortValue: (r) => FINE_STATUS_LABEL[r.status], cell: (r) => FINE_STATUS_LABEL[r.status], exportValue: (r) => FINE_STATUS_LABEL[r.status] },
            ]}
          />
        </QueryState>
      </ReportCard>
      <ReportCard title="Books I have out" sub={d ? `A late book costs MWK ${d.finePerDay.toLocaleString('en-GB')} for each full day it is overdue. The fee is added when you return it.` : undefined}>
        <QueryState isLoading={q.isLoading} isError={q.isError} onRetry={() => void q.refetch()}>
          <ReportTable<ApiStudentLoanRow>
            rows={d?.loans}
            rowKey={(r) => r.borrowingId}
            exportLabel="My library loans"
            emptyMessage="You have no books out."
            columns={[
              { key: 'book', label: 'Book', sortValue: (r) => r.bookTitle },
              { key: 'issued', label: 'Borrowed', hideOnMobile: true, sortValue: (r) => r.issuedAt, cell: (r) => formatDate(r.issuedAt), exportValue: (r) => formatDate(r.issuedAt) },
              { key: 'due', label: 'Due back', sortValue: (r) => r.dueDate, cell: (r) => formatDate(r.dueDate), exportValue: (r) => formatDate(r.dueDate) },
              { key: 'late', label: 'Days overdue', align: 'right', sortValue: (r) => r.daysOverdue, cell: (r) => (r.daysOverdue > 0 ? formatCount(r.daysOverdue) : '-'), exportValue: (r) => r.daysOverdue },
              { key: 'accrued', label: 'Late fee so far', align: 'right', sortValue: (r) => r.accruedLateFee, cell: (r) => (r.accruedLateFee > 0 ? formatMwk(r.accruedLateFee) : '-'), exportValue: (r) => r.accruedLateFee },
            ]}
          />
        </QueryState>
      </ReportCard>
    </PanelStack>
  )
}

export function StudentAttendanceTab({ academicYear, term }: Period) {
  const q = useMyAttendance({ academicYear, term })
  const d = q.data
  return (
    <PanelStack>
      <ReportKpiStrip
        isLoading={q.isLoading}
        kpis={d ? [
          kpiTile('rate', 'Attendance', d.attendanceRate, 'percent', 'Days present or late, as a share of all days recorded this term.', d.attendanceRate !== null && d.attendanceRate < 85 ? 'watch' : 'neutral'),
          kpiTile('present', 'Present', d.present, 'count', 'Days marked present.'),
          kpiTile('late', 'Late', d.late, 'count', 'Days marked late (these count as attended).'),
          kpiTile('absent', 'Absent', d.absent, 'count', 'Days marked absent.'),
        ] : undefined}
      />
      <TwoUp>
        <ChartCard title="Attendance by week" sub="Week commencing (Monday)" isLoading={q.isLoading} height={260}>
          <Chart
            type="line"
            data={(d?.weekly ?? []).flatMap((w) => (w.rate === null ? [] : [{ x: w.label, rate: w.rate }]))}
            series={[{ key: 'rate', label: 'Attendance %' }]}
            height={260}
            emptyStateMessage="No attendance recorded for this term."
            ariaLabel="My weekly attendance rate"
          />
        </ChartCard>
        <ReportCard title="Recent absences">
          <QueryState isLoading={q.isLoading} isError={q.isError} onRetry={() => void q.refetch()}>
            <ReportTable
              rows={d?.recentAbsences.map((date) => ({ date }))}
              rowKey={(r) => r.date}
              exportLabel="My recent absences"
              emptyMessage="No absences recorded this term."
              columns={[{ key: 'date', label: 'Date', sortValue: (r) => r.date, cell: (r) => formatDate(r.date), exportValue: (r) => formatDate(r.date) }]}
            />
          </QueryState>
        </ReportCard>
      </TwoUp>
    </PanelStack>
  )
}

export function StudentFeesTab({ academicYear, term }: Period) {
  const q = useMyFees({ academicYear, term })
  const d = q.data
  return (
    <PanelStack>
      <ReportKpiStrip
        isLoading={q.isLoading}
        kpis={d ? [
          kpiTile('invoiced', 'Fees this year', d.invoiced, 'mwk', 'Total invoiced for the academic year.'),
          kpiTile('paid', 'Paid', d.paid, 'mwk', 'Payments received.', 'neutral', d.paidPct === null ? undefined : `${formatPercent(d.paidPct)} of fees`),
          kpiTile('balance', 'Balance', d.balance, 'mwk', 'Still to be paid.', d.balance > 0 ? 'watch' : 'healthy'),
          kpiTile('overdue', 'Overdue', d.overdue, 'mwk', 'Unpaid balance on invoices already past their due date.', d.overdue > 0 ? 'critical' : 'healthy', d.nextInstallment ? `Next instalment ${formatMwk(d.nextInstallment.amount)} on ${formatDate(d.nextInstallment.dueDate)}` : undefined),
        ] : undefined}
      />
      <ReportCard title="Invoices by term">
        <QueryState isLoading={q.isLoading} isError={q.isError} onRetry={() => void q.refetch()}>
          <ReportTable
            rows={d?.invoices}
            rowKey={(r) => String(r.term)}
            exportLabel="My fee invoices"
            emptyMessage="No invoices for this year."
            columns={[
              { key: 'term', label: 'Term', sortValue: (r) => r.term, cell: (r) => `Term ${r.term}`, exportValue: (r) => `Term ${r.term}` },
              { key: 'total', label: 'Total', align: 'right', sortValue: (r) => r.total, cell: (r) => formatMwk(r.total), exportValue: (r) => r.total },
              { key: 'paid', label: 'Paid', align: 'right', sortValue: (r) => r.paid, cell: (r) => formatMwk(r.paid), exportValue: (r) => r.paid },
              { key: 'balance', label: 'Balance', align: 'right', sortValue: (r) => r.balance, cell: (r) => formatMwk(r.balance), exportValue: (r) => r.balance },
              { key: 'due', label: 'Due', hideOnMobile: true, sortValue: (r) => r.dueDate, cell: (r) => formatDate(r.dueDate), exportValue: (r) => formatDate(r.dueDate) },
              { key: 'status', label: 'Status', sortValue: (r) => r.status, cell: (r) => (r.overdue ? 'Overdue' : r.status), exportValue: (r) => (r.overdue ? 'Overdue' : r.status) },
            ]}
          />
        </QueryState>
      </ReportCard>
    </PanelStack>
  )
}

const PLACEMENT_TONE: Record<ApiStudentPlacementState, string> = {
  published: 'bg-status-success/10 text-body',
  pending: 'bg-status-warning/10 text-body',
  not_approved: 'bg-status-danger/10 text-body',
  none: 'app-tint text-body',
  awaiting_results: 'app-tint text-body',
  not_yet_eligible: 'app-tint text-body',
}

function Field({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="break-words text-sm font-medium text-body">{value ?? 'Not given'}</dd>
    </div>
  )
}

/**
 * My university placement. The server returns only this student's own,
 * published information: a confirmed placement, or their own claim while it is
 * still pending / after it was not approved, or a clear "nothing yet" state.
 * There is no period filter and no way to ask about anyone else.
 */
export function StudentPlacementTab() {
  const q = useMyPlacementReport()
  const d = q.data
  return (
    <PanelStack>
      <ReportCard title="My university placement" sub="Only your own record, and only what the school has published.">
        <QueryState isLoading={q.isLoading} isError={q.isError} onRetry={() => void q.refetch()}>
          {d ? (
            <div className="space-y-4">
              <div className={`rounded-lg p-3 sm:p-4 ${PLACEMENT_TONE[d.state]}`} role="status">
                <p className="font-heading text-base font-semibold">{d.headline}</p>
                <p className="mt-1 text-sm">{d.detail}</p>
              </div>

              {d.placement ? (
                <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Field label="University" value={d.placement.university} />
                  <Field label="Programme" value={d.placement.programme} />
                  <Field label="Intake year" value={d.placement.admissionYear} />
                  <Field label="Confirmed on" value={d.placement.confirmedOn ? formatDate(d.placement.confirmedOn) : null} />
                  <Field label="Source" value={d.placement.source === 'school_list' ? 'School’s official list' : 'Your claim, verified by staff'} />
                </dl>
              ) : null}

              {d.claim ? (
                <div>
                  <h4 className="mb-2 text-xs font-semibold text-muted">What you submitted</h4>
                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <Field label="University" value={d.claim.university} />
                    <Field label="Programme" value={d.claim.programme} />
                    <Field label="Intake year" value={d.claim.admissionYear} />
                    <Field label="List reference" value={d.claim.reference} />
                    <Field label="Submitted on" value={formatDate(d.claim.submittedOn)} />
                    {d.claim.rejectionReason ? <Field label="Reason given" value={d.claim.rejectionReason} /> : null}
                  </dl>
                </div>
              ) : null}

              {d.canClaim ? (
                <Link
                  href="/placements"
                  className="inline-flex items-center rounded-lg bg-brand-navy px-3 py-2 text-sm font-medium text-white hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-brand-navy/30"
                >
                  {d.state === 'not_approved' ? 'Submit your claim again' : 'Tell the school where you were selected'}
                </Link>
              ) : null}
            </div>
          ) : null}
        </QueryState>
      </ReportCard>
      <ReportCard title="How placement works">
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          <li>Only your own placement. Other students’ placements, exam numbers and results are never shown here.</li>
          <li>A placement counts as published only once it is on the school’s confirmed list. A claim you submit is shown as “under review” until staff verify it.</li>
          <li>Placement opens after you graduate and your MSCE results are certified.</li>
        </ul>
      </ReportCard>
    </PanelStack>
  )
}
