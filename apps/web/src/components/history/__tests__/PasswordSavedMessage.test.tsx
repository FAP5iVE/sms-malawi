/**
 * PasswordSavedMessage.test.tsx
 * [CHANGE TYPE]: NEW FILE. Historical Continuity HC-3.2: the last step after a password change can now fail when
 * the account history cannot be written. The page must say the new password is already saved, or the person goes
 * on typing the old one.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

const h = vi.hoisted(() => ({
  claims: {} as Record<string, unknown>,
  signedIn: true,
  updatePassword: vi.fn(),
  apiFetch: vi.fn(),
  replace: vi.fn(),
}))
const user = {
  email: 'new@school.mw',
  getIdTokenResult: async () => ({ claims: h.claims }),
  getIdToken: async () => 'token',
}

vi.mock('firebase/auth', () => ({
  EmailAuthProvider: { credential: () => ({}) },
  onAuthStateChanged: (_auth: unknown, next: (u: unknown) => void) => {
    queueMicrotask(() => next(h.signedIn ? user : null))
    return () => {}
  },
  reauthenticateWithCredential: async () => ({}),
  signInWithEmailAndPassword: async () => ({ user }),
  updatePassword: h.updatePassword,
}))
vi.mock('@/lib/firebase', () => ({ auth: { get currentUser() { return h.signedIn ? user : null } } }))
vi.mock('@/lib/api-client', () => ({ apiFetch: h.apiFetch }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: h.replace }) }))
vi.mock('@/components/providers/AuthProvider', () => ({ logout: vi.fn(async () => {}) }))
vi.mock('@/components/shared/AuthShell', () => ({ AuthShell: ({ children }: { children: ReactNode }) => children }))

import ChangePasswordPage from '@/app/(public)/change-password/page'

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

async function firstLogin() {
  h.claims = { requiresPasswordChange: true, role: 'teacher' }
  h.signedIn = true
  render(<ChangePasswordPage />)
  await screen.findByRole('heading', { name: 'Set your password' })
  type('New password', 'a-new-password')
  type('Confirm password', 'a-new-password')
  fireEvent.click(screen.getByRole('button', { name: 'Set Password & Continue' }))
}

async function voluntaryChange() {
  h.claims = { requiresPasswordChange: true, role: 'teacher' }
  h.signedIn = false
  render(<ChangePasswordPage />)
  await screen.findByRole('heading', { name: 'Change your password' })
  type('Email address', 'new@school.mw')
  type('Current password', 'temporary-one')
  type('New password', 'a-new-password')
  type('Confirm new password', 'a-new-password')
  fireEvent.click(screen.getByRole('button', { name: 'Update Password' }))
}

beforeEach(() => {
  h.updatePassword.mockReset().mockResolvedValue(undefined)
  h.apiFetch.mockReset().mockResolvedValue({ ok: true })
  h.replace.mockReset()
})

describe('change password: the step after the password is saved fails', () => {
  it('first login says the new password is saved, and pressing again finishes', async () => {
    h.apiFetch.mockRejectedValueOnce(new Error('could not be saved to the history'))
    await firstLogin()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Your new password is saved, but the last step did not finish. Press the button again.')

    fireEvent.click(screen.getByRole('button', { name: 'Set Password & Continue' }))
    await waitFor(() => expect(h.replace).toHaveBeenCalled())
  })

  it('a voluntary change says to sign in with the new password', async () => {
    h.apiFetch.mockRejectedValueOnce(new Error('could not be saved to the history'))
    await voluntaryChange()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Your new password is saved, but the last step did not finish. Sign in with your new password.')
  })

  it('still says the update failed when the password itself was not saved', async () => {
    h.updatePassword.mockRejectedValueOnce(new Error('network'))
    await firstLogin()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Failed to update password. Please try again.')
  })
})
