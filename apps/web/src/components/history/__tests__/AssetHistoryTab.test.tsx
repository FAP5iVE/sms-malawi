/**
 * Historical Continuity HC-3.4 — the History tab in an asset's detail window.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }))

vi.mock('@/lib/api-client', () => ({ apiFetch: h.apiFetch }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('asset=asset-9') }))
vi.mock('@/components/shared/RoleGuard', () => ({ RoleGuard: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/shared/PermissionGuard', () => ({ PermissionGuard: () => null }))
vi.mock('@/components/shared/StatCard', () => ({ StatCard: () => null, StatCardGrid: () => null }))
vi.mock('@/components/shared/StaffSelect', () => ({ StaffSelect: () => null }))
vi.mock('@/components/assets/InventoryOperationsTab', () => ({ InventoryOperationsTab: () => null }))
vi.mock('@/components/assets/StocktakesTab', () => ({ StocktakesTab: () => null }))
vi.mock('@/components/assets/LocationsTab', () => ({ LocationsTab: () => null }))
vi.mock('@/components/assets/AdvanceDialogsV2', () => ({ RecordAdvanceV2Dialog: () => null, ReconcileAdvanceDialog: () => null }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => false }), useFinanceAccess: () => ({ can: () => false }) }))
vi.mock('@/hooks/useAssets', () => ({
  useAssets: () => ({ data: [], isLoading: false }),
  useAsset: () => ({ data: { id: 'asset-9', name: 'Projector', category: 'IT_EQUIPMENT', status: 'IN_STORE', condition: 'GOOD', quantity: 1 } }),
  useAssetAssignments: () => ({ data: [] }),
  useReturnAsset: () => ({ mutate: vi.fn(), isPending: false }),
  useInventoryStats: () => ({ data: undefined }),
}))

import AssetsPage from '@/app/(auth)/assets/page'

beforeEach(() => {
  // jsdom has no scrollIntoView; the tab strip calls it to keep the active tab in view.
  Element.prototype.scrollIntoView = () => {}
  h.apiFetch.mockReset().mockResolvedValue({
    nextCursor: null,
    entries: [{ id: 'e1', at: '2026-03-02T08:00:00.000Z', by: 'Head Teacher', byRole: null, sentence: 'Disposed of', changes: [] }],
  })
})

describe('asset history', () => {
  it('sits on its own tab beside the details and custody records', async () => {
    render(<AssetsPage />)
    expect(await screen.findByText('Custody history')).toBeTruthy()
    expect(h.apiFetch).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('tab', { name: 'History' }))

    expect(await screen.findByText('Disposed of')).toBeTruthy()
    expect(screen.queryByText('Custody history')).toBeNull()
    expect(h.apiFetch).toHaveBeenCalledWith('/assets/asset-9/history')

    fireEvent.click(screen.getByRole('tab', { name: 'Details' }))
    expect(screen.getByText('Custody history')).toBeTruthy()
  })
})
