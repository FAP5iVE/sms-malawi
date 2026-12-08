/**
 * apps/web/src/server/services/loanStatementPdf.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-07 (Part 5 §4.11: "statement PDF").
 * [PURPOSE]: A staff loan's statement as a PDF: the loan, what was paid out, every repayment (date, where it came from,
 *   principal, interest, balance after, reversed or not) and what is still owed. Built from `staffLoanService.statement`
 *   with the school's letterhead; nothing is stored, the file is made when asked for.
 */
import 'server-only'
import { createPdfDoc, drawDocumentTitle, drawLetterhead, fig, fmtDate, getPdfBranding, money, PDF_COLORS as C, put, setFace, strokeColor } from '@/server/services/pdfBranding'
import { statement } from '@/server/services/staffLoanService'

const PAGE_W = 210
const M_X = 16
const CW = PAGE_W - 2 * M_X

const SOURCE_LABEL: Record<string, string> = {
  PAYROLL: 'Payroll', MANUAL: 'Paid in', SETTLEMENT: 'Earlier repayments', WRITE_OFF: 'Written off',
}

export async function buildLoanStatementPdf(loanId: string): Promise<{ buffer: Buffer; filename: string }> {
  const { loan, outstanding } = await statement(loanId)
  const staff = await (await import('@/lib/prisma')).prisma.staffProfile.findUnique({
    where: { id: loan.staffId }, select: { firstName: true, lastName: true, employeeNo: true },
  })
  const b = await getPdfBranding()
  const doc = createPdfDoc()
  let y = drawLetterhead(doc, b, { x: M_X, y: 14, w: CW })
  y = drawDocumentTitle(doc, PAGE_W / 2, y + 7, 'Staff loan statement', staff ? `${staff.firstName} ${staff.lastName}` : undefined) + 4

  const facts: Array<[string, string]> = [
    ['Employee number', staff?.employeeNo ?? '—'],
    ['Amount lent', money(Number(loan.amount))],
    ['Interest agreed', money(Number(loan.interestAmount))],
    ['Monthly deduction', money(Number(loan.monthlyDeduction))],
    ['Paid out', loan.disbursement ? `${fmtDate(loan.disbursement.paidAt, 'short')} · ${loan.disbursement.reference}` : 'Not paid out through a recorded payment'],
    ['Status', loan.status],
    ['Principal still owed', money(Number(outstanding.principal))],
    ['Interest still owed', money(Number(outstanding.interest))],
    ['Total still owed', money(Number(outstanding.total))],
  ]
  strokeColor(doc, C.border)
  doc.setLineWidth(0.15)
  facts.forEach(([label, value], i) => {
    const top = y + i * 6.6
    doc.line(M_X, top, M_X + CW, top)
    setFace(doc, 'body', 7.8, C.muted)
    put(doc, label, M_X, top + 4.4)
    setFace(doc, 'bodyBold', 8.6, C.ink)
    put(doc, value, M_X + CW, top + 4.4, 'right')
  })
  y += facts.length * 6.6 + 8

  const cols = { date: M_X, source: M_X + 28, principal: M_X + 104, interest: M_X + 132, balance: M_X + CW }
  const header = () => {
    setFace(doc, 'bodyBold', 7.4, C.muted)
    put(doc, 'Date', cols.date, y)
    put(doc, 'Source', cols.source, y)
    put(doc, 'Principal', cols.principal, y, 'right')
    put(doc, 'Interest', cols.interest, y, 'right')
    put(doc, 'Balance after', cols.balance, y, 'right')
    y += 2
    doc.line(M_X, y, M_X + CW, y)
    y += 4.6
  }
  header()
  if (loan.repayments.length === 0) {
    setFace(doc, 'body', 8.4, C.muted)
    put(doc, 'Nothing has been paid back yet.', M_X, y)
  }
  for (const r of loan.repayments) {
    if (y > 280) { doc.addPage(); y = 20; header() }
    setFace(doc, 'body', 8.2, r.reversedAt ? C.muted : C.ink)
    put(doc, fmtDate(r.repaidAt, 'short'), cols.date, y)
    put(doc, `${SOURCE_LABEL[r.source] ?? r.source}${r.reversedAt ? ' (reversed)' : ''}`, cols.source, y)
    put(doc, fig(Number(r.principalPortion)), cols.principal, y, 'right')
    put(doc, fig(Number(r.interestPortion)), cols.interest, y, 'right')
    put(doc, fig(Number(r.balanceAfter)), cols.balance, y, 'right')
    y += 5.4
  }
  const buffer = Buffer.from(doc.output('arraybuffer'))
  return { buffer, filename: `loan-statement-${loanId.slice(-8)}.pdf` }
}
