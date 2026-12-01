/**
 * moneyRetryKeys.test.tsx
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-12 (X-12; Part 4 §1.5, Part 5 §2).
 *
 * The money screens send the SAME Idempotency-Key when an action is sent again after a lost answer, and a new one
 * once the server has confirmed it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

vi.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: { getIdToken: async () => 'token' } }) }))

import { useBulkGenerateInvoices, useRecordPayment } from '@/hooks/useFinances'
import { useRunPayroll } from '@/hooks/usePayroll'

const fetchMock = vi.fn()
const answer = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const headersOf = (call: number) => (fetchMock.mock.calls[call]![1] as { headers: Record<string, string> }).headers
const keyOf = (call: number) => headersOf(call)['Idempotency-Key']

function mount<T>(hook: () => T) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  return renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
}

beforeEach(() => {
  sessionStorage.clear()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

/** Send, lose the answer, send again, then send once more after the confirmation. */
async function lostThenConfirmed<V>(send: (variables: V) => Promise<unknown>, variables: V) {
  fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await act(async () => { await expect(send(variables)).rejects.toMatchObject({ status: 0 }) })
  fetchMock.mockImplementation(async () => answer({}))
  await act(async () => { await send(variables) })
  await act(async () => { await send(variables) })
  expect(keyOf(0)).toMatch(/^[A-Za-z0-9_\-:.]{8,128}$/)
  expect(keyOf(1)).toBe(keyOf(0))
  expect(keyOf(2)).not.toBe(keyOf(0))
}

const bulk = {
  classId: 'ALL', academicYear: '2026/2027', term: 1, includeMandatory: true, includeEnrolledOptional: true,
  applyScholarships: true, consumeAdvanceCredit: true, dryRun: false,
}

describe('money screens keep one key per action until it is confirmed', () => {
  it('recording a payment', async () => {
    const { result } = mount(useRecordPayment)
    await lostThenConfirmed((v) => result.current.mutateAsync(v), {
      invoiceId: 'inv-retry-1', amount: 100, method: 'CASH' as const,
    } as never)
  })

  it('a payment the server had already recorded is not reported as recorded, and the next one starts afresh', async () => {
    const { result } = mount(useRecordPayment)
    const pay = { invoiceId: 'inv-replay-1', amount: 100, method: 'CASH' as const } as never
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200, headers: { 'Idempotent-Replay': 'true' } }))
    await act(async () => { await expect(result.current.mutateAsync(pay)).rejects.toMatchObject({ name: 'ReplayedActionError' }) })
    fetchMock.mockImplementation(async () => answer({}))
    await act(async () => { await result.current.mutateAsync(pay) })
    expect(keyOf(1)).not.toBe(keyOf(0))
  })

  it('running payroll', async () => {
    const { result } = mount(useRunPayroll)
    await lostThenConfirmed((v) => result.current.mutateAsync(v), { month: 11, year: 2031 })
  })

  it('generating invoices in bulk', async () => {
    const { result } = mount(useBulkGenerateInvoices)
    await lostThenConfirmed((v) => result.current.mutateAsync(v), bulk)
  })

  it('another month or another class gets its own key', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const payroll = mount(useRunPayroll)
    const invoices = mount(useBulkGenerateInvoices)
    await act(async () => {
      await payroll.result.current.mutateAsync({ month: 1, year: 2032 }).catch(() => undefined)
      await payroll.result.current.mutateAsync({ month: 2, year: 2032 }).catch(() => undefined)
      await invoices.result.current.mutateAsync({ ...bulk, classId: 'form-1' }).catch(() => undefined)
      await invoices.result.current.mutateAsync({ ...bulk, classId: 'form-2' }).catch(() => undefined)
    })
    expect(new Set([keyOf(0), keyOf(1), keyOf(2), keyOf(3)]).size).toBe(4)
  })

  it('a preview of bulk invoices sends no key', async () => {
    fetchMock.mockImplementation(async () => answer({}))
    const { result } = mount(useBulkGenerateInvoices)
    await act(async () => { await result.current.mutateAsync({ ...bulk, dryRun: true }) })
    expect(headersOf(0)).not.toHaveProperty('Idempotency-Key')
  })
})
