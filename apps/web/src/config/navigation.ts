/**
 * [CHANGE TYPE]: MAJOR REWRITE
 * [FILE]: apps/web/src/config/navigation.ts
 * [R-PHASE]: R16 — Constants Centralization (Phase 10B Plan)
 * [PURPOSE]: Per-page role lists are no longer hand-maintained here. Each
 *   NavItem's `roles` is now sourced from the single shared PAGE_ACCESS map
 *   (@shared/constants/pageAccess) that proxy.ts also consumes, so the two
 *   can never drift apart (they had: proxy.ts held the R3 corrections adding
 *   'hr' to /finances and 'student' to /reports; this file previously did
 *   not — that drift is now structurally impossible). rolesFor() fails loudly
 *   if a nav href has no PAGE_ACCESS entry, rather than silently rendering an
 *   item with empty roles. Everything else (structure, icons, mobileLabel,
 *   badges, ordering, doc comments) is unchanged.
 *
 * Single source of truth for the authenticated shell navigation.
 *
 * Both Sidebar.tsx and MobileBottomNav.tsx consume this config — adding a new
 * page requires exactly ONE entry here (plus its PAGE_ACCESS entry), nowhere
 * else.
 *
 * Architecture:
 *   • Pure data module — no React, no hooks, no side effects.
 *   • NavItem defines structure; role/permission filtering happens in
 *     useNavigation().
 *   • Badge keys are resolved to live counts inside useNavigation().
 *   • mobileLabel is constrained to ≤9 chars — the mobile bottom nav tab uses
 *     text-[10px], so longer strings truncate visually.
 *
 * [DEPENDS ON]: @shared/constants/pageAccess (PAGE_ACCESS)
 */

import type { LucideIcon } from 'lucide-react'
import {
  LayoutDashboard,
  Users,
  BookOpen,
  GraduationCap,
  Clock,
  Banknote,
  Library,
  UserCog,
  Bell,
  CalendarDays,
  BarChart2,
  Award,
  ClipboardList,
  ClipboardCheck,
  ShieldCheck,
  CheckSquare,
  Settings,
  Activity,
  Images,
  Boxes,
} from 'lucide-react'

import type { UserRole }   from '@shared/types/roles'
import type { Permission } from '@shared/types/permissions'
import { PAGE_ACCESS }     from '@shared/constants/pageAccess'

/**
 * Resolves the shared PAGE_ACCESS role list for a nav href. Throws if the
 * href has no PAGE_ACCESS entry — a missing entry is a configuration bug, not
 * a silently-empty nav item.
 */
function rolesFor(href: string): readonly UserRole[] {
  const roles = PAGE_ACCESS[href]
  if (!roles) {
    throw new Error(`navigation.ts: no PAGE_ACCESS entry for nav href "${href}"`)
  }
  return roles
}

// ─────────────────────────────────────────────────────────────────────────────
// BADGE KEYS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Named sources for numeric badge counts on navigation items.
 *
 * 'pendingActions'      — requests awaiting THIS user's review (/approvals/badge).
 * 'unreadNotifications' — Unread Firestore notification document count.
 */
export type NavBadgeKey = 'pendingActions' | 'unreadNotifications'

// ─────────────────────────────────────────────────────────────────────────────
// NAV ITEM TYPE
// ─────────────────────────────────────────────────────────────────────────────

export interface NavItem {
  /** Full label displayed in the expanded sidebar and the mobile "More" sheet. */
  readonly label: string

  /** Shortened label for the mobile bottom nav tab bar (≤9 characters). */
  readonly mobileLabel: string

  /**
   * Route pathname. Must exactly match a key in PAGE_ACCESS so sidebar active
   * state and route protection stay in sync.
   */
  readonly href: string

  /** Lucide icon component rendered at 16px in the sidebar, 20px in mobile nav. */
  readonly icon: LucideIcon

  /**
   * Roles that can see this navigation item — sourced from the shared
   * PAGE_ACCESS map, never hand-listed here. Filtering is applied inside
   * useNavigation().
   */
  readonly roles: readonly UserRole[]

  /**
   * Optional fine-grained permission gate beyond role membership.
   * If set, the item is hidden unless can(permission) returns true.
   */
  readonly permission?: Permission

  /**
   * If set, a numeric badge is rendered on this nav item. The count is
   * resolved by useNavigation(). A count of 0 or undefined suppresses it.
   */
  readonly badge?: NavBadgeKey
}

// ─────────────────────────────────────────────────────────────────────────────
// NAVIGATION ITEMS — ordered by sidebar priority (top → bottom)
// ─────────────────────────────────────────────────────────────────────────────

export const NAV_ITEMS: readonly NavItem[] = [
  // ── Universal ─────────────────────────────────────────────────────────────
  {
    label:       'Dashboard',
    mobileLabel: 'Home',
    href:        '/dashboard',
    icon:        LayoutDashboard,
    roles:       rolesFor('/dashboard'),
  },

  // ── Academic / Student Operations ─────────────────────────────────────────
  {
    label:       'Students',
    mobileLabel: 'Students',
    href:        '/students',
    icon:        Users,
    roles:       rolesFor('/students'),
  },
  {
    label:       'Classes',
    mobileLabel: 'Classes',
    href:        '/classes',
    icon:        BookOpen,
    roles:       rolesFor('/classes'),
  },
  {
    label:       'My Attendance',
    mobileLabel: 'Attendance',
    href:        '/attendance',
    icon:        ClipboardCheck,
    roles:       rolesFor('/attendance'),
  },
  {
    label:       'Exams',
    mobileLabel: 'Exams',
    href:        '/exams',
    icon:        GraduationCap,
    roles:       rolesFor('/exams'),
  },
  {
    label:       'Timetable',
    mobileLabel: 'Timetable',
    href:        '/timetable',
    icon:        Clock,
    roles:       rolesFor('/timetable'),
  },

  // ── Finance ───────────────────────────────────────────────────────────────
  {
    label:       'Finances',
    mobileLabel: 'Finance',
    href:        '/finances',
    icon:        Banknote,
    roles:       rolesFor('/finances'),
  },

  // ── Library ───────────────────────────────────────────────────────────────
  {
    label:       'Library',
    mobileLabel: 'Library',
    href:        '/library',
    icon:        Library,
    roles:       rolesFor('/library'),
  },

  // ── Assets ────────────────────────────────────────────────────────────────
  {
    label:       'Assets & Inventory',
    mobileLabel: 'Assets',
    href:        '/assets',
    icon:        Boxes,
    roles:       rolesFor('/assets'),
  },

  // ── HR ────────────────────────────────────────────────────────────────────
  {
    label:       'HR',
    mobileLabel: 'HR',
    href:        '/hr',
    icon:        UserCog,
    roles:       rolesFor('/hr'),
  },

  // ── Communications ────────────────────────────────────────────────────────
  {
    label:       'Announcements',
    mobileLabel: 'Notices',
    href:        '/announcements',
    icon:        Bell,
    roles:       rolesFor('/announcements'),
    badge:       'unreadNotifications',
  },
  {
    label:       'Gallery',
    mobileLabel: 'Gallery',
    href:        '/gallery-admin',
    icon:        Images,
    roles:       rolesFor('/gallery-admin'),
  },
  {
    label:       'Calendar',
    mobileLabel: 'Calendar',
    href:        '/calendar',
    icon:        CalendarDays,
    roles:       rolesFor('/calendar'),
  },

  // ── Analytics ─────────────────────────────────────────────────────────────
  {
    label:       'Reports',
    mobileLabel: 'Reports',
    href:        '/reports',
    icon:        BarChart2,
    roles:       rolesFor('/reports'),
  },
  {
    label:       'Monitoring',
    mobileLabel: 'Monitor',
    href:        '/monitoring',
    icon:        Activity,
    roles:       rolesFor('/monitoring'),
    permission:  'monitoring.view',
  },
  // [OVERHAUL] The old split between a universal "Placements" cohort console
  // and a student-only "My Placement" page is gone — one merged page with
  // internal tabs (Registry & Analytics, MSCE Advisory, Staff Entry, Claims
  // Verification, Student Claim Portal), each tab gated by its own
  // permission inside the page. Universally visible because the Registry &
  // Analytics and MSCE Advisory tabs are open to every role.
  {
    label:       'Placements',
    mobileLabel: 'Placement',
    href:        '/placements',
    icon:        Award,
    roles:       rolesFor('/placements'),
    permission:  'placement.view',
  },

  // ── Administration ────────────────────────────────────────────────────────
  {
    label:       'Applications',
    mobileLabel: 'Apply',
    href:        '/applications',
    icon:        ClipboardList,
    roles:       rolesFor('/applications'),
  },
  // [Guardian Portal] Staff side of the parent portal: review queue, per-student guardians,
  // bulk onboarding and the access log. Gated on guardian.view (admin, high_rank, lower_rank
  // all hold it); the individual actions inside the page check their own permissions.
  {
    label:       'Guardians',
    mobileLabel: 'Guardians',
    href:        '/guardians',
    icon:        Users,
    roles:       rolesFor('/guardians'),
    permission:  'guardian.view',
  },
  // [PRODUCTION FIX] New nav entry — PendingActionsPanel.tsx (student/class
  // edit-request approvals) had no page and no nav entry anywhere, so
  // nothing reviewers needed to act on was ever reachable except by typing
  // a URL nobody was told about. The 'pendingActions' badge key already
  // existed and was wired to /pending-actions/counts but was sitting on
  // User Mgmt below, a page that doesn't render this queue at all and that
  // high_rank — one of the two actual reviewer roles — can't even open.
  // [Student 360 SIS-5.3] What is being done about students who were flagged.
  {
    label:       'Cases',
    mobileLabel: 'Cases',
    href:        '/cases',
    icon:        ClipboardList,
    roles:       rolesFor('/cases'),
    permission:  'student.viewRiskStatus',
  },
  {
    label:       'Approvals',
    mobileLabel: 'Approvals',
    href:        '/approvals',
    icon:        CheckSquare,
    roles:       rolesFor('/approvals'),
    badge:       'pendingActions',
  },
  {
    label:       'User Mgmt',
    mobileLabel: 'Users',
    href:        '/user-management',
    icon:        ShieldCheck,
    roles:       rolesFor('/user-management'),
    // [Approvals Hub] The 'pendingActions' badge used to sit here too, which
    // showed the same number on two nav items. It now lives on Approvals only.
  },
  {
    label:       'Settings',
    mobileLabel: 'Settings',
    href:        '/settings',
    icon:        Settings,
    roles:       rolesFor('/settings'),
  },
]