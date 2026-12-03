/**
 * apps/web/src/server/services/libraryWorkflowService.ts — Phase D12
 *
 * [CHANGE TYPE]: MAJOR REWRITE
 * [R-PHASE]: R12 — Library Domain & the Storage API Contract Fix
 * [PURPOSE]: Both workflows below were confirmed dead code with zero
 *   callers at any layer, and createFineWaiverRequest()/approveFineWaiver()
 *   referenced two things that did not exist on LibraryFine: a `balance`
 *   column and a `borrowing` relation. Rather than deleting a fully-designed,
 *   complete-cycle pair of workflows with genuine standalone value (a
 *   student/parent requesting a fine waiver, and a student/staff member
 *   recommending a new acquisition, are both real school-library needs not
 *   implemented anywhere else), this phase fixes the schema mismatch and
 *   wires the feature in:
 *     1. `fine.borrowing` now resolves for real — LibraryFine.borrowingId
 *        (schema, this phase) formalizes the relation this file already
 *        assumed existed.
 *     2. `fine.balance` never existed as a stored column and still doesn't
 *        — this codebase has no partial-payment concept for library fines
 *        anywhere else (finances.ts's PATCH .../pay always marks a fine
 *        fully PAID in one step), so a stored "amountPaid" column would
 *        model a capability nothing else uses. balance is instead computed
 *        here as `status === 'PENDING' ? amount : 0` — the "equivalent real
 *        fields" the roadmap's own bullet allows for.
 *   Both workflows are otherwise unchanged from their original design.
 * [DEPENDS ON]: apps/web/prisma/schema.prisma (LibraryFine.borrowingId —
 *   same phase), apps/web/src/server/routes/library.ts (this phase's new
 *   POST/PATCH /recommendations and /fine-waivers routes, which are the
 *   first real callers this file has ever had)
 *
 * Two library workflow engines:
 *
 * 1. Resource Recommendation
 *    Staff and students can recommend new books or digital resources.
 *    The recommendation requires library staff approval before appearing
 *    in the catalogue.
 *    Status: PENDING → APPROVED | REJECTED
 *
 * 2. Library Fine Waiver
 *    Students or staff can request a waiver on a library fine.
 *    Library staff reviews and approves or rejects with a reason.
 *    On approval, the fine balance is zeroed and the linked finance
 *    record is updated.
 *    Status: PENDING → APPROVED | REJECTED
 *
 * 3. Library Fine Payment [P1-08]
 *    A pending fine is paid once: the claim, the register row and the journal
 *    entry are one transaction. Status: PENDING → PAID
 *
 * [P1-08] Every decision on a fine locks the fine row first and claims it with
 * a conditional update, so a fine ends PAID or WAIVED once, never both.
 */

import 'server-only'
import type { LibraryFine } from '@prisma/client'
import { prisma }    from '@/lib/prisma'
import { logger }    from '@/lib/logger'
import { assertNotSelfReview, assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as settingsService from '@/server/services/settingsService'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import * as auditService from '@/server/services/auditService'
import { gt, toNumber, ZERO } from '@/lib/money'
import { createMappingResolver } from '@/server/services/accountMappingService'

// ─────────────────────────────────────────────────────────────────────────────
// RESOURCE RECOMMENDATIONS
// ─────────────────────────────────────────────────────────────────────────────

export interface CreateRecommendationInput {
  requestedByUid: string
  title:          string
  author?:        string
  isbn?:          string
  type:           'BOOK' | 'EBOOK' | 'JOURNAL' | 'OTHER'
  subject?:       string
  reason:         string
  // [R21] Display-only fields captured on the redesigned "Recommend a
  // Resource" form — requestedByUid (above) remains the real identity link.
  requesterName?:  string
  requesterRole?:  string
  requesterClass?: string
}

export async function createRecommendation(
  input: CreateRecommendationInput,
): Promise<string> {
  const rec = await prisma.resourceRecommendation.create({
    data: {
      requestedByUid: input.requestedByUid,
      title:          input.title,
      author:         input.author,
      isbn:           input.isbn,
      type:           input.type,
      subject:        input.subject,
      reason:         input.reason,
      requesterName:  input.requesterName,
      requesterRole:  input.requesterRole,
      requesterClass: input.requesterClass,
      status:         'PENDING',
    },
  })
  logger.info({ event: 'library.recommendation.created', id: rec.id, title: input.title })
  return rec.id
}

export async function approveRecommendation(
  id:        string,
  actorUid:  string,
  notes?:    string,
): Promise<void> {
  await prisma.resourceRecommendation.update({
    where: { id },
    data:  { status: 'APPROVED', reviewedByUid: actorUid, reviewNotes: notes, reviewedAt: new Date() },
  })
  logger.info({ event: 'library.recommendation.approved', id, actorUid })
}

export async function rejectRecommendation(
  id:       string,
  actorUid: string,
  reason:   string,
): Promise<void> {
  await prisma.resourceRecommendation.update({
    where: { id },
    data:  { status: 'REJECTED', reviewedByUid: actorUid, reviewNotes: reason, reviewedAt: new Date() },
  })
  logger.info({ event: 'library.recommendation.rejected', id, actorUid })
}

export async function listRecommendations(
  status?: 'PENDING' | 'APPROVED' | 'REJECTED',
) {
  return prisma.resourceRecommendation.findMany({
    where:   status ? { status } : {},
    orderBy: { createdAt: 'desc' },
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// FINE WAIVER WORKFLOW
// ─────────────────────────────────────────────────────────────────────────────

export interface CreateFineWaiverInput {
  fineId:          string
  requestedByUid:  string
  reason:          string
}

/** balance is computed, never stored — see this file's header comment. */
function fineBalance(fine: { amount: import('@prisma/client/runtime/library').Decimal; status: string }): number {
  return fine.status === 'PENDING' ? Number(fine.amount) : 0
}

/** Lock the fine row for the rest of the transaction and read it. */
async function lockFine(tx: FinancialTx, fineId: string): Promise<LibraryFine> {
  await tx.$queryRaw`SELECT "id" FROM "library_fines" WHERE "id" = ${fineId} FOR UPDATE`
  const fine = await tx.libraryFine.findUnique({ where: { id: fineId } })
  if (!fine) throw new FinancialError('NOT_FOUND', 404, 'Library fine not found.')
  return fine
}

function fineAlreadySettled(status: string): FinancialError {
  return new FinancialError(
    'STATE_CONFLICT', 409,
    status === 'PENDING' ? 'This fine has already been settled.' : `This fine is already ${status.toLowerCase()}.`,
    { status },
  )
}

/** The waiver, still waiting for a decision. */
async function pendingWaiver(tx: Pick<FinancialTx, 'fineWaiverRequest'>, waiverId: string) {
  const waiver = await tx.fineWaiverRequest.findUnique({ where: { id: waiverId } })
  if (!waiver) throw new FinancialError('NOT_FOUND', 404, 'Waiver request not found.')
  if (waiver.status !== 'PENDING') throw waiverAlreadyDecided(waiver.status)
  return waiver
}

function waiverAlreadyDecided(status: string): FinancialError {
  return new FinancialError(
    'STATE_CONFLICT', 409,
    status === 'PENDING'
      ? 'This waiver request has already been decided.'
      : `This waiver request is already ${status.toLowerCase()}.`,
    { status },
  )
}

export async function createFineWaiverRequest(
  input: CreateFineWaiverInput,
): Promise<string> {
  // The fine is locked while the request is made, so two requests cannot both pass the "none pending" check.
  const id = await runFinancialTransaction({ actorUid: input.requestedByUid }, async (tx) => {
    // Confirm the fine exists and has a balance
    const fine = await lockFine(tx, input.fineId)
    const balance = fineBalance(fine)
    if (balance <= 0) {
      throw new FinancialError('STATE_CONFLICT', 409, 'This fine has no outstanding balance — waiver not needed.')
    }

    // Check no existing pending waiver for this fine
    const existing = await tx.fineWaiverRequest.findFirst({
      where: { fineId: input.fineId, status: 'PENDING' },
    })
    if (existing) {
      throw new FinancialError('STATE_CONFLICT', 409, 'A waiver request for this fine is already pending.')
    }

    const req = await tx.fineWaiverRequest.create({
      data: {
        fineId:          input.fineId,
        requestedByUid:  input.requestedByUid,
        reason:          input.reason,
        amount:          balance,
        status:          'PENDING',
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'library.fine_waiver_requested', entityType: 'LibraryFine', entityId: input.fineId,
      actorUid: input.requestedByUid, reason: input.reason,
      after: { waiverId: req.id, amount: balance, status: 'PENDING' },
    })
    return req.id
  })

  logger.info({ event: 'library.waiver.requested', id, fineId: input.fineId })
  return id
}

export async function approveFineWaiver(
  waiverId:  string,
  actorUid:  string,
  options:   { idempotency?: IdempotencyContext } = {},
): Promise<void> {
  const segregate = await settingsService.isFinanceV2('permissions')
  await runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const first = await tx.fineWaiverRequest.findUnique({ where: { id: waiverId } })
    if (!first) throw new FinancialError('NOT_FOUND', 404, 'Waiver request not found.')
    // Lock order: the fine first (payment locks it too), then look at the request again.
    const fine = await lockFine(tx, first.fineId)
    const waiver = await pendingWaiver(tx, waiverId)
    // [Issue 7] A waiver may not be decided by the person who requested it.
    assertNotSelfReview(waiver.requestedByUid, actorUid, 'fine waiver request')
    // [P1-10] Nor, with finance.v2.permissions on, by whoever assessed the fine or by the person who owes it.
    if (segregate) {
      const actor = await resolvePerson(tx, actorUid)
      assertSegregation('SoD-14', actor, { staffId: fine.staffId },
        'You cannot waive your own fine. Ask another authorised user.')
      assertSegregation('SoD-07', actor, await resolvePerson(tx, fine.markedByUid),
        'You assessed this fine, so another authorised user must decide the waiver.')
    }

    const now = new Date()
    const decided = await tx.fineWaiverRequest.updateMany({
      where: { id: waiverId, status: 'PENDING' },
      data:  { status: 'APPROVED', reviewedByUid: actorUid, reviewedAt: now },
    })
    if (decided.count !== 1) throw waiverAlreadyDecided(waiver.status)
    // Waiving the fine zeroes its balance by moving it to WAIVED status —
    // balance is computed from status (this file's header comment), so no
    // separate balance column needs zeroing. A fine paid in the meantime
    // stays paid, and the request is not approved.
    const waived = await tx.libraryFine.updateMany({
      where: { id: waiver.fineId, status: 'PENDING' },
      data:  { status: 'WAIVED', waivedAt: now, waivedByUid: actorUid },
    })
    if (waived.count !== 1) throw fineAlreadySettled(fine.status)
    await auditService.recordFinancial(tx, {
      action: 'library.fine_waived', entityType: 'LibraryFine', entityId: waiver.fineId, actorUid,
      reason: waiver.reason,
      before: { status: fine.status, amount: fine.amount },
      after: { status: 'WAIVED', waiverId, requestedByUid: waiver.requestedByUid },
    })
    return { fineId: waiver.fineId }
  })

  logger.info({ event: 'library.waiver.approved', waiverId, actorUid })
}

export async function rejectFineWaiver(
  waiverId:  string,
  reason:    string,
  actorUid:  string,
): Promise<void> {
  const waiver = await pendingWaiver(prisma, waiverId)
  assertNotSelfReview(waiver.requestedByUid, actorUid, 'fine waiver request')

  await prisma.$transaction(async (tx) => {
    const decided = await tx.fineWaiverRequest.updateMany({
      where: { id: waiverId, status: 'PENDING' },
      data:  { status: 'REJECTED', reviewNotes: reason, reviewedByUid: actorUid, reviewedAt: new Date() },
    })
    if (decided.count !== 1) throw waiverAlreadyDecided(waiver.status)
    await auditService.recordFinancial(tx, {
      action: 'library.fine_waiver_rejected', entityType: 'LibraryFine', entityId: waiver.fineId, actorUid, reason,
      before: { waiverId, status: 'PENDING' }, after: { waiverId, status: 'REJECTED' },
    })
  })

  logger.info({ event: 'library.waiver.rejected', waiverId, actorUid })
}

// ─────────────────────────────────────────────────────────────────────────────
// FINE PAYMENT [P1-08] (A1-F7, A2-HR-1)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Take payment of a pending fine in full: DR 1000 Cash / CR 4300 Library Fine Revenue, in the same transaction as
 * the claim. A second payment of the same fine is refused. (Stopgap until fines get their own receivable in Phase 6.)
 */
export async function payLibraryFine(
  fineId:    string,
  actorUid:  string,
  actorRole: string,
  options:   { idempotency?: IdempotencyContext } = {},
) {
  const segregate = await settingsService.isFinanceV2('permissions')
  const fine = await runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const current = await lockFine(tx, fineId)
    // [P1-10] With finance.v2.permissions on, nobody takes the money for their own fine.
    if (segregate) {
      assertSegregation('SoD-07', await resolvePerson(tx, actorUid), { staffId: current.staffId },
        'You cannot receive payment of your own fine. Ask another authorised user.')
    }
    const now = new Date()
    const claim = await tx.libraryFine.updateMany({
      where: { id: fineId, status: 'PENDING' },
      data:  { status: 'PAID', paidAt: now, clearedByUid: actorUid },
    })
    let registered: financialRegister.RegisteredEntry | undefined
    if (claim.count !== 1) throw fineAlreadySettled(current.status)

    if (gt(current.amount, ZERO)) {
      const amount = toNumber(current.amount)
      const party = current.studentId
        ? { partyType: 'STUDENT' as const, partyId: current.studentId }
        : current.staffId
          ? { partyType: 'STAFF' as const, partyId: current.staffId }
          : {}
      const accounts = createMappingResolver(tx)
      registered = await financialRegister.recordAndPost(
        tx,
        {
          type: 'LIBRARY_FINE_PAYMENT',
          sourceType: 'LIBRARY_FINE',
          sourceId: fineId,
          eventKey: 'PAYMENT',
          direction: 'IN',
          amount: current.amount,
          occurredAt: now,
          actorUid,
          actorRole,
          ...party,
          idempotency: options.idempotency,
        },
        {
          reference:   `LIB-${fineId.slice(-8).toUpperCase()}`,
          description: `Library fine paid — ${current.bookTitle} (${current.reason})`,
          lines: [
            { accountCode: await accounts.code('ASSET.LEGACY_CASH'), debit: amount, description: 'Cash received' },
            { accountCode: await accounts.code('REVENUE.LIBRARY_FINE'), credit: amount, description: 'Library fine revenue' },
          ],
        },
      )
    }
    await auditService.recordFinancial(tx, {
      action: 'library.fine_cleared', entityType: 'LibraryFine', entityId: fineId, actorUid, actorRole,
      financialTransactionId: registered?.transactionId,
      before: { status: current.status }, after: { status: 'PAID', amount: current.amount },
    })
    return tx.libraryFine.findUniqueOrThrow({ where: { id: fineId } })
  })

  if (!options.idempotency?.replayed) {
    await auditService.logAfterCommit({
      action: 'library.fine_cleared', entityType: 'LibraryFine', entityId: fineId, actorUid, actorRole,
      metadata: { context: { amount: Number(fine.amount), bookTitle: fine.bookTitle } },
    })
  }
  return fine
}

export async function listFineWaiverRequests(
  status?: 'PENDING' | 'APPROVED' | 'REJECTED',
) {
  const rows = await prisma.fineWaiverRequest.findMany({
    where:   status ? { status } : {},
    include: { fine: true },
    orderBy: { createdAt: 'desc' },
  })

  // The reviewer has to see WHO owes it, for WHICH book and WHY (late / damaged / lost) —
  // a bare "reason — MWK amount" row is not enough to approve or reject. LibraryFine keeps
  // plain string studentId/staffId (no relation), so names are batch-resolved.
  const studentIds = [...new Set(rows.map((r) => r.fine.studentId).filter((id): id is string => !!id))]
  const staffIds   = [...new Set(rows.map((r) => r.fine.staffId).filter((id): id is string => !!id))]
  const [students, staff] = await Promise.all([
    studentIds.length ? prisma.student.findMany({ where: { id: { in: studentIds } }, select: { id: true, firstName: true, lastName: true } }) : [],
    staffIds.length   ? prisma.staffProfile.findMany({ where: { id: { in: staffIds } }, select: { id: true, firstName: true, lastName: true } }) : [],
  ])
  const nameById = new Map([...students, ...staff].map((p) => [p.id, `${p.firstName} ${p.lastName}`]))

  return rows.map((r) => ({
    ...r,
    amount:       Number(r.amount),
    bookTitle:    r.fine.bookTitle,
    kind:         r.fine.kind,
    fineReason:   r.fine.reason,
    borrowerName: nameById.get(r.fine.studentId ?? r.fine.staffId ?? '') ?? 'Unknown',
  }))
}
