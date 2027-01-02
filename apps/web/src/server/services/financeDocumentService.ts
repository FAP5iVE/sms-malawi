/**
 * apps/web/src/server/services/financeDocumentService.ts
 *
 * Papers drawn on demand from stored rows, so nothing new is saved: the expense payment voucher, the remittance advice
 * sent with a tax or pension payment, and the note that closes a waived library fine. Same letterhead as the refund
 * voucher. A paper exists only once the money or the decision it describes has been approved.
 */

import 'server-only'
import type { jsPDF } from 'jspdf'
import { prisma } from '@/lib/prisma'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { lookupNames } from '@/server/services/approvals/helpers'
import { PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import {
  PDF_COLORS as C, amountInWords, createPdfDoc, drawDocumentFooters, drawDocumentTitle, drawLetterhead, drawSignatory,
  drawStamp, ellipsize, fmtDate, getPdfBranding, money, put, sectionLabel, setFace, strokeColor,
  type PdfBranding,
} from '@/server/services/pdfBranding'

const PAGE_W = 210
const M_X = 15
const CW = PAGE_W - M_X * 2
const BOTTOM = 272
const ROW = 6.6

export interface RecordDocument {
  title: string
  number: string
  sections: Array<{ title: string; rows: Array<[string, string]> }>
  amountLabel: string
  amount: number
  signatures: Array<{ label: string; name: string | null; role: string }>
  stamp: { label: string; caption: string; date: Date; cancelled?: boolean } | null
}

const methodName = (method: string) => (PAYMENT_METHOD_LABELS as Record<string, string>)[method] ?? method
const accountName = (a: { displayName: string; accountNumberLast4?: string | null }) =>
  a.accountNumberLast4 ? `${a.displayName} · •••• ${a.accountNumberLast4}` : a.displayName

/** Pure drawing: the same data always gives the same pages. */
export function buildRecordPdf(b: PdfBranding, d: RecordDocument, now: Date = new Date()): Buffer {
  const doc: jsPDF = createPdfDoc()
  const tz = b.timezone
  let y = drawLetterhead(doc, b, { x: M_X, y: 14, w: CW })
  y = drawDocumentTitle(doc, PAGE_W / 2, y + 7, d.title, d.number) + 4

  const room = (height: number) => {
    if (y + height <= BOTTOM) return
    doc.addPage()
    y = 18
  }
  const rule = () => {
    strokeColor(doc, C.border)
    doc.setLineWidth(0.15)
    doc.line(M_X, y, M_X + CW, y)
  }

  for (const section of d.sections) {
    room(6 + 2 * ROW)
    sectionLabel(doc, section.title, M_X, y + 3)
    y += 6
    for (const [label, value] of section.rows) {
      room(ROW)
      rule()
      setFace(doc, 'body', 7.8, C.muted)
      const labelText = ellipsize(doc, label, CW * 0.62)
      put(doc, labelText, M_X, y + ROW / 2 + 1)
      const left = CW - doc.getTextWidth(labelText) - 4
      setFace(doc, 'bodyBold', 8.6, C.ink)
      put(doc, ellipsize(doc, value || '—', left), M_X + CW, y + ROW / 2 + 1, 'right')
      y += ROW
    }
    rule()
    y += 7
  }

  room(28)
  sectionLabel(doc, d.amountLabel, M_X, y + 3, C.info)
  setFace(doc, 'headingBold', 27, C.info)
  put(doc, money(d.amount), M_X, y + 14.6)
  setFace(doc, 'body', 7.4, C.muted)
  put(doc, ellipsize(doc, amountInWords(d.amount), CW), M_X, y + 20)
  y += 29

  room(52)
  const col = (CW - 10) / 2
  d.signatures.slice(0, 2).forEach((s, i) => {
    const x = M_X + i * (col + 10)
    sectionLabel(doc, s.label, x, y)
    drawSignatory(doc, { x, y: y + 2, w: col, sig: { name: s.name, title: s.role, unit: null }, org: b.schoolName, space: 14 })
  })
  if (d.stamp) {
    drawStamp(doc, {
      cx: M_X + CW - 19, cy: y + 38, r: 14, schoolName: b.schoolName, place: b.place,
      label: d.stamp.label, date: fmtDate(d.stamp.date, 'short', tz), caption: d.stamp.caption, color: d.stamp.cancelled ? C.danger : C.teal,
    })
  }
  drawDocumentFooters(doc, {
    x: M_X, w: CW, y: 282, note: `Generated on ${fmtDate(now, 'long', tz)}. This is a computer-generated document.`, reference: d.number,
  })
  return Buffer.from(doc.output('arraybuffer'))
}

// ── Payment voucher ─────────────────────────────────────────────────────────

export async function paymentVoucherDocument(paymentId: string, tz: string): Promise<RecordDocument> {
  const p = await prisma.expensePayment.findUnique({
    where: { id: paymentId },
    include: {
      financialAccount: { select: { displayName: true, accountNumberLast4: true } },
      allocations: { orderBy: { createdAt: 'asc' }, include: { expense: { select: { description: true } } } },
    },
  })
  if (!p) throw new FinancialError('NOT_FOUND', 404, 'That payment does not exist.')
  if (p.status !== 'RECORDED' && p.status !== 'REVERSED') {
    throw new FinancialError('STATE_CONFLICT', 409, 'A voucher is printed once the payment is approved.')
  }
  const names = await lookupNames([p.preparedByUid, p.approvedByUid, p.reversedByUid])
  const nameOf = (uid: string | null) => (uid ? names.get(uid) || 'Staff member' : null)
  const day = (value: Date | null) => (value ? fmtDate(value, 'long', tz) : '—')
  const reversed = p.status === 'REVERSED'
  return {
    title: 'Payment Voucher',
    number: p.voucherNumber,
    sections: [
      { title: 'Payment', rows: [
        ['Paid to', p.payeeName],
        ['Date paid', day(p.paidAt)],
        ['Paid by', methodName(p.method)],
        ['From account', accountName(p.financialAccount)],
        ['Reference', p.reference ?? '—'],
      ] },
      { title: 'Expenses settled', rows: p.allocations.map((a): [string, string] => [a.expense.description, money(Number(a.amount))]) },
      { title: 'Who did what', rows: [
        ['Prepared by', `${nameOf(p.preparedByUid)} · ${day(p.createdAt)}`],
        ['Approved by', `${nameOf(p.approvedByUid) ?? '—'} · ${day(p.approvedAt)}`],
        ...(reversed
          ? [['Reversed by', `${nameOf(p.reversedByUid) ?? '—'} · ${day(p.reversedAt)}`], ['Why reversed', p.reversalReason ?? '—']] as Array<[string, string]>
          : []),
      ] },
    ],
    amountLabel: 'Amount paid',
    amount: Number(p.amount),
    signatures: [
      { label: 'Authorised by', name: nameOf(p.approvedByUid), role: 'Approver' },
      { label: 'Received by (name and signature)', name: null, role: 'Payee' },
    ],
    stamp: reversed
      ? { label: 'Reversed', caption: 'Undone', date: p.reversedAt ?? p.paidAt, cancelled: true }
      : { label: 'Paid', caption: 'Posted', date: p.paidAt },
  }
}

// ── Remittance advice ───────────────────────────────────────────────────────

const REMITTANCE_KIND: Record<string, string> = {
  PAYE: 'PAYE income tax', PENSION_EMPLOYEE: 'Pension, staff contribution',
  PENSION_EMPLOYER: 'Pension, school contribution', OTHER: 'Other statutory deduction',
}

export async function remittanceAdviceDocument(remittanceId: string, tz: string): Promise<RecordDocument> {
  const r = await prisma.statutoryRemittance.findUnique({
    where: { id: remittanceId },
    include: { payments: { orderBy: { paidAt: 'asc' } } },
  })
  if (!r) throw new FinancialError('NOT_FOUND', 404, 'That remittance does not exist.')
  if (r.payments.length === 0) throw new FinancialError('STATE_CONFLICT', 409, 'An advice is printed once something has been paid.')
  const accounts = await prisma.financialAccount.findMany({
    where: { id: { in: r.payments.map((p) => p.financialAccountId) } },
    select: { id: true, displayName: true, accountNumberLast4: true },
  })
  const byId = new Map(accounts.map((a) => [a.id, accountName(a)]))
  const last = r.payments[r.payments.length - 1]!
  const names = await lookupNames([last.paidByUid])
  const day = (value: Date) => fmtDate(value, 'long', tz)
  const period = new Date(Date.UTC(r.periodYear, r.periodMonth - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return {
    title: 'Remittance Advice',
    number: r.remittanceNumber,
    sections: [
      { title: 'What this pays', rows: [
        ['Pay to', r.payeeName],
        ['Kind', REMITTANCE_KIND[r.kind] ?? r.kind],
        ['Payroll month', period],
        ['Amount due', money(Number(r.amountDue))],
        ['Due date', day(r.dueDate)],
        ['Still owed', money(Number(r.amountDue) - Number(r.amountPaid))],
      ] },
      { title: 'Payments made', rows: r.payments.map((p): [string, string] => [
        `${day(p.paidAt)} · ${methodName(p.method)} · ref ${p.reference} · ${byId.get(p.financialAccountId) ?? 'Account'}`,
        money(Number(p.amount)),
      ]) },
    ],
    amountLabel: 'Amount paid',
    amount: Number(r.amountPaid),
    signatures: [
      { label: 'Sent by', name: names.get(last.paidByUid) || 'Staff member', role: 'Finance' },
      { label: 'Received by (name, signature and stamp)', name: null, role: r.payeeName },
    ],
    stamp: r.status === 'PAID' ? { label: 'Paid', caption: 'Posted', date: last.paidAt } : null,
  }
}

// ── Waived library fine ─────────────────────────────────────────────────────

export async function fineWaiverDocument(fineId: string, tz: string): Promise<RecordDocument> {
  const f = await prisma.libraryFine.findUnique({
    where: { id: fineId },
    include: {
      student: { select: { firstName: true, lastName: true, registrationNo: true } },
      staff: { select: { firstName: true, lastName: true } },
      waiverRequests: { where: { status: 'APPROVED', requestKind: 'WAIVER' }, orderBy: { reviewedAt: 'desc' }, take: 1 },
    },
  })
  if (!f) throw new FinancialError('NOT_FOUND', 404, 'That fine does not exist.')
  const request = f.waiverRequests[0]
  if (!request && f.status !== 'WAIVED') throw new FinancialError('STATE_CONFLICT', 409, 'Nothing has been waived on this fine.')
  const approvedByUid = request?.reviewedByUid ?? f.waivedByUid
  const approvedAt = request?.reviewedAt ?? f.waivedAt ?? f.createdAt
  const waived = request ? Number(request.approvedAmount ?? request.amount) : Number(f.amount) - Number(f.amountPaid)
  const names = await lookupNames([request?.requestedByUid, approvedByUid])
  const nameOf = (uid: string | null | undefined) => (uid ? names.get(uid) || 'Staff member' : null)
  const borrower = f.student ?? f.staff
  const number = f.fineNumber ?? f.id
  return {
    title: 'Library Fine Waiver',
    number,
    sections: [
      { title: 'Borrower', rows: [
        ['Name', borrower ? `${borrower.firstName} ${borrower.lastName}`.trim() : '—'],
        ['Borrower', f.student ? `Student${f.student.registrationNo ? ` · ${f.student.registrationNo}` : ''}` : 'Staff'],
      ] },
      { title: 'Fine', rows: [
        ['Fine no.', number],
        ['Book', f.bookTitle],
        ['Why it was charged', f.reason],
        ['Fine', money(Number(f.amount))],
        ['Paid in money', money(Number(f.amountPaid))],
      ] },
      { title: 'Waiver', rows: [
        ...(request ? [['Reason', request.reason], ['Asked for by', nameOf(request.requestedByUid) ?? '—']] as Array<[string, string]> : []),
        ['Approved by', `${nameOf(approvedByUid) ?? '—'} · ${fmtDate(approvedAt, 'long', tz)}`],
      ] },
    ],
    amountLabel: 'Amount waived (no money was received)',
    amount: waived,
    signatures: [
      { label: 'Approved by', name: nameOf(approvedByUid), role: 'Approver' },
      { label: 'Borrower', name: null, role: 'Signature' },
    ],
    stamp: { label: 'Waived', caption: 'Approved', date: approvedAt },
  }
}

// ── One way in for the routes ───────────────────────────────────────────────

const DOCUMENTS = {
  'payment-voucher': paymentVoucherDocument,
  'remittance-advice': remittanceAdviceDocument,
  'fine-waiver': fineWaiverDocument,
} as const

export async function generateFinanceDocument(kind: keyof typeof DOCUMENTS, id: string): Promise<{ pdf: Buffer; filename: string }> {
  const branding = await getPdfBranding()
  const data = await DOCUMENTS[kind](id, branding.timezone)
  return { pdf: buildRecordPdf(branding, data), filename: `${kind}-${data.number}.pdf` }
}
