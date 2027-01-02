/**
 * apps/web/src/server/services/approvals/spendingAdapters.ts
 *
 * Hub adapters for the three spending approvals that had their own screens only: payment vouchers, budget lines (new
 * ones and changes to approved ones) and supplier invoices. Decisions go through each module's own service.
 */

import 'server-only'
import type { Budget, ExpensePaymentStatus, Prisma, SupplierInvoiceStatus } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { ApprovalStatus } from '@shared/constants/approvals'
import * as budgetService from '@/server/services/budgetService'
import * as expensePaymentService from '@/server/services/expensePaymentService'
import * as supplierInvoiceService from '@/server/services/supplierInvoiceService'
import type { AdapterItem, ApprovalAdapter } from './types'
import { dateFilter, detailList, emptyCounts, expandStatuses, humanize, lookupNames, makeItem, money, person, shortDate, tally } from './helpers'

// ─── PAYMENT VOUCHERS ─────────────────────────────────────

const VOUCHER_STATUS: Record<ApprovalStatus, readonly ExpensePaymentStatus[]> = {
  PENDING: ['PENDING_APPROVAL'],
  APPROVED: ['RECORDED', 'REVERSED'],
  REJECTED: ['REJECTED'],
  CANCELLED: [],
  EXPIRED: [],
}
const voucherState = (status: ExpensePaymentStatus): ApprovalStatus =>
  status === 'PENDING_APPROVAL' ? 'PENDING' : status === 'REJECTED' ? 'REJECTED' : 'APPROVED'

const VOUCHER_INCLUDE = {
  financialAccount: { select: { displayName: true } },
  allocations: { include: { expense: { select: { description: true } } } },
} satisfies Prisma.ExpensePaymentInclude
type Voucher = Prisma.ExpensePaymentGetPayload<{ include: typeof VOUCHER_INCLUDE }>

function voucherItem(r: Voucher, names: Map<string, string>): AdapterItem {
  return makeItem('expense_payment', {
    sourceId: r.id,
    title: `${r.voucherNumber} — ${r.payeeName}`,
    summary: r.allocations.map((a) => a.expense.description).join('; '),
    status: voucherState(r.status),
    sourceStatus: r.status,
    requester: person(r.preparedByUid, names.get(r.preparedByUid) ?? ''),
    amount: Number(r.amount),
    details: detailList([
      ['Paid to', r.payeeName],
      ['Amount', money(r.amount)],
      ['From account', r.financialAccount.displayName],
      ['Method', humanize(r.method)],
      ['Reference', r.reference],
      ['Date paid', shortDate(r.paidAt)],
      ...r.allocations.map((a, i): [string, string] => [`Expense ${i + 1}`, `${a.expense.description}: ${money(a.amount)}`]),
    ]),
    createdAt: r.createdAt,
    decidedAt: r.approvedAt,
    decidedBy: r.approvedByUid ? person(r.approvedByUid, names.get(r.approvedByUid) ?? '') : null,
    decisionNotes: r.decisionReason,
  })
}

async function voucherItems(rows: Voucher[]) {
  const names = await lookupNames(rows.flatMap((r) => [r.preparedByUid, r.approvedByUid]))
  return rows.map((r) => voucherItem(r, names))
}

export const expensePaymentAdapter: ApprovalAdapter = {
  source: 'expense_payment',

  async list(q) {
    const statuses = expandStatuses(q.statuses, VOUCHER_STATUS)
    if (statuses.length === 0) return []
    const createdAt = dateFilter(q)
    return voucherItems(await prisma.expensePayment.findMany({
      where: { status: { in: [...statuses] }, ...(q.requesterUid ? { preparedByUid: q.requesterUid } : {}), ...(createdAt ? { createdAt } : {}) },
      include: VOUCHER_INCLUDE, orderBy: { createdAt: q.order }, take: q.take,
    }))
  },

  async counts(requesterUid) {
    const rows = await prisma.expensePayment.groupBy({
      by: ['status'], where: requesterUid ? { preparedByUid: requesterUid } : {}, _count: { _all: true },
    })
    return rows.length ? tally(rows, VOUCHER_STATUS) : emptyCounts()
  },

  async get(id) {
    const row = await prisma.expensePayment.findUnique({ where: { id }, include: VOUCHER_INCLUDE })
    return row ? (await voucherItems([row]))[0]! : null
  },

  async approve(id, actor) {
    await expensePaymentService.approveExpensePayment(id, actor.uid, actor.role)
  },
  async reject(id, actor, input) {
    await expensePaymentService.rejectExpensePayment(id, input.notes, actor.uid, actor.role)
  },
}

// ─── BUDGET LINES ─────────────────────────────────────────

/** A line is waiting either because it is new and submitted, or because a change to it is. */
const budgetWhere = (status: ApprovalStatus): Prisma.BudgetWhereInput | null => {
  if (status === 'PENDING') return { OR: [{ approvalStatus: 'SUBMITTED' }, { pendingAllocated: { not: null } }] }
  if (status === 'APPROVED') return { approvalStatus: 'APPROVED', approvedAt: { not: null }, pendingAllocated: null }
  if (status === 'REJECTED') return { approvalStatus: 'REJECTED' }
  return null
}
const askedBy = (r: Budget) => (r.pendingAllocated !== null ? r.pendingByUid : null) ?? r.submittedByUid ?? r.createdByUid
const byRequester = (uid: string | null): Prisma.BudgetWhereInput =>
  uid ? { OR: [{ pendingByUid: uid }, { pendingByUid: null, submittedByUid: uid }] } : {}

function budgetItem(r: Budget, names: Map<string, string>): AdapterItem {
  const change = r.pendingAllocated !== null
  const pending = change || r.approvalStatus === 'SUBMITTED'
  const requester = askedBy(r) ?? ''
  const line = `${r.department} · ${humanize(r.category)}`
  return makeItem('budget', {
    sourceId: r.id,
    title: change ? `Change to budget: ${line}` : `Budget: ${line}`,
    summary: (change ? r.pendingReason : r.description) ?? null,
    status: pending ? 'PENDING' : r.approvalStatus === 'REJECTED' ? 'REJECTED' : 'APPROVED',
    sourceStatus: change ? 'CHANGE_PENDING' : r.approvalStatus,
    requester: person(requester, names.get(requester) ?? ''),
    amount: Number(change ? r.pendingAllocated : r.allocated),
    details: detailList([
      ['Department', r.department],
      ['Category', humanize(r.category)],
      ['Period', `${r.academicYear}, ${r.term ? `Term ${r.term}` : 'whole year'}`],
      ...(change
        ? [['Amount now', money(r.allocated)], ['New amount', money(r.pendingAllocated!)], ['Why', r.pendingReason]] as Array<[string, string | null]>
        : [['Amount', money(r.allocated)], ['Description', r.description]] as Array<[string, string | null]>),
    ]),
    createdAt: (change ? r.pendingAt : r.submittedAt) ?? r.createdAt,
    decidedAt: pending ? null : r.approvedAt,
    decidedBy: !pending && r.approvedByUid ? person(r.approvedByUid, names.get(r.approvedByUid) ?? '') : null,
    decisionNotes: r.decisionReason,
  })
}

async function budgetItems(rows: Budget[]) {
  const names = await lookupNames(rows.flatMap((r) => [askedBy(r), r.approvedByUid]))
  return rows.map((r) => budgetItem(r, names))
}

async function decideBudget(id: string, decision: 'APPROVE' | 'REJECT', actor: { uid: string; role: string }, reason?: string) {
  const line = await prisma.budget.findUnique({ where: { id }, select: { pendingAllocated: true } })
  if (line?.pendingAllocated != null) {
    await budgetService.decideBudgetChange(id, decision, actor.uid, actor.role, reason)
  } else if (decision === 'APPROVE') {
    await budgetService.approveBudget(id, actor.uid, actor.role)
  } else {
    await budgetService.rejectBudget(id, actor.uid, actor.role, reason ?? '')
  }
}

export const budgetAdapter: ApprovalAdapter = {
  source: 'budget',

  async list(q) {
    const wanted = (q.statuses ?? ['PENDING', 'APPROVED', 'REJECTED']).map(budgetWhere).filter((w) => w !== null)
    if (wanted.length === 0) return []
    const createdAt = dateFilter(q)
    return budgetItems(await prisma.budget.findMany({
      where: { AND: [{ OR: wanted }, byRequester(q.requesterUid), ...(createdAt ? [{ createdAt }] : [])] },
      orderBy: { createdAt: q.order }, take: q.take,
    }))
  },

  async counts(requesterUid) {
    const count = (status: ApprovalStatus) => prisma.budget.count({ where: { AND: [budgetWhere(status)!, byRequester(requesterUid)] } })
    const [pending, approved, rejected] = await Promise.all([count('PENDING'), count('APPROVED'), count('REJECTED')])
    return { ...emptyCounts(), PENDING: pending, APPROVED: approved, REJECTED: rejected }
  },

  async get(id) {
    const row = await prisma.budget.findUnique({ where: { id } })
    // A draft nobody submitted is not a request.
    if (!row || (row.approvalStatus === 'DRAFT' && row.pendingAllocated === null)) return null
    return (await budgetItems([row]))[0]!
  },

  async approve(id, actor) {
    await decideBudget(id, 'APPROVE', actor)
  },
  async reject(id, actor, input) {
    await decideBudget(id, 'REJECT', actor, input.notes)
  },
}

// ─── SUPPLIER INVOICES ────────────────────────────────────

// An invoice still RECEIVED has not been checked against its order yet, so there is nothing to decide.
const INVOICE_STATUS: Record<ApprovalStatus, readonly SupplierInvoiceStatus[]> = {
  PENDING: ['MATCHED', 'DISPUTED'],
  APPROVED: ['APPROVED'],
  REJECTED: [],
  CANCELLED: ['VOID'],
  EXPIRED: [],
}

const INVOICE_INCLUDE = { supplier: { select: { name: true } }, purchaseOrder: { select: { poNumber: true } } } satisfies Prisma.SupplierInvoiceInclude
type Invoice = Prisma.SupplierInvoiceGetPayload<{ include: typeof INVOICE_INCLUDE }>

function invoiceItem(r: Invoice, names: Map<string, string>): AdapterItem {
  const waiting = r.status === 'MATCHED' || r.status === 'DISPUTED'
  return makeItem('supplier_invoice', {
    sourceId: r.id,
    title: `${r.supplier.name} — invoice ${r.invoiceNumber}`,
    summary: r.status === 'DISPUTED' ? r.disputeReason : null,
    status: waiting ? 'PENDING' : r.status === 'VOID' ? 'CANCELLED' : 'APPROVED',
    sourceStatus: r.status,
    requester: person(r.recordedByUid, names.get(r.recordedByUid) ?? ''),
    amount: Number(r.total),
    details: detailList([
      ['Supplier', r.supplier.name],
      ['Invoice no.', r.invoiceNumber],
      ['Invoice date', shortDate(r.invoiceDate)],
      ['Purchase order', r.purchaseOrder?.poNumber],
      ['Total', money(r.total)],
      ['Match', r.status === 'DISPUTED' ? `Does not match: ${r.disputeReason ?? 'outside the tolerance'}` : r.status === 'MATCHED' ? 'Matches the order and goods received' : null],
    ]),
    createdAt: r.createdAt,
    decidedAt: r.approvedAt,
    decidedBy: r.approvedByUid ? person(r.approvedByUid, names.get(r.approvedByUid) ?? '') : null,
  })
}

async function invoiceItems(rows: Invoice[]) {
  const names = await lookupNames(rows.flatMap((r) => [r.recordedByUid, r.approvedByUid]))
  return rows.map((r) => invoiceItem(r, names))
}

export const supplierInvoiceAdapter: ApprovalAdapter = {
  source: 'supplier_invoice',

  async list(q) {
    const statuses = expandStatuses(q.statuses, INVOICE_STATUS)
    if (statuses.length === 0) return []
    const createdAt = dateFilter(q)
    return invoiceItems(await prisma.supplierInvoice.findMany({
      where: { status: { in: [...statuses] }, ...(q.requesterUid ? { recordedByUid: q.requesterUid } : {}), ...(createdAt ? { createdAt } : {}) },
      include: INVOICE_INCLUDE, orderBy: { createdAt: q.order }, take: q.take,
    }))
  },

  async counts(requesterUid) {
    const rows = await prisma.supplierInvoice.groupBy({
      by: ['status'], where: requesterUid ? { recordedByUid: requesterUid } : {}, _count: { _all: true },
    })
    return rows.length ? tally(rows, INVOICE_STATUS) : emptyCounts()
  },

  async get(id) {
    const row = await prisma.supplierInvoice.findUnique({ where: { id }, include: INVOICE_INCLUDE })
    return row && row.status !== 'RECEIVED' ? (await invoiceItems([row]))[0]! : null
  },

  async approve(id, actor, input) {
    await supplierInvoiceService.approveSupplierInvoice(id, input.notes, actor.uid, actor.role)
  },
}
