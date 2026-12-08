'use client'

/**
 * apps/web/src/components/finances/payroll/PayrollRunsTab.tsx
 *
 * [CHANGE TYPE]: MAJOR REWRITE (supersedes the old PayrollTab.tsx's bare
 *   history-table-plus-one-button implementation, and folds in the
 *   previously-unmounted PayrollApprovalPanel.tsx's workflow actions —
 *   see that file's own header comment and PayrollWorkspace.tsx's for the
 *   full history)
 * [PURPOSE]: The Payroll Runs & Approvals tab (user-requested redesign,
 *   then a second user-requested pass fixing nine specific reported gaps
 *   after real seed data exposed them):
 *
 *   1. Action buttons were only ever wired to the CURRENT month's run
 *      (CurrentCycleCard). The moment a real school has last month still
 *      sitting PENDING_APPROVAL while this month has already been run
 *      (the entirely normal case), there was no way to act on that older
 *      run at all — High Rank had no way to approve it, Finance no way to
 *      lock it. Extracted RunActions, a self-contained component that
 *      renders the right button(s)/dialogs for ANY run passed to it, and
 *      mounted it in both CurrentCycleCard (the current month) and
 *      RunDetailModal (whichever run "Inspect"/"Deep Inspection" opened) —
 *      this is what actually fixes "no submit/approve/lock/rollback
 *      button anywhere" and "payroll is not sent to the high rank
 *      approval section": High Rank now opens last month's run from the
 *      history table and finds a real Approve button there.
 *   2. PROCESSING had zero UI representation — none of the old status
 *      checks matched it, so a run stuck there (which should only exist
 *      for the few hundred milliseconds processMonthlyPayroll() is
 *      actually mid-transaction, but can happen for real if that crashes
 *      or times out — and did happen here, from stale seed data) rendered
 *      a completely empty action area with no explanation and no way
 *      out, since @@unique([month,year]) permanently blocks re-running
 *      that month. RunActions now shows a "still calculating" indicator
 *      for anyone, plus a "Discard & Retry" action for Finance (new
 *      payrollService.discardStuckRun(), see its own header comment).
 *   3. History table rows now show an "Action needed" badge when the
 *      viewer specifically can act on that row (real permission + status
 *      match, not just "this row has a button somewhere") — scanning the
 *      list now surfaces what needs attention instead of requiring every
 *      row to be opened to find out.
 *   4. WorkflowStepper now shows who performed each reached step
 *      (runByName/submittedByName/approvedByName, already resolved
 *      server-side by payrollService.getPayrollHistory/RunDetail) instead
 *      of just an inert progress indicator — addresses "can't see the
 *      calculated/submitted/approved/locked" detail without inventing
 *      click targets that don't lead anywhere new.
 *   5. downloadPayslip() (usePayroll.ts) now surfaces failures via toast
 *      instead of a silently-rejected promise — "View Payslip" doing
 *      nothing visible was partly a real backend bug (fixed in an earlier
 *      pass) and partly this: even a legitimate 404 (a seeded payslip
 *      with no real PDF behind it) had nowhere to tell the user why.
 * [DEPENDS ON]: usePayroll.ts (useRunWindowStatus/usePayrollHistory/
 *   usePayrollRunDetail/useRunPayroll/useSubmitPayrollForApproval/
 *   useApprovePayrollRun/useLockPayrollRun/useRollbackPayrollRun/
 *   useDiscardStuckRun), payrollDisplay.ts,
 *   W/components/shared/{DataTable,ConfirmDialog}
 */

import { useMemo, useState } from 'react'
import {
  Search, ClipboardCheck, Lock, Undo2, Send, CheckCircle2,
  Loader2, AlertTriangle, Download, ShieldCheck, RotateCcw,
} from 'lucide-react'
import { formatMWK } from '@shared/constants/malawi'
import type { ApiPayrollRun, ApiPayslip } from '@shared/types/api'
import { usePermissions, useFinanceAccess } from '@/hooks/usePermissions'
import {
  usePayrollHistory, useRunWindowStatus, usePayrollRunDetail,
  useRunPayroll, useSubmitPayrollForApproval, useApprovePayrollRun,
  useLockPayrollRun, useRollbackPayrollRun, useDiscardStuckRun, useDownloadPayslip,
} from '@/hooks/usePayroll'
import { DataTable, type DataColumn } from '@/components/shared/DataTable'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import { useRejectRollback, useRequestRollback, useVoidPayrollRun } from '@/hooks/usePayrollPayments' // [P5-02], [P5-03]
import { FootingCheck, LockPreviewPanel, PdfRetryBanner, ReasonDialog, rollbackIsOpen } from './PayrollRunExtras' // [P5]
import { PayrollPayoutPanel } from './PayrollPayoutPanel' // [P5-04]
import {
  WORKFLOW_STEPS, getStatusMeta, formatRunPeriod, formatRunPeriodShort,
  formatWindowDate,
} from './payrollDisplay'
import { Modal, MODAL_BTN_SECONDARY, MODAL_BTN_DANGER } from '@/components/shared/Modal'

const NOW = new Date()
const CURRENT_MONTH = NOW.getMonth() + 1
const CURRENT_YEAR = NOW.getFullYear()
const YEAR_OPTIONS = [CURRENT_YEAR, CURRENT_YEAR - 1, CURRENT_YEAR - 2] as const

interface RunPermissions {
  canRun: boolean
  canApprove: boolean
  canLock: boolean
  canRollback: boolean
}

/** Whether the current viewer can act on this specific run right now — the
 *  same predicate RunActions uses to decide what to render, exposed so the
 *  history table can flag actionable rows without duplicating the logic. */
function canActOnRun(run: ApiPayrollRun, perms: RunPermissions): boolean {
  switch (run.status) {
    case 'PROCESSING':       return perms.canRun
    case 'COMPLETED':        return perms.canRun
    case 'PENDING_APPROVAL': return perms.canApprove
    case 'APPROVED':         return perms.canLock
    case 'LOCKED':           return perms.canRollback
    default:                 return false
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// WORKFLOW STEPPER — now attributed (who ran/submitted/approved each
// reached step), not just an inert progress indicator.
// ─────────────────────────────────────────────────────────────────────────────

function WorkflowStepper({ run }: { run: ApiPayrollRun | undefined }) {
  const currentStep = run ? getStatusMeta(run.status).step : null
  const attributionByStep: Record<number, string | null> = {
    1: run?.runByName ? `by ${run.runByName}` : null,
    2: run?.submittedByName ? `by ${run.submittedByName}` : null,
    3: run?.approvedByName ? `by ${run.approvedByName}` : null,
    4: null, // lock has no separate actor field — the accounting journal entry is the durable record of who/when
  }
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      {WORKFLOW_STEPS.map((s) => {
        const isCurrent = s.step === currentStep
        const isDone = currentStep !== null && s.step < currentStep
        const reached = currentStep !== null && s.step <= currentStep
        return (
          <div
            key={s.key}
            className={[
              'rounded-xl border p-3',
              isCurrent ? 'border-brand-teal/40 bg-brand-teal/5' : 'border-base bg-page',
            ].join(' ')}
          >
            <div className="flex items-center gap-2 mb-1">
              <span
                className={[
                  'w-5 h-5 rounded-full flex items-center justify-center text-xs font-heading font-bold shrink-0',
                  isCurrent
                    ? 'bg-btn-brand text-btn-brand-fg'
                    : isDone
                      ? 'bg-brand-deep text-white'
                      : 'bg-base text-muted',
                ].join(' ')}
              >
                {isDone ? <CheckCircle2 className="w-3 h-3" aria-hidden /> : s.step}
              </span>
              <span className="text-xs font-heading font-semibold text-body">{s.label}</span>
            </div>
            <p className="text-xs text-muted leading-snug">
              {reached && attributionByStep[s.step] ? attributionByStep[s.step] : s.sublabel}
            </p>
          </div>
        )
      })}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// ROLLBACK DIALOG — reason is required (payrollApprovalService.rollback
// rejects an empty one — see payroll.ts's POST /runs/:id/rollback)
// ─────────────────────────────────────────────────────────────────────────────

function RollbackDialog({
  open, onCancel, onConfirm, isPending,
}: {
  open: boolean
  onCancel: () => void
  onConfirm: (reason: string) => void
  isPending: boolean
}) {
  const [reason, setReason] = useState('')
  if (!open) return null
  return (
    <Modal
      title="Rollback locked payroll"
      description="This voids the posted journal entry and returns the run to Pending Approval. A reason is required for the audit trail."
      onClose={onCancel}
      size="s"
      busy={isPending}
      footer={
        <>
          <button type="button" onClick={onCancel} className={MODAL_BTN_SECONDARY}>
            Cancel
          </button>
          <button
            type="button"
            disabled={!reason.trim() || isPending}
            onClick={() => onConfirm(reason.trim())}
            className={MODAL_BTN_DANGER}
          >
            {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            Rollback run
          </button>
        </>
      }
    >
    <textarea
      value={reason}
      onChange={(e) => setReason(e.target.value)}
      placeholder="Why is this being rolled back?"
      rows={3}
      className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25 resize-none"
    />
    </Modal>
  )
}

// [P5-02] VOID DIALOG: a wrong run is kept and marked VOIDED; the month can then be run again as a new version.
function VoidDialog({
  open, onCancel, onConfirm, isPending,
}: {
  open: boolean
  onCancel: () => void
  onConfirm: (reason: string) => void
  isPending: boolean
}) {
  const [reason, setReason] = useState('')
  if (!open) return null
  return (
    <Modal
      title="Void this payroll run"
      description="The run and its payslips are kept for the record, marked Voided, and this month can be run again. A reason is required."
      onClose={onCancel}
      size="s"
      busy={isPending}
      footer={
        <>
          <button type="button" onClick={onCancel} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="button" disabled={!reason.trim() || isPending} onClick={() => onConfirm(reason.trim())} className={MODAL_BTN_DANGER}>
            {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            Void run
          </button>
        </>
      }
    >
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="What is wrong with this run?"
        rows={3}
        className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-coral/25 resize-none"
      />
    </Modal>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// RUN ACTIONS — the button(s)/dialogs for whatever status THIS run is
// currently in. Self-contained (own mutations, own dialog state) so it can
// be mounted more than once on the page (CurrentCycleCard + RunDetailModal)
// without the two instances interfering with each other.
// ─────────────────────────────────────────────────────────────────────────────

/** Which payroll actions to offer. [P1-10] With finance.v2.permissions off: the permission checks used before. */
function useRunPermissions(): RunPermissions {
  const { can } = usePermissions()
  const finance = useFinanceAccess()
  return {
    canRun: finance.offers('payroll.run', can('finance.runPayroll')),
    canApprove: finance.offers('payroll.approve', can('finance.approvePayroll')),
    canLock: finance.offers('payroll.lock', can('finance.lockPayroll')),
    canRollback: finance.offers('payroll.rollback', can('finance.rollbackPayroll')),
  }
}

function RunActions({ run, showInlineMessages = true }: { run: ApiPayrollRun; showInlineMessages?: boolean }) {
  const { canRun, canApprove, canLock, canRollback } = useRunPermissions()

  const submitMutation = useSubmitPayrollForApproval()
  const approveMutation = useApprovePayrollRun()
  const lockMutation = useLockPayrollRun()
  const rollbackMutation = useRollbackPayrollRun()
  const discardMutation = useDiscardStuckRun()

  const [confirmAction, setConfirmAction] = useState<'submit' | 'approve' | 'lock' | 'discard' | null>(null)
  const [rollbackOpen, setRollbackOpen] = useState(false)
  const voidMutation = useVoidPayrollRun() // [P5-02]
  const [voidOpen, setVoidOpen] = useState(false)
  // [P5-03] With the permission rules on, Finance asks and High Rank decides.
  const { can: canDo } = usePermissions()
  const financeAccess = useFinanceAccess()
  const twoStepRollback = financeAccess.permissionsV2
  const canDecideRollback = canDo('finance.approveRollback')
  const requestRollbackMutation = useRequestRollback()
  const rejectRollbackMutation = useRejectRollback()
  const [requestOpen, setRequestOpen] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  function runAction<T>(mutate: () => Promise<T>) {
    setActionError(null)
    mutate()
      .catch((e: unknown) => setActionError(e instanceof Error ? e.message : 'Action failed'))
      .finally(() => setConfirmAction(null))
  }

  return (
    <div>
      {actionError && (
        <div className="flex items-center gap-2 bg-brand-coral/8 border border-brand-coral/25 rounded-xl px-4 py-3 text-sm text-tone-coral mb-3">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {actionError}
        </div>
      )}
      {/* [P5-03] What locking will post, line by line, before anyone locks. */}
      {run.status === 'APPROVED' && canLock && <LockPreviewPanel runId={run.id} />}
      <div className="flex flex-wrap items-center gap-3">
        {run.status === 'PROCESSING' && (
          <>
            <span className="text-xs text-muted flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> Still calculating: this should only take a moment.
            </span>
            {canRun && (
              <button type="button" onClick={() => setConfirmAction('discard')}
                className="min-h-[36px] px-3.5 rounded-lg text-xs font-heading font-semibold border border-brand-coral/30 text-tone-coral hover:bg-brand-coral/5 transition-colors flex items-center gap-1.5">
                <RotateCcw className="w-3.5 h-3.5" aria-hidden /> Stuck? discard &amp; retry
              </button>
            )}
          </>
        )}

        {run.status === 'COMPLETED' && canRun && (
          <button type="button" onClick={() => setConfirmAction('submit')}
            className="min-h-[44px] px-5 rounded-xl text-sm font-heading font-semibold text-white bg-brand-deep hover:brightness-110 transition-colors flex items-center gap-2">
            {submitMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            <Send className="w-4 h-4" aria-hidden /> Submit for approval
          </button>
        )}
        {run.status === 'COMPLETED' && !canRun && showInlineMessages && (
          <p className="text-xs text-muted">Awaiting submission by Finance.</p>
        )}

        {run.status === 'PENDING_APPROVAL' && canApprove && (
          <button type="button" onClick={() => setConfirmAction('approve')}
            className="min-h-[44px] px-5 rounded-xl text-sm font-heading font-semibold text-btn-brand-fg bg-btn-brand hover:bg-btn-brand-hover transition-colors flex items-center gap-2">
            {approveMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            <ClipboardCheck className="w-4 h-4" aria-hidden /> Approve payroll
          </button>
        )}
        {run.status === 'PENDING_APPROVAL' && !canApprove && showInlineMessages && (
          <p className="text-xs text-muted">Awaiting approval from a High Rank staff member.</p>
        )}

        {run.status === 'APPROVED' && canLock && (
          <button type="button" onClick={() => setConfirmAction('lock')}
            className="min-h-[44px] px-5 rounded-xl text-sm font-heading font-semibold text-white bg-brand-deep hover:brightness-110 transition-colors flex items-center gap-2">
            {lockMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
            <Lock className="w-4 h-4" aria-hidden /> Lock and post journal
          </button>
        )}
        {run.status === 'APPROVED' && !canLock && showInlineMessages && (
          <p className="text-xs text-muted">Awaiting lock and posting by Finance.</p>
        )}

        {/* [P5-02] A run that is not locked yet can be voided; the server limits a submitted one to whoever may approve. */}
        {(run.status === 'COMPLETED' ? canRun : (run.status === 'PENDING_APPROVAL' || run.status === 'APPROVED') && canApprove) && (
          <button type="button" onClick={() => setVoidOpen(true)}
            className="min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold border border-brand-coral/30 text-tone-coral hover:bg-brand-coral/5 transition-colors flex items-center gap-2">
            Void run
          </button>
        )}

        {/* [P5-03] Rollback request and approval (permission rules on). */}
        {run.status === 'LOCKED' && twoStepRollback && rollbackIsOpen(run) && (
          <>
            <p className="text-xs text-muted max-w-md">
              Rollback requested{run.rollbackRequestReason ? `: ${run.rollbackRequestReason}` : ''}. It waits for someone else who may approve rollbacks.
            </p>
            {canDecideRollback && (
              <>
                <button type="button" onClick={() => setRollbackOpen(true)}
                  className="min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold border border-brand-coral/30 text-tone-coral hover:bg-brand-coral/5 transition-colors flex items-center gap-2">
                  <Undo2 className="w-4 h-4" aria-hidden /> Approve rollback
                </button>
                <button type="button" onClick={() => setRejectOpen(true)}
                  className="min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold border border-base text-body hover:bg-page transition-colors">
                  Reject request
                </button>
              </>
            )}
          </>
        )}
        {run.status === 'LOCKED' && twoStepRollback && !rollbackIsOpen(run) && canRollback && (
          <button type="button" onClick={() => setRequestOpen(true)}
            className="min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold border border-brand-coral/30 text-tone-coral hover:bg-brand-coral/5 transition-colors flex items-center gap-2">
            <Undo2 className="w-4 h-4" aria-hidden /> Request rollback
          </button>
        )}
        {run.status === 'LOCKED' && !twoStepRollback && canRollback && (
          <button type="button" onClick={() => setRollbackOpen(true)}
            className="min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold border border-brand-coral/30 text-tone-coral hover:bg-brand-coral/5 transition-colors flex items-center gap-2">
            <Undo2 className="w-4 h-4" aria-hidden /> Rollback
          </button>
        )}
      </div>

      <ConfirmDialog
        open={confirmAction === 'submit'}
        title="Submit for approval?"
        description="Sends this run to a High Rank staff member for approval. You won't be able to edit salary structures affecting this run once approved."
        confirmLabel="Submit"
        confirming={submitMutation.isPending}
        onConfirm={() => runAction(() => submitMutation.mutateAsync(run.id))}
        onCancel={() => setConfirmAction(null)}
      />
      <ConfirmDialog
        open={confirmAction === 'approve'}
        title="Approve this payroll run?"
        description="Confirms the calculated amounts are correct and clears the run for Finance to lock and post."
        confirmLabel="Approve"
        confirming={approveMutation.isPending}
        onConfirm={() => runAction(() => approveMutation.mutateAsync(run.id))}
        onCancel={() => setConfirmAction(null)}
      />
      <ConfirmDialog
        open={confirmAction === 'lock'}
        title="Lock & post journal entry?"
        description="Posts the payroll journal entry to the accounting ledger and permanently locks this month. This cannot be undone without a rollback."
        confirmLabel="Lock and post"
        destructive
        confirming={lockMutation.isPending}
        onConfirm={() => runAction(() => lockMutation.mutateAsync(run.id))}
        onCancel={() => setConfirmAction(null)}
      />
      <ConfirmDialog
        open={confirmAction === 'discard'}
        title="Discard this stuck run?"
        description="Marks this calculation as failed (it never reached a usable state), keeps it for the record, and lets this month be run again. Nothing has been submitted, approved, or posted."
        confirmLabel="Discard and allow retry"
        destructive
        confirming={discardMutation.isPending}
        onConfirm={() => runAction(() => discardMutation.mutateAsync(run.id))}
        onCancel={() => setConfirmAction(null)}
      />
      <VoidDialog
        open={voidOpen}
        isPending={voidMutation.isPending}
        onCancel={() => setVoidOpen(false)}
        onConfirm={(reason) => {
          voidMutation.mutateAsync({ runId: run.id, reason })
            .catch((e: unknown) => setActionError(e instanceof Error ? e.message : 'Could not void the run'))
            .finally(() => setVoidOpen(false))
        }}
      />
      <ReasonDialog
        open={requestOpen} pending={requestRollbackMutation.isPending} destructive={false} confirmLabel="Request rollback"
        title="Request a rollback of this run"
        description="Another person who may approve rollbacks will see this request. Nothing is undone until they approve it. It cannot be done once any salary or tax has been paid."
        placeholder="Why does this run need to be rolled back?"
        onCancel={() => setRequestOpen(false)}
        onConfirm={(reason) => {
          setActionError(null)
          requestRollbackMutation.mutateAsync({ runId: run.id, reason })
            .catch((e: unknown) => setActionError(e instanceof Error ? e.message : 'Could not request the rollback'))
            .finally(() => setRequestOpen(false))
        }}
      />
      <ReasonDialog
        open={rejectOpen} pending={rejectRollbackMutation.isPending} confirmLabel="Reject request"
        title="Reject this rollback request"
        description="The run stays locked. Tell Finance why."
        placeholder="Why is the run staying as it is?"
        onCancel={() => setRejectOpen(false)}
        onConfirm={(reason) => {
          setActionError(null)
          rejectRollbackMutation.mutateAsync({ runId: run.id, reason })
            .catch((e: unknown) => setActionError(e instanceof Error ? e.message : 'Could not reject the request'))
            .finally(() => setRejectOpen(false))
        }}
      />
      <RollbackDialog
        open={rollbackOpen}
        isPending={rollbackMutation.isPending}
        onCancel={() => setRollbackOpen(false)}
        onConfirm={(reason) => {
          setActionError(null)
          rollbackMutation.mutateAsync({ runId: run.id, reason })
            .catch((e: unknown) => setActionError(e instanceof Error ? e.message : 'Rollback failed'))
            .finally(() => setRollbackOpen(false))
        }}
      />
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// PAYSLIP DRILL-DOWN — "Deep Inspection" / "Inspect". Now includes
// RunActions for whichever run this is, so approving/locking/etc. an
// older, non-current-month run is actually possible.
// ─────────────────────────────────────────────────────────────────────────────

function RunDetailModal({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { data: run, isLoading } = usePayrollRunDetail(runId)
  const { canRun: canRunPayroll } = useRunPermissions() // [P5-01] who may make missing payslip PDFs
  // [BUGFIX — ERR-5 / ERR-6 / ERR-7] see useDownloadPayslip()'s own header
  // comment in usePayroll.ts — same fix as MyPayTab.tsx's identical button.
  const downloadPayslipMutation = useDownloadPayslip()

  const columns: DataColumn<ApiPayslip>[] = [
    { key: 'staffName', label: 'Staff member', priority: 'critical' },
    { key: 'grossSalary', label: 'Gross pay', priority: 'important', render: (p) => formatMWK(p.grossSalary) },
    { key: 'leaveDeduction', label: 'Leave adjustment', priority: 'optional', render: (p) => Number(p.leaveDeduction ?? 0) > 0 ? <span className="text-tone-coral" title="Pay withheld for half-paid or unpaid leave. Gross pay is already after this.">-{formatMWK(Number(p.leaveDeduction))}</span> : <span className="text-muted">-</span> },
    { key: 'paye', label: 'PAYE Tax', priority: 'important', render: (p) => <span className="text-tone-coral">-{formatMWK(p.paye)}</span> },
    { key: 'pension', label: 'Pension', priority: 'optional', render: (p) => <span className="text-tone-coral">-{formatMWK(p.pension)}</span> },
    { key: 'loanDeduction', label: 'Loan ded.', priority: 'optional', render: (p) => p.loanDeduction > 0 ? <span className="text-tone-coral">-{formatMWK(p.loanDeduction)}</span> : <span className="text-muted">-</span> },
    { key: 'employerPension', label: 'Employer pension', priority: 'optional', render: (p) => Number(p.employerPension ?? 0) > 0 ? formatMWK(Number(p.employerPension)) : <span className="text-muted">-</span> }, // [P5-01]
    { key: 'fineDeduction', label: 'Fine ded.', priority: 'optional', render: (p) => Number(p.fineDeduction ?? 0) > 0 ? <span className="text-tone-coral">-{formatMWK(Number(p.fineDeduction))}</span> : <span className="text-muted">-</span> }, // [P5-08]
    { key: 'netSalary', label: 'Net pay', priority: 'critical', render: (p) => <span className="font-semibold text-tone-teal">{formatMWK(p.netSalary)}</span> },
    {
      key: 'id', label: 'Payslip', priority: 'important',
      render: (p) => {
        const isDownloading = downloadPayslipMutation.isPending && downloadPayslipMutation.variables === p.id
        return (
          <button
            type="button"
            onClick={() => downloadPayslipMutation.mutate(p.id)}
            disabled={isDownloading}
            aria-busy={isDownloading}
            className="inline-flex items-center gap-1.5 text-xs font-heading font-semibold text-brand-navy app-action disabled:opacity-60 disabled:pointer-events-none"
          >
            {isDownloading
              ? <><Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> Opening…</>
              : <><Download className="w-3.5 h-3.5" aria-hidden /> View</>}
          </button>
        )
      },
    },
  ]

  return (
    <Modal
      title={<>{run ? formatRunPeriod(run.month, run.year) : 'Payroll run'}{run && (run.version ?? 1) > 1 ? ` (version ${run.version})` : ''} details</>}
      description={
        run
          ? `${run._count?.payslips ?? run.payslips?.length ?? 0} staff • Gross ${formatMWK(run.totalGross)} • Net ${formatMWK(run.totalNet)}`
          : undefined
      }
      onClose={onClose}
      size="screen"
    >
      {run && (
        <div className="bg-page rounded-xl p-4 mb-5">
          <p className="text-sm font-heading font-semibold text-body mb-3">Workflow status</p>
          <WorkflowStepper run={run} />
          <div className="mt-3">
            <RunActions run={run} />
          </div>
        </div>
      )}

      {/* [P5-01] The payslips add up to the run, and a retry for payslips whose PDF is not made yet (X-42). */}
      {run && <FootingCheck run={run} />}
      {run && <PdfRetryBanner run={run} canRetry={canRunPayroll} />}

      {/* [P5-04] Salaries of a locked run are paid and confirmed here. */}
      {run?.status === 'LOCKED' && <div className="mb-5"><PayrollPayoutPanel runId={run.id} /></div>}

      <DataTable
        data={run?.payslips ?? []}
        isLoading={isLoading}
        columns={columns}
        rowKey="id"
        emptyMessage="No payslip lines on this run."
        bordered={false}
      />
    </Modal>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// CURRENT CYCLE CARD
// ─────────────────────────────────────────────────────────────────────────────

function CurrentCycleCard({
  currentRun, onInspect, voidedVersions = [],
}: {
  currentRun: ApiPayrollRun | undefined
  onInspect: () => void
  /** [P5-02] Versions of this month that were voided; the next run is a new version. */
  voidedVersions?: number[]
}) {
  const { canRun } = useRunPermissions()

  const { data: runWindow, isLoading: windowLoading } = useRunWindowStatus(CURRENT_MONTH, CURRENT_YEAR)
  const runMutation = useRunPayroll()

  const [confirmRun, setConfirmRun] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)

  const status = currentRun?.status
  const meta = getStatusMeta(status ?? 'NONE')
  const staffCount = currentRun?._count?.payslips ?? runWindow?.enrolledStaffCount ?? 0

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 mb-5">
        <div className="flex items-start gap-3">
          <div className="w-12 h-12 rounded-xl bg-brand-deep text-white flex items-center justify-center font-heading font-bold text-lg shrink-0">
            {String(CURRENT_MONTH).padStart(2, '0')}
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-heading font-bold text-lg text-body">
                Current cycle: {formatRunPeriod(CURRENT_MONTH, CURRENT_YEAR)}
              </h2>
              <span className={`text-xs font-heading font-semibold ${meta.textClassName}`}>
                {currentRun ? meta.badge : 'Not Started'}
              </span>
            </div>
            <p className="text-sm text-muted mt-1">
              {staffCount} Staff members enrolled
              {currentRun && (
                <> • Gross: <span className="tabular font-semibold text-body">{formatMWK(currentRun.totalGross)}</span>
                {' '}• Net Disbursable: <span className="tabular font-semibold text-body">{formatMWK(currentRun.totalNet)}</span></>
              )}
            </p>
          </div>
        </div>

        {currentRun && (
          <button type="button" onClick={onInspect}
            className="min-h-[40px] px-4 rounded-xl text-sm font-heading font-semibold border border-base text-body hover:bg-page transition-colors flex items-center gap-2 shrink-0">
            <ShieldCheck className="w-4 h-4" aria-hidden /> Deep inspection
          </button>
        )}
      </div>

      <div className="bg-page rounded-xl p-4 mb-4">
        <div className="mb-3">
          <p className="text-sm font-heading font-semibold text-body">Workflow status</p>
          <p className="text-xs text-muted mt-0.5">
            {!currentRun
              ? 'Payroll for this month has not been run yet.'
              : status === 'PROCESSING'
                ? 'Calculating salaries, PAYE, and pension for every enrolled staff member.'
                : status === 'COMPLETED'
                  ? 'Payroll calculations verified. Ready for Finance submission.'
                  : status === 'PENDING_APPROVAL'
                    ? 'Awaiting High Rank approval.'
                    : status === 'APPROVED'
                      ? 'Approved: ready to lock and post the journal entry.'
                      : status === 'LOCKED'
                        ? 'Locked and posted. This month is permanently closed.'
                        : ''}
          </p>
        </div>
        <WorkflowStepper run={currentRun} />
      </div>

      {/* Run window dates are shown to anyone who can see this tab (not
          just finance.runPayroll holders) — an hr/high_rank viewer
          (finance.viewPayrollRuns only) should still be able to see when
          the window opens, even though only Finance can click the button. */}
      {!currentRun && voidedVersions.length > 0 && (
        <p className="text-xs text-muted mb-3">
          The earlier run of this month (version {Math.max(...voidedVersions)}) was voided and is kept for the record. Running payroll again makes version {Math.max(...voidedVersions) + 1}.
        </p>
      )}
      {!currentRun && runWindow && (
        <p className="text-xs text-muted mb-3">
          Run window {new Date() < new Date(runWindow.opensAt) ? 'opens' : 'closed'} {formatWindowDate(runWindow.opensAt)}
          {' '}– {formatWindowDate(runWindow.closesAt)}.
        </p>
      )}

      {runError && (
        <div className="flex items-center gap-2 bg-brand-coral/8 border border-brand-coral/25 rounded-xl px-4 py-3 text-sm text-tone-coral mb-3">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {runError}
        </div>
      )}

      {!currentRun && (
        <div className="flex flex-wrap items-center gap-3">
          {canRun ? (
            <button
              type="button"
              disabled={!runWindow?.isOpen || windowLoading}
              onClick={() => setConfirmRun(true)}
              className="min-h-[44px] px-5 rounded-xl text-sm font-heading font-semibold text-white bg-brand-deep hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
            >
              {runMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              {voidedVersions.length > 0 ? `Generate new version (${formatRunPeriodShort(CURRENT_MONTH, CURRENT_YEAR)})` : `Run ${formatRunPeriodShort(CURRENT_MONTH, CURRENT_YEAR)} Payroll`}
            </button>
          ) : (
            <p className="text-xs text-muted">Only Finance can run payroll for this month.</p>
          )}
        </div>
      )}
      {currentRun && <RunActions run={currentRun} />}

      <ConfirmDialog
        open={confirmRun}
        title={`Run ${formatRunPeriod(CURRENT_MONTH, CURRENT_YEAR)} Payroll?`}
        description="This calculates salaries, PAYE, and pension for every enrolled staff member. Once run, this month is locked and cannot be run again."
        confirmLabel="Run payroll"
        onConfirm={() => {
          setRunError(null)
          runMutation.mutateAsync({ month: CURRENT_MONTH, year: CURRENT_YEAR })
            .catch((e: unknown) => setRunError(e instanceof Error ? e.message : 'Failed to run payroll'))
            .finally(() => setConfirmRun(false))
        }}
        onCancel={() => setConfirmRun(false)}
      />
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// HISTORY TABLE
// ─────────────────────────────────────────────────────────────────────────────

const STATUS_OPTIONS = ['COMPLETED', 'PENDING_APPROVAL', 'APPROVED', 'LOCKED', 'VOIDED'] as const // [P5-02] VOIDED added

export function PayrollRunsTab() {
  const perms = useRunPermissions()

  const [search, setSearch] = useState('')
  const [yearFilter, setYearFilter] = useState<'all' | number>(CURRENT_YEAR)
  const [statusFilter, setStatusFilter] = useState<'all' | string>('all')
  const [inspectRunId, setInspectRunId] = useState<string | null>(null)

  // Fixed set of hook calls (rules-of-hooks) covering the last 3 years —
  // enough for "All Years" on a real school's payroll history without an
  // unbounded fan-out of queries for an "All Years" that could otherwise
  // mean "every year since the system went live".
  const y0 = usePayrollHistory(YEAR_OPTIONS[0])
  const y1 = usePayrollHistory(YEAR_OPTIONS[1])
  const y2 = usePayrollHistory(YEAR_OPTIONS[2])

  // [P5-02] A voided or failed run no longer holds its month: the current run is the live one.
  const currentRun = y0.data?.find((r) => r.month === CURRENT_MONTH && r.status !== 'VOIDED' && r.status !== 'FAILED')

  const allRuns = useMemo(
    () => [...(y0.data ?? []), ...(y1.data ?? []), ...(y2.data ?? [])],
    [y0.data, y1.data, y2.data],
  )
  const yearRuns = yearFilter === 'all'
    ? allRuns
    : yearFilter === YEAR_OPTIONS[0] ? (y0.data ?? [])
    : yearFilter === YEAR_OPTIONS[1] ? (y1.data ?? [])
    : (y2.data ?? [])

  const filteredRuns = yearRuns.filter((r) => {
    if (statusFilter !== 'all' && r.status !== statusFilter) return false
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      const haystack = `${formatRunPeriod(r.month, r.year)} ${r.runByName ?? ''}`.toLowerCase()
      if (!haystack.includes(q)) return false
    }
    return true
  })

  const columns: DataColumn<ApiPayrollRun>[] = [
    {
      key: 'month', label: 'Pay period', priority: 'critical', sortable: true,
      render: (r) => (
        <div>
          <p className="font-heading font-semibold text-body">{formatRunPeriod(r.month, r.year)}{(r.version ?? 1) > 1 && <span className="ml-2 text-xs font-semibold text-muted">v{r.version}</span>}</p>
          {r.runByName && <p className="text-xs text-muted mt-0.5">Run by {r.runByName}</p>}
        </div>
      ),
    },
    {
      key: 'status', label: 'Status', priority: 'critical',
      render: (r) => {
        const meta = getStatusMeta(r.status)
        const actionable = canActOnRun(r, perms)
        return (
          <div className="flex items-center gap-2 flex-wrap">
            {/* [PRODUCTION FIX, user-requested] Was a bg-X/10 pill — plain
                colored text reads better in a dense table, and (unlike the
                previous text-sky-700/text-emerald-700 shades) every color
                here is one of the four theme-aware brand-* tokens, so it
                stays legible in both light and dark mode without a bg fill
                to help it. */}
            <span className={`text-xs font-heading font-semibold whitespace-nowrap ${meta.textClassName}`}>{meta.badge}</span>
            {actionable && (
              <span className="inline-flex items-center gap-1 text-status-warning text-xs font-heading font-bold whitespace-nowrap">
                <span className="w-1.5 h-1.5 rounded-full bg-brand-amber" aria-hidden /> Action needed
              </span>
            )}
          </div>
        )
      },
    },
    { key: '_count', label: 'Staff', priority: 'optional', render: (r) => r._count?.payslips ?? '—' },
    { key: 'totalGross', label: 'Total gross', priority: 'important', render: (r) => formatMWK(r.totalGross) },
    { key: 'totalPaye', label: 'PAYE Withholding', priority: 'optional', render: (r) => r.totalPaye !== undefined ? <span className="text-tone-coral">-{formatMWK(r.totalPaye)}</span> : '—' },
    { key: 'totalPension', label: 'Pension', priority: 'optional', render: (r) => r.totalPension !== undefined ? <span className="text-tone-coral">-{formatMWK(r.totalPension)}</span> : '—' },
    // [P5-01] Employer pension (a cost on top of pay) and loans repaid through payroll: stored component totals of the run.
    { key: 'totalPensionEmployer', label: 'Employer pension', priority: 'optional', render: (r) => Number(r.totalPensionEmployer ?? 0) > 0 ? formatMWK(Number(r.totalPensionEmployer)) : '—' },
    { key: 'totalLoanDeduction', label: 'Loans repaid', priority: 'optional', render: (r) => Number(r.totalLoanDeduction ?? 0) > 0 ? <span className="text-tone-coral">-{formatMWK(Number(r.totalLoanDeduction))}</span> : '—' },
    { key: 'totalNet', label: 'Net payable', priority: 'critical', render: (r) => <span className="font-semibold text-tone-teal">{formatMWK(r.totalNet)}</span> },
    {
      key: 'id', label: 'Actions', priority: 'critical',
      render: (r) => (
        <button type="button" onClick={() => setInspectRunId(r.id)}
          className="min-h-[36px] px-3 rounded-lg text-xs font-heading font-semibold border border-base text-body hover:bg-page transition-colors whitespace-nowrap">
          Inspect
        </button>
      ),
    },
  ]

  return (
    <div className="space-y-6">
      <CurrentCycleCard
        currentRun={currentRun}
        onInspect={() => currentRun && setInspectRunId(currentRun.id)}
        voidedVersions={(y0.data ?? []).filter((r) => r.month === CURRENT_MONTH && r.status === 'VOIDED').map((r) => r.version ?? 1)}
      />

      <div>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div>
            <h3 className="font-heading font-bold text-body">Payroll runs history and ledger records</h3>
            <p className="text-sm text-muted mt-0.5">Registry of all monthly payroll batches, statutory remittances, and approval statuses.</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative">
              <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search run, month…"
                className="min-h-[40px] pl-9 pr-3 rounded-xl text-sm border border-base bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25 w-44"
              />
            </div>
            <select
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
              className="min-h-[40px] px-3 rounded-xl text-sm border border-base bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
            >
              <option value="all">All years</option>
              {YEAR_OPTIONS.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="min-h-[40px] px-3 rounded-xl text-sm border border-base bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
            >
              <option value="all">All statuses</option>
              {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{getStatusMeta(s).badge}</option>)}
            </select>
          </div>
        </div>

        <DataTable
          data={filteredRuns}
          isLoading={y0.isLoading || (yearFilter === 'all' && (y1.isLoading || y2.isLoading))}
          columns={columns}
          rowKey="id"
          emptyMessage="No payroll runs match these filters."
          bordered={false}
        />
      </div>

      {inspectRunId && <RunDetailModal runId={inspectRunId} onClose={() => setInspectRunId(null)} />}
    </div>
  )
}