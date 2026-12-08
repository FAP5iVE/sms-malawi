/*
 * apps/web/src/server/services/payrollApprovalService.ts — Phase D13
 *
 * [CHANGE TYPE]: MAJOR REWRITE
 * [R-PHASE]: R10 — Finance II: Payroll, Forecasting & the Finance↔Library
 *   Reconciliation
 * [PURPOSE]: Every one of this file's 8 exported functions referenced a
 *   `PayrollRun` shape (field names and a six-state status enum) that
 *   shared nothing with the real Prisma model — `grossTotal`/`netTotal`/
 *   `period`/`totalStaff`/`submittedByUid`-on-a-model-that-lacked-it, a
 *   fictional `DRAFT`/`PROCESSED`/`ROLLED_BACK` status vocabulary, and
 *   fields (`journalEntryId`, `rollbackReason`, `lockedByUid`, `notes`,
 *   etc.) that do not exist on `PayrollRun`. Rebuilt against the real,
 *   now-extended model (`totalGross`/`totalNet`/`month`/`year`/
 *   `runByUid`, status `PROCESSING | PENDING_APPROVAL | APPROVED | LOCKED
 *   | COMPLETED | FAILED`).
 *
 *   Real lifecycle (verified against payrollService.ts's
 *   processMonthlyPayroll(), unchanged by this phase's own fix #2 to that
 *   function's status handling):
 *     PROCESSING (generation in progress, transient)
 *       → COMPLETED (payslips generated — the real "ready for review"
 *         resting state; there is no separate DRAFT status to add)
 *       → PENDING_APPROVAL (submitForApproval)
 *       → APPROVED (approve)
 *       → LOCKED (lock — posts the payroll journal entry)
 *     LOCKED → PENDING_APPROVAL (rollback — voids the journal entry;
 *       modeled as a transition back to PENDING_APPROVAL with an audit
 *       trail entry, per this phase's explicit schema decision, rather
 *       than a distinct ROLLED_BACK terminal status)
 *
 *   Reduced from 8 exports to 4 — kept exactly the workflow functions this
 *   phase's own routes mount (submitForApproval/approve/lock/rollback),
 *   matching the roadmap's own CODE STRUCTURE FRAMEWORK exactly. Dropped
 *   rejectPayrollRun, markPayrollProcessed, listPayrollRuns, and
 *   getPayrollRunSummary: the first two have no coherent real-schema
 *   counterpart (no DRAFT to reject back to short of reusing COMPLETED,
 *   and no PROCESSED state distinct from LOCKED); the latter two would
 *   have no route calling them, since the existing, already-correct
 *   GET /payroll (payrollService.getPayrollHistory(), role-list-fixed
 *   this phase) already serves PayrollApprovalPanel.tsx's run list.
 *   Adding new, technically-correct-but-uncalled functions here would
 *   recreate this exact file's own root defect one level down — a
 *   "well-built, zero callers" function — which this audit treats as a
 *   finding, not a pattern to reproduce.
 *
 *   Preserved unchanged: the accountingService integration (posting a
 *   journal entry on lock, voiding on rollback) — already confirmed
 *   correct, and the account codes it uses (5000/2100/2000) all exist in
 *   accountingService.ts's seeded chart of accounts. This becomes the
 *   second live caller of the ledger, after R9's payment-recording fix.
 *
 *   [P1-08] Every step is a claim: the status moves only if it is still what
 *   the step expects, so two people (or two clicks) cannot both take it. Lock
 *   and rollback post inside the same transaction as the status change,
 *   through the finance register, so a run is never LOCKED without its entry
 *   or rolled back with the entry still standing.
 *
 *   No `journalEntryId` column exists on `PayrollRun` (not authorized by
 *   this phase's schema.prisma change, which adds only
 *   submittedByUid/approvedByUid/approvedAt) — rollback locates the
 *   journal entry to reverse through its register row; a run locked before the
 *   register existed is found by its deterministic reference string
 *   (`PAY-{year}-{month}`, the same one lock() creates it with).
 * [DEPENDS ON]: apps/web/prisma/schema.prisma (PayrollStatus extension +
 *   PayrollRun.submittedByUid/approvedByUid/approvedAt, same phase),
 *   financialRegisterService.ts, auditService.ts
 */

import 'server-only'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import * as auditService from '@/server/services/auditService'
import { assertNotSelfReview, assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as settingsService from '@/server/services/settingsService'
import * as financialRegister from '@/server/services/financialRegisterService'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
// [P1-03] Exact deductions: the journal now balances to the cent with no tolerance.
import { sub, gt, lt, isZero, toNumber, ZERO } from '@/lib/money'
import { createMappingResolver } from '@/server/services/accountMappingService'
import * as payrollLock from '@/server/services/payrollLockService'
import { hasPermission } from '@shared/types/permissions'
import type { UserRole } from '@shared/types/roles'
import type { PayrollRun, PayrollStatus, Prisma } from '@prisma/client'

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Deterministic journal-entry reference for a payroll run — used both to
 *  create the entry (lock) and to find it again (rollback), since no
 *  journalEntryId column exists on PayrollRun. */
function journalReference(month: number, year: number): string {
  return `PAY-${year}-${String(month).padStart(2, '0')}`
}

/** [P1-05] A run with zero gross and zero net pay has no journal line that could be written (CHK-01). */
function hasNothingToBook(run: PayrollRun): boolean {
  return isZero(run.totalGross) && isZero(run.totalNet)
}

function assertStatus(run: PayrollRun, expected: PayrollStatus, action: string) {
  if (run.status !== expected) {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      `Cannot ${action} payroll run ${run.id}: status is ${run.status}, expected ${expected}.`,
      { status: run.status },
    )
  }
}

async function findRun(db: Pick<FinancialTx, 'payrollRun'>, runId: string): Promise<PayrollRun> {
  const run = await db.payrollRun.findUnique({ where: { id: runId } })
  if (!run) throw new FinancialError('NOT_FOUND', 404, 'Payroll run not found.')
  return run
}

/** Lock the run row for the rest of the transaction and read it. */
async function lockRun(tx: FinancialTx, runId: string): Promise<PayrollRun> {
  await tx.$queryRaw`SELECT "id" FROM "payroll_runs" WHERE "id" = ${runId} FOR UPDATE`
  return findRun(tx, runId)
}

/** Move the run on, only if it is still as the caller saw it. */
async function claimRun(
  db: Pick<FinancialTx, 'payrollRun'>,
  runId: string,
  expected: Prisma.PayrollRunWhereInput,
  data: Prisma.PayrollRunUpdateManyMutationInput,
): Promise<void> {
  const claim = await db.payrollRun.updateMany({ where: { id: runId, ...expected }, data })
  if (claim.count !== 1) {
    throw new FinancialError(
      'STATE_CONFLICT', 409, 'This payroll run was changed by someone else just now. Reload and check it.',
    )
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// WORKFLOW OPERATIONS
// ─────────────────────────────────────────────────────────────────────────────

/** Finance staff submits a generated (COMPLETED) run for high_rank approval. */
export async function submitForApproval(
  runId:      string,
  actorUid:   string,
  actorRole:  UserRole,
): Promise<PayrollRun> {
  const run = await findRun(prisma, runId)
  assertStatus(run, 'COMPLETED', 'submit for approval')

  const updated = await prisma.$transaction(async (tx) => {
    await claimRun(tx, runId, { status: 'COMPLETED' }, { status: 'PENDING_APPROVAL', submittedByUid: actorUid })
    const saved = await findRun(tx, runId)
    await auditService.recordFinancial(tx, {
      action: 'payroll.submitForApproval', entityType: 'PayrollRun', entityId: runId, actorUid, actorRole,
      before: { status: run.status }, after: { status: 'PENDING_APPROVAL' },
    })
    return saved
  })

  await auditService.logAfterCommit({
    action:     'payroll.submitForApproval',
    entityType: 'PayrollRun',
    entityId:   runId,
    actorUid,
    actorRole,
    metadata:   { before: { status: run.status }, after: { status: 'PENDING_APPROVAL' } },
  })
  logger.info({ event: 'payroll.submitted', runId, actorUid })
  return updated
}

/** high_rank approves a submitted run. */
export async function approve(
  runId:      string,
  actorUid:   string,
  actorRole:  UserRole,
): Promise<PayrollRun> {
  const run = await findRun(prisma, runId)
  assertStatus(run, 'PENDING_APPROVAL', 'approve')
  // [Issue 7] The person who submitted the run may not approve it.
  assertNotSelfReview(run.submittedByUid, actorUid, 'payroll run')

  // The submitter is part of the claim: the self-review check above holds for the submission being approved.
  const updated = await prisma.$transaction(async (tx) => {
    await claimRun(
      tx, runId,
      { status: 'PENDING_APPROVAL', submittedByUid: run.submittedByUid },
      { status: 'APPROVED', approvedByUid: actorUid, approvedAt: new Date() },
    )
    const saved = await findRun(tx, runId)
    await auditService.recordFinancial(tx, {
      action: 'payroll.approve', entityType: 'PayrollRun', entityId: runId, actorUid, actorRole,
      before: { status: run.status, submittedByUid: run.submittedByUid },
      after: { status: 'APPROVED', totalGross: saved.totalGross, totalNet: saved.totalNet },
    })
    return saved
  })

  await auditService.logAfterCommit({
    action:     'payroll.approve',
    entityType: 'PayrollRun',
    entityId:   runId,
    actorUid,
    actorRole,
    metadata:   { before: { status: run.status }, after: { status: 'APPROVED' } },
  })
  logger.info({ event: 'payroll.approved', runId, actorUid })
  return updated
}

/**
 * [NEW — Approvals Hub] high_rank sends a submitted run back to Finance.
 * The workflow had no way to decline a submission — a reviewer who spotted a
 * wrong figure could only approve it or leave it sitting in PENDING_APPROVAL.
 * The run returns to COMPLETED (the state Finance submits from), the
 * submitter stamp is cleared so it reads as un-submitted, and the reason is
 * kept in the audit trail.
 */
export async function returnToFinance(
  runId:      string,
  reason:     string,
  actorUid:   string,
  actorRole:  UserRole,
): Promise<PayrollRun> {
  const run = await findRun(prisma, runId)
  assertStatus(run, 'PENDING_APPROVAL', 'return')
  assertNotSelfReview(run.submittedByUid, actorUid, 'payroll run')

  const updated = await prisma.$transaction(async (tx) => {
    await claimRun(
      tx, runId,
      { status: 'PENDING_APPROVAL', submittedByUid: run.submittedByUid },
      { status: 'COMPLETED', submittedByUid: null },
    )
    const saved = await findRun(tx, runId)
    await auditService.recordFinancial(tx, {
      action: 'finance.payroll_returned', entityType: 'PayrollRun', entityId: runId, actorUid, actorRole, reason,
      before: { status: run.status, submittedByUid: run.submittedByUid }, after: { status: 'COMPLETED' },
    })
    return saved
  })

  await auditService.logAfterCommit({
    action:     'finance.payroll_returned',
    entityType: 'PayrollRun',
    entityId:   runId,
    actorUid,
    actorRole,
    metadata:   {
      before:  { status: run.status, submittedByUid: run.submittedByUid },
      after:   { status: 'COMPLETED' },
      context: { reason },
    },
  })
  logger.info({ event: 'payroll.returned', runId, actorUid })
  return updated
}

/**
 * finance locks an approved run — no further edits are possible after
 * this point. Posts the payroll journal entry, in the same transaction:
 *   DR 5000 Staff Salaries Expense   (gross payroll)
 *   CR 2100 Salaries Payable         (net payroll; a DR when net pay is negative)
 *   CR 2000 Accounts Payable         (deductions — PAYE, pension, loans)
 */
export async function lock(
  runId:      string,
  actorUid:   string,
  actorRole:  UserRole,
  options:    { idempotency?: IdempotencyContext } = {},
): Promise<PayrollRun> {
  let entryId: string | null = null
  // [P1-10] With finance.v2.permissions on, the person who approved a run does not also lock it.
  const segregate = await settingsService.isFinanceV2('permissions')
  const updated = await runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const run = await lockRun(tx, runId)
    assertStatus(run, 'APPROVED', 'lock')
    if (segregate && run.approvedByUid) {
      assertSegregation('SoD-06', await resolvePerson(tx, actorUid), await resolvePerson(tx, run.approvedByUid),
        'You approved this payroll run, so another authorised user must lock it.')
    }
    // [P5-03] Payroll needs two finance people: whoever submitted the run does not lock it either (SoD-06; the owner
    // called this rule "SoD-08", see DECISIONS-P5 I-300).
    if (segregate && run.submittedByUid) {
      assertSegregation('SoD-06', await resolvePerson(tx, actorUid), await resolvePerson(tx, run.submittedByUid),
        'You submitted this payroll run, so another finance user must lock it.')
    }
    await claimRun(tx, runId, { status: 'APPROVED' }, { status: 'LOCKED', lockedAt: new Date(), lockedByUid: actorUid })
    let registerId: string | undefined

    // [P1-05] A journal line cannot be zero or negative (CHK-01): a zero amount gets no line, negative net pay (staff
    // owe more than they earned) is the same amount DEBITED to 2100, and a run with nothing to pay books no entry.
    // [P5-03] A run made by the P5 calculation is booked per component and its loans are repaid in the same
    // transaction; `lockV2` answers null for any other run, which is booked as before.
    const v2 = hasNothingToBook(run)
      ? null
      : await payrollLock.lockV2(tx, run, { actorUid, actorRole, idempotency: options.idempotency }, journalReference(run.month, run.year))
    if (v2) {
      entryId = v2.journalEntryId
      registerId = v2.registerId
    } else if (hasNothingToBook(run)) {
      logger.warn({ event: 'payroll.lock_nothing_to_book', runId })
    } else {
      const grossPayroll = toNumber(run.totalGross)
      const netPayroll   = toNumber(run.totalNet)
      // [P1-03] Was `grossPayroll - netPayroll` in floats with a `> 0.01` guard. That guard dropped the
      // deductions line when the difference was exactly 0.01, leaving a 0.01 imbalance that only the old
      // balancing tolerance let through. Now exact: the line is skipped only when there is nothing to book.
      const deductionsExact = sub(run.totalGross, run.totalNet)
      const deductions      = toNumber(deductionsExact)

      // A run can be locked again after a rollback: each lock is its own version of the recognition.
      const earlier = await tx.financialTransaction.count({
        where: { sourceType: 'PAYROLL_RUN', sourceId: runId, type: 'PAYROLL_RECOGNITION' },
      })
      const accounts = createMappingResolver(tx)
      const registered = await financialRegister.recordAndPost(
        tx,
        {
          type: 'PAYROLL_RECOGNITION',
          sourceType: 'PAYROLL_RUN',
          sourceId: runId,
          eventKey: `RECOGNITION:v${earlier + 1}`,
          direction: 'NONE',
          amount: run.totalGross,
          occurredAt: new Date(),
          actorUid,
          actorRole,
          approvedByUid: run.approvedByUid,
          idempotency: options.idempotency,
        },
        {
          reference:   journalReference(run.month, run.year),
          description: `Payroll run — ${run.month}/${run.year}`,
          lines: [
            ...(isZero(run.totalGross)
              ? []
              : [{ accountCode: await accounts.code('EXPENSE.PAYROLL'), debit: grossPayroll, description: 'Gross staff salaries' }]),
            ...(isZero(run.totalNet)
              ? []
              : [{
                  accountCode: await accounts.code('LIAB.SALARIES'),
                  ...(lt(run.totalNet, ZERO) ? { debit: -netPayroll } : { credit: netPayroll }),
                  description: 'Net payroll payable',
                }]),
            ...(gt(deductionsExact, ZERO)
              ? [{ accountCode: await accounts.code('LIAB.AP'), credit: deductions, description: 'PAYE tax, pension, loans' }]
              : []),
          ],
        },
      )
      entryId = registered.journalEntryId
      registerId = registered.transactionId
    }
    const saved = await findRun(tx, runId)
    await auditService.recordFinancial(tx, {
      action: 'payroll.lock', entityType: 'PayrollRun', entityId: runId, actorUid, actorRole,
      financialTransactionId: registerId,
      before: { status: 'APPROVED', approvedByUid: run.approvedByUid },
      after: { status: 'LOCKED', journalEntryId: entryId, totalGross: run.totalGross, totalNet: run.totalNet },
    })
    return saved
  })

  // A replayed request locked nothing new.
  if (!options.idempotency?.replayed) {
    await auditService.logAfterCommit({
      action:     'payroll.lock',
      entityType: 'PayrollRun',
      entityId:   runId,
      actorUid,
      actorRole,
      metadata:   { before: { status: 'APPROVED' }, after: { status: 'LOCKED', journalEntryId: entryId } },
    })
    logger.info({ event: 'payroll.locked', runId, entryId, actorUid })
  }
  return updated
}

/**
 * Reverse what locking this run put in the ledger, inside the rollback's transaction. A run locked through the
 * register is reversed through its row; one locked before the register existed is found by its journal reference.
 */
async function reverseRecognition(
  tx: FinancialTx,
  run: PayrollRun,
  reason: string,
  actor: { actorUid: string; actorRole: UserRole; idempotency?: IdempotencyContext },
): Promise<string | undefined> {
  const event = {
    type: 'PAYROLL_REVERSAL' as const,
    sourceType: 'PAYROLL_RUN' as const,
    sourceId: run.id,
    direction: 'NONE' as const,
    occurredAt: new Date(),
    actorUid: actor.actorUid,
    actorRole: actor.actorRole,
    idempotency: actor.idempotency,
  }
  const original = await tx.financialTransaction.findFirst({
    where: { sourceType: 'PAYROLL_RUN', sourceId: run.id, type: 'PAYROLL_RECOGNITION', status: 'POSTED' },
    orderBy: { recordedAt: 'desc' },
  })
  if (original?.journalEntryId) {
    const reversal = await financialRegister.reverseAndPost(tx, {
      originalTransactionId: original.id,
      journalEntryId: original.journalEntryId,
      reason,
      // RECOGNITION:v2 is undone by REVERSAL:v2.
      event: { ...event, eventKey: original.eventKey.replace('RECOGNITION', 'REVERSAL'), amount: original.amount },
    })
    return reversal.transactionId
  }
  const reference = journalReference(run.month, run.year)
  const entry = await tx.journalEntry.findFirst({
    where:   { reference, status: 'POSTED' },
    orderBy: { createdAt: 'desc' },
  })
  if (!entry) {
    // Nothing is in the ledger to reverse (the scan for missing journal entries lists such runs).
    logger.warn({ event: 'payroll.rollback_no_journal_entry', runId: run.id, reference })
    return
  }
  const reversal = await financialRegister.reverseAndPost(tx, {
    journalEntryId: entry.id,
    reason,
    event: { ...event, eventKey: `REVERSAL:${entry.id}`, amount: run.totalGross },
  })
  return reversal.transactionId
}

/**
 * finance rolls back a LOCKED payroll run — reverses the accounting journal
 * entry and returns the run to PENDING_APPROVAL (not a distinct terminal
 * status; the audit log is the durable record of the rollback and its
 * reason).
 */
export async function rollback(
  runId:      string,
  reason:     string,
  actorUid:   string,
  actorRole:  UserRole,
  options:    { idempotency?: IdempotencyContext } = {},
): Promise<PayrollRun> {
  // [P5-03] With the permission rules on, a rollback is requested by Finance and carried out by High Rank (SoD-06):
  // this function is then the approval, and needs an open request from someone else. Off, Finance rolls back directly.
  const twoStep = await settingsService.isFinanceV2('permissions')
  const updated = await runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const run = await lockRun(tx, runId)
    assertStatus(run, 'LOCKED', 'roll back')
    if (twoStep) {
      if (!hasPermission(actorRole, 'finance.approveRollback')) {
        throw new FinancialError('FORBIDDEN', 403, 'A payroll rollback is approved by someone who may approve rollbacks.')
      }
      if (!run.rollbackRequestedAt || run.rollbackDecidedAt || !run.rollbackRequestedByUid) {
        throw new FinancialError('STATE_CONFLICT', 409, 'Finance must request this rollback first.')
      }
      assertSegregation('SoD-06', await resolvePerson(tx, actorUid), await resolvePerson(tx, run.rollbackRequestedByUid),
        'You requested this rollback, so another person must approve it.')
    }
    // [P5-03] Only before any salary or statutory payment; then the loans and remittance rows are undone with the entry.
    await payrollLock.assertNothingPaid(tx, runId)
    await claimRun(tx, runId, { status: 'LOCKED' }, {
      status: 'PENDING_APPROVAL', rollbackCount: { increment: 1 },
      ...(twoStep ? { rollbackDecision: 'APPROVED', rollbackDecidedAt: new Date(), rollbackDecidedByUid: actorUid } : {}),
    })
    await payrollLock.undoV2(tx, runId, reason, actorUid)
    // [P1-05] A run with nothing to book posted no entry, so there is none to look for (an older entry with the same
    // reference belongs to an earlier lock of this month).
    let reversalId: string | undefined
    if (!hasNothingToBook(run)) {
      reversalId = await reverseRecognition(
        tx, run, reason, { actorUid, actorRole, idempotency: options.idempotency },
      )
    }
    const saved = await findRun(tx, runId)
    await auditService.recordFinancial(tx, {
      action: 'payroll.rollback', entityType: 'PayrollRun', entityId: runId, actorUid, actorRole, reason,
      financialTransactionId: reversalId,
      before: { status: 'LOCKED' }, after: { status: 'PENDING_APPROVAL' },
    })
    return saved
  })

  if (!options.idempotency?.replayed) {
    await auditService.logAfterCommit({
      action:     'payroll.rollback',
      entityType: 'PayrollRun',
      entityId:   runId,
      actorUid,
      actorRole,
      metadata:   { before: { status: 'LOCKED' }, after: { status: 'PENDING_APPROVAL', reason } },
    })
    logger.info({ event: 'payroll.rolled_back', runId, reason, actorUid })
  }
  return updated
}

/**
 * [P5-02] Void a wrong run (A2-§5; SM-09). The run and its payslips are kept; the month is free for a new version.
 * A run that has not been submitted (COMPLETED) is voided by whoever may run payroll. One that is waiting for approval
 * or already approved is voided only by someone who may approve payroll. A LOCKED run is rolled back first.
 */
export async function voidRun(
  runId:      string,
  reason:     string,
  actorUid:   string,
  actorRole:  UserRole,
  options:    { idempotency?: IdempotencyContext } = {},
): Promise<PayrollRun> {
  const updated = await runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const run = await lockRun(tx, runId)
    if (run.status === 'LOCKED') {
      throw new FinancialError('STATE_CONFLICT', 409, 'A locked payroll run must be rolled back before it can be voided.')
    }
    if (run.status !== 'COMPLETED' && run.status !== 'PENDING_APPROVAL' && run.status !== 'APPROVED') {
      throw new FinancialError('STATE_CONFLICT', 409, `A payroll run that is ${run.status} cannot be voided.`, { status: run.status })
    }
    if (run.status !== 'COMPLETED' && !hasPermission(actorRole, 'finance.approvePayroll')) {
      throw new FinancialError('FORBIDDEN', 403, 'Only someone who may approve payroll can void a run that was already submitted.')
    }
    await claimRun(tx, runId, { status: run.status }, {
      status: 'VOIDED', voidedAt: new Date(), voidedByUid: actorUid, voidReason: reason,
    })
    const saved = await findRun(tx, runId)
    await auditService.recordFinancial(tx, {
      action: 'payroll.void', entityType: 'PayrollRun', entityId: runId, actorUid, actorRole, reason,
      before: { status: run.status, version: run.version }, after: { status: 'VOIDED' },
    })
    return saved
  })
  if (!options.idempotency?.replayed) {
    await auditService.logAfterCommit({
      action: 'payroll.void', entityType: 'PayrollRun', entityId: runId, actorUid, actorRole,
      metadata: { after: { status: 'VOIDED', reason } },
    })
    logger.info({ event: 'payroll.voided', runId, actorUid })
  }
  return updated
}

/**
 * [P5-03] Finance asks for a locked run to be rolled back (A1-OP-15). Refused once money has gone out. The request waits in
 * the Approvals hub for someone else who may approve rollbacks; `rollback` carries it out and `rejectRollback` closes it.
 */
export async function requestRollback(
  runId:     string,
  reason:    string,
  actorUid:  string,
  actorRole: UserRole,
  options:   { idempotency?: IdempotencyContext } = {},
): Promise<PayrollRun> {
  const updated = await runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const run = await lockRun(tx, runId)
    assertStatus(run, 'LOCKED', 'request a rollback of')
    if (run.rollbackRequestedAt && !run.rollbackDecidedAt) {
      throw new FinancialError('STATE_CONFLICT', 409, 'A rollback of this run was already requested and is waiting for approval.')
    }
    await payrollLock.assertNothingPaid(tx, runId)
    await tx.payrollRun.update({
      where: { id: runId },
      data: {
        rollbackRequestedByUid: actorUid, rollbackRequestedAt: new Date(), rollbackRequestReason: reason,
        rollbackDecidedByUid: null, rollbackDecidedAt: null, rollbackDecision: null,
      },
    })
    const saved = await findRun(tx, runId)
    await auditService.recordFinancial(tx, {
      action: 'payroll.rollback_requested', entityType: 'PayrollRun', entityId: runId, actorUid, actorRole, reason,
      before: { status: 'LOCKED' }, after: { status: 'LOCKED', rollbackRequested: true },
    })
    return saved
  })
  if (!options.idempotency?.replayed) logger.info({ event: 'payroll.rollback_requested', runId, actorUid })
  return updated
}

/** Close an open rollback request without rolling back. The requester cannot reject their own request in the hub. */
export async function rejectRollback(
  runId:     string,
  reason:    string,
  actorUid:  string,
  actorRole: UserRole,
  options:   { idempotency?: IdempotencyContext } = {},
): Promise<PayrollRun> {
  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const run = await lockRun(tx, runId)
    if (!hasPermission(actorRole, 'finance.approveRollback')) {
      throw new FinancialError('FORBIDDEN', 403, 'A payroll rollback request is decided by someone who may approve rollbacks.')
    }
    if (run.status !== 'LOCKED' || !run.rollbackRequestedAt || run.rollbackDecidedAt || !run.rollbackRequestedByUid) {
      throw new FinancialError('STATE_CONFLICT', 409, 'There is no open rollback request on this run.')
    }
    assertSegregation('SoD-06', await resolvePerson(tx, actorUid), await resolvePerson(tx, run.rollbackRequestedByUid),
      'You requested this rollback, so another person must decide it.')
    await tx.payrollRun.update({
      where: { id: runId },
      data: { rollbackDecision: 'REJECTED', rollbackDecidedAt: new Date(), rollbackDecidedByUid: actorUid },
    })
    const saved = await findRun(tx, runId)
    await auditService.recordFinancial(tx, {
      action: 'payroll.rollback_rejected', entityType: 'PayrollRun', entityId: runId, actorUid, actorRole, reason,
      before: { rollbackRequested: true }, after: { rollbackDecision: 'REJECTED' },
    })
    return saved
  })
}
