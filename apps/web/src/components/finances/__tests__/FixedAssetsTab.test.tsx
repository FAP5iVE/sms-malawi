/**
 * apps/web/src/components/finances/__tests__/FixedAssetsTab.test.tsx
 *
 * [PLAN]: Finance Hardening Plan P8-05. The Fixed assets screen against a stand-in API: who sees the request forms and who sees
 *   Approve and Reject, the register, a depreciation preview before posting, reversing only the latest run, and the unconfirmed-policy note.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({ fetch: vi.fn() }))
const rights = vi.hoisted(() => ({ gates: new Set<string>() }))

vi.mock('@/lib/api-client', async (original) => ({ ...(await original<typeof import('@/lib/api-client')>()), apiFetch: api.fetch }))
vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ can: (gate: string) => rights.gates.has(gate) }) }))

import { FixedAssetsTab } from '../FixedAssetsTab'

const record = (over: Record<string, unknown> = {}) => ({
  id: 'rec-1', assetId: 'a1', assetTag: 'T-001', assetName: 'Science lab bench', category: 'LAB_EQUIPMENT', kind: 'OPENING', status: 'ACTIVE', method: 'STRAIGHT_LINE',
  usefulLifeMonths: 96, annualRatePercent: null, cost: '480000.00', residualValue: '0.00', accumulatedDepreciation: '60000.00', carryingAmount: '420000.00',
  capitalisedAt: '2026-01-01T00:00:00Z', depreciateFrom: '2026-02-01T00:00:00Z', policyRevision: 1, requestedByUid: 'u-fin', decidedByUid: 'u-boss', disposal: null, ...over,
})
const rules = Object.fromEntries(['FURNITURE', 'IT_EQUIPMENT', 'LAB_EQUIPMENT', 'SPORTS_EQUIPMENT', 'KITCHEN_EQUIPMENT', 'VEHICLE', 'MAINTENANCE_TOOL', 'OTHER']
  .map((c) => [c, { method: 'STRAIGHT_LINE', usefulLifeMonths: 60, residualPercent: 0 }]))
const policy = { id: 'pol-1', revision: 1, label: 'DEFAULT (implementer default, to be confirmed by the school)', status: 'ACTIVE', capitalisationThreshold: '100000.00', rules, reason: null, proposedByUid: 'system', proposedAt: '2026-01-01T00:00:00Z', decidedByUid: null, decidedAt: null, decisionNote: null }

let data: Record<string, unknown>

function mount() {
  api.fetch.mockImplementation(async (path: string) => {
    const key = path.split('?')[0]!
    if (!(key in data)) throw new Error(`unexpected request ${path}`)
    return data[key]
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={client}><FixedAssetsTab /></QueryClientProvider>)
}

beforeEach(() => {
  api.fetch.mockReset()
  rights.gates = new Set(['fixedAsset.view'])
  data = {
    '/finance-assets/summary': { count: 1, cost: '480000.00', accumulatedDepreciation: '60000.00', carryingAmount: '420000.00' },
    '/finance-assets/records': [record()],
    '/finance-assets/records/pending': [],
    '/finance-assets/records/capitalisable': [{ id: 'a2', assetTag: 'T-002', name: 'Old minibus', category: 'VEHICLE', acquisitionCost: '9000000.00' }],
    '/finance-assets/disposals/open': [],
    '/finance-assets/policies': [policy],
    '/finance-assets/depreciation/periods': [{ periodId: 'p-oct', label: 'October 2026', endDate: '2026-10-31T00:00:00Z', status: 'OPEN', posted: false }],
    '/finance-assets/depreciation/preview': { periodId: 'p-oct', periodEnd: '2026-10-31T00:00:00Z', assetCount: 1, totalAmount: '5000.00', policyRevision: 1, lines: [{ recordId: 'rec-1', assetName: 'Science lab bench', assetTag: 'T-001', amount: '5000.00', accumulatedAfter: '65000.00', carryingAfter: '415000.00' }] },
    '/finance-assets/depreciation/runs': [
      { id: 'run-2', runNumber: 2, periodId: 'p-sep', periodEnd: '2026-09-30T00:00:00Z', status: 'POSTED', assetCount: 1, totalAmount: '5000.00', policyRevision: 1, postedByUid: 'u-fin', postedAt: '2026-10-02T00:00:00Z', reversedAt: null, reversalReason: null },
      { id: 'run-1', runNumber: 1, periodId: 'p-aug', periodEnd: '2026-08-31T00:00:00Z', status: 'POSTED', assetCount: 1, totalAmount: '5000.00', policyRevision: 1, postedByUid: 'u-fin', postedAt: '2026-09-02T00:00:00Z', reversedAt: null, reversalReason: null },
    ],
  }
})

describe('the register', () => {
  it('shows the totals and each asset with what it is worth now', async () => {
    mount()
    expect(await screen.findByText('Science lab bench')).toBeTruthy()
    const row = screen.getByRole('row', { name: /Science lab bench/ })
    expect(within(row).getByText(/420,000/)).toBeTruthy()
    expect(screen.getByText('Assets held')).toBeTruthy()
  })

  it('gives a view-only person no forms and no Dispose button', async () => {
    mount()
    await screen.findByText('Science lab bench')
    expect(screen.queryByRole('button', { name: /Dispose of/ })).toBeNull()
    expect(screen.queryByText(/Put an asset the school already has/)).toBeNull()
  })

  it('gives Finance the request form and a Dispose button', async () => {
    rights.gates = new Set(['fixedAsset.view', 'fixedAsset.manage'])
    mount()
    await screen.findByText('Science lab bench')
    expect(screen.getByRole('button', { name: 'Dispose of Science lab bench' })).toBeTruthy()
    expect(await screen.findByText(/Put an asset the school already has on the register/)).toBeTruthy()
  })

  it('sends a capitalisation request for approval', async () => {
    rights.gates = new Set(['fixedAsset.view', 'fixedAsset.manage'])
    mount()
    const asset = await screen.findByLabelText('Asset')
    await screen.findByRole('option', { name: /Old minibus/ })
    fireEvent.change(asset, { target: { value: 'a2' } })
    await waitFor(() => expect((screen.getByLabelText(/^Cost/) as HTMLInputElement).value).toBe('9000000.00'))
    fireEvent.click(screen.getByRole('button', { name: 'Send for approval' }))
    await waitFor(() => expect(api.fetch).toHaveBeenCalledWith('/finance-assets/records', expect.objectContaining({ method: 'POST' })))
    const call = api.fetch.mock.calls.find((c) => c[0] === '/finance-assets/records' && c[1]?.method === 'POST')!
    expect(JSON.parse(call[1].body)).toEqual({ assetId: 'a2', kind: 'OPENING', cost: '9000000.00' })
  })
})

describe('waiting for approval', () => {
  beforeEach(() => {
    data['/finance-assets/records/pending'] = [record({ id: 'rec-9', status: 'PENDING', assetName: 'Donated projector', kind: 'DONATION', cost: '250000.00', accumulatedDepreciation: '0.00' })]
  })

  it('shows Approve and Reject to someone who can approve, and sends the decision', async () => {
    rights.gates = new Set(['fixedAsset.view', 'fixedAsset.approve'])
    mount()
    fireEvent.click(await screen.findByRole('button', { name: /Approve Donated for Donated projector/ }))
    await waitFor(() => expect(api.fetch).toHaveBeenCalledWith('/finance-assets/records/rec-9/approve', expect.objectContaining({ method: 'POST' })))
  })

  it('asks for a reason before it rejects', async () => {
    rights.gates = new Set(['fixedAsset.view', 'fixedAsset.approve'])
    mount()
    fireEvent.click(await screen.findByRole('button', { name: /Reject Donated for Donated projector/ }))
    const send = screen.getByRole('button', { name: 'Reject' })
    expect((send as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/Why is this rejected/), { target: { value: 'Not ours' } })
    fireEvent.click(send)
    await waitFor(() => expect(api.fetch).toHaveBeenCalledWith('/finance-assets/records/rec-9/reject', expect.objectContaining({ body: JSON.stringify({ note: 'Not ours' }) })))
  })

  it('shows the waiting request to Finance without any decision buttons', async () => {
    rights.gates = new Set(['fixedAsset.view', 'fixedAsset.manage'])
    mount()
    expect(await screen.findByText(/Donated projector/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull()
  })
})

describe('depreciation', () => {
  async function openDepreciation() {
    fireEvent.click(await screen.findByRole('button', { name: 'Depreciation' }))
  }

  it('previews a month before anything is posted', async () => {
    rights.gates = new Set(['fixedAsset.view', 'fixedAsset.manage'])
    mount()
    await openDepreciation()
    fireEvent.click(await screen.findByRole('button', { name: 'Preview October 2026' }))
    expect(await screen.findByText(/Nothing is posted until you press Post/)).toBeTruthy()
    expect(api.fetch).not.toHaveBeenCalledWith('/finance-assets/depreciation/runs', expect.objectContaining({ method: 'POST' }))
    fireEvent.click(screen.getByRole('button', { name: 'Post depreciation' }))
    await waitFor(() => expect(api.fetch).toHaveBeenCalledWith('/finance-assets/depreciation/runs', expect.objectContaining({ body: JSON.stringify({ periodId: 'p-oct' }) })))
  })

  it('does not offer to post to someone who can only view', async () => {
    mount()
    await openDepreciation()
    fireEvent.click(await screen.findByRole('button', { name: 'Preview October 2026' }))
    await screen.findByText(/Nothing is posted until you press Post/)
    expect(screen.queryByRole('button', { name: 'Post depreciation' })).toBeNull()
  })

  it('offers to reverse only the latest run, and only to someone who can approve', async () => {
    rights.gates = new Set(['fixedAsset.view', 'fixedAsset.approve'])
    mount()
    await openDepreciation()
    expect(await screen.findByRole('button', { name: 'Reverse run 2' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reverse run 1' })).toBeNull()
  })
})

describe('the policy', () => {
  it('says the starting figures are not yet confirmed by the school', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Policy' }))
    expect(await screen.findByRole('note')).toHaveProperty('textContent', expect.stringContaining('not figures the school has confirmed'))
    expect(screen.getByText(/Items costing .*100,000.* or more are capitalised/)).toBeTruthy()
    expect(screen.queryByText('Propose a new revision')).toBeNull()
  })

  it('lets Finance propose a revision', async () => {
    rights.gates = new Set(['fixedAsset.view', 'fixedAsset.manage'])
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Policy' }))
    expect(await screen.findByText('Propose a new revision')).toBeTruthy()
  })
})
