/**
 * actionKeys.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-06: the client keeps one idempotency key per money action.
 * [P1-08] apiAction sends a money action under that key.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { actionKeyFor, releaseActionKey, isKeyReuseError, apiAction, ApiError } from '@/lib/api-client'

vi.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: { getIdToken: async () => 'token' } }) }))

describe('action keys', () => {
  beforeEach(() => {
    releaseActionKey('payment:a')
    releaseActionKey('payment:b')
  })

  it('the same action keeps its key until released; other actions have their own', () => {
    const a = actionKeyFor('payment:a')
    expect(actionKeyFor('payment:a')).toBe(a)
    expect(actionKeyFor('payment:b')).not.toBe(a)
    releaseActionKey('payment:a')
    expect(actionKeyFor('payment:a')).not.toBe(a)
  })

  it('the key is one the server accepts', () => {
    expect(actionKeyFor('payment:a')).toMatch(/^[A-Za-z0-9_\-:.]{8,128}$/)
  })

  it('a stored key survives a reload', () => {
    sessionStorage.setItem('idempotency:payment:b', 'stored-key-123')
    expect(actionKeyFor('payment:b')).toBe('stored-key-123')
  })

  it('only the server’s key-reuse answer counts as key reuse', () => {
    expect(isKeyReuseError(new ApiError('x', 422, { code: 'IDEMPOTENCY_KEY_REUSED' }))).toBe(true)
    expect(isKeyReuseError(new ApiError('x', 409, { code: 'IN_PROGRESS' }))).toBe(false)
    expect(isKeyReuseError(new Error('x'))).toBe(false)
  })
})

describe('apiAction', () => {
  const answer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const sentKey = (call: unknown[]) => (call[1] as { headers: Record<string, string> }).headers['Idempotency-Key']
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    releaseActionKey('fine-pay:1')
  })
  afterEach(() => vi.unstubAllGlobals())

  const send = () => apiAction('fine-pay:1', '/finances/library-fines/1/pay', { method: 'PATCH' })

  it('sends the same key again after a lost connection, and a new one after the server confirms', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    await expect(send()).rejects.toMatchObject({ status: 0 })
    fetchMock.mockResolvedValueOnce(answer(200, { ok: true }))
    await expect(send()).resolves.toEqual({ ok: true })
    expect(sentKey(fetchMock.mock.calls[1]!)).toBe(sentKey(fetchMock.mock.calls[0]!))
    fetchMock.mockResolvedValueOnce(answer(200, { ok: true }))
    await send()
    expect(sentKey(fetchMock.mock.calls[2]!)).not.toBe(sentKey(fetchMock.mock.calls[0]!))
  })

  it('keeps the key after a refusal, so the corrected request reuses it', async () => {
    fetchMock.mockResolvedValueOnce(answer(422, { error: 'No budget.', code: 'NO_BUDGET' }))
    await expect(send()).rejects.toMatchObject({ status: 422, details: { code: 'NO_BUDGET' } })
    const first = sentKey(fetchMock.mock.calls[0]!)
    expect(actionKeyFor('fine-pay:1')).toBe(first)
  })

  it('a reused key tells the person to check the record, and is dropped', async () => {
    fetchMock.mockResolvedValueOnce(answer(422, { error: 'used', code: 'IDEMPOTENCY_KEY_REUSED' }))
    await expect(send()).rejects.toThrow(/already went through/)
    expect(actionKeyFor('fine-pay:1')).not.toBe(sentKey(fetchMock.mock.calls[0]!))
  })
})
