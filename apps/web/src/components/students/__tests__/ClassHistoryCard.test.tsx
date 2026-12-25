/**
 * ClassHistoryCard.test.tsx
 * Student 360 SIS-2.10 (manifest row 6A-8): the class history on the profile.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const placements = vi.fn()
vi.mock('@/hooks/useStudents', () => ({ useStudentPlacements: () => placements() }))

import { ClassHistoryCard } from '../ClassHistoryCard'

describe('Class history', () => {
  it('lists each placement with its dates and why it began and ended', () => {
    placements.mockReturnValue({
      isLoading: false, isError: false, refetch: vi.fn(),
      data: [
        {
          id: 'p2', className: 'Form 3 B', classStream: 'B', academicYear: '2026/2027',
          startDate: '2026-01-12T00:00:00.000Z', endDate: null, startReason: 'PROMOTION', endReason: null,
        },
        {
          id: 'p1', className: 'Form 2 B', classStream: 'B', academicYear: '2025/2026',
          startDate: '2025-01-13T00:00:00.000Z', endDate: '2026-01-11T00:00:00.000Z', startReason: 'ADMISSION', endReason: 'PROMOTED',
        },
      ],
    })
    render(<ClassHistoryCard studentId="s1" />)
    expect(screen.getByText('12 Jan 2026 to now · Promoted into the class')).toBeTruthy()
    expect(screen.getByText('13 Jan 2025 to 11 Jan 2026 · Admitted, then promoted')).toBeTruthy()
  })

  it('says when there is no history yet', () => {
    placements.mockReturnValue({ data: [], isLoading: false, isError: false, refetch: vi.fn() })
    render(<ClassHistoryCard studentId="s1" />)
    expect(screen.getByText('No class recorded yet.')).toBeTruthy()
  })

  it('offers a retry when it could not load', () => {
    const refetch = vi.fn()
    placements.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch })
    render(<ClassHistoryCard studentId="s1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })
})
