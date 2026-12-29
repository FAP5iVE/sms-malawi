/**
 * apps/web/src/components/finances/__tests__/RepairConsoleTab.test.tsx
 *
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.3, §5.4; SoD-12), P9-02. The Repair console against a stand-in API: who
 *   gets which button, the report by class, a check that did not finish, a report that no longer matches its fingerprint,
 *   a batch from prepare to reverse, and the manual-review list. P9-05: moving legacy cash (RB-10).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({ fetch: vi.fn() }))
const rights = vi.hoisted(() => ({ gates: new Set<string>() }))

vi.mock('@/lib/api-client', async (original) => ({ ...(await original<typeof import('@/lib/api-client')>()), apiFetch: api.fetch }))
vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ can: (gate: string) => rights.gates.has(gate) }) }))

import type { RepairBatchDetail, RepairReviewItemView, RepairRuleResult, RepairScanDetail } from '@shared/types/finance-repair'
import { RepairConsoleTab } from '../RepairConsoleTab'

const rule = (over: Partial<RepairRuleResult>): RepairRuleResult => ({
  id: 'RA-4', class: 'A', title: 'Payments with no payment number', action: 'Number them in date order.', owner: 'Finance',
  count: 0, amount: null, breakdown: null, items: [], truncated: false, note: null, failed: false, error: null, ...over,
})

const totals = { rules: 4, failed: 0, byClass: { A: { rulesWithFindings: 1, records: 3 }, B: { rulesWithFindings: 1, records: 120 }, C: { rulesWithFindings: 0, records: 0 } } }

function detail(over: Partial<RepairScanDetail> = {}): RepairScanDetail {
  return {
    id: 's2', scanNumber: 2, createdAt: '2026-12-21T08:00:00Z', createdByUid: 'u1', createdByName: 'Mercy Banda', rulesVersion: 1,
    reportHash: 'abcdef0123456789'.repeat(4), totals, hashVerified: true,
    report: {
      rulesVersion: 1, generatedAt: '2026-12-21T08:00:00Z', itemLimit: 50, totals,
      rules: [
        rule({ id: 'RA-4', class: 'A', count: 3, amount: '300.00', items: [{ sourceType: 'PAYMENT', sourceId: 'pay-1', amount: '100.00', occurredAt: '2026-01-05T00:00:00Z', evidence: {} }] }),
        rule({
          id: 'RB-1', class: 'B', title: 'Money records with no journal entry', owner: 'Finance', count: 120, amount: '12000.00', truncated: true,
          breakdown: { PAYMENT: 100, EXPENSE: 20 },
          items: [{
            sourceType: 'PAYMENT', sourceId: 'pay-9', amount: '100.00', occurredAt: '2026-02-01T00:00:00Z', evidence: { expectedReference: 'PAY-0000PAY9' },
            proposed: { entryKind: 'BACKFILL', entryDate: '2026-02-01', lines: [{ accountCode: '1000', debit: '100.00', description: 'Cash received' }, { accountCode: '4000', credit: '100.00', description: 'Tuition fee revenue' }] },
          }],
        }),
        rule({ id: 'RC-1', class: 'C', title: 'Same reference on more than one invoice', owner: 'Finance' }),
      ],
      controlAccountsBefore: { cutoverApplied: false, differences: [{ account: '2000', label: 'Payables', status: 'DIFFERS', difference: '40.00' }] },
      legacyCashBalance: '-250.00',
    },
    ...over,
  }
}

const older = { id: 's1', scanNumber: 1, createdAt: '2026-12-20T08:00:00Z', createdByUid: 'u1', createdByName: 'Mercy Banda', rulesVersion: 1, reportHash: 'x', totals }
const newest = { ...older, id: 's2', scanNumber: 2, createdAt: '2026-12-21T08:00:00Z' }

const batch = (over: Partial<RepairBatchDetail> = {}): RepairBatchDetail => ({
  id: 'b1', batchNumber: 7, scanId: 's2', scanNumber: 2, repairClass: 'A', ruleIds: ['RA-4'], status: 'PENDING_APPROVAL', cutoverDate: null,
  itemCount: 1, totalAmount: '100.00', preparedByUid: 'u1', preparedByName: 'Mercy Banda', preparedAt: '2026-12-22T08:00:00Z',
  decidedByName: null, decidedAt: null, decisionNote: null, appliedByName: null, appliedAt: null, backupReference: null,
  reversedByName: null, reversedAt: null, reversalReason: null, verification: null, itemsTruncated: false, cutoverEffect: null,
  items: [{ id: 'i1', seq: 1, ruleId: 'RA-4', sourceType: 'PAYMENT', sourceId: 'pay-1', amount: '100.00', summary: 'Number the payment of 2026-01-05.', postings: [], status: 'PLANNED', message: null }],
  ...over,
})

const finding: RepairReviewItemView = {
  id: 'f1', ruleId: 'RC-1', sourceType: 'INVOICE', sourceId: 'inv-1', amount: '50.00', evidence: 'Same reference twice', status: 'OPEN',
  assigneeUid: null, assigneeName: null, resolutionNote: null, resolvedByName: null, resolvedAt: null, createdAt: '2026-12-22T08:00:00Z',
}

let scanList: unknown
let scans: Record<string, RepairScanDetail>
let batches: RepairBatchDetail[]
let findings: RepairReviewItemView[]
let accounts: unknown[]

function mount() {
  api.fetch.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (path === '/finance-repair/scans' && init?.method === 'POST') return scans['s3']
    if (path === '/finance-repair/scans') return scanList
    if (path === '/finances/financial-accounts') return accounts
    if (path === '/finance-repair/batches' && init?.method === 'POST') return { batchId: 'b1', itemCount: 3, reviewCount: 2 }
    if (path === '/finance-repair/batches') return { batches }
    if (path === '/finance-repair/review-items') return { items: findings, open: findings.length }
    if (path === '/finance-repair/review-items/assignees') return [{ uid: 'u2', name: 'John Phiri' }]
    if (path.startsWith('/finance-repair/batches/') || path.startsWith('/finance-repair/review-items/')) return batches[0] ?? {}
    const id = path.split('/').pop()!
    return scans[id]
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={client}><RepairConsoleTab /></QueryClientProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  rights.gates = new Set(['repair.view'])
  scanList = { scans: [newest, older] }
  scans = { s2: detail(), s1: detail({ id: 's1', scanNumber: 1 }), s3: detail({ id: 's3', scanNumber: 3 }) }
  batches = []
  findings = []
  accounts = []
})

describe('Repair console', () => {
  it('says plainly that a scan changes no money, and offers a reader no way to change anything', async () => {
    batches = [batch({ status: 'APPROVED' })]
    findings = [finding]
    mount()
    expect(await screen.findByText(/it changes no money/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Open batch 7' }))
    expect(await screen.findByText('Number the payment of 2026-01-05.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /apply|approve|post|prepare|cancel|reverse|reject|resolved|list class/i })).toBeNull()
  })

  it('opens the newest scan and shows the findings by class', async () => {
    mount()
    expect(await screen.findByText('Scan 2')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Class A: mechanical fixes' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Class B: need approval' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Class C: manual review' })).toBeTruthy()
    expect(screen.getAllByText('3 records')).toHaveLength(2) // the class A card and the RA-4 row
    expect(screen.getAllByText('120 records')).toHaveLength(2) // the class B card and the RB-1 row
    expect(screen.getByText('Nothing found')).toBeTruthy() // class C
    expect(screen.getByText('None found')).toBeTruthy() // RC-1
  })

  it('shows what the books looked like before any repair', async () => {
    mount()
    await screen.findByText('Scan 2')
    expect(screen.getByText(/Legacy cash account 1000:/).textContent).toMatch(/250\.00/)
    expect(screen.getByText(/1 differ \(2000 by/).textContent).toMatch(/40\.00/)
    expect(screen.getByText(/expected until the opening balances/)).toBeTruthy()
  })

  it('says how many of a large finding are listed, and shows the entry a repair would post', async () => {
    mount()
    await screen.findByText('Scan 2')
    expect(screen.getByText('Show the first 1 of 120')).toBeTruthy()
    expect(screen.getByText(/PAYMENT: 100, EXPENSE: 20/)).toBeTruthy()
    expect(screen.getByText(/Entry that would be posted on/)).toBeTruthy()
    expect(screen.getByText(/1000 debit .*100\.00, Cash received/)).toBeTruthy()
    expect(screen.getByText(/4000 credit .*100\.00, Tuition fee revenue/)).toBeTruthy()
  })

  it('shows the fingerprint as matching', async () => {
    mount()
    expect(await screen.findByText(/Fingerprint matches \(abcdef012345\)/)).toBeTruthy()
  })

  it('warns when the stored report no longer matches its fingerprint', async () => {
    scans['s2'] = detail({ hashVerified: false })
    mount()
    expect(await screen.findByText(/no longer matches its stored fingerprint/)).toBeTruthy()
    expect(screen.queryByText(/Fingerprint matches/)).toBeNull()
  })

  it('does not call a check that failed a clean result', async () => {
    const failedTotals = { ...totals, failed: 1 }
    const bad = detail({ totals: failedTotals })
    bad.report = { ...bad.report, totals: failedTotals, legacyCashBalance: null, rules: [rule({ id: 'RB-10', class: 'B', title: 'Balance still held in legacy cash account 1000', failed: true, error: 'timeout' })] }
    scans['s2'] = bad
    mount()
    expect((await screen.findByRole('alert')).textContent).toMatch(/1 check did not finish/)
    expect(screen.getByText('Could not be checked')).toBeTruthy()
    expect(screen.getByText(/Legacy cash account 1000: could not be checked/)).toBeTruthy()
    expect(screen.queryByText('None found')).toBeNull()
  })

  it('says "at least" when a check stopped at its limit', async () => {
    const capped = detail()
    capped.report.rules = [rule({ id: 'RB-1', class: 'B', count: 2000, note: 'At least this many: the check stops at 2,000 records.' })]
    scans['s2'] = capped
    mount()
    expect(await screen.findByText('At least 2,000 records')).toBeTruthy()
  })

  it('lets a reader switch to an earlier scan', async () => {
    mount()
    await screen.findByText('Scan 2')
    fireEvent.click(screen.getByRole('button', { name: /Scan 1,/ }))
    await waitFor(() => expect(screen.getByText('Scan 1')).toBeTruthy())
    expect(api.fetch).toHaveBeenCalledWith('/finance-repair/scans/s1')
  })

  it('says so when no scan has been run yet', async () => {
    scanList = { scans: [] }
    mount()
    expect(await screen.findByText('No scan has been run yet.')).toBeTruthy()
  })
})

describe('Run a scan', () => {
  it('is not offered to someone who may only read (High Rank approves, Finance scans)', async () => {
    mount()
    await screen.findByText('Scan 2')
    expect(screen.queryByRole('button', { name: 'Run a scan' })).toBeNull()
  })

  it('runs a scan for Finance and then shows its report', async () => {
    rights.gates = new Set(['repair.view', 'repair.scan'])
    mount()
    await screen.findByText('Scan 2')
    fireEvent.click(screen.getByRole('button', { name: 'Run a scan' }))
    await waitFor(() => expect(api.fetch).toHaveBeenCalledWith('/finance-repair/scans', { method: 'POST' }))
    const heading = await screen.findByText('Scan 3')
    expect(within(heading.parentElement!).getByText(/run by Mercy Banda/)).toBeTruthy()
  })

  it('shows the reason when a scan cannot be run', async () => {
    rights.gates = new Set(['repair.view', 'repair.scan'])
    mount()
    await screen.findByText('Scan 2')
    api.fetch.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method === 'POST') throw new Error('The database is busy.')
      return path === '/finance-repair/scans' ? scanList : scans[path.split('/').pop()!]
    })
    fireEvent.click(screen.getByRole('button', { name: 'Run a scan' }))
    expect(await screen.findByText(/The database is busy\./)).toBeTruthy()
  })
})

/** The last body sent to a path. */
const sent = (path: string) => {
  const call = [...api.fetch.mock.calls].reverse().find(([p, init]) => p === path && init?.method === 'POST')
  return call ? JSON.parse(call[1].body as string) as Record<string, unknown> : undefined
}

describe('Repair batches', () => {
  it('prepares the class A rules the scan found, leaving out the ones unticked', async () => {
    rights.gates = new Set(['repair.view', 'repair.prepare'])
    scans['s2'] = detail()
    scans['s2']!.report.rules = [rule({ id: 'RA-2', title: 'Unlinked credits', count: 1 }), rule({ id: 'RA-4', count: 3 })]
    mount()
    fireEvent.click(await screen.findByRole('checkbox', { name: /RA-2/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Prepare batch' }))
    expect((await screen.findByRole('status')).textContent).toMatch(/3 changes.*2 records were left for manual review/)
    expect(sent('/finance-repair/batches')).toEqual({ scanId: 's2', repairClass: 'A', ruleIds: ['RA-4'] })
  })

  it('lets High Rank approve a waiting batch, or reject it with a reason', async () => {
    rights.gates = new Set(['repair.view', 'repair.approve'])
    batches = [batch()]
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Open batch 7' }))
    const reject = await screen.findByRole('button', { name: 'Reject' })
    expect((reject as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Approve batch 7' }))
    await waitFor(() => expect(sent('/finance-repair/batches/b1/approve')).toEqual({}))
  })

  it('applies an approved batch only once the backup is named', async () => {
    rights.gates = new Set(['repair.view', 'repair.apply'])
    batches = [batch({ status: 'APPROVED' })]
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Open batch 7' }))
    const apply = await screen.findByRole('button', { name: 'Apply batch' })
    expect((apply as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Backup taken before applying'), { target: { value: 'pre-P9-02-branch' } })
    fireEvent.click(apply)
    await waitFor(() => expect(sent('/finance-repair/batches/b1/apply')).toEqual({ backupReference: 'pre-P9-02-branch' }))
  })

  it('shows the checks of an applied batch and lets High Rank reverse it', async () => {
    rights.gates = new Set(['repair.view', 'repair.reverse'])
    batches = [batch({
      status: 'APPLIED',
      verification: {
        checkedAt: '2026-12-22T09:00:00Z', applied: 1, skipped: 0, trialBalance: { debit: '5.00', credit: '5.00', balanced: true },
        controlAccounts: [], cutoverApplied: false, legacyCashBalance: '0.00', auditChain: { ok: false, checked: 4, reason: 'entry 3' }, remaining: [{ ruleId: 'RA-4', count: 0, failed: false }],
      },
    })]
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Open batch 7' }))
    expect(await screen.findByText(/Trial balance agrees/)).toBeTruthy()
    expect(screen.getByText(/Audit chain broken: entry 3/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Why the whole batch is reversed'), { target: { value: 'wrong records' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reverse batch' }))
    await waitFor(() => expect(sent('/finance-repair/batches/b1/reverse')).toEqual({ reason: 'wrong records' }))
  })
})

describe('Class B', () => {
  const run = {
    sourceType: 'PAYROLL_RUN', sourceId: 'run-1', amount: '700.00', occurredAt: '2026-03-01T00:00:00Z',
    evidence: { reference: 'PAY-2026-03', net: '700.00', paye: '200.00', pension: '0.00', attested: ['PAYROLL_PAYE'] },
  }
  const scanOf = () => {
    const found = detail()
    found.report.rules = [
      rule({ id: 'RB-2', class: 'B', title: 'Old entries posted twice', count: 1 }),
      rule({ id: 'RB-6', class: 'B', title: 'Runs with no payment record', count: 1, items: [run] }),
    ]
    return found
  }

  it('prepares what the books show without asking for evidence', async () => {
    rights.gates = new Set(['repair.view', 'repair.prepare'])
    scans['s2'] = scanOf()
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare class B batch' }))
    await waitFor(() => expect(sent('/finance-repair/batches')).toEqual({ scanId: 's2', repairClass: 'B', ruleIds: ['RB-2'] }))
  })

  it('sends an attested payment only with its day, reference and evidence file', async () => {
    rights.gates = new Set(['repair.view', 'repair.prepare'])
    scans['s2'] = scanOf()
    mount()
    const button = await screen.findByRole('button', { name: 'Prepare class B batch' }) as HTMLButtonElement
    // PAYE is already attested and there is no pension, so only the salaries are offered.
    expect(screen.queryByRole('checkbox', { name: /PAYE [^a-z]*\d/ })).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: /PAY-2026-03, Net salaries/ }))
    expect(button.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/^Day paid: PAY-2026-03/), { target: { value: '2026-03-31' } })
    fireEvent.change(screen.getByLabelText(/^Reference: PAY-2026-03/), { target: { value: ' BANK-77 ' } })
    expect(button.disabled).toBe(true)
    const file = new File(['statement'], 'march.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('Evidence for what you attest (statement, voucher or cash count)'), { target: { files: [file] } })
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    await waitFor(() => expect(api.fetch.mock.calls.some(([p, init]) => p === '/finance-repair/batches' && init?.method === 'POST')).toBe(true))
    const body = api.fetch.mock.calls.find(([p, init]) => p === '/finance-repair/batches' && init?.method === 'POST')![1].body as FormData
    expect(JSON.parse(body.get('ruleIds') as string)).toEqual(['RB-2', 'RB-6'])
    expect(JSON.parse(body.get('attestations') as string)).toEqual([
      { ruleId: 'RB-6', payrollRunId: 'run-1', component: 'PAYROLL_NET', paidOn: '2026-03-31', reference: 'BANK-77' },
    ])
    expect((body.get('file') as File).name).toBe('march.pdf')
  })
})

describe('Manual review', () => {
  it('lets Finance give a finding to someone and resolve it with a note', async () => {
    rights.gates = new Set(['repair.view', 'repair.review'])
    findings = [finding]
    mount()
    expect(await screen.findByText('Same reference twice')).toBeTruthy()
    await screen.findByRole('option', { name: 'John Phiri' })
    fireEvent.change(screen.getByLabelText('Who looks at RC-1 INVOICE inv-1'), { target: { value: 'u2' } })
    await waitFor(() => expect(sent('/finance-repair/review-items/f1/assign')).toEqual({ assigneeUid: 'u2' }))
    fireEvent.change(screen.getByLabelText('What was done'), { target: { value: 'Checked with the bank' } })
    await waitFor(() => expect((screen.getByRole('button', { name: 'Mark resolved' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Mark resolved' }))
    await waitFor(() => expect(sent('/finance-repair/review-items/f1/resolve')).toEqual({ note: 'Checked with the bank' }))
  })
})

describe('Legacy cash (RB-10)', () => {
  const legacyScan = () => detail({
    report: {
      ...detail().report,
      rules: [rule({ id: 'RB-10', class: 'B', title: 'Balance still held in legacy cash account 1000', count: 1, amount: '5000.00' })],
    },
  })

  it('sends a move only with its account, amount, day, reference and evidence file', async () => {
    rights.gates = new Set(['repair.view', 'repair.prepare'])
    scans['s2'] = legacyScan()
    accounts = [
      { id: 'fa-1', displayName: 'NBM Main', accountNumberMasked: '••••1234', status: 'ACTIVE' },
      { id: 'fa-2', displayName: 'Old Account', accountNumberMasked: null, status: 'ARCHIVED' },
    ]
    mount()
    const button = await screen.findByRole('button', { name: 'Prepare class B batch' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    await screen.findByRole('option', { name: 'NBM Main · ••••1234' })
    expect(screen.queryByRole('option', { name: 'Old Account' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Payment account, line 1'), { target: { value: 'fa-1' } })
    fireEvent.change(screen.getByLabelText('Amount, line 1'), { target: { value: '3500.50' } })
    fireEvent.change(screen.getByLabelText('Held on, line 1'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('Reference, line 1'), { target: { value: ' STMT-12 ' } })
    expect(button.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Evidence for what you attest (statement, voucher or cash count)'), {
      target: { files: [new File(['statement'], 'dec.pdf', { type: 'application/pdf' })] },
    })
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    await waitFor(() => expect(api.fetch.mock.calls.some(([p, init]) => p === '/finance-repair/batches' && init?.method === 'POST')).toBe(true))
    const body = api.fetch.mock.calls.find(([p, init]) => p === '/finance-repair/batches' && init?.method === 'POST')![1].body as FormData
    expect(JSON.parse(body.get('ruleIds') as string)).toEqual(['RB-10'])
    expect(JSON.parse(body.get('attestations') as string)).toEqual([
      { ruleId: 'RB-10', financialAccountId: 'fa-1', amount: 3500.5, asOfDate: '2026-12-01', reference: 'STMT-12' },
    ])
  })
})
