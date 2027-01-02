/**
 * PromotionEngine.drift.test.tsx
 * [CHANGE TYPE]: NEW FILE. Student 360 SIS-1.7 (parity rows 6A-14 and 6B-12).
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

let previews = 0

vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>()
  return {
    ...actual,
    apiFetch: async (path: string) => {
      if (path.endsWith('/eligibility')) return { eligible: true }
      if (path.endsWith('/preview')) {
        previews += 1
        return {
          academicYear: '2026/2027', nextAcademicYear: '2027/2028', totalStudents: 1,
          promoted: 1, repeating: 0, awaiting: 0, students: [], warnings: [],
        }
      }
      throw new actual.ApiError('Some students changed after the preview.', 409, {
        drift: [{
          studentId: 's1', registrationNo: 'SMS-2026-0001', fullName: 'Tadala Banda',
          expected: { status: 'ACTIVE', className: 'Form 1 A' },
          actual: { status: 'ARCHIVED', className: 'Form 1 A' },
        }],
      })
    },
  }
})
vi.mock('@/store/authStore', () => ({ useAuthStore: () => ({ role: 'admin' }) }))
vi.mock('@/store/motionStore', () => ({ useMotionEnabled: () => false }))
vi.mock('@/hooks/usePublic', () => ({ usePublicSchoolInfo: () => ({ data: { currentYear: '2026/2027' } }) }))

import { PromotionEngine } from '../PromotionEngine'

describe('PromotionEngine — a student changed after the preview', () => {
  it('lists who changed, withholds commit and offers a fresh preview', async () => {
    render(<PromotionEngine />)
    fireEvent.click(screen.getByRole('button', { name: /run preview/i }))
    fireEvent.click(await screen.findByRole('button', { name: /commit promotion/i }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: /commit|confirm/i }))

    expect(await screen.findByText('Students changed since the preview')).toBeInTheDocument()
    expect(screen.getByText('Tadala Banda')).toBeInTheDocument()
    expect(screen.getByText('Archived, Form 1 A')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /commit promotion/i })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Re-run preview' }))
    expect(await screen.findByRole('button', { name: /commit promotion/i })).toBeInTheDocument()
    expect(screen.queryByText('Students changed since the preview')).not.toBeInTheDocument()
    expect(previews).toBe(2)
  })
})
