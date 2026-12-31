/**
 * ReconciliationTab.test.tsx
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-02: what each person is offered for each line state, what every dialog
 *   sends (parsed with the server's own Zod rules), and that no stored code is ever shown as a status.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const h = vi.hoisted(() => ({
  gates: new Set<string>(),
  imports: [] as unknown[],
  lines: [] as unknown[],
  accounts: [] as unknown[],
  movements: [] as unknown[],
  suggestions: [] as unknown[],
  summary: null as unknown,
  statement: null as unknown,
  preview: vi.fn(),
  importing: vi.fn(),
  rematch: vi.fn(),
  remove: vi.fn(),
  match: vi.fn(),
  unmatch: vi.fn(),
  restore: vi.fn(),
  split: vi.fn(),
  exclude: vi.fn(),
  adjust: vi.fn(),
  undo: vi.fn(),
  previewResult: null as unknown,
  signOff: null as unknown,
  signOffs: [] as unknown[],
  uid: 'finance-1',
  send: vi.fn(),
  decide: vi.fn(),
  openPdf: vi.fn(),
}))

vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: unknown) => unknown) => select({ user: { uid: h.uid } }) }))
vi.mock('@/lib/openFinancePdf', () => ({ openFinancePdf: (...args: unknown[]) => h.openPdf(...args) }))
vi.mock('@/lib/feedback', () => ({ notifyError: vi.fn() }))

vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ can: (g: string) => h.gates.has(g) }) }))
vi.mock('@/hooks/useReconciliation', () => {
  const query = (data: unknown) => ({ data, isLoading: false, isError: false, isSuccess: true, refetch: vi.fn() })
  return {
    STATEMENT_PAGE_SIZE: 50,
    MOVEMENT_PAGE_SIZE: 25,
    IMPORT_PAGE_SIZE: 25,
    SIGN_OFF_PAGE_SIZE: 25,
    useStatementSignOff: () => query(h.signOff),
    useReconciliations: () => query({ rows: h.signOffs, total: h.signOffs.length, page: 1, pageSize: 25 }),
    useSendReconciliation: () => ({ mutate: h.send, isPending: false }),
    useDecideReconciliation: (decision: string) => ({
      mutate: (vars: unknown, options?: unknown) => h.decide(decision, vars, options), isPending: false,
    }),
    useStatementAccounts: () => query(h.accounts),
    useStatementImports: () => query({ rows: h.imports, total: h.imports.length, page: 1, pageSize: 25 }),
    useStatementImport: () => query(h.statement),
    useStatementLines: () => query({ rows: h.lines, total: h.lines.length, page: 1, pageSize: 50 }),
    useReconciliationSummary: () => query(h.summary),
    useUnmatchedMovements: () => query({ rows: h.movements, total: h.movements.length, page: 1, pageSize: 25 }),
    useLineSuggestions: () => query(h.suggestions),
    usePreviewStatement: () => ({
      mutate: (vars: unknown, options?: { onSuccess?: (r: unknown) => void }) => { h.preview(vars); options?.onSuccess?.(h.previewResult) },
      isPending: false,
    }),
    useImportStatement: () => ({ mutate: h.importing, isPending: false }),
    useRematchStatement: () => ({ mutate: h.rematch, isPending: false, isSuccess: false, data: undefined }),
    useRemoveStatement: () => ({ mutate: h.remove, isPending: false }),
    useMatchLine: () => ({ mutate: h.match, isPending: false }),
    useUnmatchLine: () => ({ mutate: h.unmatch, isPending: false }),
    useRestoreLine: () => ({ mutate: h.restore, isPending: false }),
    useSplitLine: () => ({ mutate: h.split, isPending: false }),
    useExcludeLine: () => ({ mutate: h.exclude, isPending: false }),
    useAdjustLine: () => ({ mutate: h.adjust, isPending: false }),
    useUndoAdjustment: () => ({ mutate: h.undo, isPending: false }),
  }
})

import {
  AdjustStatementLineSchema, DecideReconciliationSchema, MatchStatementLineSchema, ReconciliationReasonSchema, SendReconciliationSchema,
  SplitStatementLineSchema, StatementColumnMappingSchema, StatementImportSchema, StatementReasonSchema,
} from '@shared/schemas/finance'
import { ReconciliationTab, usableMapping } from '../ReconciliationTab'

const counts = { UNMATCHED: 1, SUGGESTED: 0, MATCHED: 1, EXCLUDED: 0, ADJUSTED: 0 }
const importRow = (over: Record<string, unknown> = {}) => ({
  id: 'imp1', financialAccountId: 'bank', accountName: 'National Bank', periodStart: '2026-11-01', periodEnd: '2026-11-30',
  openingBalance: '100000.00', closingBalance: '150000.00', fileName: 'november.csv', lineCount: 2, status: 'IMPORTED',
  importedByName: 'Grace Banda', importedAt: '2026-12-01T08:00:00.000Z', removedReason: null, counts, ...over,
})
const movement = (over: Record<string, unknown> = {}) => ({
  transactionId: 'tx1', transactionNumber: 'FTX-2026-00001', date: '2026-11-10', label: 'Fee payment', who: 'Chikondi Phiri',
  references: ['MP123'], direction: 'IN', amount: '50000.00', remaining: '50000.00', ...over,
})
const line = (over: Record<string, unknown> = {}) => ({
  id: 'l1', lineNumber: 1, lineDate: '2026-11-10', description: 'Deposit MP123', reference: 'MP123', debit: '0.00', credit: '50000.00',
  runningBalance: null, matchStatus: 'UNMATCHED', isPart: false, excludeReason: null, matches: [], booked: null, ...over,
})
const summary = (over: Record<string, unknown> = {}) => ({
  asAt: '2026-11-30', statementBalance: '150000.00', depositsNotOnStatement: '0.00', paymentsNotOnStatement: '0.00',
  bookBalance: '150000.00', unrecordedIn: '0.00', unrecordedOut: '0.00', excludedNet: '0.00', recordedLaterNet: '0.00',
  difference: '0.00', ...over,
})

const finance = () => { h.gates = new Set(['statement.view', 'statement.import', 'statement.match']) }
const viewer = () => { h.gates = new Set(['statement.view']) }
const button = (name: RegExp | string) => screen.queryByRole('button', { name })
const openStatement = () => fireEvent.click(screen.getByRole('button', { name: /Open the statement ending/ }))

beforeEach(() => {
  h.imports = [importRow()]
  h.lines = [line()]
  h.accounts = [{ id: 'bank', displayName: 'National Bank', category: 'BANK', accountNumberMasked: null }]
  h.movements = [movement()]
  h.suggestions = []
  h.summary = summary()
  h.statement = importRow()
  h.previewResult = null
  h.signOff = null
  h.signOffs = []
  h.uid = 'finance-1'
  finance()
  for (const fn of [h.send, h.decide, h.openPdf]) fn.mockReset()
  for (const fn of [h.preview, h.importing, h.rematch, h.remove, h.match, h.unmatch, h.restore, h.split, h.exclude, h.adjust, h.undo]) fn.mockReset()
})
afterEach(cleanup)

describe('the list of statements', () => {
  it('shows each statement with the lines still to do, and an import button for Finance only', () => {
    render(<ReconciliationTab />)
    const item = screen.getByTestId('statement-import')
    expect(item.textContent).toMatch(/National Bank/)
    expect(item.textContent).toMatch(/1 line to do/)
    expect(button('Import statement')).toBeTruthy()
    cleanup()
    viewer()
    render(<ReconciliationTab />)
    expect(button('Import statement')).toBeNull()
    expect(button(/Open the statement ending/)).toBeTruthy()
  })

  it('says what to do when nothing is imported yet', () => {
    h.imports = []
    render(<ReconciliationTab />)
    expect(screen.getByText(/No statements are imported yet\./)).toBeTruthy()
    expect(screen.getByText(/Import the latest statement/)).toBeTruthy()
  })

  it('points to settings when there is no bank or mobile money account', () => {
    h.imports = []
    h.accounts = []
    render(<ReconciliationTab />)
    expect(screen.getByText(/Add one under Settings/)).toBeTruthy()
    expect((button('Import statement') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('what each line offers', () => {
  const cases: Array<[string, Record<string, unknown>, RegExp[], RegExp[]]> = [
    ['an unmatched money in line', {}, [/^Match line/, /^Divide line/, /^Hold line 1 in suspense/, /^Exclude line/], [/^Book line 1 as a bank charge/, /^Unmatch/]],
    ['an unmatched money out line', { debit: '900.00', credit: '0.00' }, [/^Match line/, /^Book line 1 as a bank charge/], [/suspense/]],
    ['a matched line', { matchStatus: 'MATCHED' }, [/^Unmatch line/], [/^Match line/, /^Divide/, /^Exclude/]],
    ['an excluded line', { matchStatus: 'EXCLUDED', excludeReason: 'Opening fee' }, [/^Bring back line/], [/^Match line/]],
    ['a booked line', { matchStatus: 'ADJUSTED', booked: { kind: 'BANK_CHARGE', reason: 'Monthly fee' } }, [/^Undo the booking/], [/^Match line/]],
  ]
  it.each(cases)('%s', (_name, over, offered, notOffered) => {
    h.lines = [line(over)]
    render(<ReconciliationTab />)
    openStatement()
    for (const name of offered) expect(button(name)).toBeTruthy()
    for (const name of notOffered) expect(button(name)).toBeNull()
  })

  it('offers nothing to change for a person who may only view', () => {
    viewer()
    render(<ReconciliationTab />)
    openStatement()
    expect(button(/^Match line/)).toBeNull()
    expect(button('Match again')).toBeNull()
    expect(button('Remove statement')).toBeNull()
  })

  it('never shows a stored status code', () => {
    h.lines = ['UNMATCHED', 'SUGGESTED', 'MATCHED', 'EXCLUDED', 'ADJUSTED'].map((matchStatus, i) => line({ id: `l${i}`, lineNumber: i + 1, matchStatus }))
    render(<ReconciliationTab />)
    openStatement()
    const rows = screen.getAllByTestId('statement-line')
    expect(rows).toHaveLength(5)
    rows.forEach((r) => expect(r.textContent).not.toMatch(/UNMATCHED|SUGGESTED|MATCHED|EXCLUDED|ADJUSTED|BANK_CHARGE|UNIDENTIFIED/))
  })

  it('shows what a matched line was matched to', () => {
    h.lines = [line({ matchStatus: 'MATCHED', matches: [{ transactionId: 'tx1', amount: '50000.00', method: 'AUTO', movement: movement() }] })]
    render(<ReconciliationTab />)
    openStatement()
    expect(screen.getByText(/Matched automatically to FTX-2026-00001/)).toBeTruthy()
  })
})

describe('the summary', () => {
  it('says the statement and the books agree when the difference is zero', () => {
    render(<ReconciliationTab />)
    openStatement()
    expect(screen.getByText('Statement and books agree')).toBeTruthy()
  })

  it('shows the difference and what to do when they do not agree', () => {
    h.summary = summary({ difference: '-1200.00', unrecordedOut: '1200.00' })
    render(<ReconciliationTab />)
    openStatement()
    expect(screen.getByText(/Difference of/).textContent).toMatch(/1,200/)
    expect(screen.getByText(/Match, divide, exclude or book the lines/)).toBeTruthy()
    expect(screen.getByText('Money out on the statement, not recorded')).toBeTruthy()
  })
})

describe('what the dialogs send', () => {
  it('a match of the suggested movement passes the server’s own rules', () => {
    h.suggestions = [{ ...movement(), reason: 'REFERENCE' }]
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button(/^Match line 1/)!)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/· Same reference/)).toBeTruthy()
    const submit = within(dialog).getByRole('button', { name: 'Match line' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.click(within(dialog).getByRole('checkbox'))
    expect(submit.disabled).toBe(false)
    fireEvent.click(submit)
    const sent = h.match.mock.calls[0]![0] as { lineId: string; items: unknown[] }
    expect(sent.lineId).toBe('l1')
    expect(sent.items).toEqual([{ transactionId: 'tx1', amount: '50000.00' }])
    expect(MatchStatementLineSchema.safeParse({ items: sent.items }).error).toBeUndefined()
  })

  it('does not allow a match whose amounts differ from the line', () => {
    h.suggestions = [{ ...movement({ remaining: '30000.00' }), reason: 'AMOUNT' }]
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button(/^Match line 1/)!)
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('checkbox'))
    expect((within(dialog).getByRole('button', { name: 'Match line' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(dialog).getByRole('status').textContent).toMatch(/Chosen .*30,000.* of .*50,000/)
  })

  it('a line divided into parts passes the server’s own rules, and only when the parts add up', () => {
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button(/^Divide line 1/)!)
    const dialog = screen.getByRole('dialog')
    const submit = within(dialog).getByRole('button', { name: 'Divide line' }) as HTMLButtonElement
    fireEvent.change(within(dialog).getByLabelText('Part 1 amount (MWK)'), { target: { value: '20000' } })
    fireEvent.change(within(dialog).getByLabelText('Part 2 amount (MWK)'), { target: { value: '20000' } })
    expect(submit.disabled).toBe(true)
    fireEvent.change(within(dialog).getByLabelText('Part 2 amount (MWK)'), { target: { value: '30000.00' } })
    fireEvent.click(submit)
    const sent = h.split.mock.calls[0]![0] as { lineId: string; parts: unknown[] }
    expect(sent.parts).toEqual([{ amount: '20000.00' }, { amount: '30000.00' }])
    expect(SplitStatementLineSchema.safeParse({ parts: sent.parts }).error).toBeUndefined()
  })

  it('excluding needs a reason and sends it', () => {
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button(/^Exclude line 1/)!)
    const dialog = screen.getByRole('dialog')
    const submit = within(dialog).getByRole('button', { name: 'Exclude line' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.change(within(dialog).getByLabelText('Why is it left out?'), { target: { value: 'Belongs to the October statement' } })
    fireEvent.click(submit)
    const sent = h.exclude.mock.calls[0]![0] as { lineId: string; reason: string }
    expect(sent.lineId).toBe('l1')
    expect(StatementReasonSchema.safeParse({ reason: sent.reason }).error).toBeUndefined()
    expect(within(dialog).getByRole('button', { name: 'Keep line' })).toBeTruthy()
  })

  it.each([
    ['UNIDENTIFIED_RECEIPT', {}, /^Hold line 1 in suspense/, 'Hold in suspense'],
    ['BANK_CHARGE', { debit: '900.00', credit: '0.00' }, /^Book line 1 as a bank charge/, 'Book bank charge'],
  ])('booking as %s passes the server’s own rules', (kind, over, open, submitName) => {
    h.lines = [line(over)]
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button(open)!)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(dialog.querySelector('textarea')!, { target: { value: 'Monthly account fee' } })
    fireEvent.click(within(dialog).getByRole('button', { name: submitName }))
    const sent = h.adjust.mock.calls[0]![0] as { lineId: string; kind: string; reason: string }
    expect(sent.kind).toBe(kind)
    expect(AdjustStatementLineSchema.safeParse({ kind: sent.kind, reason: sent.reason }).error).toBeUndefined()
  })

  it('undoing a booking and removing a statement each ask for a reason', () => {
    h.lines = [line({ matchStatus: 'ADJUSTED', booked: { kind: 'BANK_CHARGE', reason: 'Monthly fee' } })]
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button(/^Undo the booking/)!)
    let dialog = screen.getByRole('dialog')
    fireEvent.change(dialog.querySelector('textarea')!, { target: { value: 'Booked in error' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Undo booking' }))
    expect(h.undo.mock.calls[0]![0]).toEqual({ lineId: 'l1', reason: 'Booked in error' })
    cleanup()

    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button('Remove statement')!)
    dialog = screen.getByRole('dialog')
    fireEvent.change(dialog.querySelector('textarea')!, { target: { value: 'Wrong columns chosen' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove statement' }))
    expect(h.remove.mock.calls[0]![0]).toEqual({ id: 'imp1', reason: 'Wrong columns chosen' })
  })

  it('unmatch, restore and match again send only the id', () => {
    h.lines = [line({ id: 'm', matchStatus: 'MATCHED' }), line({ id: 'x', lineNumber: 2, matchStatus: 'EXCLUDED', excludeReason: 'Late' })]
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button(/^Unmatch line 1/)!)
    fireEvent.click(button(/^Bring back line 2/)!)
    fireEvent.click(button('Match again')!)
    expect(h.unmatch.mock.calls[0]![0]).toBe('m')
    expect(h.restore.mock.calls[0]![0]).toBe('x')
    expect(h.rematch.mock.calls[0]![0]).toBe('imp1')
  })
})

describe('importing a statement', () => {
  const file = () => new File(['Date,Narration,Ref,In,Out,Balance\n'], 'november.csv', { type: 'text/csv' })
  const read = (dialog: HTMLElement) => {
    fireEvent.change(dialog.querySelector('#rc-file')!, { target: { files: [file()] } })
    fireEvent.change(within(dialog).getByLabelText('Account'), { target: { value: 'bank' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Read the file' }))
  }

  beforeEach(() => {
    h.previewResult = { headers: ['Date', 'Narration', 'Ref', 'In', 'Out', 'Balance'], sampleRows: [['01/11/2026', 'Deposit', 'MP1', '5000', '', '105000']], format: 'CSV', savedMapping: null }
  })

  it('sends a mapping, period and balances that pass the server’s own rules', () => {
    render(<ReconciliationTab />)
    fireEvent.click(button('Import statement')!)
    const dialog = screen.getByRole('dialog')
    const submit = within(dialog).getByRole('button', { name: 'Import statement' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    read(dialog)
    const pick = (label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } })
    pick('Date column', 'Date'); pick('Description column', 'Narration'); pick('Reference column', 'Ref')
    pick('Money in column', 'In'); pick('Money out column', 'Out'); pick('Balance column', 'Balance')
    fireEvent.change(dialog.querySelector('#rc-start')!, { target: { value: '2026-11-01' } })
    fireEvent.change(dialog.querySelector('#rc-end')!, { target: { value: '2026-11-30' } })
    fireEvent.change(dialog.querySelector('#rc-opening')!, { target: { value: '100000' } })
    fireEvent.change(dialog.querySelector('#rc-closing')!, { target: { value: '-150000.5' } })
    expect(submit.disabled).toBe(false)
    fireEvent.click(submit)

    const sent = h.importing.mock.calls[0]![0] as { file: File; mapping: unknown } & Record<string, string>
    const { file: sentFile, mapping, ...fields } = sent
    expect(sentFile.name).toBe('november.csv')
    expect(mapping).toEqual({ date: 'Date', description: 'Narration', reference: 'Ref', moneyIn: 'In', moneyOut: 'Out', balance: 'Balance', dateOrder: 'DMY' })
    expect(StatementColumnMappingSchema.safeParse(mapping).error).toBeUndefined()
    // The wire form sends the mapping as JSON text next to the other fields.
    expect(StatementImportSchema.safeParse({ ...fields, mapping: JSON.stringify(mapping) }).error).toBeUndefined()
  })

  it('does not enable the import until a balance is a number', () => {
    render(<ReconciliationTab />)
    fireEvent.click(button('Import statement')!)
    const dialog = screen.getByRole('dialog')
    read(dialog)
    fireEvent.change(dialog.querySelector('#rc-opening')!, { target: { value: '1,000' } })
    expect(screen.getByRole('alert').textContent).toMatch(/at most 2 decimal places/)
  })

  it('starts from the columns chosen last time when the file still has them', () => {
    h.previewResult = {
      ...(h.previewResult as object),
      savedMapping: { date: 'Date', description: 'Narration', moneyIn: 'In', moneyOut: 'Out', dateOrder: 'MDY' },
    }
    render(<ReconciliationTab />)
    fireEvent.click(button('Import statement')!)
    const dialog = screen.getByRole('dialog')
    read(dialog)
    expect((within(dialog).getByLabelText('Date column') as HTMLSelectElement).value).toBe('Date')
    expect((within(dialog).getByLabelText('How dates are written') as HTMLSelectElement).value).toBe('MDY')
    expect(within(dialog).getByText(/the ones you chose last time/)).toBeTruthy()
  })
})

describe('usableMapping', () => {
  const saved = { date: 'Date', description: 'Narration', moneyIn: 'In', moneyOut: 'Out', dateOrder: 'DMY' as const }
  it('is kept when every heading is in the file, ignoring case and spacing', () => {
    expect(usableMapping(saved, ['date', ' Narration ', 'IN', 'out'])).toBe(saved)
  })
  it('is dropped when a heading has gone', () => {
    expect(usableMapping(saved, ['Date', 'Narration', 'In'])).toBeNull()
    expect(usableMapping(null, ['Date'])).toBeNull()
  })
})

// ─── SIGN-OFF (P7-03) ────────────────────────────────────────────────────────

const signOff = (over: Record<string, unknown> = {}) => ({
  id: 'rec1', reconciliationNumber: 'REC-2026-001', statementImportId: 'imp1', financialAccountId: 'bank', accountName: 'National Bank',
  accountNumberMasked: null, periodStart: '2026-11-01', periodEnd: '2026-11-30', fileName: 'november.csv', status: 'IN_REVIEW',
  statementClosingBalance: '150000.00', ledgerBalance: '150000.00', outstandingReceipts: '0.00', outstandingPayments: '0.00',
  adjustedDifference: '0.00', differenceReason: null, differenceWrittenOff: false, summary: summary(), preparedByUid: 'finance-1',
  preparedByName: 'Grace Banda', preparedAt: '2026-12-01T08:00:00.000Z', reviewedByUid: null, reviewedByName: null, reviewedAt: null,
  reviewNote: null, lockedAt: null, closedByUid: null, closedByName: null, closedAt: null, closedReason: null, version: 1, ...over,
})
const prepares = () => { h.gates = new Set(['statement.view', 'statement.import', 'statement.match', 'reconciliation.view', 'reconciliation.prepare']) }
const approves = () => { h.gates = new Set(['statement.view', 'reconciliation.view', 'reconciliation.approve']); h.uid = 'head-1' }
const allDone = () => { h.statement = importRow({ counts: { ...counts, UNMATCHED: 0 } }); h.lines = [line({ matchStatus: 'MATCHED' })] }

describe('sending for approval', () => {
  it('waits until every line is dealt with, and says how many are left', () => {
    prepares()
    render(<ReconciliationTab />)
    openStatement()
    expect(screen.getByText(/1 line is still to do/)).toBeTruthy()
    expect((button('Send for approval') as HTMLButtonElement).disabled).toBe(true)
  })

  it('sends with no reason when the statement and the books agree, as the server expects', () => {
    prepares(); allDone()
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button('Send for approval')!)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Statement and books agree.')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send for approval' }))
    const sent = h.send.mock.calls[0]![0] as Record<string, unknown>
    expect(sent).toEqual({ statementImportId: 'imp1' })
    expect(SendReconciliationSchema.safeParse(sent).error).toBeUndefined()
    expect(within(dialog).getByRole('button', { name: 'Keep working' })).toBeTruthy()
  })

  it('asks why a difference remains, says it will be written off, and sends the reason', () => {
    prepares(); allDone()
    h.summary = summary({ difference: '1200.00', bookBalance: '148800.00' })
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button('Send for approval')!)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/differ by MWK 1,200\.00.*written off to Reconciliation Differences/)).toBeTruthy()
    const submit = within(dialog).getByRole('button', { name: 'Send for approval' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.change(within(dialog).getByLabelText('Why does the difference remain?'), { target: { value: 'Interest the bank credited' } })
    fireEvent.click(submit)
    const sent = h.send.mock.calls[0]![0] as Record<string, unknown>
    expect(sent).toEqual({ statementImportId: 'imp1', differenceReason: 'Interest the bank credited' })
    expect(SendReconciliationSchema.safeParse(sent).error).toBeUndefined()
  })

  it('offers nothing to send to someone who may only view', () => {
    h.gates = new Set(['statement.view', 'reconciliation.view']); allDone()
    render(<ReconciliationTab />)
    openStatement()
    expect(button('Send for approval')).toBeNull()
    expect(screen.getByText(/Finance sends the statement for approval/)).toBeTruthy()
  })
})

describe('a statement waiting for approval', () => {
  beforeEach(() => { h.signOff = signOff(); allDone() })

  it('shows the state in words and offers no matching, to anyone', () => {
    prepares()
    render(<ReconciliationTab />)
    openStatement()
    expect(screen.getByText('REC-2026-001')).toBeTruthy()
    expect(screen.getByText('Waiting for approval')).toBeTruthy()
    expect(button(/^Unmatch line/)).toBeNull()
    expect(button('Match again')).toBeNull()
    expect(button('Remove statement')).toBeNull()
    expect(document.body.textContent).not.toMatch(/IN_REVIEW|LOCKED/)
  })

  it('lets the person who sent it withdraw it but not approve it', () => {
    prepares()
    render(<ReconciliationTab />)
    openStatement()
    expect(screen.getByText(/Someone else approves this/)).toBeTruthy()
    expect(button(/^Approve and lock/)).toBeNull()
    expect(button(/^Reject/)).toBeNull()
    fireEvent.click(button(/^Withdraw REC-2026-001/)!)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Why is it withdrawn?'), { target: { value: 'Found one more line' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw reconciliation' }))
    const [decision, vars] = h.decide.mock.calls[0]!
    expect(decision).toBe('cancel')
    expect(vars).toEqual({ id: 'rec1', reason: 'Found one more line' })
    expect(ReconciliationReasonSchema.safeParse({ reason: (vars as { reason: string }).reason }).error).toBeUndefined()
  })

  it('lets a different High Rank person approve in one click, sending no reason', () => {
    approves()
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button(/^Approve and lock REC-2026-001/)!)
    const [decision, vars] = h.decide.mock.calls[0]!
    expect(decision).toBe('approve')
    expect(vars).toEqual({ id: 'rec1' })
    expect(DecideReconciliationSchema.safeParse({}).error).toBeUndefined()
    expect(button(/^Withdraw/)).toBeNull()
  })

  it('rejecting asks what needs fixing and sends the reason', () => {
    approves()
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button(/^Reject REC-2026-001/)!)
    const dialog = screen.getByRole('dialog')
    const submit = within(dialog).getByRole('button', { name: 'Reject reconciliation' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.change(within(dialog).getByLabelText('What needs fixing?'), { target: { value: 'Charges not booked' } })
    fireEvent.click(submit)
    expect(h.decide.mock.calls[0]![0]).toBe('reject')
    expect(h.decide.mock.calls[0]![1]).toEqual({ id: 'rec1', reason: 'Charges not booked' })
    expect(within(dialog).getByRole('button', { name: 'Keep waiting' })).toBeTruthy()
  })

  it('opens the report as a PDF', () => {
    prepares()
    render(<ReconciliationTab />)
    openStatement()
    fireEvent.click(button(/^Report for REC-2026-001/)!)
    expect(h.openPdf).toHaveBeenCalledWith('/finances/reconciliations/rec1/pdf')
  })
})

describe('a locked statement', () => {
  beforeEach(() => { h.signOff = signOff({ status: 'LOCKED', reviewedByName: 'Peter Mwale', lockedAt: '2026-12-02T08:00:00.000Z' }); allDone() })

  it('says it is locked, offers no matching, and lets High Rank reopen it with a reason', () => {
    approves()
    h.gates.add('statement.match'); h.gates.add('statement.import')
    render(<ReconciliationTab />)
    openStatement()
    expect(screen.getByText('Approved and locked')).toBeTruthy()
    expect(screen.getByText(/This statement is locked/)).toBeTruthy()
    expect(button(/^Unmatch line/)).toBeNull()
    expect(button('Remove statement')).toBeNull()
    fireEvent.click(button(/^Reopen REC-2026-001/)!)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/A difference that was written off stays posted/)).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('Why is it reopened?'), { target: { value: 'Wrong month was reconciled' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reopen reconciliation' }))
    expect(h.decide.mock.calls[0]![0]).toBe('reopen')
    expect(h.decide.mock.calls[0]![1]).toEqual({ id: 'rec1', reason: 'Wrong month was reconciled' })
    expect(within(dialog).getByRole('button', { name: 'Keep it locked' })).toBeTruthy()
  })

  it('offers Finance no reopen', () => {
    prepares()
    render(<ReconciliationTab />)
    openStatement()
    expect(button(/^Reopen/)).toBeNull()
  })
})

describe('the sign-offs list', () => {
  const rows = () => ([
    signOff(),
    signOff({ id: 'rec0', reconciliationNumber: 'REC-2026-000', status: 'REJECTED', closedReason: 'Charges not booked', reviewedByName: 'Peter Mwale' }),
    signOff({ id: 'rec2', reconciliationNumber: 'REC-2026-002', status: 'LOCKED' }),
    signOff({ id: 'rec3', reconciliationNumber: 'REC-2026-003', status: 'CANCELLED' }),
    signOff({ id: 'rec4', reconciliationNumber: 'REC-2026-004', status: 'REOPENED' }),
  ])

  it('shows every state in words, with a report only where something was sent for approval', () => {
    approves()
    h.signOffs = rows()
    render(<ReconciliationTab />)
    const items = screen.getAllByTestId('sign-off-row')
    expect(items).toHaveLength(5)
    const text = items.map((i) => i.textContent).join(' ')
    for (const word of ['Waiting for approval', 'Rejected', 'Approved and locked', 'Withdrawn', 'Reopened']) expect(text).toContain(word)
    expect(text).not.toMatch(/IN_REVIEW|REJECTED|LOCKED|CANCELLED|REOPENED/)
    expect(screen.queryByRole('button', { name: 'Report for REC-2026-000' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Report for REC-2026-003' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Report for REC-2026-002' })).toBeTruthy()
  })

  it('opens the statement behind a sign-off', () => {
    approves()
    h.signOffs = [signOff()]
    render(<ReconciliationTab />)
    fireEvent.click(screen.getByRole('button', { name: 'Open the statement for REC-2026-001' }))
    expect(screen.getByText('Back to statements')).toBeTruthy()
  })

  it('is left out for someone who may not see sign-offs', () => {
    viewer()
    h.signOffs = rows()
    render(<ReconciliationTab />)
    expect(screen.queryByTestId('sign-off-row')).toBeNull()
  })
})
