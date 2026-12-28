// Finance Hardening P7-02 (T-12): reading a bank or mobile-money statement. No database.
import ExcelJS from 'exceljs'
import { describe, expect, it, vi } from 'vitest'
import {
  assertStatementAddsUp, detectDelimiter, findColumns, parseAmount, parseStatement, parseStatementDate, previewStatement,
  readStatementRows, statementFormatOf, statementReference,
} from '@/server/lib/statementFile'
import type { StatementColumnMapping } from '@shared/schemas/finance'

// The reader refuses with the money layer's error class, whose module also loads the database.
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn() }))

const MAPPING: StatementColumnMapping = {
  date: 'Date', description: 'Details', reference: 'Ref', moneyIn: 'Credit', moneyOut: 'Debit', balance: 'Balance', dateOrder: 'DMY',
}
const PERIOD = { start: '2026-11-01', end: '2026-11-30' }
const HEADER = 'Date,Details,Ref,Debit,Credit,Balance'
const csv = (...rows: string[]) => Buffer.from([HEADER, ...rows].join('\r\n'), 'utf8')
const parse = async (...rows: string[]) => parseStatement(await readStatementRows(csv(...rows), 'CSV'), MAPPING, PERIOD)

describe('which file it is', () => {
  it('takes the kind from the name and the first bytes', () => {
    expect(statementFormatOf('Nov.CSV', Buffer.from('a,b'))).toBe('CSV')
    expect(statementFormatOf('nov.xlsx', Buffer.from('PK\u0003\u0004rest'))).toBe('XLSX')
  })
  it('refuses another kind, a renamed file, an empty file and one over 4 MB', () => {
    expect(() => statementFormatOf('nov.pdf', Buffer.from('%PDF'))).toThrow(/CSV or XLSX/)
    expect(() => statementFormatOf('nov.xlsx', Buffer.from('a,b'))).toThrow(/not an Excel workbook/)
    expect(() => statementFormatOf('nov.csv', Buffer.from('PK\u0003\u0004'))).toThrow(/not a text file/)
    expect(() => statementFormatOf('nov.csv', Buffer.alloc(0))).toThrow(/empty/)
    expect(() => statementFormatOf('nov.csv', Buffer.alloc(4 * 1024 * 1024 + 1, 'a'))).toThrow(/4 MB/)
  })
})

describe('amounts and dates as printed', () => {
  it.each([
    ['1,234.50', 123450], ['MWK 1,234', 123400], ['K1234.5', 123450], ['(1,234.50)', -123450], ['1,234.50-', -123450],
    ['-12', -1200], ['1,000.00 DR', -100000], ['1,000.00CR', 100000], ['0.05', 5], ['.5', 50], ['12.5000', 1250], ['0.00', 0],
  ])('reads %s', (text, cents) => expect(parseAmount(text)).toBe(cents))
  it.each(['', '  ', '-', '--'])('reads "%s" as blank', (text) => expect(parseAmount(text)).toBeNull())
  it.each(['abc', '12.345', '1.2.3', 'Debit', '.'])('refuses %s', (text) => expect(() => parseAmount(text)).toThrow(RangeError))

  it('reads each date order, named months and ISO, and refuses days that do not exist', () => {
    expect(parseStatementDate('03/11/2026', 'DMY')).toBe('2026-11-03')
    expect(parseStatementDate('03/11/2026', 'MDY')).toBe('2026-03-11')
    expect(parseStatementDate('3-11-26 14:05', 'DMY')).toBe('2026-11-03')
    expect(parseStatementDate('2026-11-03T08:00:00', 'DMY')).toBe('2026-11-03')
    expect(parseStatementDate('03 Nov 2026', 'MDY')).toBe('2026-11-03')
    expect(parseStatementDate('3-November-2026', 'DMY')).toBe('2026-11-03')
    expect(parseStatementDate('31/02/2026', 'DMY')).toBeNull()
    expect(parseStatementDate('11/31/2026', 'MDY')).toBeNull()
    expect(parseStatementDate('03/11/2026', 'YMD')).toBeNull()
  })
  it('normalises a reference to letters and digits', () => {
    expect(statementReference(' tx-12 / ab ')).toBe('TX12AB')
    expect(statementReference(' - ')).toBeNull()
  })
})

describe('reading a file', () => {
  it('keeps long references and leading zeros exactly as printed (V-11)', async () => {
    const parsed = await parse('03/11/2026,Deposit,000123456789012345,,"1,500.00","1,500.00"')
    expect(parsed.lines[0]).toMatchObject({
      lineDate: '2026-11-03', reference: '000123456789012345', credit: '1500.00', debit: '0.00', runningBalance: '1500.00', lineNumber: 2,
    })
  })
  it('reads semicolons, a byte-order mark and title lines above the headings', async () => {
    const buffer = Buffer.from('﻿National Bank\r\nStatement for November\r\nDate;Details;Ref;Debit;Credit;Balance\r\n3/11/2026;Fee;A1;250,00;;\r\n', 'utf8')
    expect(detectDelimiter(buffer.toString('utf8'))).toBe(';')
    const rows = await readStatementRows(buffer, 'CSV')
    expect(findColumns(rows, MAPPING).headerIndex).toBe(2)
    expect(previewStatement(rows).headers).toEqual(['Date', 'Details', 'Ref', 'Debit', 'Credit', 'Balance'])
    expect(previewStatement(rows).sampleRows[0]?.[1]).toBe('Fee')
  })
  it('splits one signed amount column into money in and money out', async () => {
    const rows = await readStatementRows(Buffer.from('Date,Narrative,Amount\n01/11/2026,In,500\n02/11/2026,Out,-200.50'), 'CSV')
    const parsed = parseStatement(rows, { date: 'Date', description: 'Narrative', amount: 'Amount', dateOrder: 'DMY' }, PERIOD)
    expect(parsed).toMatchObject({ moneyIn: '500.00', moneyOut: '200.50' })
    expect(parsed.lines.map((l) => [l.credit, l.debit])).toEqual([['500.00', '0.00'], ['0.00', '200.50']])
  })
  it('passes over blank, total and balance-only rows, and says how many', async () => {
    const parsed = await parse('01/11/2026,Balance brought forward,,,,100.00', '', '02/11/2026,Deposit,R1,,50.00,150.00', ',Totals,,0.00,50.00,', 'Total,,,,50.00,')
    expect(parsed.lines).toHaveLength(1)
    expect(parsed.skippedRows).toBe(4)
  })
  it('gives two identical movements on one day two different hashes, the same on every read', async () => {
    const rows = ['05/11/2026,SMS charge,,30.00,,', '05/11/2026,SMS charge,,30.00,,']
    const first = await parse(...rows)
    const again = await parse(...rows)
    expect(new Set(first.lines.map((l) => l.lineHash)).size).toBe(2)
    expect(again.lines.map((l) => l.lineHash)).toEqual(first.lines.map((l) => l.lineHash))
  })
  it.each([
    ['31/02/2026,Deposit,,,50.00,', /Row 2.*is not a date/],
    ['01/12/2026,Deposit,,,50.00,', /outside the period/],
    ['01/11/2026,Both,,10.00,50.00,', /money in and money out at once/],
    ['01/11/2026,Bad,,,5O.00,', /is not an amount/],
  ])('refuses %s', async (row, message) => {
    await expect(parse(row)).rejects.toThrow(message)
  })
  it('refuses a file without the chosen columns, and one with no movements', async () => {
    const rows = await readStatementRows(csv('01/11/2026,x,,,,'), 'CSV')
    expect(() => findColumns(rows, { ...MAPPING, reference: 'Txn ID' })).toThrow(/no column called "Txn ID"/)
    expect(() => parseStatement(rows, MAPPING, PERIOD)).toThrow(/No movements/)
  })
  it('reads an XLSX workbook: real dates, numbers, formulas and rich text', async () => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Statement')
    sheet.addRow(['Date', 'Details', 'Ref', 'Debit', 'Credit', 'Balance'])
    sheet.addRow([new Date(Date.UTC(2026, 10, 3)), { richText: [{ text: 'Mobile ' }, { text: 'money' }] }, 'MP123', null, 1234.1, { formula: 'E2', result: 1234.1 }])
    const buffer = Buffer.from(await book.xlsx.writeBuffer())
    expect(statementFormatOf('s.xlsx', buffer)).toBe('XLSX')
    const parsed = parseStatement(await readStatementRows(buffer, 'XLSX'), MAPPING, PERIOD)
    expect(parsed.lines[0]).toMatchObject({ lineDate: '2026-11-03', description: 'Mobile money', credit: '1234.10', runningBalance: '1234.10' })
  })
  it('refuses a workbook that cannot be read', async () => {
    await expect(readStatementRows(Buffer.from('PK\u0003\u0004nonsense'), 'XLSX')).rejects.toThrow(/could not be read/)
  })
})

describe('opening plus movements is closing (T-12: a difference must be explained)', () => {
  const rows = ['02/11/2026,Deposit,R1,,500.00,', '03/11/2026,Charge,,25.50,,']
  it('accepts lines that add up', async () => {
    const parsed = await parse(...rows)
    expect(() => assertStatementAddsUp(parsed, '100.00', '574.50')).not.toThrow()
    expect(() => assertStatementAddsUp(parsed, '-500.00', '-25.50')).not.toThrow()
  })
  it('refuses a difference of one tambala and says how much', async () => {
    const parsed = await parse(...rows)
    expect(() => assertStatementAddsUp(parsed, '100.00', '574.49')).toThrow(/difference of MWK 0\.01/)
  })
})
