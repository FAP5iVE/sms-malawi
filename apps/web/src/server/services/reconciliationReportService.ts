/**
 * apps/web/src/server/services/reconciliationReportService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-03 (Part 5 §4.12 and §4.18: reconciliation report REC-YYYY-000 on the school letterhead with
 *   number, date, preparer and approver).
 * [PURPOSE]: The paper that goes with a signed-off bank reconciliation. Drawn on demand from the figures saved when it was sent,
 *   so it reads the same every time. A reconciliation that was rejected or withdrawn has no report: nothing was approved. One that
 *   is still with High Rank is printed marked "Waiting for approval". The items listed are capped; the totals never are.
 */
import 'server-only'
import type { jsPDF } from 'jspdf'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { getReconciliation, type ReconciliationView } from '@/server/services/reconciliationSignOffService'
import { reconcilingItems, type MovementView, type StatementLineView } from '@/server/services/reconciliationService'
import {
  PDF_COLORS as C, createPdfDoc, drawDocumentFooters, drawDocumentTitle, drawLetterhead, drawSignatory, drawStamp, ellipsize,
  fmtDate, getPdfBranding, money, put, sectionLabel, setFace, strokeColor, type PdfBranding,
} from '@/server/services/pdfBranding'

const PAGE_W = 210
const M_X = 15
const CW = PAGE_W - M_X * 2
const ITEM_CAP = 25
const BOTTOM = 270

const STATE_LABEL: Partial<Record<ReconciliationView['status'], string>> = {
  IN_REVIEW: 'Waiting for approval',
  LOCKED: 'Approved and locked',
  REOPENED: 'Reopened after approval',
}

export interface ReportItems {
  outstanding: MovementView[]
  excluded: StatementLineView[]
  booked: StatementLineView[]
}

type Row = [label: string, value: string, bold?: boolean]

/** A page break when the next block would run into the footer. Returns the new y. */
function room(doc: jsPDF, y: number, needed: number): number {
  if (y + needed <= BOTTOM) return y
  doc.addPage()
  return 16
}

function table(doc: jsPDF, y: number, title: string, rows: Row[]): number {
  y = room(doc, y, 6 + rows.length * 6.4 + 4)
  sectionLabel(doc, title, M_X, y + 3)
  const rowH = 6.4
  const top0 = y + 6
  strokeColor(doc, C.border)
  doc.setLineWidth(0.15)
  rows.forEach(([label, value, bold], i) => {
    const top = top0 + i * rowH
    doc.line(M_X, top, M_X + CW, top)
    const ty = top + rowH / 2 + 1
    setFace(doc, bold ? 'bodyBold' : 'body', 8, bold ? C.ink : C.muted)
    put(doc, ellipsize(doc, label, CW - 40), M_X, ty)
    setFace(doc, 'bodyBold', 8.6, C.ink)
    put(doc, value, M_X + CW, ty, 'right')
  })
  const bottom = top0 + rows.length * rowH
  doc.line(M_X, bottom, M_X + CW, bottom)
  return bottom
}

function itemList(doc: jsPDF, y: number, title: string, items: Array<{ text: string; amount: string }>, total: number): number {
  if (total === 0) return y
  const shown = items.slice(0, ITEM_CAP)
  y = room(doc, y, 6 + Math.min(shown.length, 6) * 6 + 4)
  sectionLabel(doc, title, M_X, y + 3)
  let top = y + 6
  strokeColor(doc, C.border)
  doc.setLineWidth(0.15)
  for (const item of shown) {
    if (top + 6 > BOTTOM) {
      doc.addPage()
      top = 16
    }
    doc.line(M_X, top, M_X + CW, top)
    setFace(doc, 'body', 7.6, C.ink)
    put(doc, ellipsize(doc, item.text, CW - 34), M_X, top + 4.2)
    setFace(doc, 'bodyBold', 7.8, C.ink)
    put(doc, item.amount, M_X + CW, top + 4.2, 'right')
    top += 6
  }
  doc.line(M_X, top, M_X + CW, top)
  if (total > shown.length) {
    setFace(doc, 'body', 7.2, C.muted)
    put(doc, `and ${total - shown.length} more, in the system`, M_X, top + 4.2)
    top += 6
  }
  return top
}

const day = (value: string) => value.slice(0, 10).split('-').reverse().join('/')
const mw = (value: string | number) => money(Number(value))

/** Pure drawing: the same data always gives the same page. */
export function buildReconciliationPdf(b: PdfBranding, r: ReconciliationView, items: ReportItems, now: Date = new Date()): Buffer {
  const doc = createPdfDoc()
  const tz = b.timezone
  const long = (value: string | null) => (value ? fmtDate(new Date(value), 'long', tz) : '—')
  const s = r.summary

  let y = drawLetterhead(doc, b, { x: M_X, y: 14, w: CW })
  y = drawDocumentTitle(doc, PAGE_W / 2, y + 7, 'Bank Reconciliation', r.reconciliationNumber) + 4

  y = table(doc, y, 'Statement', [
    ['Account', [r.accountName, r.accountNumberMasked].filter(Boolean).join(' · ')],
    ['Statement period', `${day(r.periodStart)} to ${day(r.periodEnd)}`],
    ['File', r.fileName],
    ['State', STATE_LABEL[r.status] ?? r.status],
  ]) + 7

  y = table(doc, y, 'Statement side', [
    ['Balance on the statement', mw(s.statementBalance)],
    ['Add: deposits recorded, not on the statement yet', mw(s.depositsNotOnStatement)],
    ['Less: payments recorded, not on the statement yet', mw(s.paymentsNotOnStatement)],
    ['Statement side, adjusted', mw(Number(s.statementBalance) + Number(s.depositsNotOnStatement) - Number(s.paymentsNotOnStatement)), true],
  ]) + 6

  y = table(doc, y, 'Books side', [
    ['Balance in the books', mw(s.bookBalance)],
    ['Add: money in on the statement, not recorded', mw(s.unrecordedIn)],
    ['Less: money out on the statement, not recorded', mw(s.unrecordedOut)],
    ['Excluded lines, net', mw(s.excludedNet)],
    ['Recorded after the statement ended, net', mw(s.recordedLaterNet)],
    ['Books side, adjusted', mw(Number(s.bookBalance) + Number(s.unrecordedIn) - Number(s.unrecordedOut) + Number(s.excludedNet) + Number(s.recordedLaterNet)), true],
  ]) + 6

  const diff = Number(r.adjustedDifference)
  y = table(doc, y, 'Result', [
    ['Difference found when it was sent', mw(diff), true],
    ...(diff !== 0
      ? [
        ['Reason given', r.differenceReason ?? '—'] as Row,
        ['Written off to Reconciliation Differences', r.differenceWrittenOff ? 'Yes, on approval' : 'Not yet'] as Row,
      ]
      : [['Statement and books', 'Agree'] as Row]),
  ]) + 6

  y = itemList(doc, y, 'Recorded, not on the statement yet', items.outstanding.map((m) => ({
    text: `${day(m.date)}  ${m.transactionNumber}  ${m.label}${m.who ? `, ${m.who}` : ''}  (${m.direction === 'IN' ? 'in' : 'out'})`,
    amount: mw(m.remaining),
  })), items.outstanding.length) + (items.outstanding.length ? 6 : 0)
  y = itemList(doc, y, 'Booked from the statement', items.booked.map((l) => ({
    text: `${day(l.lineDate)}  ${l.booked?.kind === 'BANK_CHARGE' ? 'Bank charge' : 'Money in, not yet identified'}: ${l.description || 'No description'}`,
    amount: mw(Number(l.credit) > 0 ? l.credit : l.debit),
  })), items.booked.length) + (items.booked.length ? 6 : 0)
  y = itemList(doc, y, 'Excluded from the statement', items.excluded.map((l) => ({
    text: `${day(l.lineDate)}  ${l.description || 'No description'}  (${l.excludeReason ?? 'no reason'})`,
    amount: mw(Number(l.credit) > 0 ? l.credit : l.debit),
  })), items.excluded.length) + (items.excluded.length ? 6 : 0)

  y = room(doc, y, 52)
  const col = (CW - 10) / 2
  sectionLabel(doc, 'Prepared by', M_X, y + 3)
  drawSignatory(doc, { x: M_X, y: y + 5, w: col, sig: { name: r.preparedByName, title: `Finance · ${long(r.preparedAt)}`, unit: null }, org: b.schoolName, space: 14 })
  sectionLabel(doc, 'Approved by', M_X + col + 10, y + 3)
  drawSignatory(doc, {
    x: M_X + col + 10, y: y + 5, w: col,
    sig: { name: r.reviewedByName, title: r.reviewedAt ? `High Rank · ${long(r.reviewedAt)}` : 'Signature', unit: null }, org: b.schoolName, space: 14,
  })
  if (r.status === 'LOCKED') {
    drawStamp(doc, {
      cx: M_X + CW - 19, cy: y + 40, r: 15, schoolName: b.schoolName, place: b.place, label: 'Approved',
      date: fmtDate(new Date(r.lockedAt ?? now), 'short', tz), caption: 'Locked', color: C.teal,
    })
  }
  drawDocumentFooters(doc, {
    x: M_X, w: CW, y: 282, note: `Generated on ${fmtDate(now, 'long', tz)}. This is a computer-generated document.`, reference: r.reconciliationNumber,
  })
  return Buffer.from(doc.output('arraybuffer'))
}

export async function generateReconciliationReport(id: string): Promise<{ pdf: Buffer; filename: string }> {
  const reconciliation = await getReconciliation(id)
  if (!STATE_LABEL[reconciliation.status]) {
    throw new FinancialError('STATE_CONFLICT', 409, 'A reconciliation report is printed once the reconciliation is sent for approval, and not after it was rejected or withdrawn.')
  }
  const [branding, items] = await Promise.all([getPdfBranding(), reconcilingItems(reconciliation.statementImportId)])
  return {
    pdf: buildReconciliationPdf(branding, reconciliation, items),
    filename: `bank-reconciliation-${reconciliation.reconciliationNumber}.pdf`,
  }
}
