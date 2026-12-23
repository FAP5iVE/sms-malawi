/**
 * apps/web/src/components/finances/__tests__/RepairConsoleTab.test.tsx
 *
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.3, §5.4; SoD-12). The Repair console against a stand-in API: who gets the
 *   Run a scan button, the report by class, a check that did not finish, and a report that no longer matches its fingerprint.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({ fetch: vi.fn() }))
const rights = vi.hoisted(() => ({ gates: new Set<string>() }))

vi.mock('@/lib/api-client', async (original) => ({ ...(await original<typeof import('@/lib/api-client')>()), apiFetch: api.fetch }))
vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ can: (gate: string) => rights.gates.has(gate) }) }))

import type { RepairRuleResult, RepairScanDetail } from '@shared/types/finance-repair'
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

let scanList: unknown
let scans: Record<string, RepairScanDetail>

function mount() {
  api.fetch.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (path === '/finance-repair/scans' && init?.method === 'POST') return scans['s3']
    if (path === '/finance-repair/scans') return scanList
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
})

describe('Repair console', () => {
  it('says plainly that a scan changes no money, and offers no way to apply anything', async () => {
    mount()
    expect(await screen.findByText(/it changes no money/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /apply|approve|post/i })).toBeNull()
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
