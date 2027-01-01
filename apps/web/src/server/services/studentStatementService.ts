/**
 * apps/web/src/server/services/studentStatementService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3 follow-up, I-165 (a printable statement of account for one term).
 * [PURPOSE]: The paper a family keeps or brings to the bursar: what was charged for the term, every payment and credit that came off it
 *   (with the receipt number), anything that was reversed, and what is still owing, with the balance carried forward from earlier terms.
 *   Drawn on demand with the school letterhead, nothing is stored. Read only: it never changes a record.
 *   The printed balance is always the invoice's own balance; if the lines on the page do not add up to it, one "Other adjustments"
 *   row says so, so the page always reconciles and never hides a difference.
 */

import 'server-only'
import { prisma } from '@/lib/prisma'
import { add, gt, round2, sub, sum, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import {
  PDF_COLORS as C, createPdfDoc, drawDocumentFooters, drawDocumentTitle, drawLetterhead, ellipsize, fig, fmtDate, fillColor,
  getPdfBranding, money, put, sectionLabel, setFace, strokeColor, type PdfBranding,
} from '@/server/services/pdfBranding'

const PAGE_W = 210
const M_X = 15
const CW = PAGE_W - M_X * 2
const PAGE_BOTTOM = 268

// ─── PURE: the rows ──────────────────────────────────────────────────────────

export interface StatementInvoice {
  invoiceNumber: string
  createdAt: Date
  dueDate: Date
  status: string
  totalAmount: MoneyLike
  balance: MoneyLike
  lines: ReadonlyArray<{ feeName: string; amount: MoneyLike }>
}
export interface StatementPayment {
  paidAt: Date
  paymentNumber: string | null
  receiptNumber: string | null
  method: string
  amount: MoneyLike
  status: 'RECORDED' | 'REVERSED'
  reversedAt: Date | null
}
export interface StatementCreditUse { appliedAt: Date; amount: MoneyLike }

export type StatementRowKind = 'BROUGHT_FORWARD' | 'CHARGE' | 'PAYMENT' | 'REVERSAL' | 'CREDIT_USED' | 'OTHER'
export interface StatementRow {
  kind: StatementRowKind
  date: Date | null
  description: string
  reference: string
  /** Adds to what is owed. */
  charge: number | null
  /** Takes off what is owed. */
  credit: number | null
  /** What is owed after this row. */
  balance: number
}

const ORDER: Record<StatementRowKind, number> = { BROUGHT_FORWARD: 0, CHARGE: 1, PAYMENT: 2, CREDIT_USED: 2, REVERSAL: 3, OTHER: 4 }

/**
 * The rows of one term's statement with a running balance. The last balance is always `broughtForward + invoice.balance`.
 * A reversed payment shows twice (it came in, then it was reversed) so the history is honest.
 */
export function buildStatementRows(input: {
  broughtForward: MoneyLike
  invoice: StatementInvoice
  payments: ReadonlyArray<StatementPayment>
  creditUses: ReadonlyArray<StatementCreditUse>
  methodLabel?: (method: string) => string
}): { rows: StatementRow[]; closing: number } {
  const methodLabel = input.methodLabel ?? ((m: string) => m)
  const bf = round2(input.broughtForward)
  type Draft = Omit<StatementRow, 'balance'> & { delta: ReturnType<typeof round2>; sort: number }
  const drafts: Draft[] = []
  const draft = (kind: StatementRowKind, date: Date | null, description: string, reference: string, signed: ReturnType<typeof round2>): void => {
    drafts.push({
      kind, date, description, reference,
      charge: gt(signed, ZERO) ? toNumber(signed) : null,
      credit: gt(signed, ZERO) || signed.isZero() ? null : toNumber(signed.negated()),
      delta: signed, sort: ORDER[kind],
    })
  }

  for (const l of input.invoice.lines) draft('CHARGE', input.invoice.createdAt, l.feeName, input.invoice.invoiceNumber, round2(l.amount))
  for (const p of input.payments) {
    const ref = p.receiptNumber ?? p.paymentNumber ?? ''
    draft('PAYMENT', p.paidAt, `Payment received (${methodLabel(p.method)})`, ref, round2(p.amount).negated())
    if (p.status === 'REVERSED') draft('REVERSAL', p.reversedAt ?? p.paidAt, 'Payment reversed', ref, round2(p.amount))
  }
  for (const c of input.creditUses) draft('CREDIT_USED', c.appliedAt, 'Credit from an earlier overpayment used', '', round2(c.amount).negated())

  const worked = sum(drafts.map((d) => d.delta))
  // What the invoice itself says is owed. Anything the lines above do not explain is shown, not hidden.
  const gap = round2(sub(input.invoice.balance, worked))
  if (!gap.isZero()) {
    draft(
      'OTHER', input.invoice.createdAt,
      input.invoice.status === 'VOID' ? 'Invoice cancelled' : 'Other adjustments (discount, credit or correction)', input.invoice.invoiceNumber, gap,
    )
  }

  // Charges first, then money in and out by date, then the one reconciling row.
  const rank = (d: Draft) => (d.kind === 'CHARGE' ? 0 : d.kind === 'OTHER' ? 2 : 1)
  drafts.sort((a, b) =>
    rank(a) - rank(b) || (rank(a) === 1 ? (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0) || a.sort - b.sort : 0))

  const rows: StatementRow[] = []
  let running = bf
  if (!bf.isZero()) {
    rows.push({
      kind: 'BROUGHT_FORWARD', date: null, description: 'Balance brought forward (earlier terms still owing)', reference: '',
      charge: null, credit: null, balance: toNumber(bf),
    })
  }
  for (const { delta, sort: _sort, ...row } of drafts) {
    running = add(running, delta)
    rows.push({ ...row, balance: toNumber(running) })
  }
  return { rows, closing: toNumber(running) }
}

// ─── DATA ────────────────────────────────────────────────────────────────────

export interface StatementData {
  studentName: string
  registrationNo: string
  academicYear: string
  term: number
  invoiceNumber: string
  status: string
  dueDate: Date
  broughtForward: number
  rows: StatementRow[]
  closing: number
  credit: number
  refunds: Array<{ refundNumber: string; amount: number; status: string; date: Date }>
  /** [HC-4.1] "YYYY-MM-DD" when the figures are those of an earlier day; absent on the statement as it is now. */
  asAt?: string
  /** [HC-4.1] The class of that term, on an as-at statement when it is known. */
  classLine?: string | null
}

const REFUND_WORD: Record<string, string> = {
  REQUESTED: 'Waiting for approval', APPROVED: 'Approved, being paid', PAID: 'Paid', REJECTED: 'Declined', CANCELLED: 'Withdrawn',
}

export async function statementData(studentId: string, academicYear: string, term: number): Promise<StatementData> {
  const student = await prisma.student.findUnique({
    where: { id: studentId }, select: { firstName: true, lastName: true, registrationNo: true },
  })
  if (!student) throw new FinancialError('NOT_FOUND', 404, 'That student does not exist.')
  // The live invoice of the term; if the only one was voided, the statement shows that one (I-136).
  const invoices = await prisma.invoice.findMany({
    where: { studentId, academicYear, term },
    orderBy: { createdAt: 'desc' },
    include: {
      lineItems: { orderBy: { createdAt: 'asc' }, select: { feeName: true, amount: true } },
      payments: { orderBy: { paidAt: 'asc' }, select: { paidAt: true, paymentNumber: true, receiptNumber: true, method: true, amount: true, status: true, reversedAt: true } },
    },
  })
  const invoice = invoices.find((i) => i.status !== 'VOID') ?? invoices[0]
  if (!invoice) throw new FinancialError('NOT_FOUND', 404, 'There is no invoice for this student in that term.')

  const [earlier, uses, credits, refunds] = await Promise.all([
    prisma.invoice.findMany({
      where: {
        studentId, status: { not: 'VOID' },
        OR: [{ academicYear: { lt: academicYear } }, { academicYear, term: { lt: term } }],
      },
      select: { balance: true },
    }),
    prisma.creditApplication.findMany({ where: { invoiceId: invoice.id, reversedAt: null }, orderBy: { appliedAt: 'asc' }, select: { appliedAt: true, amount: true } }),
    prisma.studentCredit.findMany({ where: { studentId, status: 'OPEN' }, select: { amount: true } }),
    prisma.refund.findMany({
      where: { studentId, requestedAt: { gte: invoice.createdAt } }, orderBy: { requestedAt: 'asc' }, take: 10,
      select: { refundNumber: true, amount: true, status: true, requestedAt: true, paidAt: true },
    }),
  ])
  const broughtForward = round2(sum(earlier.map((e) => e.balance)))
  const { rows, closing } = buildStatementRows({
    broughtForward,
    invoice: {
      invoiceNumber: invoice.invoiceNumber, createdAt: invoice.createdAt, dueDate: invoice.dueDate, status: invoice.status,
      totalAmount: invoice.totalAmount, balance: invoice.balance, lines: invoice.lineItems,
    },
    payments: invoice.payments.map((p) => ({ ...p, status: p.status as 'RECORDED' | 'REVERSED' })),
    creditUses: uses,
    methodLabel: (m) => (PAYMENT_METHOD_LABELS as Record<string, string>)[m] ?? m,
  })
  return {
    studentName: `${student.firstName} ${student.lastName}`.trim(),
    registrationNo: student.registrationNo ?? '',
    academicYear, term, invoiceNumber: invoice.invoiceNumber, status: invoice.status, dueDate: invoice.dueDate,
    broughtForward: toNumber(broughtForward), rows, closing,
    credit: toNumber(round2(sum(credits.map((c) => c.amount)))),
    refunds: refunds.map((r) => ({
      refundNumber: r.refundNumber, amount: Number(r.amount), status: REFUND_WORD[r.status] ?? r.status, date: r.paidAt ?? r.requestedAt,
    })),
  }
}

// ─── PDF ─────────────────────────────────────────────────────────────────────

type Doc = ReturnType<typeof createPdfDoc>

const COL = { date: M_X, desc: M_X + 24, ref: M_X + 92, charge: M_X + CW - 50, credit: M_X + CW - 25, balance: M_X + CW }

function tableHead(doc: Doc, y: number): number {
  fillColor(doc, C.secondary)
  doc.rect(M_X, y, CW, 6.4, 'F')
  setFace(doc, 'headingBold', 6.8, C.muted)
  put(doc, 'DATE', COL.date + 1.5, y + 4.3)
  put(doc, 'DESCRIPTION', COL.desc, y + 4.3)
  put(doc, 'REFERENCE', COL.ref, y + 4.3)
  put(doc, 'CHARGES', COL.charge, y + 4.3, 'right')
  put(doc, 'PAID / CREDITED', COL.credit, y + 4.3, 'right')
  put(doc, 'OWED', COL.balance - 1.5, y + 4.3, 'right')
  return y + 6.4
}

/** Pure drawing: the same data always gives the same pages. */
export function buildStatementPdf(b: PdfBranding, d: StatementData): Buffer {
  const doc = createPdfDoc()
  const tz = b.timezone
  const asAtText = d.asAt ? fmtDate(`${d.asAt}T12:00:00Z`, 'short', tz) : '' // [HC-4.1]
  let y = drawLetterhead(doc, b, { x: M_X, y: 14, w: CW })
  y = drawDocumentTitle(doc, PAGE_W / 2, y + 7, 'Statement of Account', `${d.academicYear} · Term ${d.term}${asAtText ? ` · As at ${asAtText}` : ''}`) + 3

  setFace(doc, 'bodyBold', 9.6, C.ink)
  put(doc, d.studentName, M_X, y + 4)
  setFace(doc, 'body', 8, C.muted)
  const classText = d.classLine ? `  ·  Class: ${d.classLine}` : '' // [HC-4.1]
  put(doc, `Reg. no. ${d.registrationNo}${classText}  ·  Invoice ${d.invoiceNumber}  ·  Due ${fmtDate(d.dueDate, 'short', tz)}`, M_X, y + 9)
  y += 13

  y = tableHead(doc, y)
  strokeColor(doc, C.border)
  doc.setLineWidth(0.12)
  const rowH = 6
  for (const r of d.rows) {
    if (y + rowH > PAGE_BOTTOM) {
      doc.addPage()
      y = tableHead(doc, 16)
    }
    const ty = y + rowH / 2 + 1
    setFace(doc, 'body', 7.8, C.muted)
    put(doc, r.date ? fmtDate(r.date, 'short', tz) : '', COL.date + 1.5, ty)
    setFace(doc, r.kind === 'BROUGHT_FORWARD' ? 'bodyBold' : 'body', 8, C.ink)
    put(doc, ellipsize(doc, r.description, COL.ref - COL.desc - 2), COL.desc, ty)
    setFace(doc, 'body', 7.6, C.muted)
    put(doc, ellipsize(doc, r.reference, COL.charge - 30 - COL.ref), COL.ref, ty)
    setFace(doc, 'body', 8, C.ink)
    if (r.charge !== null) put(doc, fig(r.charge), COL.charge, ty, 'right')
    if (r.credit !== null) put(doc, fig(r.credit), COL.credit, ty, 'right')
    setFace(doc, 'bodyBold', 8, C.ink)
    put(doc, fig(r.balance), COL.balance - 1.5, ty, 'right')
    doc.line(M_X, y + rowH, M_X + CW, y + rowH)
    y += rowH
  }

  if (y + 40 > PAGE_BOTTOM) { doc.addPage(); y = 18 }
  y += 6
  sectionLabel(doc, asAtText ? `Amount owing on ${asAtText}` : 'Amount owing', M_X, y + 3, d.closing > 0 ? C.danger : C.teal)
  setFace(doc, 'headingBold', 22, d.closing > 0 ? C.danger : C.teal)
  put(doc, d.closing > 0 ? money(d.closing) : 'Nothing owing', M_X, y + 13)
  if (d.closing < 0) {
    setFace(doc, 'body', 7.6, C.muted)
    put(doc, `The school ${asAtText ? 'owed' : 'owes'} this family ${money(-d.closing)}.`, M_X, y + 18)
  }
  y += 22

  if (d.credit > 0 || d.refunds.length > 0) {
    sectionLabel(doc, 'Credit and refunds', M_X, y + 3)
    y += 6
    setFace(doc, 'body', 8, C.ink)
    if (d.credit > 0) { put(doc, `Credit held for this student, not yet used: ${money(d.credit)}`, M_X, y + 3); y += 5 }
    for (const r of d.refunds) {
      if (y + 5 > PAGE_BOTTOM) { doc.addPage(); y = 18 }
      setFace(doc, 'body', 8, C.ink)
      put(doc, `${r.refundNumber}  ·  ${money(r.amount)}  ·  ${r.status}  ·  ${fmtDate(r.date, 'short', tz)}`, M_X, y + 3)
      y += 5
    }
  }
  drawDocumentFooters(doc, {
    x: M_X, w: CW, y: 282, note: `Generated on ${fmtDate(new Date(), 'long', tz)}. This is a computer-generated statement.`, reference: d.invoiceNumber,
  })
  return Buffer.from(doc.output('arraybuffer'))
}

export async function generateStatement(studentId: string, academicYear: string, term: number): Promise<{ pdf: Buffer; filename: string }> {
  const [b, data] = await Promise.all([getPdfBranding(), statementData(studentId, academicYear, term)])
  return { pdf: buildStatementPdf(b, data), filename: `statement-${data.registrationNo || studentId}-${academicYear.replace(/[^0-9A-Za-z-]/g, '-')}-T${term}.pdf` }
}
