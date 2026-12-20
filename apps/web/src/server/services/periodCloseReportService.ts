/**
 * apps/web/src/server/services/periodCloseReportService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-03 (Part 5 §4.18: period close report; checklist results, statements, approvers).
 * [PURPOSE]: The close report as a PDF: what the checklist found, the month's totals, each account's balances (the
 *   snapshot), what was accepted, and who closed it. Pure drawing from `periodCloseReport` data.
 */
import 'server-only'
import type { jsPDF } from 'jspdf'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { periodCloseReport } from '@/server/services/periodCloseService'
import {
  PDF_COLORS as C, createPdfDoc, drawDocumentFooters, drawDocumentTitle, drawLetterhead, drawSignatory, ellipsize,
  fmtDate, getPdfBranding, put, resolveStaffSignatory, sectionLabel, setFace, strokeColor, type PdfBranding, type PdfSignatory,
} from '@/server/services/pdfBranding'
import type { PeriodCloseReport } from '@shared/types/finance-period-close'

const PAGE_W = 210
const M_X = 15
const CW = PAGE_W - M_X * 2
const BOTTOM = 270

const STATUS_LABEL = { PASS: 'Passed', FAIL: 'Not passed', WARN: 'Note', NOT_APPLICABLE: 'Not in use' } as const

function room(doc: jsPDF, y: number, needed: number): number {
  if (y + needed <= BOTTOM) return y
  doc.addPage()
  return 16
}

const amount = (value: string): string => Number(value).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Pure drawing: the same data always gives the same page. */
export function buildPeriodClosePdf(b: PdfBranding, r: PeriodCloseReport, closer: PdfSignatory | null, now: Date = new Date()): Buffer {
  const doc = createPdfDoc()
  const tz = b.timezone
  let y = drawLetterhead(doc, b, { x: M_X, y: 14, w: CW })
  y = drawDocumentTitle(doc, PAGE_W / 2, y + 7, 'Period Close Report', `${r.period.startDate} to ${r.period.endDate}`) + 4

  const line = (top: number, left: string, right: string, bold = false, size = 8): number => {
    strokeColor(doc, C.border)
    doc.setLineWidth(0.15)
    doc.line(M_X, top, M_X + CW, top)
    setFace(doc, bold ? 'bodyBold' : 'body', size, bold ? C.ink : C.muted)
    put(doc, ellipsize(doc, left, CW - 40), M_X, top + 4.4)
    setFace(doc, 'bodyBold', size + 0.4, C.ink)
    put(doc, right, M_X + CW, top + 4.4, 'right')
    return top + 6.4
  }

  const state = r.period.status === 'CLOSED' ? 'Closed' : r.period.status === 'SOFT_CLOSED' ? 'Being closed (not final)' : 'Open (not final)'
  sectionLabel(doc, 'Month', M_X, y + 3)
  let top = y + 6
  top = line(top, 'State', state)
  top = line(top, 'Closed on', r.closedAt ? fmtDate(new Date(r.closedAt), 'long', tz) : 'Not closed')
  top = line(top, 'Debits and credits for the month', `${amount(r.totals.debits)} / ${amount(r.totals.credits)}`)
  top = line(top, 'Revenue less scholarships and waivers', amount(r.totals.revenue))
  top = line(top, 'Expenses', amount(r.totals.expenses))
  top = line(top, 'Surplus or deficit', amount(r.totals.result), true)
  y = top + 4

  if (r.checklist.length > 0) {
    y = room(doc, y, 20)
    sectionLabel(doc, 'Close checklist', M_X, y + 3)
    top = y + 6
    for (const item of r.checklist) {
      top = room(doc, top, 7)
      top = line(top, `${item.label}: ${item.detail}`, STATUS_LABEL[item.status], false, 7.4)
    }
    y = top + 4
  }

  if (r.acceptedUnpaid.length > 0 || r.overrideReason) {
    y = room(doc, y, 20)
    sectionLabel(doc, 'Accepted at the close', M_X, y + 3)
    top = y + 6
    for (const run of r.acceptedUnpaid) {
      top = room(doc, top, 7)
      top = line(top, `Payroll left unpaid: ${run.note}`, amount(run.toPay), false, 7.4)
    }
    if (r.overrideReason) top = line(top, `Closed by the person who prepared work in the month: ${r.overrideReason}`, '', false, 7.4)
    y = top + 4
  }

  if (r.snapshots.length > 0) {
    y = room(doc, y, 24)
    sectionLabel(doc, 'Balances by account (debit positive, credit negative)', M_X, y + 3)
    top = y + 6
    for (const row of r.snapshots) {
      top = room(doc, top, 7)
      strokeColor(doc, C.border)
      doc.setLineWidth(0.15)
      doc.line(M_X, top, M_X + CW, top)
      setFace(doc, 'body', 7.4, C.ink)
      put(doc, ellipsize(doc, `${row.code}  ${row.name}`, 78), M_X, top + 4.2)
      setFace(doc, 'body', 7.4, C.muted)
      put(doc, amount(row.openingBalance), M_X + 104, top + 4.2, 'right')
      put(doc, amount(row.debits), M_X + 128, top + 4.2, 'right')
      put(doc, amount(row.credits), M_X + 152, top + 4.2, 'right')
      setFace(doc, 'bodyBold', 7.6, C.ink)
      put(doc, amount(row.closingBalance), M_X + CW, top + 4.2, 'right')
      top += 6
    }
    doc.line(M_X, top, M_X + CW, top)
    setFace(doc, 'body', 6.8, C.muted)
    put(doc, 'Opening, debits, credits, closing', M_X + CW, top + 4, 'right')
    y = top + 8
  }

  y = room(doc, y, 50)
  sectionLabel(doc, 'Closed by', M_X, y + 3)
  drawSignatory(doc, {
    x: M_X, y: y + 5, w: (CW - 10) / 2,
    sig: { name: closer?.name ?? null, title: r.closedAt ? `High Rank · ${fmtDate(new Date(r.closedAt), 'long', tz)}` : 'Signature', unit: null },
    org: b.schoolName, space: 14,
  })
  drawDocumentFooters(doc, {
    x: M_X, w: CW, y: 282, note: `Generated on ${fmtDate(now, 'long', tz)}. This is a computer-generated document.`,
    reference: `PERIOD-${r.period.startDate}`,
  })
  return Buffer.from(doc.output('arraybuffer'))
}

export async function generatePeriodCloseReport(periodId: string): Promise<{ pdf: Buffer; filename: string }> {
  const report = await periodCloseReport(periodId)
  if (report.period.status === 'OPEN') {
    throw new FinancialError('STATE_CONFLICT', 409, 'The close report is printed once the month is being closed or closed.')
  }
  const [branding, closer] = await Promise.all([getPdfBranding(), resolveStaffSignatory(report.closedBy)])
  return { pdf: buildPeriodClosePdf(branding, report, closer), filename: `period-close-${report.period.startDate}.pdf` }
}
