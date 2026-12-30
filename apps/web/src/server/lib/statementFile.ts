/**
 * apps/web/src/server/lib/statementFile.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-02 (Part 4 §11.2; UQ-26; A1-§10F, A2-MC-01).
 * [PURPOSE]: Reading a bank or mobile-money statement (CSV or XLSX) into lines, with no database: which row holds the
 *   headings, what each date and amount says, the hash of each line, and whether the lines add up from the opening
 *   balance to the closing one.
 * [WHY NEW]: pure parsing with many small rules. Kept apart from reconciliationService.ts so it can be tested on its own.
 *
 * Money is counted in whole tambala (integers) here, so no sum is ever a floating-point one.
 * The library's own CSV conversion is switched off: it turns "000123456789012345" into a number (losing digits) and
 * reads dates in the server's time zone.
 */
import 'server-only'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import ExcelJS from 'exceljs'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import type { StatementColumnMapping, StatementDateOrder } from '@shared/schemas/finance'

export type StatementFileFormat = 'CSV' | 'XLSX'

export const STATEMENT_MAX_BYTES = 4 * 1024 * 1024
export const STATEMENT_MAX_ROWS = 5000
const HEADER_SEARCH_ROWS = 30
const PREVIEW_ROWS = 5

export const STATEMENT_MIME: Record<StatementFileFormat, string> = {
  CSV: 'text/csv',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

export interface ParsedStatementLine {
  /** The row of the file, counting from 1, so a person can find it. */
  lineNumber: number
  lineDate: string
  description: string
  reference: string | null
  referenceNormalized: string | null
  /** Money out of the account, two decimals. */
  debit: string
  /** Money into the account, two decimals. */
  credit: string
  runningBalance: string | null
  lineHash: string
}

export interface ParsedStatement {
  lines: ParsedStatementLine[]
  /** Rows that carry no movement: headings, totals, blank rows. Said on screen so nothing disappears quietly. */
  skippedRows: number
  moneyIn: string
  moneyOut: string
}

const invalid = (message: string, details?: unknown) => new FinancialError('VALIDATION_ERROR', 422, message, details)

/** Which kind of file this is, from its name and its first bytes. What the browser claims is not used. */
export function statementFormatOf(fileName: string, buffer: Buffer): StatementFileFormat {
  if (buffer.length === 0) throw invalid('The file is empty.')
  if (buffer.length > STATEMENT_MAX_BYTES) throw invalid('The file is larger than 4 MB.')
  const name = fileName.trim().toLowerCase()
  const zipped = buffer[0] === 0x50 && buffer[1] === 0x4b
  if (name.endsWith('.xlsx')) {
    if (!zipped) throw invalid('This file is named .xlsx but is not an Excel workbook. Download the statement again.')
    return 'XLSX'
  }
  if (name.endsWith('.csv')) {
    if (zipped || buffer.includes(0)) throw invalid('This file is named .csv but is not a text file. Download the statement again.')
    return 'CSV'
  }
  throw invalid('Choose a CSV or XLSX statement file. Ask the bank or provider for one of these.')
}

/** The separator that appears most often outside quotes in the first lines. */
export function detectDelimiter(text: string): ',' | ';' | '\t' {
  const counts = { ',': 0, ';': 0, '\t': 0 }
  let quoted = false
  let lines = 0
  for (const char of text) {
    if (char === '"') quoted = !quoted
    else if (!quoted && (char === ',' || char === ';' || char === '\t')) counts[char] += 1
    else if (!quoted && char === '\n') {
      lines += 1
      if (lines >= 15) break
    }
  }
  if (counts[';'] > counts[','] && counts[';'] >= counts['\t']) return ';'
  if (counts['\t'] > counts[','] && counts['\t'] > counts[';']) return '\t'
  return ','
}

function decodeText(buffer: Buffer): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    text = buffer.toString('latin1')
  }
  return text.replace(/^﻿/, '')
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return ''
    const tambala = value * 100
    // A spreadsheet stores 1234.1 as 1234.0999999999999; anything that close to two decimals is two decimals.
    return Math.abs(tambala - Math.round(tambala)) < 1e-6 ? String(Math.round(tambala) / 100) : String(value)
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    const cell = value as { result?: unknown; richText?: Array<{ text?: string }>; text?: unknown }
    if (Array.isArray(cell.richText)) return cell.richText.map((part) => part.text ?? '').join('').trim()
    if (cell.result !== undefined) return cellText(cell.result)
    if (cell.text !== undefined) return cellText(cell.text)
    return ''
  }
  return String(value).trim()
}

/** Every row of the first sheet as text. Row numbers are kept: an empty row is an empty list. */
export async function readStatementRows(buffer: Buffer, format: StatementFileFormat): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook()
  let sheet: ExcelJS.Worksheet | undefined
  try {
    if (format === 'CSV') {
      const text = decodeText(buffer)
      sheet = await workbook.csv.read(Readable.from(text), {
        map: (value: string) => value,
        parserOptions: { delimiter: detectDelimiter(text) },
      })
    } else {
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer)
      sheet = workbook.worksheets.find((candidate) => candidate.actualRowCount > 0) ?? workbook.worksheets[0]
    }
  } catch {
    throw invalid('The file could not be read. Download the statement again as CSV or XLSX.')
  }
  if (!sheet || sheet.actualRowCount === 0) throw invalid('The file has no rows.')
  if (sheet.rowCount > STATEMENT_MAX_ROWS + HEADER_SEARCH_ROWS) {
    throw invalid(`The file has more than ${STATEMENT_MAX_ROWS} rows. Import a shorter period.`)
  }
  const rows: string[][] = []
  for (let r = 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r)
    const cells: string[] = []
    for (let c = 1; c <= row.cellCount; c++) cells.push(cellText(row.getCell(c).value))
    rows.push(cells)
  }
  return rows
}

const heading = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()

/** The headings and first rows, for the person to say which column is which. */
export function previewStatement(rows: readonly string[][]): { headers: string[]; sampleRows: string[][] } {
  const start = rows.slice(0, HEADER_SEARCH_ROWS)
  const filled = (row: readonly string[]) => row.filter((cell) => cell !== '').length
  const widest = Math.max(0, ...start.map(filled))
  // The heading row is the first one about as wide as the widest, which passes over the bank's title lines.
  const at = start.findIndex((row) => filled(row) >= Math.max(2, widest - 1))
  if (at < 0) throw invalid('No column headings were found in the file.')
  return {
    headers: (rows[at] ?? []).filter((cell) => cell !== ''),
    sampleRows: rows.slice(at + 1).filter((row) => filled(row) > 0).slice(0, PREVIEW_ROWS)
      .map((row) => (rows[at] ?? []).flatMap((cell, index) => (cell === '' ? [] : [row[index] ?? '']))),
  }
}

type Columns = Partial<Record<Exclude<keyof StatementColumnMapping, 'dateOrder'>, number>>

/** The row holding the chosen headings, and where each sits. */
export function findColumns(rows: readonly string[][], mapping: StatementColumnMapping): { headerIndex: number; columns: Columns } {
  const wanted = (Object.entries(mapping) as Array<[keyof StatementColumnMapping, string | undefined]>)
    .filter((entry): entry is [Exclude<keyof StatementColumnMapping, 'dateOrder'>, string] => entry[0] !== 'dateOrder' && Boolean(entry[1]))
  for (let index = 0; index < Math.min(rows.length, HEADER_SEARCH_ROWS); index++) {
    const found = (rows[index] ?? []).map(heading)
    if (!found.includes(heading(mapping.date))) continue
    const columns: Columns = {}
    const missing: string[] = []
    for (const [field, name] of wanted) {
      const at = found.indexOf(heading(name))
      if (at < 0) missing.push(name)
      else columns[field] = at
    }
    if (missing.length === 0) return { headerIndex: index, columns }
    throw invalid(`The file has no column called ${missing.map((name) => `"${name}"`).join(', ')}. Choose the columns again.`)
  }
  throw invalid(`The file has no column called "${mapping.date}". Choose the columns again.`)
}

/**
 * An amount as printed, in tambala, with its sign. Null when the cell is blank or a dash.
 * Accepts "1,234.50", "MWK 1,234", "(1,234.50)", "1,234.50-", "1,234.50 DR".
 */
export function parseAmount(text: string): number | null {
  let value = text.trim().toUpperCase()
  if (value === '' || value === '-' || value === '--') return null
  let sign = 1
  const suffix = /\s*(CR|DR)\.?$/.exec(value)
  if (suffix) {
    if (suffix[1] === 'DR') sign = -1
    value = value.slice(0, suffix.index)
  }
  value = value.replace(/(MWK|MK|K)(?=[\s\d(.+-])/, '').replace(/[\s, ]/g, '')
  if (value.startsWith('(') && value.endsWith(')')) {
    sign = -1
    value = value.slice(1, -1)
  }
  if (value.startsWith('-') || value.endsWith('-')) {
    sign = -1
    value = value.replace(/^-|-$/g, '')
  }
  value = value.replace(/^\+/, '')
  if (value === '') return null
  const match = /^(\d{1,10})?(?:\.(\d{0,2})0*)?$/.exec(value)
  if (!match || (match[1] === undefined && !match[2])) throw new RangeError(`not an amount: ${text}`)
  const cents = Number(match[1] ?? '0') * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return cents === 0 ? 0 : sign * cents
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

function dayOf(year: number, month: number, day: number): string | null {
  const full = year < 100 ? 2000 + year : year
  const date = new Date(Date.UTC(full, month - 1, day))
  if (date.getUTCFullYear() !== full || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return date.toISOString().slice(0, 10)
}

/** A date as printed, as yyyy-mm-dd. Null when it is not a real day. A time after the date is ignored. */
export function parseStatementDate(text: string, order: StatementDateOrder): string | null {
  const value = text.trim().toUpperCase()
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(value)
  if (iso) return dayOf(Number(iso[1]), Number(iso[2]), Number(iso[3]))
  const named = /^(\d{1,2})[-/\s]([A-Z]{3,9})[-/\s,]+(\d{2}|\d{4})(?:\s.*)?$/.exec(value)
  if (named) {
    const month = MONTHS.indexOf((named[2] ?? '').slice(0, 3)) + 1
    return month ? dayOf(Number(named[3]), month, Number(named[1])) : null
  }
  const numbers = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:\s.*)?$/.exec(value)
  if (numbers && order !== 'YMD') {
    const [first, second] = [Number(numbers[1]), Number(numbers[2])]
    return order === 'DMY' ? dayOf(Number(numbers[3]), second, first) : dayOf(Number(numbers[3]), first, second)
  }
  return null
}

/** The same rule both sides of a match use: letters and digits only, in capitals. */
export function statementReference(value: string | null | undefined): string | null {
  const normalised = (value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return normalised === '' ? null : normalised
}

export const centsText = (cents: number): string => {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

const shown = (cents: number) =>
  `MWK ${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function parseStatement(
  rows: readonly string[][],
  mapping: StatementColumnMapping,
  period: { start: string; end: string },
): ParsedStatement {
  const { headerIndex, columns } = findColumns(rows, mapping)
  const lines: ParsedStatementLine[] = []
  const problems: string[] = []
  const seen = new Map<string, number>()
  let skippedRows = 0
  let moneyIn = 0
  let moneyOut = 0

  for (let index = headerIndex + 1; index < rows.length; index++) {
    const row = rows[index] ?? []
    const at = (column: number | undefined) => (column === undefined ? '' : (row[column] ?? '').trim())
    const lineNumber = index + 1
    const dateText = at(columns.date)

    let inCents = 0
    let outCents = 0
    let balance: number | null = null
    let badAmount: string | null = null
    try {
      if (columns.amount !== undefined) {
        const amount = parseAmount(at(columns.amount)) ?? 0
        if (amount > 0) inCents = amount
        else outCents = -amount
      } else {
        inCents = Math.abs(parseAmount(at(columns.moneyIn)) ?? 0)
        outCents = Math.abs(parseAmount(at(columns.moneyOut)) ?? 0)
      }
    } catch {
      badAmount = columns.amount !== undefined ? at(columns.amount) : `${at(columns.moneyIn)} ${at(columns.moneyOut)}`.trim()
    }
    try {
      balance = columns.balance === undefined ? null : parseAmount(at(columns.balance))
    } catch {
      balance = null // A balance that cannot be read is not part of any sum.
    }

    // A row with no date (a total, a note, a second line of a description) is not a movement. If it really was one, the
    // lines will not add up to the closing balance and the import is refused below.
    if (!/\d/.test(dateText)) {
      skippedRows += 1
      continue
    }
    const lineDate = parseStatementDate(dateText, mapping.dateOrder)
    if (badAmount !== null) {
      // A heading repeated on a later page has words where the amounts are.
      if (lineDate === null) skippedRows += 1
      else problems.push(`Row ${lineNumber}: "${badAmount}" is not an amount.`)
      continue
    }
    if (inCents === 0 && outCents === 0) {
      skippedRows += 1
      continue
    }
    if (lineDate === null) {
      problems.push(`Row ${lineNumber}: "${dateText}" is not a date. Check the date order you chose.`)
      continue
    }
    if (inCents !== 0 && outCents !== 0) {
      problems.push(`Row ${lineNumber}: it has money in and money out at once.`)
      continue
    }
    if (lineDate < period.start || lineDate > period.end) {
      problems.push(`Row ${lineNumber} is dated ${lineDate}, outside the period you chose.`)
      continue
    }

    const description = at(columns.description).replace(/\s+/g, ' ').slice(0, 500)
    const reference = at(columns.reference).slice(0, 100) || null
    const referenceNormalized = statementReference(reference)
    const credit = centsText(inCents)
    const debit = centsText(outCents)
    const runningBalance = balance === null ? null : centsText(balance)
    const base = [lineDate, credit, debit, referenceNormalized ?? '', description, runningBalance ?? ''].join('|')
    // Two identical charges on one day are two lines, not a duplicate: the count of earlier twins is part of the hash.
    const twin = seen.get(base) ?? 0
    seen.set(base, twin + 1)
    moneyIn += inCents
    moneyOut += outCents
    lines.push({
      lineNumber, lineDate, description, reference, referenceNormalized, debit, credit, runningBalance,
      lineHash: createHash('sha256').update(`${base}|${twin}`).digest('hex'),
    })
  }

  if (problems.length > 0) {
    const more = problems.length > 5 ? ` And ${problems.length - 5} more rows with problems.` : ''
    throw invalid(`${problems.slice(0, 5).join(' ')}${more}`, { rows: problems.slice(0, 50) })
  }
  if (lines.length === 0) throw invalid('No movements were found in the file. Check the columns you chose.')
  if (lines.length > STATEMENT_MAX_ROWS) throw invalid(`The file has more than ${STATEMENT_MAX_ROWS} movements. Import a shorter period.`)
  return { lines, skippedRows, moneyIn: centsText(moneyIn), moneyOut: centsText(moneyOut) }
}

/** Opening balance plus money in, less money out, must be the closing balance (A1-§10F). */
export function assertStatementAddsUp(parsed: ParsedStatement, openingBalance: string, closingBalance: string): void {
  const cents = (text: string) => parseAmount(text) ?? 0
  const opening = cents(openingBalance)
  const closing = cents(closingBalance)
  const moneyIn = cents(parsed.moneyIn)
  const moneyOut = cents(parsed.moneyOut)
  const worked = opening + moneyIn - moneyOut
  if (worked === closing) return
  throw invalid(
    `The lines do not add up. Opening ${shown(opening)} plus ${shown(moneyIn)} in, less ${shown(moneyOut)} out, gives ${shown(worked)}, `
    + `but the closing balance is ${shown(closing)} (a difference of ${shown(Math.abs(closing - worked))}). `
    + 'Check the balances you typed, the period and the columns you chose.',
    { openingBalance, closingBalance, moneyIn: parsed.moneyIn, moneyOut: parsed.moneyOut, difference: centsText(closing - worked) },
  )
}
