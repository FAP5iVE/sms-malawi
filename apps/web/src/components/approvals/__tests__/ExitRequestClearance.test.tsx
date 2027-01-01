/**
 * ExitRequestClearance.test.tsx
 * Student 360 SIS-4.2: whoever decides an exit request sees what is outstanding now.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { ClearanceSnapshot } from '@shared/types/clearance'
import type { ApprovalItem } from '@shared/constants/approvals'

const refetch = vi.fn()
const asked = vi.fn()
let queries: Record<string, { data?: ClearanceSnapshot; isLoading?: boolean; isError?: boolean }> = {}

vi.mock('@/hooks/useStudents', () => ({
  useExitClearances: (ids: string[]) => {
    asked(ids)
    return ids.map((id) => ({ isLoading: false, isError: false, refetch, ...queries[id] }))
  },
}))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => true }),
  useFinanceAccess: () => ({ offers: (_gate: string, before: boolean) => before }),
}))
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: { role: string }) => unknown) => select({ role: 'high_rank' }) }))

import { ApprovalDecisionDialog } from '../ApprovalDecisionDialog'
import { ApprovalDetailDialog } from '../ApprovalDetailDialog'

const clear: ClearanceSnapshot = {
  asOf: '2026-12-27T08:00:00.000Z', academicYear: '2026/2027', term: 1, holds: [], clear: true,
  fees: { outstanding: '0.00', openInvoices: 0, unappliedCredit: '0.00' },
  schol: { activeScholarships: 0, sponsorBalances: '0.00' },
  library: { activeLoans: [], unpaidFines: 0, unpaidFineAmount: '0.00' },
}
const owing: ClearanceSnapshot = {
  ...clear, clear: false, holds: ['fees'],
  fees: { outstanding: '45000.00', openInvoices: 1, unappliedCredit: '0.00' },
}

function request(id: string, payload: Record<string, unknown>, studentId?: string): ApprovalItem {
  return {
    key: `pending_action:${id}`, source: 'pending_action', sourceId: id, module: 'students', typeLabel: 'Record change',
    title: 'Archive student', summary: `Archive student record ${id} — outstanding: old text`, status: 'PENDING',
    sourceStatus: 'PENDING', requester: { uid: 'u', name: 'Clerk', role: 'lower_rank' }, amount: null, details: [],
    payload, createdAt: '2026-12-20T08:00:00.000Z', decidedAt: null, decidedBy: null, decisionNotes: null,
    expiresAt: null, href: '/students', isMine: false,
    capabilities: { canApprove: true, canReject: true, canReturn: false, canCancel: false, blockedReason: null },
    ...(studentId ? { exitStudentId: studentId } : {}),
  }
}

const REFUSED = /approval will be refused/
const decide = (items: ApprovalItem[], action: 'approve' | 'reject' = 'approve') =>
  render(<ApprovalDecisionDialog target={{ items, action }} busy={false} error={null} onClose={vi.fn()} onConfirm={vi.fn()} />)
const confirm = () => screen.getByRole('button', { name: /^Confirm:/ })

describe('an exit request at approval', () => {
  beforeEach(() => {
    queries = { s1: { data: owing }, s2: { data: clear } }
    asked.mockReset()
  })

  it('shows what is outstanding now before approving', () => {
    decide([request('Ada', { clearanceAck: true, exitReason: 'TRANSFERRED_OUT' }, 's1')])
    expect(screen.getByText('Outstanding now')).toBeInTheDocument()
    expect(screen.getByText(/45,000.*in unpaid fees/)).toBeInTheDocument()
    expect(screen.queryByText(REFUSED)).not.toBeInTheDocument()
    expect(confirm()).toBeEnabled()
  })

  it('says approval will be refused when the requester confirmed nothing', () => {
    decide([request('Ada', { exitReason: 'TRANSFERRED_OUT' }, 's1')])
    expect(screen.getByText(REFUSED)).toBeInTheDocument()
  })

  it('does not say so for a death', () => {
    decide([request('Ada', { exitReason: 'DECEASED' }, 's1')])
    expect(screen.queryByText(REFUSED)).not.toBeInTheDocument()
  })

  it('waits for the check before it can be approved', () => {
    queries = { s1: { isLoading: true } }
    decide([request('Ada', {}, 's1')])
    expect(screen.getByRole('status')).toHaveTextContent('Checking what is outstanding')
    expect(confirm()).toBeDisabled()
  })

  it('offers another try when the check fails', () => {
    queries = { s1: { isError: true } }
    decide([request('Ada', {}, 's1')])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })

  it('names each student with items in a bulk approval', () => {
    decide([request('Ada', { clearanceAck: true }, 's1'), request('Ben', {}, 's2')])
    expect(screen.getByText('1 of 2 students have outstanding items now')).toBeInTheDocument()
    expect(screen.getByText('Archive student record Ada')).toBeInTheDocument()
    expect(screen.queryByText('Archive student record Ben')).not.toBeInTheDocument()
  })

  it('names the student when the exit is one of several requests', () => {
    decide([request('Ada', { clearanceAck: true }, 's1'), request('Edit', {})])
    expect(screen.getByText('Archive student record Ada')).toBeInTheDocument()
  })

  it('reads nothing for a rejection or for another kind of request', () => {
    decide([request('Ada', {}, 's1')], 'reject')
    decide([request('Edit', {})])
    expect(asked.mock.calls.every(([ids]) => ids.length === 0)).toBe(true)
  })

  it('shows it in the request details too', () => {
    render(<ApprovalDetailDialog item={request('Ada', { clearanceAck: true }, 's1')} onClose={vi.fn()} onAction={vi.fn()} />)
    expect(screen.getByText('Outstanding now')).toBeInTheDocument()
  })
})
