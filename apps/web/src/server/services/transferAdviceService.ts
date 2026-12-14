/**
 * apps/web/src/server/services/transferAdviceService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-01 (Part 5 §4.18: transfer advice TRF-YYYY-00000 with from/to, amount, fee and
 *   references, on the school letterhead with number, date, preparer and state).
 * [PURPOSE]: The paper that goes with money moved between the school's own accounts. Drawn on demand, so nothing new is
 *   stored. A transfer that is still waiting for approval, was rejected or was withdrawn has no advice: nothing was
 *   authorised. Account numbers are only ever the masked form.
 */

import 'server-only'
import type { jsPDF } from 'jspdf'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { getTransfer, type AccountTransferView } from '@/server/services/accountTransferService'
import {
  PDF_COLORS as C, amountInWords, createPdfDoc, drawDocumentFooters, drawDocumentTitle, drawLetterhead, drawSignatory,
  drawStamp, ellipsize, fmtDate, getPdfBranding, money, put, sectionLabel, setFace, strokeColor,
  type PdfBranding,
} from '@/server/services/pdfBranding'

const PAGE_W = 210
const M_X = 15
const CW = PAGE_W - M_X * 2

const STATE_LABEL: Partial<Record<AccountTransferView['status'], string>> = {
  APPROVED: 'Approved, money not yet sent',
  IN_TRANSIT: 'Sent, not yet received',
  COMPLETED: 'Completed',
  REVERSED: 'Reversed',
}

const KIND_LABEL: Record<AccountTransferView['kind'], string> = {
  SETTLEMENT: 'Settlement to the bank',
  CASH_DEPOSIT: 'Cash deposit',
  CASH_WITHDRAWAL: 'Cash withdrawal',
  FUNDING: 'Transfer between accounts',
  CHEQUE_CLEARING: 'Cleared cheques',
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
    const room = CW - doc.getTextWidth(label) - 4
    setFace(doc, 'bodyBold', 8.6, C.ink)
    put(doc, ellipsize(doc, value || '—', room), M_X + CW, ty, 'right')
  })
  const bottom = top0 + rows.length * rowH
  doc.line(M_X, bottom, M_X + CW, bottom)
  return bottom
}

const accountLine = (a: AccountTransferView['from']) => [a.displayName, a.accountNumberMasked].filter(Boolean).join(' · ')

/** Pure drawing: the same data always gives the same page. */
export function buildTransferAdvicePdf(b: PdfBranding, t: AccountTransferView, now: Date = new Date()): Buffer {
  const doc = createPdfDoc()
  const tz = b.timezone
  const day = (value: string | Date | null) => (value ? fmtDate(new Date(value), 'long', tz) : '—')

  let y = drawLetterhead(doc, b, { x: M_X, y: 14, w: CW })
  y = drawDocumentTitle(doc, PAGE_W / 2, y + 7, 'Transfer Advice', t.transferNumber) + 4

  y = facts(doc, y, 'Accounts', [['From', accountLine(t.from)], ['To', accountLine(t.to)]]) + 7
  y = facts(doc, y, 'Transfer', [
    ['Transfer no.', t.transferNumber],
    ['Kind', KIND_LABEL[t.kind]],
    ['State', STATE_LABEL[t.status] ?? t.status],
    ['Date sent', t.sentDate ? day(`${t.sentDate}T12:00:00Z`) : 'Not sent yet'],
    ['Date received', t.receivedDate ? day(`${t.receivedDate}T12:00:00Z`) : 'Not received yet'],
    ['Reference when sent', t.sentReference ?? '—'],
    ['Reference when received', t.receivedReference ?? '—'],
    ...(t.note ? [['Note', t.note] as [string, string]] : []),
  ]) + 7

  sectionLabel(doc, 'Amount sent', M_X, y + 3, C.info)
  setFace(doc, 'headingBold', 27, C.info)
  put(doc, money(Number(t.amountSent)), M_X, y + 14.6)
  setFace(doc, 'body', 7.4, C.muted)
  put(doc, ellipsize(doc, amountInWords(Number(t.amountSent)), CW), M_X, y + 20)
  y += 26

  y = facts(doc, y, 'Charges', [
    t.feeAmount === null ? ['Expected charge', money(Number(t.expectedFeeAmount))] : ['Charge taken', money(Number(t.feeAmount))],
    ['Amount received', t.amountReceived === null ? 'Not received yet' : money(Number(t.amountReceived))],
  ]) + 7

  y = facts(doc, y, 'Who did what', [
    ['Prepared by', `${t.initiatedByName ?? 'Staff member'} · ${day(t.initiatedAt)}`],
    ['Approved by', t.approvedByName ? `${t.approvedByName} · ${day(t.approvedAt)}` : 'No approval needed at this amount'],
    ...(t.status === 'REVERSED'
      ? [['Reversed by', `${t.reversedByName ?? 'Staff member'} · ${day(t.reversedAt)}`] as [string, string], ['Why reversed', t.reversalReason ?? '—'] as [string, string]]
      : []),
  ]) + 9

  const col = (CW - 10) / 2
  sectionLabel(doc, 'Prepared by', M_X, y)
  drawSignatory(doc, { x: M_X, y: y + 2, w: col, sig: { name: t.initiatedByName, title: 'Finance', unit: null }, org: b.schoolName, space: 14 })
  sectionLabel(doc, 'Authorised by', M_X + col + 10, y)
  drawSignatory(doc, { x: M_X + col + 10, y: y + 2, w: col, sig: { name: t.approvedByName, title: 'Signature', unit: null }, org: b.schoolName, space: 14 })

  if (t.status === 'COMPLETED' || t.status === 'REVERSED') {
    const done = t.status === 'COMPLETED'
    drawStamp(doc, {
      cx: M_X + CW - 19, cy: y + 36, r: 15, schoolName: b.schoolName, place: b.place,
      label: done ? 'Completed' : 'Reversed',
      date: fmtDate(done ? new Date(`${t.receivedDate ?? t.sentDate}T12:00:00Z`) : new Date(t.reversedAt ?? now), 'short', tz),
      caption: done ? 'Posted' : 'Undone', color: done ? C.teal : C.danger,
    })
  }
  drawDocumentFooters(doc, {
    x: M_X, w: CW, y: 282, note: `Generated on ${fmtDate(now, 'long', tz)}. This is a computer-generated document.`, reference: t.transferNumber,
  })
  return Buffer.from(doc.output('arraybuffer'))
}

export async function generateTransferAdvice(transferId: string): Promise<{ pdf: Buffer; filename: string }> {
  const transfer = await getTransfer(transferId)
  if (!STATE_LABEL[transfer.status]) {
    throw new FinancialError('STATE_CONFLICT', 409, 'A transfer advice is printed once the transfer is approved.')
  }
  const branding = await getPdfBranding()
  return { pdf: buildTransferAdvicePdf(branding, transfer), filename: `transfer-advice-${transfer.transferNumber}.pdf` }
}
