'use client'

/**
 * apps/web/src/app/(auth)/user-management/page.tsx
 *
 * [CHANGE TYPE]: MAJOR REWRITE (production fix, 2026-07-28)
 * [PURPOSE]:
 *   1. User Accounts is now filterable (search across name/email/uid/
 *      employee no/registration no) and sortable (User, Role, Status,
 *      Last Sign In), and grouped by role for easier navigation — the
 *      employee/registration numbers come from a new join in
 *      userManagementService.listUsers() (StaffProfile/Student by uid),
 *      since the raw Firebase Auth user list never carried them.
 *   2. Both User Accounts and System Health switched from bordered/
 *      rounded cards to flat, solid-background sections per instruction —
 *      text colors use the app's dark/light-aware tokens (text-body,
 *      text-muted, dark:text-white) throughout rather than fixed colors,
 *      so contrast holds in both themes.
 * [DEPENDS ON]: userManagementService.ts's listUsers() join (same session)
 *
 * [CHANGE TYPE]: TARGETED EDIT (production fix, 2026-08-25).
 * [PURPOSE]: "Add User" previously opened its own independent inline form
 *   (email/displayName/phone/role → POST /users), creating a bare Firebase
 *   Auth account with no linked Student/StaffProfile row — completely
 *   disconnected from the HR and Students domains and their forms/backend.
 *   Replaced with the real flow: AddUserTypeDialog asks Staff or Student,
 *   then this page renders the SAME components/hr/StaffForm.tsx the HR
 *   Directory's "Add Staff" uses, or the SAME components/students/
 *   StudentForm.tsx the Students page's "Add Student" uses — no duplicated
 *   fields, validation, or submit logic. Those forms invalidate only their
 *   own domain's query cache (queryKeys.hr.all() / queryKeys.students.
 *   all()), so this page now also invalidates queryKeys.admin.users() when
 *   either form closes, or the User Accounts table below would keep
 *   showing stale data until a manual refresh. useCreateUser/POST /users/
 *   userManagementService.createUser are left in place (unused by this
 *   page now) — CreateUserSchema's studentId/staffId link fields suggest a
 *   distinct "provision login for an already-existing record with no
 *   account yet" use case that may still need a home; removing that
 *   backend capability was out of scope for this fix.
 * [DEPENDS ON]: components/shared/AddUserTypeDialog.tsx (same session);
 *   POST /students widened to requireAnyPermission(['student.create',
 *   'userMgmt.createUser']) (server/routes/students.ts, same session) so
 *   admin's Student choice here doesn't 403 — see that file's header for
 *   the full rationale.
 */

import { useState, useMemo, Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { RoleGuard } from '@/components/shared/RoleGuard'
import { ModuleSurface } from '@/components/shared/ModuleSurface'
import Link from 'next/link'
import { AddUserTypeDialog, type NewUserType } from '@/components/shared/AddUserTypeDialog'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import { Modal } from '@/components/shared/Modal'
import { EntityHistoryList } from '@/components/history/EntityHistoryList'
import { StaffForm } from '@/components/hr/StaffForm'
import { StudentForm } from '@/components/students/StudentForm'
import { useUsers, useUpdateUserRole, useToggleUserDisabled, useSendPasswordReset } from '@/hooks/useAdmin'
import { useSystemHealth } from '@/hooks/useReports'
import { queryKeys } from '@/lib/api-client'
import type { ApiFirebaseUser, ApiUserListResponse, ApiSystemHealth, ApiServiceHealth } from '@shared/types/api'
import { UserPlus, Shield, Power, Key, Activity, Search, ArrowUpDown, Loader2, History } from 'lucide-react'
import { USER_ROLES, ROLE_LABELS } from '@shared/types/roles'
import { StatusText } from '@/components/shared/StatusText'
import { statusWord } from '@/lib/hills/statusWord'

export default function UserManagementPage() {
  return (
    <RoleGuard allowed={['admin']}>
      {/* useSearchParams() requires a Suspense boundary or `next build` fails —
          same convention as (public)/login/page.tsx and (auth)/exams/page.tsx. */}
      <Suspense fallback={<div className="p-3 sm:p-6 space-y-3"><div className="h-8 w-40 rounded-lg bg-surface animate-pulse" /><div className="h-48 rounded-xl bg-surface animate-pulse" /></div>}>
        <UserManagementContent />
      </Suspense>
    </RoleGuard>
  )
}

type SortKey = 'user' | 'role' | 'status' | 'lastSignIn'

// [PRODUCTION FIX 2026-07-28] Was defined inside UserManagementContent's
// render body — a new component definition every render, which resets any
// internal state and fails the static-components lint rule. Declared at
// module scope now, with the parent's sortKey/onToggle passed as explicit
// props instead of closed over.
function SortHeader({
  label, sortKeyVal, activeSortKey, onToggle,
}: {
  label: string
  sortKeyVal: SortKey
  activeSortKey: SortKey
  onToggle: (key: SortKey) => void
}) {
  return (
    <button
      onClick={() => onToggle(sortKeyVal)}
      className="flex items-center gap-1 text-xs font-heading font-semibold text-muted hover:text-body transition-colors"
    >
      {label}
      <ArrowUpDown className={`w-3 h-3 ${activeSortKey === sortKeyVal ? 'text-tone-teal' : 'text-muted/50'}`} aria-hidden />
    </button>
  )
}

function UserManagementContent() {
  const searchParams = useSearchParams()
  const tabParam = searchParams.get('tab')
  const initialTab: 'users' | 'health' = tabParam === 'health' ? 'health' : 'users'

  const [tab, setTab] = useState<'users' | 'health'>(initialTab)
  // Add User — step 1 is the type chooser; step 2 renders the matching
  // canonical form (StaffForm or StudentForm). addUserType doubles as the
  // "which form is open" flag, so only one of the two is ever mounted.
  const [showTypeChooser, setShowTypeChooser] = useState(false)
  const [addUserType, setAddUserType] = useState<NewUserType | null>(null)

  // ── Filters / sort ────────────────────────────────────────────────────
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'disabled'>('')
  const [sortKey, setSortKey] = useState<SortKey>('user')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [groupByRole, setGroupByRole] = useState(true)
  // [R15 fix — 1.3 sweep] Disabling a user account was a single unconfirmed
  // click; a stray tap in a long, sortable list locks a colleague out until
  // another admin notices and reverses it. Enabling a disabled account stays
  // unconfirmed (reversible, restorative) — only the disable direction is gated.
  const [pendingDisable, setPendingDisable] = useState<ApiFirebaseUser | null>(null)
  // [HC-3.2] The account whose change history is open.
  const [historyOf, setHistoryOf] = useState<ApiFirebaseUser | null>(null)

  const qc = useQueryClient()
  const { data: usersData } = useUsers()
  const { data: health } = useSystemHealth()
  const updateRole        = useUpdateUserRole()
  const toggleDisabled    = useToggleUserDisabled()
  const resetPassword     = useSendPasswordReset()

  // StaffForm/StudentForm each invalidate only their own domain's query
  // cache (queryKeys.hr.all() / queryKeys.students.all()) — correct for
  // their native pages, but this page's User Accounts table (GET /users)
  // needs its own cache invalidated too, or a newly-created account
  // wouldn't show up until a manual refresh. Fired on every close, not
  // just success — an extra refetch of already-current data is harmless.
  function closeUserForm() {
    setAddUserType(null)
    qc.invalidateQueries({ queryKey: queryKeys.admin.users() })
  }
  // [PRODUCTION FIX 2026-07-28] `?? []` created a fresh array reference on
  // every render, which defeated the filteredSorted useMemo below (its
  // dependency array saw "users" as different every time). Memoized so it
  // only actually changes when usersData itself changes.
  const users = useMemo(() => (usersData as ApiUserListResponse)?.users ?? [], [usersData])
  const h                 = health as ApiSystemHealth | undefined

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDir('asc')
    }
  }

  const filteredSorted = useMemo(() => {
    const q = search.trim().toLowerCase()
    let list = (users as ApiFirebaseUser[]).filter((u) => {
      if (roleFilter && u.role !== roleFilter) return false
      if (statusFilter === 'active' && u.disabled) return false
      if (statusFilter === 'disabled' && !u.disabled) return false
      if (q) {
        const haystack = [
          u.displayName, u.email, u.uid, u.employeeNo, u.registrationNo,
        ].filter(Boolean).join(' ').toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })

    const dir = sortDir === 'asc' ? 1 : -1
    list = [...list].sort((a, b) => {
      switch (sortKey) {
        case 'user':
          return dir * (a.displayName ?? a.email).localeCompare(b.displayName ?? b.email)
        case 'role':
          return dir * (a.role ?? '').localeCompare(b.role ?? '')
        case 'status':
          return dir * Number(a.disabled) - dir * Number(b.disabled)
        case 'lastSignIn':
          return dir * (new Date(a.lastSignIn ?? 0).getTime() - new Date(b.lastSignIn ?? 0).getTime())
        default:
          return 0
      }
    })
    return list
  }, [users, search, roleFilter, statusFilter, sortKey, sortDir])

  // Grouped-by-role view — each group internally respects the same sort.
  const grouped = useMemo(() => {
    if (!groupByRole) return null
    const map = new Map<string, ApiFirebaseUser[]>()
    for (const u of filteredSorted) {
      const key = u.role ?? 'unassigned'
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(u)
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [filteredSorted, groupByRole])

  function renderUserRow(u: ApiFirebaseUser) {
    const profileHref = u.staffProfileId
      ? `/hr/${u.staffProfileId}`
      : u.studentId
        ? `/students/${u.studentId}`
        : null

    return (
      <tr key={u.uid} className="hover:bg-page/60">
        <td className="px-4 py-3">
          {profileHref ? (
            <Link href={profileHref} className="block app-action">
              <p className="font-medium text-body">{u.displayName || u.email}</p>
              <p className="text-xs text-muted">{u.email}</p>
              <p className="text-xs text-muted font-mono mt-0.5">{u.uid}</p>
            </Link>
          ) : (
            <>
              <p className="font-medium text-body">{u.displayName || u.email}</p>
              <p className="text-xs text-muted">{u.email}</p>
              <p className="text-xs text-muted font-mono mt-0.5">{u.uid}</p>
            </>
          )}
        </td>
        <td className="px-4 py-3">
          <select
            aria-label={`Role for ${u.displayName ?? u.email}`}
            value={u.role ?? ''}
            onChange={(e) => updateRole.mutate({ uid: u.uid, role: e.target.value })}
            disabled={updateRole.isPending && updateRole.variables?.uid === u.uid}
            aria-busy={updateRole.isPending && updateRole.variables?.uid === u.uid}
            className="border border-base rounded-lg px-2 py-1 text-xs bg-page text-body focus:outline-none disabled:opacity-60"
          >
            {USER_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </select>
        </td>
        <td className="px-4 py-3">
          <span className={`text-xs font-semibold ${u.disabled ? 'text-tone-coral' : 'text-tone-teal'}`}>
            {u.disabled ? 'Disabled' : 'Active'}
          </span>
          {u.requiresPasswordChange && <span className="ml-1 text-xs text-tone-amber">Must change PW</span>}
        </td>
        <td className="px-4 py-3 text-xs text-muted">{u.lastSignIn ? new Date(u.lastSignIn).toLocaleDateString('en-MW') : 'Never'}</td>
        <td className="px-4 py-3 text-xs text-muted font-mono">{u.employeeNo ?? u.registrationNo ?? '—'}</td>
        <td className="px-4 py-3">
          <div className="flex items-center gap-1.5">
            <button
              onClick={() =>
                u.disabled
                  ? toggleDisabled.mutate({ uid: u.uid, disabled: false })
                  : setPendingDisable(u)
              }
              title={u.disabled ? 'Enable user' : 'Disable user'}
              disabled={toggleDisabled.isPending && toggleDisabled.variables?.uid === u.uid}
              aria-busy={toggleDisabled.isPending && toggleDisabled.variables?.uid === u.uid}
              className="p-1.5 hover:bg-page rounded-lg text-muted disabled:opacity-60">
              {toggleDisabled.isPending && toggleDisabled.variables?.uid === u.uid
                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                : <Power className="w-3.5 h-3.5" />}
            </button>
            <button onClick={() => resetPassword.mutate(u.uid)} title="Send password reset"
              disabled={resetPassword.isPending && resetPassword.variables === u.uid}
              aria-busy={resetPassword.isPending && resetPassword.variables === u.uid}
              className="p-1.5 hover:bg-page rounded-lg text-muted disabled:opacity-60">
              {resetPassword.isPending && resetPassword.variables === u.uid
                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                : <Key className="w-3.5 h-3.5" />}
            </button>
            <button type="button" onClick={() => setHistoryOf(u)} title="History"
              aria-label={`History of ${u.displayName ?? u.email}`}
              className="p-1.5 hover:bg-page rounded-lg text-muted">
              <History className="w-3.5 h-3.5" aria-hidden />
            </button>
          </div>
        </td>
      </tr>
    )
  }

  // ── Mobile (< md) card renderer ──────────────────────────────────────────
  // A six-column <table> cannot fit a phone: with no scroll container it
  // stretched past the ModuleSurface card and dragged the whole page sideways.
  // Below md each account is a stacked card instead (same data, same handlers
  // as renderUserRow); md+ keeps the table. Both are always in the DOM and
  // swapped by CSS only, so resizing across the breakpoint is seamless and
  // keeps filters/sort/scroll state.
  function renderUserCard(u: ApiFirebaseUser) {
    const profileHref = u.staffProfileId
      ? `/hr/${u.staffProfileId}`
      : u.studentId
        ? `/students/${u.studentId}`
        : null
    const identity = (
      <>
        <p className="font-medium text-body wrap-break-word">{u.displayName || u.email}</p>
        <p className="text-xs text-muted break-all">{u.email}</p>
      </>
    )
    const refNo = u.employeeNo ?? u.registrationNo

    return (
      <li key={u.uid} className="py-3 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {profileHref ? (
              <Link href={profileHref} className="block active:underline">{identity}</Link>
            ) : identity}
            <p className="text-xs text-muted font-mono mt-0.5 truncate">{u.uid}</p>
          </div>
          <span className={`shrink-0 text-xs font-semibold ${u.disabled ? 'text-tone-coral' : 'text-tone-teal'}`}>
            {u.disabled ? 'Disabled' : 'Active'}
          </span>
        </div>

        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
          {refNo && <span className="font-mono">{refNo}</span>}
          <span>Last sign-in: {u.lastSignIn ? new Date(u.lastSignIn).toLocaleDateString('en-MW') : 'Never'}</span>
          {u.requiresPasswordChange && <span className="text-tone-amber">Must change PW</span>}
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label={`Role for ${u.displayName ?? u.email}`}
            value={u.role ?? ''}
            onChange={(e) => updateRole.mutate({ uid: u.uid, role: e.target.value })}
            disabled={updateRole.isPending && updateRole.variables?.uid === u.uid}
            aria-busy={updateRole.isPending && updateRole.variables?.uid === u.uid}
            className="flex-1 min-w-0 min-h-11 border border-base rounded-lg px-2 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25 disabled:opacity-60"
          >
            {USER_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </select>
          <button
            type="button"
            onClick={() =>
              u.disabled
                ? toggleDisabled.mutate({ uid: u.uid, disabled: false })
                : setPendingDisable(u)
            }
            aria-label={u.disabled ? `Enable ${u.displayName ?? u.email}` : `Disable ${u.displayName ?? u.email}`}
            disabled={toggleDisabled.isPending && toggleDisabled.variables?.uid === u.uid}
            aria-busy={toggleDisabled.isPending && toggleDisabled.variables?.uid === u.uid}
            className="touch-target shrink-0 border border-base rounded-lg text-muted active:bg-page disabled:opacity-60"
          >
            {toggleDisabled.isPending && toggleDisabled.variables?.uid === u.uid
              ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
              : <Power className="w-4 h-4" aria-hidden />}
          </button>
          <button
            type="button"
            onClick={() => resetPassword.mutate(u.uid)}
            aria-label={`Send password reset to ${u.displayName ?? u.email}`}
            disabled={resetPassword.isPending && resetPassword.variables === u.uid}
            aria-busy={resetPassword.isPending && resetPassword.variables === u.uid}
            className="touch-target shrink-0 border border-base rounded-lg text-muted active:bg-page disabled:opacity-60"
          >
            {resetPassword.isPending && resetPassword.variables === u.uid
              ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
              : <Key className="w-4 h-4" aria-hidden />}
          </button>
          <button
            type="button"
            onClick={() => setHistoryOf(u)}
            aria-label={`History of ${u.displayName ?? u.email}`}
            className="touch-target shrink-0 border border-base rounded-lg text-muted active:bg-page"
          >
            <History className="w-4 h-4" aria-hidden />
          </button>
        </div>
      </li>
    )
  }

  return (
    <div className="space-y-4 md:space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-heading text-2xl font-bold text-brand-navy dark:text-white">System administration</h1>
          <p className="text-sm text-muted mt-0.5">User accounts, roles, and system health</p>
        </div>
        {tab === 'users' && (
          <button onClick={() => setShowTypeChooser(true)}
            className="flex items-center justify-center gap-2 min-h-11 bg-btn-brand text-btn-brand-fg px-4 py-2.5 rounded-xl text-sm font-semibold hover:bg-brand-teal-light">
            <UserPlus className="w-4 h-4" /> Add user
          </button>
        )}
      </div>

      <ModuleSurface>
      <div className="flex gap-1 border-b border-base" role="tablist">
        {([
          { id: 'users'  as const, label: 'User accounts', icon: Shield  },
          { id: 'health' as const, label: 'System health', icon: Activity },
        ]).map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => setTab(id)}
            role="tab" aria-selected={tab === id}
            className={`flex flex-1 sm:flex-none items-center justify-center gap-1.5 min-h-11 px-3 sm:px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${tab === id ? 'border-brand-teal text-tone-teal' : 'border-transparent text-muted hover:text-body'}`}>
            <Icon className="w-4 h-4" /> {label}
          </button>
        ))}
      </div>

      {tab === 'users' && (
        <>
          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 bg-surface sm:p-4">
            <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-50 sm:max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted pointer-events-none" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, email, UID, employee/reg. no…"
                className="w-full min-h-11 md:min-h-0 pl-9 pr-3 py-2 text-sm border border-base rounded-lg bg-page text-body placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-brand-teal/25"
              />
            </div>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="flex-1 min-w-0 sm:flex-none min-h-11 md:min-h-0 border border-base rounded-lg px-3 py-2 text-sm bg-page text-body focus:outline-none"
              aria-label="Filter by role"
            >
              <option value="">All roles</option>
              {USER_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as '' | 'active' | 'disabled')}
              className="flex-1 min-w-0 sm:flex-none min-h-11 md:min-h-0 border border-base rounded-lg px-3 py-2 text-sm bg-page text-body focus:outline-none"
              aria-label="Filter by status"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
            </select>
            {/* Sort — mobile only. md+ sorts via the table's column headers,
                which don't exist in the card layout. */}
            <div className="flex w-full items-center gap-2 md:hidden">
              <select
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as SortKey)}
                aria-label="Sort by"
                className="flex-1 min-w-0 min-h-11 border border-base rounded-lg px-3 py-2 text-sm bg-page text-body focus:outline-none"
              >
                <option value="user">Sort: user</option>
                <option value="role">Sort: role</option>
                <option value="status">Sort: status</option>
                <option value="lastSignIn">Sort: Last sign-in</option>
              </select>
              <button
                type="button"
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                aria-label={sortDir === 'asc' ? 'Ascending — tap for descending' : 'Descending — tap for ascending'}
                className="touch-target shrink-0 border border-base rounded-lg text-muted active:bg-page"
              >
                <ArrowUpDown className={`w-4 h-4 ${sortDir === 'desc' ? 'rotate-180' : ''}`} aria-hidden />
              </button>
            </div>
            <label className="flex items-center gap-2 min-h-11 md:min-h-0 text-sm text-body cursor-pointer md:ml-auto">
              <input type="checkbox" checked={groupByRole} onChange={(e) => setGroupByRole(e.target.checked)} className="accent-brand-teal w-4 h-4" />
              Group by role
            </label>
          </div>

          {/* Mobile (< md): stacked account cards */}
          <div className="md:hidden">
            {grouped ? (
              grouped.map(([role, rows]) => (
                <section key={role}>
                  <h2 className="py-2 text-xs font-heading font-bold text-tone-teal border-b border-base">
                    {role === 'unassigned' ? 'No role assigned' : ROLE_LABELS[role as keyof typeof ROLE_LABELS] ?? role} · {rows.length}
                  </h2>
                  <ul className="divide-y divide-base">{rows.map(renderUserCard)}</ul>
                </section>
              ))
            ) : (
              <ul className="divide-y divide-base">{filteredSorted.map(renderUserCard)}</ul>
            )}
          </div>

          {/* Desktop (md+): table. `table-scroll` is the safety net — if the
              columns ever exceed the card on a narrow tablet, the table pans
              inside its own region instead of stretching the page. */}
          <div className="hidden md:block bg-surface table-scroll">
            <table className="w-full text-sm border-collapse min-w-180">
              <thead>
                <tr className="bg-page border-b border-base">
                  <th className="px-4 py-3 text-left"><SortHeader label="User" sortKeyVal="user" activeSortKey={sortKey} onToggle={toggleSort} /></th>
                  <th className="px-4 py-3 text-left"><SortHeader label="Role" sortKeyVal="role" activeSortKey={sortKey} onToggle={toggleSort} /></th>
                  <th className="px-4 py-3 text-left"><SortHeader label="Status" sortKeyVal="status" activeSortKey={sortKey} onToggle={toggleSort} /></th>
                  <th className="px-4 py-3 text-left"><SortHeader label="Last sign in" sortKeyVal="lastSignIn" activeSortKey={sortKey} onToggle={toggleSort} /></th>
                  <th className="px-4 py-3 text-left text-xs font-heading font-semibold text-muted ">Employee / reg. no.</th>
                  <th className="px-4 py-3 text-left text-xs font-heading font-semibold text-muted ">Actions</th>
                </tr>
              </thead>
              {grouped ? (
                grouped.map(([role, rows]) => (
                  <tbody key={role} className="divide-y divide-base">
                    <tr className="bg-page/70">
                      <td colSpan={6} className="px-4 py-2 text-xs font-heading font-bold text-tone-teal ">
                        {role === 'unassigned' ? 'No role assigned' : ROLE_LABELS[role as keyof typeof ROLE_LABELS] ?? role} · {rows.length}
                      </td>
                    </tr>
                    {rows.map(renderUserRow)}
                  </tbody>
                ))
              ) : (
                <tbody className="divide-y divide-base">
                  {filteredSorted.map(renderUserRow)}
                </tbody>
              )}
            </table>
          </div>

          {filteredSorted.length === 0 && (
            <p className="text-center py-10 text-sm text-muted">No users match these filters.</p>
          )}
        </>
      )}

      {tab === 'health' && h && (
        <div className="space-y-4">
          <div className={`px-4 py-3 font-semibold text-sm flex items-center gap-2 ${h.overall === 'healthy' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'}`}>
            <Activity className="w-4 h-4" />
            System is {h.overall} · Checked {new Date(h.checkedAt).toLocaleTimeString()}
            · {h.actionsLast24h} actions last 24h · {h.activeUsersLastHr} active users last hour
          </div>
          <div className="grid gap-px sm:grid-cols-3 bg-base">
            {h.services.map((s: ApiServiceHealth) => (
              <div key={s.name} className="bg-surface p-4">
                <p className="font-semibold text-sm text-body">{s.name}</p>
                <StatusText tone={s.status === 'ok' ? 'success' : s.status === 'degraded' ? 'warning' : 'danger'} className="mt-1">{statusWord(s.status)}</StatusText>
                {s.latencyMs && <p className="text-xs text-muted mt-0.5">{s.latencyMs}ms</p>}
                {s.details && <p className="text-xs text-muted mt-0.5 truncate">{s.details}</p>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Add User — step 1: type chooser ─────────────────────────────── */}
      <AddUserTypeDialog
        open={showTypeChooser}
        onSelect={(type) => {
          setShowTypeChooser(false)
          setAddUserType(type)
        }}
        onCancel={() => setShowTypeChooser(false)}
      />

      {/* ── Add User — step 2: the SAME forms HR/Students use ───────────── */}
      {/* StaffForm/StudentForm each manage their own visible state and exit
          animation, then call onClose once — closeUserForm() clears the
          open flag and refreshes this page's User Accounts table. */}
      {addUserType === 'staff' && (
        <StaffForm key="add-user-staff-form" onClose={closeUserForm} />
      )}
      {addUserType === 'student' && (
        <StudentForm key="add-user-student-form" onClose={closeUserForm} />
      )}

      {historyOf && (
        <Modal title={`History: ${historyOf.displayName ?? historyOf.email}`} onClose={() => setHistoryOf(null)} size="l">
          <EntityHistoryList url={`/users/${historyOf.uid}/history`} />
        </Modal>
      )}

      <ConfirmDialog
        open={pendingDisable !== null}
        title={`Disable ${pendingDisable?.displayName ?? pendingDisable?.email ?? 'this user'}?`}
        description="They will be immediately signed out and unable to log back in until an admin re-enables their account."
        confirmLabel="Disable user"
        confirmingLabel="Disabling…"
        confirming={toggleDisabled.isPending}
        destructive
        onConfirm={() => {
          // Stays open with a spinner until the server answers.
          if (pendingDisable) toggleDisabled.mutate({ uid: pendingDisable.uid, disabled: true }, { onSettled: () => setPendingDisable(null) })
        }}
        onCancel={() => setPendingDisable(null)}
      />
      </ModuleSurface>
    </div>
  )
}