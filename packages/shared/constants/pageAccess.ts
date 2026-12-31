/**
 * [CHANGE TYPE]: NEW FILE (high priority)
 * [FILE]: packages/shared/constants/pageAccess.ts
 * [R-PHASE]: R16 — Constants Centralization (Phase 10B Plan)
 * [PURPOSE]: THE single source of per-page role access. Previously
 *   W/config/navigation.ts (NAV_ITEMS[].roles) and W/proxy.ts (PAGE_ROLES)
 *   hand-maintained the same role-per-page mapping independently — and had
 *   already drifted (proxy.ts held the R3 corrections adding 'hr' to
 *   /finances and 'student' to /reports; navigation.ts did not). Both now
 *   import PAGE_ACCESS, so a role-access change is impossible to make in one
 *   place without it appearing in the other. Canonical values are proxy.ts's
 *   R3-corrected lists (the security-reviewed set).
 *
 *   This is UX-level routing/visibility data only — real authorization is
 *   always enforced server-side via requirePermission/requireRole. See
 *   sms-erp-security.
 * [DEPENDS ON]: @shared/types/roles (UserRole)
 */
import type { UserRole } from '../types/roles'

const ALL_ROLES: readonly UserRole[] = [
  'admin', 'high_rank', 'finance', 'library', 'lower_rank',
  'academic', 'hr', 'exam_officer', 'student',
]

const ALL_STAFF: readonly UserRole[] = [
  'admin', 'high_rank', 'finance', 'library', 'lower_rank',
  'academic', 'hr', 'exam_officer',
]

/**
 * Roles ALLOWED to reach each page path. Keys are exact route paths (also the
 * NAV_ITEMS hrefs and the proxy prefix keys).
 */
export const PAGE_ACCESS: Record<string, readonly UserRole[]> = {
  '/dashboard': ALL_ROLES,
  '/students': ALL_STAFF,
  '/classes': ['admin', 'high_rank', 'lower_rank', 'academic', 'exam_officer', 'student'],
  // [PRODUCTION FIX 2026-07-31] Students previously had no dedicated place
  // to see their own attendance at all — the class detail page's
  // Attendance tab was a teacher marking tool with no student-facing mode.
  '/attendance': ['student'],
  '/exams': ['admin', 'high_rank', 'lower_rank', 'academic', 'exam_officer', 'student'],
  '/timetable': ALL_ROLES,
  '/finances': ['admin', 'high_rank', 'finance', 'student', 'hr'],
  '/library': ALL_ROLES,
  '/assets': ALL_STAFF,
  '/hr': ALL_STAFF,
  '/announcements': ALL_ROLES,
  // [PRODUCTION FIX — Issue #6] New admin gallery management page.
  // [FIX] Named /gallery-admin, not /gallery — (public)/gallery/page.tsx
  // already owns that exact path (the public display page); Next.js route
  // groups like (auth)/(public) are organizational only and do not affect
  // the resolved URL, so /gallery under (auth) collided with it at build
  // time ("two parallel pages that resolve to the same path"). Matches
  // gallery.ts's requireRole(['admin', 'high_rank', 'lower_rank']) exactly
  // — no approval workflow for this content type, unlike Announcements/News.
  '/gallery-admin': ['admin', 'high_rank', 'lower_rank'],
  '/calendar': ALL_ROLES,
  '/reports': ALL_ROLES,
  '/applications': ['admin', 'high_rank', 'lower_rank'],
  // [Guardian Portal] Staff screen for the parent portal. Mirrors the roles that hold guardian.view.
  '/guardians': ['admin', 'high_rank', 'lower_rank'],
  // [PRODUCTION FIX] New page — PendingActionsPanel.tsx (the generic
  // student/class edit-request approval queue) was fully built against a
  // real backend (pendingActionService.ts, /pending-actions routes) but had
  // no page to live on anywhere in the app, so nothing lower_rank/academic
  // submitted for approval was ever reachable by the admin/high_rank
  // reviewers who hold PENDING_ACTION_REVIEWER_ROLES. Same role set the
  // panel's own internal canAccess check already assumes (reviewers plus
  // the two requester roles, so requesters can track their own submissions).
  // [Approvals Hub] Now the unified inbox for EVERY module's approval flow
  // (leave, expenses, procurement, library, announcements, …), so every role
  // that can submit a request — not just the four student/class roles — needs
  // to open it to track its own submissions. What each person sees inside is
  // decided per request type by the server (approvalHubService), not here.
  // Students are deliberately excluded: they never review anything, and the
  // two flows they can start (placement claims, book recommendations) are
  // tracked on their own pages (/placements, /library) — see
  // approvalHubService.requesterLandingUrl().
  '/approvals': ALL_STAFF,
  // [Student 360 SIS-5.3] Readers of risk or of welfare cases. Which cases each sees is decided per case by the server.
  '/cases': ['admin', 'high_rank', 'academic', 'hr', 'exam_officer'],
  '/user-management': ['admin'],
  '/settings': ALL_ROLES,
  // R18 — University Placement Module. [OVERHAUL] The old two-page split
  // (universal cohort console + a student-only /my-placement page) is gone —
  // everything now lives on one page with internal tabs, each tab gated by
  // its own permission (Registry & Analytics and MSCE Advisory are universal;
  // Staff Entry, Claims Verification and the Student Claim Portal are
  // permission/graduation-gated inside the page itself). /my-placement no
  // longer exists; every former reference to it now points here.
  '/placements': ALL_ROLES,
  // Monitoring — infra/error visibility, kept to the top two administrative
  // tiers only (same tier as /user-management), unlike /reports' ALL_ROLES:
  // error/outage data can incidentally reference internal identifiers or
  // stack traces not appropriate for broad staff visibility.
  '/monitoring': ['admin', 'high_rank'],
  // [Student 360 SIS-0.1] Data checks: admin only, matching GET /students/integrity-report.
  '/monitoring/data-checks': ['admin'],
  // [Student 360 SIS-7.1] Retention review: admin only, matching GET /students/retention-report.
  '/monitoring/retention': ['admin'],
  // Guardian portal: the parent role reaches ONLY this tree (plus /login and the
  // change-password page). No staff or student role has any business here.
  '/parent': ['parent'],
}

/**
 * Where a signed-in user lands. The parent role never goes to /dashboard (it is
 * not allowed there, so redirecting to it would loop). Unknown roles fall back
 * to /dashboard, where the proxy's own role check decides.
 */
export function homePathForRole(role: string | null | undefined): string {
  return role === 'parent' ? '/parent' : '/dashboard'
}

/**
 * Where to send a user right after sign-in. Honours the `from` target only when
 * that role may actually open it; otherwise their own home. (Without this a
 * parent who was bounced to /login from a staff URL would be sent back to it.)
 */
export function postLoginPath(role: string | null | undefined, from: string | null | undefined): string {
  if (from && pageAccessRedirect(from, role, false) === null) return from
  return homePathForRole(role)
}

/**
 * Edge page-access decision (UX routing only; every API call is authorised
 * server-side). Returns null when the role may open the page, otherwise the
 * path to send them to: THEIR OWN home, never a fixed /dashboard (a parent is
 * not allowed on /dashboard, so a fixed target loops forever).
 */
export function pageAccessRedirect(
  pathname: string,
  role: string | null | undefined,
  isSuperUser: boolean,
): string | null {
  const allowed = getAllowedRolesForPath(pathname)
  if (allowed === null || isSuperUser) return null
  if (role && (allowed as readonly string[]).includes(role)) return null
  return homePathForRole(role)
}

/**
 * Returns the roles allowed for a pathname, or null if the path has no
 * PAGE_ACCESS restriction. Exact match first, then longest-prefix match —
 * the behaviour proxy.ts's getAllowedRoles() previously implemented inline.
 */
export function getAllowedRolesForPath(pathname: string): readonly UserRole[] | null {
  const match = Object.keys(PAGE_ACCESS)
    .filter((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
    .sort((a, b) => b.length - a.length)[0]

  return match ? (PAGE_ACCESS[match] ?? null) : null
}