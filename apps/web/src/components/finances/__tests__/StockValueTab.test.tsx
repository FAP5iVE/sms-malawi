/**
 * apps/web/src/components/finances/__tests__/StockValueTab.test.tsx
 *
 * [PLAN]: Finance Hardening Plan P8-06. The Stock value screen against a stand-in API: the value against the ledger, the warning for
 *   stock with no value, goods received not yet invoiced, and that only High Rank sees the opening valuation.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({ fetch: vi.fn() }))
const rights = vi.hoisted(() => ({ gates: new Set<string>() }))

vi.mock('@/lib/api-client', async (original) => ({ ...(await original<typeof import('@/lib/api-client')>()), apiFetch: api.fetch }))
vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ can: (gate: string) => rights.gates.has(gate) }) }))

import { StockValueTab } from '../StockValueTab'

let data: Record<string, unknown>

function mount() {
  api.fetch.mockImplementation(async (path: string) => {
    if (!(path in data)) throw new Error(`unexpected request ${path}`)
    return data[path]
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={client}><StockValueTab /></QueryClientProvider>)
}

beforeEach(() => {
  api.fetch.mockReset()
  rights.gates = new Set(['stockValue.view'])
  data = {
    '/finance-stock-value/report': {
      asOf: '2026-12-23T08:00:00Z', method: 'WEIGHTED_AVERAGE', policyRevision: 1, totalValue: '1000.00', unvaluedItems: 1, ledgerBalance: '1000.00', difference: '0.00',
      rows: [{ itemId: 'it-1', itemCode: 'PEN', name: 'Pens', category: 'STATIONERY', unitOfMeasure: 'box', quantity: '15.00', valuedQuantity: '10.00', unitCost: '100.0000', value: '1000.00', unvalued: true }],
    },
    '/finance-stock-value/grni': { open: [{ goodsReceiptLineId: 'grl-1', itemName: 'Chalk', accruedAmount: '5000.00', clearedAmount: '2000.00', createdAt: '2026-12-01T00:00:00Z' }], totalOpen: '3000.00' },
    '/finance-stock-value/policies': [{ id: 'ip-1', revision: 1, label: 'DEFAULT (implementer default)', status: 'ACTIVE', method: 'WEIGHTED_AVERAGE', scope: 'ALL', categories: [], reason: null, proposedByUid: 'system', proposedAt: '2026-01-01T00:00:00Z', decidedByUid: null, decidedAt: null, decisionNote: null }],
    '/finance-stock-value/unvalued': [{ itemId: 'it-1', itemCode: 'PEN', name: 'Pens', category: 'STATIONERY', unitOfMeasure: 'box', quantity: '15.00', valuedQuantity: '10.00', unvaluedQuantity: '5.00' }],
  }
})

describe('the report', () => {
  it('shows the value, what the ledger holds and whether they agree', async () => {
    mount()
    expect(await screen.findByText('Stock is worth')).toBeTruthy()
    expect(screen.getByText('Agrees')).toBeTruthy()
    expect(screen.getByRole('row', { name: /Pens/ })).toBeTruthy()
  })

  it('warns that stock with no value makes the total too low', async () => {
    mount()
    expect(await screen.findByText(/1 item has stock with no value yet, so the total is understated/)).toBeTruthy()
    expect(screen.getByText('Part has no value')).toBeTruthy()
  })

  it('says when the books and the stores differ', async () => {
    ;(data['/finance-stock-value/report'] as Record<string, string>).difference = '250.00'
    mount()
    expect(await screen.findByText('Differs')).toBeTruthy()
  })

  it('lists what has been received and not yet invoiced, net of what has been cleared', async () => {
    mount()
    expect(await screen.findByText(/Chalk: .*3,000.* still to be invoiced/)).toBeTruthy()
  })
})

describe('the policy', () => {
  it('says the starting method is not confirmed by the school', async () => {
    mount()
    expect(await screen.findByText(/not one the school has confirmed/)).toBeTruthy()
    expect(screen.queryByText('Propose a new revision')).toBeNull()
  })

  it('lets Finance propose a revision', async () => {
    rights.gates = new Set(['stockValue.view', 'stockValue.manage'])
    mount()
    expect(await screen.findByText('Propose a new revision')).toBeTruthy()
  })
})

describe('the opening valuation', () => {
  it('is not shown to Finance or anyone without the approve right', async () => {
    rights.gates = new Set(['stockValue.view', 'stockValue.manage'])
    mount()
    await screen.findByText('Stock is worth')
    expect(screen.queryByText('Opening valuation')).toBeNull()
  })

  it('values only the items given a cost, as High Rank', async () => {
    rights.gates = new Set(['stockValue.view', 'stockValue.approve'])
    mount()
    const cost = await screen.findByLabelText('Cost each for Pens')
    const post = screen.getByRole('button', { name: /Post opening valuation/ }) as HTMLButtonElement
    expect(post.disabled).toBe(true)
    fireEvent.change(cost, { target: { value: '50.00' } })
    expect(post.disabled).toBe(false)
    api.fetch.mockImplementationOnce(async () => ({}))
    fireEvent.click(post)
    await waitFor(() => {
      const call = api.fetch.mock.calls.find((c) => c[0] === '/finance-stock-value/opening')
      expect(call).toBeTruthy()
      expect(JSON.parse(call![1].body)).toEqual({ lines: [{ itemId: 'it-1', unitCost: '50.00' }] })
    })
  })
})
