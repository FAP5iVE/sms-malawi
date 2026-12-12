/**
 * apps/web/src/server/services/refundVoucherService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-07 (Part 4 §4.2: printable refund voucher; Part 5 §4.5).
 * [PURPOSE]: The paper a student's family signs when a refund is handed over: who, how much, from which account, who asked,
 *   who approved, who paid. Drawn on demand with the same letterhead and stamp as receipts, so nothing new is stored.
 *   Only a refund that is approved or paid has a voucher; a refund still waiting for approval has nothing to sign yet.
 */

import 'server-only'
import type { jsPDF } from 'jspdf'
import { prisma } from '@/lib/prisma'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import { lookupNames } from '@/server/services/approvals/helpers'
import {
  PDF_COLORS as C, amountInWords, createPdfDoc, drawDocumentFooters, drawDocumentTitle, drawLetterhead, drawSignatory,
  drawStamp, ellipsize, fmtDate, getPdfBranding, money, put, sectionLabel, setFace, strokeColor,
  type PdfBranding,
} from '@/server/services/pdfBranding'

const PAGE_W = 210
const M_X = 15
const CW = PAGE_W - M_X * 2

export interface RefundVoucherData {
  refundNumber: string
  status: 'APPROVED' | 'PAID'
  studentName: string
  registrationNo: string
  amount: number
  methodLabel: string
  accountName: string
  reference: string | null
  reason: string
  requestedBy: string
  requestedAt: Date
  approvedBy: string
  approvedAt: Date | null
  paidBy: string | null
  paidAt: Date | null
}

function facts(doc: jsPDF, y: number, title: string, rows: Array<[string, string]>): number {
  sectionLabel(doc, title, M_X, y + 3)
  const rowH = 6.6
  const top0 = y + 6
  strokeColor(doc, C.border)
  doc.setLineWidth(0.15)
  rows.forEach(([label, value], i) => {
    const top = top0 + i * rowH
    doc.line(M_X, top, M_X + CW, top)
    const ty = top + rowH / 2 + 1
    setFace(doc, 'body', 7.8, C.muted)
    put(doc, label, M_X, ty)
    setFace(doc, 'bodyBold', 8.6, C.ink)
    put(doc, ellipsize(doc, value || '—', CW - doc.getTextWidth(label) - 4), M_X + CW, ty, 'right')
  })
  const bottom = top0 + rows.length * rowH
  doc.line(M_X, bottom, M_X + CW, bottom)
  return bottom
}

/** Pure drawing: the same data always gives the same page. */
export function buildRefundVoucherPdf(b: PdfBranding, d: RefundVoucherData): Buffer {
  const doc = createPdfDoc()
  const tz = b.timezone
  let y = drawLetterhead(doc, b, { x: M_X, y: 14, w: CW })
  y = drawDocumentTitle(doc, PAGE_W / 2, y + 7, 'Refund Voucher', d.refundNumber) + 4

  y = facts(doc, y, 'Student', [['Name', d.studentName], ['Reg. no.', d.registrationNo]]) + 7
  y = facts(doc, y, 'Refund', [
    ['Refund no.', d.refundNumber],
    ['Paid by', d.methodLabel],
    ['From account', d.accountName],
    ['Reference', d.reference ?? (d.status === 'PAID' ? '—' : 'Given when paid')],
    ['Reason', d.reason],
  ]) + 7

  sectionLabel(doc, 'Amount refunded', M_X, y + 3, C.info)
  setFace(doc, 'headingBold', 27, C.info)
  put(doc, money(d.amount), M_X, y + 14.6)
  setFace(doc, 'body', 7.4, C.muted)
  put(doc, ellipsize(doc, amountInWords(d.amount), CW), M_X, y + 20)
  y += 30

  const when = (x: Date | null) => (x ? fmtDate(x, 'long', tz) : '—')
  y = facts(doc, y, 'Who did what', [
    ['Asked for by', `${d.requestedBy} · ${when(d.requestedAt)}`],
    ['Approved by', `${d.approvedBy} · ${when(d.approvedAt)}`],
    ['Paid by', d.paidBy ? `${d.paidBy} · ${when(d.paidAt)}` : 'Not paid yet'],
  ]) + 9

  const col = (CW - 10) / 2
  sectionLabel(doc, 'Paid out by', M_X, y)
  drawSignatory(doc, { x: M_X, y: y + 2, w: col, sig: { name: d.paidBy, title: 'Finance', unit: null }, org: b.schoolName, space: 14 })
  sectionLabel(doc, 'Received by (name and signature)', M_X + col + 10, y)
  drawSignatory(doc, { x: M_X + col + 10, y: y + 2, w: col, sig: { name: null, title: 'Parent / guardian', unit: null }, org: b.schoolName, space: 14 })
  if (d.status === 'PAID') {
    drawStamp(doc, {
      cx: M_X + CW - 19, cy: y + 52, r: 15, schoolName: b.schoolName, place: b.place,
      label: 'Paid', date: fmtDate(d.paidAt ?? new Date(), 'short', tz), caption: 'Validated', color: C.teal,
    })
  }
  drawDocumentFooters(doc, {
    x: M_X, w: CW, y: 282, note: `Generated on ${fmtDate(new Date(), 'long', tz)}. This is a computer-generated document.`, reference: d.refundNumber,
  })
  return Buffer.from(doc.output('arraybuffer'))
}

export async function refundVoucherData(refundId: string): Promise<RefundVoucherData> {
  const r = await prisma.refund.findUnique({
    where: { id: refundId },
    include: {
      student: { select: { firstName: true, lastName: true, registrationNo: true } },
      financialAccount: { select: { displayName: true } },
    },
  })
  if (!r) throw new FinancialError('NOT_FOUND', 404, 'That refund does not exist.')
  if (r.status !== 'APPROVED' && r.status !== 'PAID') {
    throw new FinancialError('STATE_CONFLICT', 409, 'A voucher is printed once the refund is approved.')
  }
  const names = await lookupNames([r.requestedByUid, r.approvedByUid, r.paidByUid])
  const nameOf = (uid: string | null) => (uid ? names.get(uid) || 'Staff member' : null)
  return {
    refundNumber: r.refundNumber,
    status: r.status,
    studentName: `${r.student.firstName} ${r.student.lastName}`.trim(),
    registrationNo: r.student.registrationNo ?? '',
    amount: Number(r.amount),
    methodLabel: (PAYMENT_METHOD_LABELS as Record<string, string>)[r.method] ?? r.method,
    accountName: r.financialAccount.displayName,
    reference: r.reference,
    reason: r.reason,
    requestedBy: nameOf(r.requestedByUid) ?? 'Staff member',
    requestedAt: r.requestedAt,
    approvedBy: nameOf(r.approvedByUid) ?? 'Staff member',
    approvedAt: r.approvedAt,
    paidBy: nameOf(r.paidByUid),
    paidAt: r.paidAt,
  }
}

export async function generateRefundVoucher(refundId: string): Promise<{ pdf: Buffer; filename: string }> {
  const [b, data] = await Promise.all([getPdfBranding(), refundVoucherData(refundId)])
  return { pdf: buildRefundVoucherPdf(b, data), filename: `refund-voucher-${data.refundNumber}.pdf` }
}
