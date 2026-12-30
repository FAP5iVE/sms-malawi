// [P9-06] Go-live panel and the reason dialog (I-207).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'

const h = vi.hoisted(() => ({ sign: vi.fn(), ready: true }))
vi.mock('@/store/authStore', () => ({ useAuthStore: (pick: (s: { role: string }) => unknown) => pick({ role: 'finance' }) }))
vi.mock('@/hooks/useFinanceControl', () => ({
  useGoLive: (asked: boolean) => ({
    data: asked ? {
      generatedAt: '2027-01-05T08:00:00Z', ready: h.ready, live: false, signoffs: [],
      checks: [{ id: 'accounts', label: 'A payment account can receive student fees', level: 'blocker', ok: h.ready, detail: '1 active.' }],
    } : undefined,
    isFetching: false, error: null, refetch: vi.fn(),
  }),
  useSignGoLive: () => ({ mutate: h.sign, isPending: false, error: null }),
  useWithdrawGoLive: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}))

import { GoLivePanel } from '../GoLivePanel'
import { useReasonDialog } from '@/components/shared/ReasonDialog'
import { uatScriptsFor } from '@shared/types/finance-control'

const signButton = () => screen.getByRole('button', { name: /Sign off for Finance/ }) as HTMLButtonElement
const open = () => {
  render(<GoLivePanel />)
  fireEvent.click(screen.getByRole('button', { name: /Check go-live readiness/ }))
}
const complete = () => {
  for (const script of uatScriptsFor('finance')) fireEvent.click(screen.getByLabelText(script.title))
  fireEvent.change(screen.getByLabelText(/Where the backup is/), { target: { value: 'branch pre-golive' } })
}

describe('GoLivePanel', () => {
  it('signs only with every script ticked and a backup named', () => {
    open()
    expect(signButton().disabled).toBe(true)
    complete()
    fireEvent.click(signButton())
    expect(h.sign).toHaveBeenCalledWith({ scripts: uatScriptsFor('finance').map((s) => s.id), backupReference: 'branch pre-golive' })
    cleanup()
  })

  it('cannot be signed while something blocks', () => {
    h.ready = false
    open()
    complete()
    expect(signButton().disabled).toBe(true)
    cleanup()
  })
})

describe('useReasonDialog', () => {
  it('gives back the trimmed reason, or nothing on cancel', async () => {
    const got: string[] = []
    function Host() {
      const { ask, dialog } = useReasonDialog()
      return (<><button type="button" onClick={async () => got.push(await ask('Why?'))}>Reject</button>{dialog}</>)
    }
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    fireEvent.change(screen.getByLabelText('Why?'), { target: { value: '  wrong amount  ' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })) })
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })) })
    expect(got).toEqual(['wrong amount', ''])
    cleanup()
  })
})
