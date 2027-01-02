/**
 * apps/web/src/server/services/tablePdfService.ts
 *
 * One table on the school letterhead, as many A4 pages as it needs, with the column headings repeated.
 * A column holding numbers is money and is set to the right.
 */

import 'server-only'
import {
  PDF_COLORS as C, createPdfDoc, drawDocumentFooters, drawDocumentTitle, drawLetterhead, ellipsize, fmtDate, put, setFace,
  strokeColor, type PdfBranding,
} from '@/server/services/pdfBranding'
import type { ReportTable } from '@/server/services/statementTables'

const M_X = 12
const ROW = 6

const figure = (value: number) => value.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Text columns share the room left over by the money columns, by how long their longest entry is. */
function widths(table: ReportTable, numeric: boolean[], room: number): number[] {
  const longest = table.columns.map((name, i) => Math.max(name.length, ...table.rows.map((r) => {
    const v = r[i] ?? ''
    return typeof v === 'number' ? figure(v).length : v.length
  })))
  const weights = longest.map((n, i) => (numeric[i] ? Math.max(n, 12) : Math.min(Math.max(n, 7), 38)))
  const total = weights.reduce((a, b) => a + b, 0)
  return weights.map((w) => (w / total) * room)
}

export function buildTablePdf(b: PdfBranding, table: ReportTable, subtitle: string, now: Date = new Date()): Buffer {
  const doc = createPdfDoc()
  const pageW = 210
  const room = pageW - M_X * 2
  const numeric = table.columns.map((_, i) => table.rows.some((r) => typeof r[i] === 'number'))
  const column = widths(table, numeric, room)

  let y = drawLetterhead(doc, b, { x: M_X, y: 12, w: room })
  y = drawDocumentTitle(doc, pageW / 2, y + 7, table.title, subtitle) + 5

  const line = () => {
    strokeColor(doc, C.border)
    doc.setLineWidth(0.15)
    doc.line(M_X, y, M_X + room, y)
  }
  const draw = (cells: Array<string | number>, face: 'body' | 'bodyBold', color: typeof C.ink | typeof C.muted) => {
    let x = M_X
    cells.forEach((cell, i) => {
      setFace(doc, face, 7.4, color)
      const text = ellipsize(doc, typeof cell === 'number' ? figure(cell) : cell, column[i]! - 2)
      if (numeric[i]) put(doc, text, x + column[i]! - 1, y + 4, 'right')
      else put(doc, text, x + 1, y + 4)
      x += column[i]!
    })
    y += ROW
    line()
  }
  const header = () => {
    line()
    draw(table.columns, 'bodyBold', C.muted)
  }

  header()
  for (const row of table.rows) {
    if (y + ROW > 274) {
      doc.addPage()
      y = 14
      header()
    }
    draw(row, row.includes('Total') ? 'bodyBold' : 'body', C.ink)
  }
  if (table.rows.length === 0) {
    setFace(doc, 'body', 8, C.muted)
    put(doc, 'Nothing to show for this period.', M_X, y + 5)
  }

  drawDocumentFooters(doc, {
    x: M_X, w: room, y: 282, note: `Generated on ${fmtDate(now, 'long', b.timezone)}. This is a computer-generated document.`, reference: table.title,
  })
  return Buffer.from(doc.output('arraybuffer'))
}
