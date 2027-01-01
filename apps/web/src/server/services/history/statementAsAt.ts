/**
 * apps/web/src/server/services/history/statementAsAt.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-4.1 (spec 03 §11): the term statement as at a chosen day.
 * [PURPOSE]: The finance records keep what is owed now, not what was owed before. This rebuilds a past day from the
 *   rows that carry a date: fee lines, payments and their reversals, credit used, and the cancellation of an invoice.
 *   Whatever those rows do not explain (a discount given when the invoice was raised, an old invoice with no fee
 *   lines) belongs to the invoice from the day it was raised. The rows are then drawn by the same builder as
 *   today's statement, so a statement as at today is the same statement. Read only: nothing is written.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import { add, round2, sub, sum, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import { endOfSchoolDay } from '@shared/utils/assignment'
import { getPdfBranding } from '@/server/services/pdfBranding'
import {
  buildStatementPdf, buildStatementRows,
  type StatementCreditUse, type StatementData, type StatementPayment, type StatementRow,
} from '@/server/services/studentStatementService'
import { placementReader, type PlacementReader } from './ports'

export interface AsAtPayment extends StatementPayment {
  /** The part that became student credit; 0 on payments recorded before the new receivables rules. */
  creditAmount: MoneyLike
  /** The credit this payment created, which is where the older payments say how much went over. */
  studentCredits: ReadonlyArray<{ originalAmount: MoneyLike }>
}

export interface AsAtInvoice {
  invoiceNumber: string
  academicYear: string
  term: number
  status: string
  createdAt: Date
  dueDate: Date
  voidedAt: Date | null
  totalAmount: MoneyLike
  balance: MoneyLike
  lines: ReadonlyArray<{ feeName: string; amount: MoneyLike; createdAt: Date }>
  payments: ReadonlyArray<AsAtPayment>
  creditUses: ReadonlyArray<StatementCreditUse & { reversedAt: Date | null }>
}

export interface StatementAsAtView {
  invoiceNumber: string
  status: string
  dueDate: Date
  createdAt: Date
  broughtForward: number
  rows: StatementRow[]
  closing: number
}

/** A cancellation with no date on it is treated as having always applied. */
const voidedBy = (i: AsAtInvoice, end: Date): boolean => i.status === 'VOID' && (i.voidedAt === null || i.voidedAt <= end)

const reversedBy = (p: StatementPayment, end: Date): boolean => p.status === 'REVERSED' && (p.reversedAt ?? p.paidAt) <= end

/** The part of a payment that came off the invoice. */
function applied(p: AsAtPayment) {
  const created = round2(sum(p.studentCredits.map((c) => c.originalAmount)))
  const recorded = round2(p.creditAmount)
  return round2(sub(p.amount, created.greaterThan(recorded) ? created : recorded))
}

/** The dated rows of one invoice as they stood at the end of the day, and what they add up to. */
function datedRows(i: AsAtInvoice, end: Date) {
  const lines = i.lines.filter((l) => l.createdAt <= end)
  const payments = i.payments.filter((p) => p.paidAt <= end)
  const creditUses = i.creditUses.filter((c) => c.appliedAt <= end && !(c.reversedAt && c.reversedAt <= end))
  const effect = round2(sub(
    sub(sum(lines.map((l) => l.amount)), sum(payments.filter((p) => !reversedBy(p, end)).map(applied))),
    sum(creditUses.map((c) => c.amount)),
  ))
  return { lines, payments, creditUses, effect }
}

const EVER = new Date(8_640_000_000_000_000)

/** What the invoice owed at the end of the day. */
function balanceAt(i: AsAtInvoice, end: Date) {
  if (i.createdAt > end || voidedBy(i, end)) return ZERO
  const { effect } = datedRows(i, end)
  // Cancelled after the day: the stored balance is now 0, but the total it was raised for is kept.
  if (i.status === 'VOID') return round2(add(effect, sub(i.totalAmount, sum(i.lines.map((l) => l.amount)))))
  return round2(add(effect, sub(i.balance, datedRows(i, EVER).effect)))
}

/**
 * The statement for one term as at the end of `end`. `invoices` are all of the student's invoices, so that earlier
 * terms can be brought forward. Null when the term had not been invoiced by then.
 */
export function statementOn(
  invoices: ReadonlyArray<AsAtInvoice>, academicYear: string, term: number, end: Date,
  methodLabel?: (method: string) => string,
): StatementAsAtView | null {
  // A term can be billed again after a cancellation: take the invoice in force on the day, else the last one cancelled.
  const ofTerm = invoices
    .filter((i) => i.academicYear === academicYear && i.term === term && i.createdAt <= end)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  const invoice = ofTerm.find((i) => !voidedBy(i, end)) ?? ofTerm[0]
  if (!invoice) return null

  const earlier = invoices.filter((i) => i.academicYear < academicYear || (i.academicYear === academicYear && i.term < term))
  const broughtForward = round2(sum(earlier.map((i) => balanceAt(i, end))))

  const dated = datedRows(invoice, end)
  const status = voidedBy(invoice, end) ? 'VOID' : invoice.status === 'VOID' ? 'UNPAID' : invoice.status
  const balance = balanceAt(invoice, end)
  const { rows, closing } = buildStatementRows({
    broughtForward,
    invoice: {
      invoiceNumber: invoice.invoiceNumber, createdAt: invoice.createdAt, dueDate: invoice.dueDate, status,
      totalAmount: invoice.totalAmount, balance, lines: dated.lines,
    },
    payments: dated.payments.map((p) => (
      reversedBy(p, end) ? p : { ...p, status: 'RECORDED' as const, reversedAt: null }
    )),
    creditUses: dated.creditUses,
    methodLabel,
  })
  return {
    invoiceNumber: invoice.invoiceNumber, status, dueDate: invoice.dueDate, createdAt: invoice.createdAt,
    broughtForward: toNumber(broughtForward), rows, closing,
  }
}

// ─── DATA ────────────────────────────────────────────────────────────────────

/** The class the student was in that term; null leaves the line off the page. */
async function classNameFor(reader: PlacementReader, studentId: string, academicYear: string, term: number): Promise<string | null> {
  const placement = await reader.classForPeriod(studentId, academicYear, term)
  if (!placement) return null
  const found = await prisma.class.findUnique({ where: { id: placement.classId }, select: { name: true } })
  return found?.name ?? null
}

/**
 * The statement as at the end of `day` ("YYYY-MM-DD", school time). Credit not yet used and refunds are left off:
 * what the records hold for them is today's position, which would read as the position on that day.
 */
export async function statementDataAsAt(
  studentId: string, academicYear: string, term: number, day: string, reader: PlacementReader = placementReader,
): Promise<StatementData> {
  const student = await prisma.student.findUnique({
    where: { id: studentId }, select: { firstName: true, lastName: true, registrationNo: true },
  })
  if (!student) throw new FinancialError('NOT_FOUND', 404, 'That student does not exist.')

  const [found, credits] = await Promise.all([prisma.invoice.findMany({
    where: { studentId, OR: [{ academicYear: { lt: academicYear } }, { academicYear, term: { lte: term } }] },
    include: {
      lineItems: { orderBy: { createdAt: 'asc' }, select: { feeName: true, amount: true, createdAt: true } },
      payments: {
        orderBy: { paidAt: 'asc' },
        select: {
          id: true, paidAt: true, paymentNumber: true, receiptNumber: true, method: true, amount: true, status: true,
          reversedAt: true, creditAmount: true,
        },
      },
      creditApplications: { orderBy: { appliedAt: 'asc' }, select: { appliedAt: true, amount: true, reversedAt: true } },
    },
  }), prisma.studentCredit.findMany({
    where: { studentId }, select: { originalAmount: true, paymentId: true, sourcePaymentId: true },
  })])
  // An overpayment recorded before the new receivables rules names its payment only in sourcePaymentId.
  const madeBy = (paymentId: string) => credits.filter((c) => (c.paymentId ?? c.sourcePaymentId) === paymentId)
  const invoices = found.map((i) => ({
    ...i, lines: i.lineItems, creditUses: i.creditApplications,
    payments: i.payments.map((p) => ({ ...p, studentCredits: madeBy(p.id) })),
  }))
  const view = statementOn(
    invoices, academicYear, term, endOfSchoolDay(day),
    (m) => (PAYMENT_METHOD_LABELS as Record<string, string>)[m] ?? m,
  )
  if (!view) throw new FinancialError('NOT_FOUND', 404, 'That term had not been invoiced for this student by that date.')

  return {
    studentName: `${student.firstName} ${student.lastName}`.trim(),
    registrationNo: student.registrationNo ?? '',
    academicYear, term, invoiceNumber: view.invoiceNumber, status: view.status, dueDate: view.dueDate,
    broughtForward: view.broughtForward, rows: view.rows, closing: view.closing,
    credit: 0, refunds: [], asAt: day, classLine: await classNameFor(reader, studentId, academicYear, term),
  }
}

export async function generateStatementAsAt(
  studentId: string, academicYear: string, term: number, day: string,
): Promise<{ pdf: Buffer; filename: string }> {
  const [b, data] = await Promise.all([getPdfBranding(), statementDataAsAt(studentId, academicYear, term, day)])
  const name = `statement-${data.registrationNo || studentId}-${academicYear.replace(/[^0-9A-Za-z-]/g, '-')}-T${term}-as-at-${day}.pdf`
  return { pdf: buildStatementPdf(b, data), filename: name }
}
