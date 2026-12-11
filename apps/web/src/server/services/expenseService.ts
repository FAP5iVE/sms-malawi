/*
 * apps/web/src/server/services/expenseService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-02 (A1-F8, EV-A; X-08, X-32).
 * [PURPOSE]: Recording an expense and attaching its evidence. (Approval stays in expenseApprovalService.)
 *
 *   createExpense        builds the row from named fields only (the route used to spread the whole request body into the
 *                        database). While finance.v2.expenses is ON it also refuses the category SALARIES (payroll is not an
 *                        expense, X-32), checks the budget line, and requires a goods receipt for a purchase-order expense
 *                        unless it is marked as an emergency purchase with a reason.
 *   attachExpenseEvidence a receipt, supplier invoice or delivery note. A replacement is a NEW row and the old one is marked
 *                        superseded (TRG-06 makes evidence append-only); nothing is overwritten, also after approval (X-08).
 *   listExpenseEvidence  every file, current and superseded, newest first.
 *
 * [DEPENDS ON]: P4-01 (Budget.approvalStatus), financial_evidence (P1-02, TRG-06).
 */
import 'server-only'
import crypto from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { FILE_PREFIX, assertUploadAllowed, getSignedViewUrl, uploadFile } from '@/lib/storage'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import * as auditService from '@/server/services/auditService'
import { isFinanceV2 } from '@/server/services/settingsService'
import type { CreateExpenseV2Input, ExpenseEvidenceKind } from '@shared/schemas/finance'

/** The owner type written on `financial_evidence` rows of an expense. */
export const EXPENSE_EVIDENCE_OWNER = 'EXPENSE'

export interface ExpenseUpload {
  buffer: Buffer
  originalname: string
  mimetype: string
}

export async function createExpense(input: CreateExpenseV2Input, actorUid: string, actorRole: string) {
  const v2 = await isFinanceV2('expenses')
  if (v2 && input.category === 'SALARIES') {
    throw new FinancialError(
      'VALIDATION_ERROR', 400,
      'Salaries are paid through a payroll run, not recorded as an expense. Choose another category.',
      { category: input.category },
    )
  }

  return prisma.$transaction(async (tx) => {
    if (input.budgetId) {
      const line = await tx.budget.findUnique({ where: { id: input.budgetId } })
      if (!line) throw new FinancialError('VALIDATION_ERROR', 400, 'That budget line does not exist.', { budgetId: input.budgetId })
      if (line.academicYear !== input.academicYear || line.category !== input.category
        || (line.term !== null && line.term !== input.term)) {
        throw new FinancialError(
          'VALIDATION_ERROR', 400,
          'That budget line does not cover this expense: its year, category or term is different.',
          { budgetId: input.budgetId },
        )
      }
      if (v2 && line.approvalStatus !== 'APPROVED') {
        throw new FinancialError('STATE_CONFLICT', 409, 'That budget line is not approved yet, so it cannot take spending.', { budgetId: input.budgetId })
      }
    }
    if (input.supplierId) {
      const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId }, select: { id: true, isActive: true } })
      if (!supplier) throw new FinancialError('VALIDATION_ERROR', 400, 'That supplier does not exist.', { supplierId: input.supplierId })
      if (!supplier.isActive) throw new FinancialError('STATE_CONFLICT', 409, 'That supplier is inactive.', { supplierId: input.supplierId })
    }
    if (input.goodsReceiptId) {
      const receipt = await tx.goodsReceipt.findUnique({
        where: { id: input.goodsReceiptId }, select: { id: true, purchaseOrderId: true, status: true },
      })
      if (!receipt) throw new FinancialError('VALIDATION_ERROR', 400, 'That goods receipt does not exist.', { goodsReceiptId: input.goodsReceiptId })
      if (input.purchaseOrderId && receipt.purchaseOrderId !== input.purchaseOrderId) {
        throw new FinancialError('VALIDATION_ERROR', 400, 'That goods receipt belongs to a different purchase order.')
      }
      if (v2 && (receipt.status === 'DRAFT' || receipt.status === 'REJECTED')) {
        throw new FinancialError('STATE_CONFLICT', 409, 'That goods receipt is not complete (it is a draft or was rejected).')
      }
    }
    if (input.purchaseOrderId) {
      const order = await tx.purchaseOrder.findUnique({ where: { id: input.purchaseOrderId }, select: { id: true } })
      if (!order) throw new FinancialError('VALIDATION_ERROR', 400, 'That purchase order does not exist.', { purchaseOrderId: input.purchaseOrderId })
      if (v2 && !input.goodsReceiptId && !input.emergency) {
        throw new FinancialError(
          'VALIDATION_ERROR', 400,
          'An expense on a purchase order needs the goods receipt, or must be marked as an emergency purchase with a reason.',
        )
      }
    }

    const created = await tx.expense.create({
      data: {
        category: input.category,
        description: input.description,
        amount: input.amount,
        academicYear: input.academicYear,
        term: input.term,
        incurredAt: new Date(input.incurredAt),
        recordedByUid: actorUid,
        budgetId: input.budgetId ?? null,
        supplierId: input.supplierId ?? null,
        payeeName: input.payeeName ?? null,
        purchaseOrderId: input.purchaseOrderId ?? null,
        goodsReceiptId: input.goodsReceiptId ?? null,
        supplierInvoiceNumber: input.supplierInvoiceNumber ?? null,
        emergency: input.emergency === true,
        emergencyReason: input.emergency ? input.emergencyReason ?? null : null,
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.expense_created', entityType: 'Expense', entityId: created.id,
      actorUid, actorRole, after: created,
    })
    return created
  })
}

/**
 * Add a file as evidence of an expense. The current file (if any) is marked superseded by it; both are kept. The file goes
 * to private storage first, so no database transaction is held open over the network.
 */
export async function attachExpenseEvidence(
  expenseId: string,
  file: ExpenseUpload,
  kind: ExpenseEvidenceKind,
  actorUid: string,
  actorRole: string,
) {
  const existing = await prisma.expense.findUnique({ where: { id: expenseId }, select: { id: true, status: true } })
  if (!existing) throw new FinancialError('NOT_FOUND', 404, 'Expense not found.')
  if (existing.status === 'REJECTED') {
    throw new FinancialError('STATE_CONFLICT', 409, 'This expense was rejected; evidence cannot be added to it.')
  }
  assertUploadAllowed(FILE_PREFIX.FINANCE_EVIDENCE, { name: file.originalname, mimeType: file.mimetype, sizeBytes: file.buffer.length })
  const stored = await uploadFile(FILE_PREFIX.FINANCE_EVIDENCE, file.buffer, file.originalname, file.mimetype)
  const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex')

  return prisma.$transaction(async (tx) => {
    // One upload at a time per expense, so two files added together replace each other in a clear order.
    await tx.$queryRaw`SELECT "id" FROM "expenses" WHERE "id" = ${expenseId} FOR UPDATE`
    const current = await tx.financialEvidence.findMany({
      where: { ownerType: EXPENSE_EVIDENCE_OWNER, ownerId: expenseId, supersededById: null },
      select: { id: true },
    })
    const added = await tx.financialEvidence.create({
      data: {
        ownerType: EXPENSE_EVIDENCE_OWNER, ownerId: expenseId, kind,
        fileKey: stored.fileId, fileName: file.originalname, mimeType: file.mimetype,
        sizeBytes: file.buffer.length, sha256, uploadedByUid: actorUid,
      },
    })
    for (const old of current) {
      await tx.financialEvidence.update({ where: { id: old.id }, data: { supersededById: added.id } })
    }
    // The pointer the older receipt screen reads.
    await tx.expense.update({ where: { id: expenseId }, data: { receiptKey: stored.fileId } })
    await auditService.recordFinancial(tx, {
      action: 'finance.expense_evidence_added', entityType: 'Expense', entityId: expenseId, actorUid, actorRole,
      before: { supersedes: current.map((c) => c.id) },
      after: { evidenceId: added.id, kind, fileName: file.originalname, sha256, expenseStatus: existing.status },
    })
    return { id: added.id, receiptKey: stored.fileId, supersededCount: current.length }
  })
}

export async function listExpenseEvidence(expenseId: string) {
  const rows = await prisma.financialEvidence.findMany({
    where: { ownerType: EXPENSE_EVIDENCE_OWNER, ownerId: expenseId },
    orderBy: { uploadedAt: 'desc' },
    select: { id: true, kind: true, fileName: true, mimeType: true, sizeBytes: true, uploadedByUid: true, uploadedAt: true, supersededById: true },
  })
  return rows.map((r) => ({ ...r, current: r.supersededById === null }))
}

/** A short-lived link to view one file of an expense (the current one unless `evidenceId` names another). */
export async function getExpenseEvidenceUrl(expenseId: string, evidenceId?: string): Promise<string | null> {
  const row = evidenceId
    ? await prisma.financialEvidence.findFirst({ where: { id: evidenceId, ownerType: EXPENSE_EVIDENCE_OWNER, ownerId: expenseId } })
    : await prisma.financialEvidence.findFirst({
      where: { ownerType: EXPENSE_EVIDENCE_OWNER, ownerId: expenseId, supersededById: null }, orderBy: { uploadedAt: 'desc' },
    })
  if (row) return getSignedViewUrl(row.fileKey)
  if (evidenceId) return null
  // Expenses whose receipt was uploaded before evidence rows existed.
  const legacy = await prisma.expense.findUnique({ where: { id: expenseId }, select: { receiptKey: true } })
  return legacy?.receiptKey ? getSignedViewUrl(legacy.receiptKey) : null
}
