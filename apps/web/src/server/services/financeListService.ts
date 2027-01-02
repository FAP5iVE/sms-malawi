/**
 * apps/web/src/server/services/financeListService.ts
 *
 * The read-only lists staff look things up in: every student payment, every money transaction, and each payment account
 * with what the books say against what was last reconciled. Nothing here writes.
 */
import 'server-only'
import type { FinancialTransactionType, Prisma } from '@prisma/client'
import { money, sub, toNumber } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { lookupNames } from '@/server/services/approvals/helpers'
import { startOfSchoolDay } from '@/server/services/cashbookService'
import { listAccounts } from '@/server/services/financialAccountService'
import type { PaymentListQuery, RegisterListQuery } from '@shared/schemas/finance'

const DAY_MS = 24 * 60 * 60 * 1000

/** Whole school days, both ends included. */
function within(from?: string, to?: string): { gte?: Date; lt?: Date } | undefined {
  if (!from && !to) return undefined
  return {
    ...(from ? { gte: startOfSchoolDay(from) } : {}),
    ...(to ? { lt: new Date(startOfSchoolDay(to).getTime() + DAY_MS) } : {}),
  }
}

const contains = (text: string) => ({ contains: text, mode: 'insensitive' as const })

/** Students whose name or registration number holds every word typed. */
async function matchingStudentIds(q: string): Promise<string[]> {
  const words = q.split(/\s+/).filter(Boolean)
  const rows = await prisma.student.findMany({
    where: {
      AND: words.map((word) => ({
        OR: [{ firstName: contains(word) }, { lastName: contains(word) }, { registrationNo: contains(word) }],
      })),
    },
    select: { id: true },
    take: 500,
  })
  return rows.map((r) => r.id)
}

async function accountNames(ids: ReadonlyArray<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))]
  if (wanted.length === 0) return new Map()
  const rows = await prisma.financialAccount.findMany({ where: { id: { in: wanted } }, select: { id: true, displayName: true } })
  return new Map(rows.map((r) => [r.id, r.displayName]))
}

export async function listPayments(q: PaymentListQuery) {
  const paidAt = within(q.from, q.to)
  const where: Prisma.PaymentWhereInput = {
    ...(paidAt ? { paidAt } : {}),
    ...(q.method ? { method: q.method } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.accountId ? { financialAccountId: q.accountId } : {}),
    ...(q.q
      ? {
          OR: [
            { paymentNumber: contains(q.q) },
            { receiptNumber: contains(q.q) },
            { reference: contains(q.q) },
            { invoice: { invoiceNumber: contains(q.q) } },
            { invoice: { studentId: { in: await matchingStudentIds(q.q) } } },
          ],
        }
      : {}),
  }
  const [rows, total, received] = await Promise.all([
    prisma.payment.findMany({
      where,
      include: { invoice: { select: { invoiceNumber: true, studentId: true } } },
      orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    prisma.payment.count({ where }),
    // A reversed payment is not money received, whatever else the filter asks for.
    prisma.payment.aggregate({ where: { AND: [where, { status: 'RECORDED' }] }, _sum: { amount: true } }),
  ])
  const [students, accounts, names] = await Promise.all([
    prisma.student.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.invoice.studentId))] } },
      select: { id: true, firstName: true, lastName: true, registrationNo: true },
    }),
    accountNames(rows.map((r) => r.financialAccountId)),
    lookupNames(rows.map((r) => r.recordedByUid)),
  ])
  const byId = new Map(students.map((s) => [s.id, s]))
  return {
    rows: rows.map((r) => {
      const student = byId.get(r.invoice.studentId)
      return {
        id: r.id,
        paidAt: r.paidAt.toISOString(),
        number: r.receiptNumber ?? r.paymentNumber,
        studentName: student ? `${student.firstName} ${student.lastName}` : null,
        registrationNo: student?.registrationNo ?? null,
        invoiceNumber: r.invoice.invoiceNumber,
        amount: toNumber(r.amount),
        method: r.method,
        accountName: r.financialAccountId ? accounts.get(r.financialAccountId) ?? null : null,
        reference: r.reference,
        status: r.status,
        verificationStatus: r.verificationStatus,
        recordedByName: names.get(r.recordedByUid) ?? null,
      }
    }),
    total,
    page: q.page,
    pageSize: q.pageSize,
    received: toNumber(received._sum.amount ?? 0),
  }
}

export async function listRegister(q: RegisterListQuery) {
  const occurredAt = within(q.from, q.to)
  const where: Prisma.FinancialTransactionWhereInput = {
    ...(occurredAt ? { occurredAt } : {}),
    ...(q.type ? { type: q.type as FinancialTransactionType } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.direction ? { direction: q.direction } : {}),
    ...(q.accountId ? { financialAccountId: q.accountId } : {}),
    ...(q.q
      ? { OR: [{ transactionNumber: contains(q.q) }, { journalEntry: { reference: contains(q.q) } }, { journalEntry: { description: contains(q.q) } }] }
      : {}),
  }
  const [rows, total] = await Promise.all([
    prisma.financialTransaction.findMany({
      where,
      include: {
        journalEntry: { select: { reference: true, description: true } },
        reversalOf: { select: { transactionNumber: true } },
        reversedBy: { select: { transactionNumber: true } },
      },
      orderBy: [{ occurredAt: 'desc' }, { transactionNumber: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    prisma.financialTransaction.count({ where }),
  ])
  const [accounts, names] = await Promise.all([
    accountNames(rows.map((r) => r.financialAccountId)),
    lookupNames(rows.map((r) => r.actorUid)),
  ])
  return {
    rows: rows.map((r) => ({
      id: r.id,
      transactionNumber: r.transactionNumber,
      occurredAt: r.occurredAt.toISOString(),
      type: r.type,
      direction: r.direction,
      amount: toNumber(r.amount),
      status: r.status,
      accountName: r.financialAccountId ? accounts.get(r.financialAccountId) ?? null : null,
      journalReference: r.journalEntry?.reference ?? null,
      description: r.journalEntry?.description ?? null,
      actorName: names.get(r.actorUid) ?? null,
      reverses: r.reversalOf?.transactionNumber ?? null,
      reversedBy: r.reversedBy?.transactionNumber ?? null,
      lastError: r.status === 'POSTING_FAILED' ? r.lastError : null,
    })),
    total,
    page: q.page,
    pageSize: q.pageSize,
  }
}

/** Each account: the balance in the books now, and the statement it was last reconciled to. */
export async function accountsOverview() {
  const accounts = (await listAccounts()).filter((a) => a.status === 'ACTIVE' || a.status === 'INACTIVE')
  const signedOff = await prisma.reconciliation.findMany({
    where: { status: 'LOCKED', financialAccountId: { in: accounts.map((a) => a.id) } },
    orderBy: [{ financialAccountId: 'asc' }, { periodEnd: 'desc' }],
    distinct: ['financialAccountId'],
    select: { financialAccountId: true, periodEnd: true, statementClosingBalance: true, ledgerBalance: true },
  })
  const latest = new Map(signedOff.map((r) => [r.financialAccountId, r]))
  return accounts.map((a) => {
    const last = latest.get(a.id)
    return {
      id: a.id,
      accountCode: a.accountCode,
      displayName: a.displayName,
      category: a.category,
      providerName: a.providerName,
      accountNumberMasked: a.accountNumberMasked,
      status: a.status,
      requiresReconciliation: a.requiresReconciliation,
      bookBalance: toNumber(a.ledgerBalance),
      reconciledThrough: last ? last.periodEnd.toISOString().slice(0, 10) : null,
      statementBalance: last ? toNumber(last.statementClosingBalance) : null,
      movedSince: last ? toNumber(sub(money(a.ledgerBalance), last.ledgerBalance)) : null,
    }
  })
}
