/**
 * Student 360 SIS-6.5 — the Story tab: its states, its chapter chips, its year groups and "Load older".
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ result: {} as Record<string, unknown>, asked: [] as Array<string | null> }))
vi.mock('@/hooks/useStudents', () => ({
  useStudentTimeline: (_id: string, chapter: string | null) => { h.asked.push(chapter); return h.result },
  useStudentPlacements: () => ({}),
}))

import { StoryTab } from '../StoryTab'

const page = (events: unknown[], chapters = ['admission', 'journey']) => ({ pages: [{ events, chapters, nextCursor: null }] })
const event = (id: string, at: string, title: string) => ({ id, at, chapter: 'journey', type: 'x', title })
const base = { isLoading: false, isFetchNextPageError: false, hasNextPage: false, isFetchingNextPage: false, refetch: vi.fn(), fetchNextPage: vi.fn() }

beforeEach(() => { h.asked.length = 0 })

describe('Story tab', () => {
  it('shows that it is loading', () => {
    h.result = { ...base, isLoading: true }
    render(<StoryTab studentId="s1" />)
    expect(screen.getByRole('status', { name: 'Loading the story' })).toBeTruthy()
  })

  it('offers a retry when it could not load', () => {
    const refetch = vi.fn()
    h.result = { ...base, refetch }
    render(<StoryTab studentId="s1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })

  it('says when nothing is recorded', () => {
    h.result = { ...base, data: page([]) }
    render(<StoryTab studentId="s1" />)
    expect(screen.getByText('Nothing recorded yet.')).toBeTruthy()
  })

  it('groups events by academic year, September to August', () => {
    h.result = { ...base, data: page([event('b', '2026-09-02T00:00:00.000Z', 'Moved to Form 3'), event('a', '2026-08-30T00:00:00.000Z', 'Year closed')]) }
    render(<StoryTab studentId="s1" />)
    expect(screen.getAllByRole('heading').map((x) => x.textContent)).toEqual(['2026/2027', '2025/2026'])
  })

  it('offers only the chapters the server names, and asks for the one chosen', () => {
    h.result = { ...base, data: page([]) }
    render(<StoryTab studentId="s1" />)
    expect(screen.queryByRole('button', { name: 'Care' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Class journey' }))
    expect(h.asked.at(-1)).toBe('journey')
    expect(screen.getByRole('button', { name: 'Class journey' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Nothing recorded in this chapter yet.')).toBeTruthy()
  })

  it('loads older entries when asked', () => {
    const fetchNextPage = vi.fn()
    h.result = { ...base, hasNextPage: true, fetchNextPage, data: page([event('a', '2026-08-30T00:00:00.000Z', 'Year closed')]) }
    render(<StoryTab studentId="s1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Load older' }))
    expect(fetchNextPage).toHaveBeenCalled()
  })
})
