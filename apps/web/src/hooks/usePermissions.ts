'use client'

import { useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useAuthStore } from '@/store/authStore'
import { apiFetch, queryKeys } from '@/lib/api-client'
import {
  hasPermission,
  hasAllPermissions,
  hasAnyPermission,
  getPermissionsForRole,
  canPassFinanceGate,
  type FinanceGate,
  type Permission,
} from '@shared/types/permissions'

// ─── RETURN TYPE ─────────────────────────────────────────

export interface UsePermissionsReturn {
  /**
   * Check whether the current user holds a specific permission.
   * Returns false if the user is not authenticated.
   */
  can: (permission: Permission) => boolean

  /**
   * Check whether the current user holds ALL of the provided permissions.
   * Returns false if the user is not authenticated or any permission is missing.
   */
  canAll: (permissions: readonly Permission[]) => boolean

  /**
   * Check whether the current user holds AT LEAST ONE of the provided permissions.
   * Returns false if the user is not authenticated.
   */
  canAny: (permissions: readonly Permission[]) => boolean

  /**
   * Array of all permissions the current user's role holds.
   * Useful for debugging or rendering capability summaries.
   * Returns empty array if the user is not authenticated.
   */
  allPermissions: Permission[]

  /**
   * Whether the auth state has fully initialised.
   * Permission checks return false while this is false.
   */
  isInitialized: boolean
}

// ─── HOOK ────────────────────────────────────────────────

/**
 * Provides synchronous permission check utilities for client components.
 *
 * All functions are memoized with useCallback and return stable references
 * unless the user's role changes — safe to use in dependency arrays.
 *
 * @example
 *   const { can, canAny } = usePermissions()
 *
 *   if (can('student.create')) {
 *     // show create button
 *   }
 *   if (canAny(['finance.approveExpense', 'finance.rejectExpense'])) {
 *     // show approval controls
 *   }
 */
export function usePermissions(): UsePermissionsReturn {
  const { role, initialized, superUser } = useAuthStore()

  // Memoize each checker so callers can safely include them in
  // useEffect / useMemo dependency arrays without triggering re-renders
  // on every render cycle.

  const can = useCallback(
    (permission: Permission): boolean => {
      if (!initialized || !role) return false
      return hasPermission(role, permission, superUser)
    },
    [role, initialized, superUser]
  )

  const canAll = useCallback(
    (permissions: readonly Permission[]): boolean => {
      if (!initialized || !role) return false
      return hasAllPermissions(role, permissions, superUser)
    },
    [role, initialized, superUser]
  )

  const canAny = useCallback(
    (permissions: readonly Permission[]): boolean => {
      if (!initialized || !role) return false
      return hasAnyPermission(role, permissions, superUser)
    },
    [role, initialized, superUser]
  )

  const allPermissions: Permission[] =
    initialized && role ? getPermissionsForRole(role, superUser) : []

  return {
    can,
    canAll,
    canAny,
    allPermissions,
    isInitialized: initialized,
  }
}

// ─── FINANCE ACCESS [P1-10] ──────────────────────────────

export interface UseFinanceAccessReturn {
  /** False until the rules in force are known; `can` answers false until then. */
  ready: boolean
  /** The rules could not be read. Nothing is offered; call `retry`. */
  isError: boolean
  retry: () => void
  /** True when `finance.v2.permissions` is on. */
  permissionsV2: boolean
  /** [P4-02] True when `finance.v2.expenses` is on: approval books the expense as owed; payment is a separate step. */
  expensesV2: boolean
  /** [P7] True when cash control (transfers, reconciliation, cashbook) is switched on. */
  cashControlOn: boolean
  /** May the signed-in person do this finance action? The server decides the same way. */
  can: (gate: FinanceGate) => boolean
  /**
   * For a control a screen already shows or hides by its own rule: that rule
   * (`before`) stays while the flag is off; the table decides once it is on.
   * Until the answer arrives (or if it cannot be read) the screen's own rule
   * applies, so nothing changes while the flag is off. The server decides
   * every request either way.
   */
  offers: (gate: FinanceGate, before: boolean) => boolean
}

/**
 * Finance actions are offered from the table the server enforces
 * (FINANCE_GATES), under whichever rules the `finance.v2.permissions` flag
 * selects. With the flag off a screen keeps the rule it had (`offers`).
 *
 * @example
 *   const finance = useFinanceAccess()
 *   const canRecord = finance.offers('payment.record', can('finance.recordPayment'))
 */
export function useFinanceAccess(): UseFinanceAccessReturn {
  const { role, initialized, superUser } = useAuthStore()
  const signedIn = initialized && !!role
  const query = useQuery({
    queryKey: queryKeys.finances.access(),
    queryFn: () => apiFetch<{ permissionsV2: boolean; expensesV2?: boolean; cashControlOn?: boolean }>('/finances/access'),
    // The guardian portal has no finance screens and may not call this.
    enabled: signedIn && role !== 'parent',
    staleTime: 60_000,
  })
  const v2 = query.data?.permissionsV2

  const can = useCallback(
    (gate: FinanceGate): boolean => {
      if (!initialized || !role || v2 === undefined) return false
      return canPassFinanceGate(gate, { role, superUser }, v2)
    },
    [role, initialized, superUser, v2],
  )

  const offers = useCallback(
    (gate: FinanceGate, before: boolean): boolean => (v2 === true ? can(gate) : before),
    [v2, can],
  )

  return {
    ready: v2 !== undefined,
    isError: query.isError && v2 === undefined,
    retry: () => { void query.refetch() },
    permissionsV2: v2 === true,
    expensesV2: query.data?.expensesV2 === true,
    cashControlOn: query.data?.cashControlOn === true,
    can,
    offers,
  }
}
