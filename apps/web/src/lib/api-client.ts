/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: apps/web/src/lib/api-client.ts
 * [R-PHASE]: R2 — Auth Session & Login Flow Correctness (previously R1);
 *   further edited in R5 — Academics I: Admissions & Student Records
 * [PURPOSE]: Canonical apiFetch/ApiError/queryKeys singleton. R1 added
 *   queryKeys.students.photo. R2 adds an optional `tokenOverride` parameter
 *   to apiFetch — the one narrow escape hatch AuthProvider's new logout()
 *   export needs to unregister its FCM token using a token captured from
 *   the CURRENT (not-yet-signed-out) user, rather than letting apiFetch
 *   resolve getAuth().currentUser internally (which is already null by the
 *   time the signed-out branch would otherwise call this). The 401-refresh-
 *   and-retry path is unchanged for every caller that omits tokenOverride.
 *   R5 adds queryKeys.public.* for the new unauthenticated landing-page
 *   hooks (usePublic.ts) — apiFetch itself needs no change, since it
 *   already omits the Authorization header gracefully when no Firebase
 *   user is signed in. R6 adds queryKeys.attendance.* for the new
 *   Postgres-backed attendance hooks (useAttendance.ts), and fixes
 *   apiFetch's buildHeaders() to skip forcing Content-Type: application/
 *   json when the request body is FormData — useSubmitAssignment() is the
 *   first caller that needs apiFetch itself to support a multipart file
 *   upload (previously the only file-upload call site, StudentForm.tsx's
 *   photo upload, worked around this by bypassing apiFetch entirely with
 *   a raw fetch() and manual token handling). R12 adds
 *   queryKeys.library.recommendations/.fineWaivers for the newly-wired
 *   resource-recommendation and fine-waiver-request workflows
 *   (useLibrary.ts, library.ts — same phase). R13 adds
 *   queryKeys.calendar.all() — the new calendar-event CRUD mutations
 *   (useCalendarEvents.ts) need a way to invalidate every cached
 *   start/end events range at once, which the existing events(start, end)
 *   key alone cannot express.
 *
 *   R14 adds the queryKeys.analytics.* namespace. useAnalytics.ts — 34 hooks
 *   consumed by the whole Reports & Analytics page — previously had no query
 *   keys here at all (the file's entire content was its own file path, not
 *   valid TypeScript), so every analytics cache entry it needs is new. Keys
 *   are grouped by the same domain sections analytics.ts's routes are, so a
 *   whole domain's analytics can be invalidated at once when its underlying
 *   data changes (e.g. queryKeys.analytics.finance() after a payment is
 *   recorded).
 * [DEPENDS ON]: none
 */
'use client'

import { getAuth } from 'firebase/auth'

// ─── CORE FETCH HELPER ────────────────────────────────────

/**
 * Authenticated fetch for all /api/* calls.
 *
 * Flow:
 *   1.  Get Firebase ID token for the current user (auto-refreshes if
 *       Firebase has a valid refresh token).
 *   2.  Call the API endpoint with Authorization header.
 *   3.  On 401 — force-refresh the ID token once and retry.
 *       This handles the case where the token expired mid-session or
 *       the user's custom claims were updated server-side.
 *   4.  On any other non-2xx — throw with the server's error message.
 *
 * @param tokenOverride - When provided, skips the internal
 *   getAuth().currentUser lookup and uses this token directly for both the
 *   first attempt and (if needed) the 401 retry. Exists solely for
 *   AuthProvider's logout(), which must unregister its FCM token using a
 *   token captured from the user BEFORE signOut(auth) runs — by the time a
 *   normal call would resolve getAuth().currentUser, it would already be
 *   null. Every other caller omits this and keeps today's behavior exactly.
 */
// ─── API BASE URL RESOLUTION ──────────────────────────────
//
// The API is served by this same Next.js app at /api/[[...slug]], so the
// correct value for NEXT_PUBLIC_API_URL in every environment is EMPTY —
// which yields a relative, same-origin URL. Both .env.local and .env.example
// ship it empty for exactly that reason.
//
// Production incident (post-R19): NEXT_PUBLIC_API_URL had been set in the
// Vercel dashboard to the production origin WITH a '/api' suffix. Because
// buildApiUrl() appends '/api' itself, every request went to
// '<origin>/api/api/public/...' — which matches no route — and, being an
// absolute URL pointing at the production domain, was also cross-origin
// whenever the app ran on a preview deployment, so the browser's preflight
// was rejected by api-app.ts's (correctly strict) CORS allowlist.
//
// resolveApiBase() defensively strips a trailing slash and a trailing '/api'
// so that misconfiguration can no longer produce a doubled path. Note this
// only cures the doubled segment — an absolute base still makes preview
// deployments cross-origin, so NEXT_PUBLIC_API_URL must be left unset.
function resolveApiBase(): string {
  const raw = (process.env.NEXT_PUBLIC_API_URL ?? '').trim()
  if (!raw) return ''
  return raw.replace(/\/+$/, '').replace(/\/api$/, '')
}

/**
 * Builds a fully-qualified API URL from a route-relative path ('/students/1').
 * The single place '/api' is prepended — used by apiFetch below and by the
 * few call sites that must bypass apiFetch and issue a raw fetch() (file
 * uploads / blob downloads), so no caller re-derives this string itself.
 */
export function buildApiUrl(path: string): string {
  const suffix = path.startsWith('/') ? path : `/${path}`
  return `${resolveApiBase()}/api${suffix}`
}

// Shape of an error response body. Most routes answer `{ error: string }`,
// but Zod-validated routes answer `{ errors: { formErrors, fieldErrors } }`
// (the flattened ZodError) - which used to surface as a useless
// "API error 400". messageFromBody() turns either into a sentence a person
// can act on.
interface ErrorBody {
  error?: string
  errors?: { formErrors?: string[]; fieldErrors?: Record<string, string[] | undefined> }
}

function messageFromBody(body: ErrorBody, status: number): string {
  if (typeof body.error === 'string' && body.error.trim()) return body.error
  const form = body.errors?.formErrors?.filter(Boolean) ?? []
  const fields = Object.entries(body.errors?.fieldErrors ?? {})
    .filter(([, msgs]) => msgs && msgs.length > 0)
    .map(([field, msgs]) => `${field}: ${(msgs ?? []).join(', ')}`)
  const parts = [...form, ...fields]
  if (parts.length > 0) return `Please check the form - ${parts.join('; ')}`
  return `API error ${status}`
}

const NETWORK_ERROR_MESSAGE = 'Could not reach the server. Check your internet connection and try again.'

export async function apiFetch<T>(
  path: string,
  options?: RequestInit,
  tokenOverride?: string,
  /** Sees the response that is being answered with (headers only; the body is read here). */
  observe?: (res: Response) => void,
): Promise<T> {
  const url = buildApiUrl(path)

  async function buildHeaders(forceRefresh = false): Promise<HeadersInit> {
    let token: string | undefined
    if (tokenOverride) {
      token = tokenOverride
    } else {
      const user = getAuth().currentUser
      token = user ? await user.getIdToken(forceRefresh) : undefined
    }

    // FormData bodies (file uploads) must NOT have Content-Type set here —
    // the browser needs to set its own 'multipart/form-data; boundary=...'
    // header, which it only does when Content-Type is left unset. Forcing
    // 'application/json' would corrupt the multipart request.
    const isFormData = typeof FormData !== 'undefined' && options?.body instanceof FormData

    return {
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options?.headers ?? {}),
    }
  }

  // ── First attempt
  // A dropped connection makes fetch() REJECT (TypeError: Failed to fetch)
  // rather than return a response - without this the user saw a raw browser
  // message, or (with no handler) nothing at all.
  const firstHeaders = await buildHeaders(false)
  let res: Response
  try {
    res = await fetch(url, { ...options, headers: firstHeaders })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new ApiError(NETWORK_ERROR_MESSAGE, 0)
  }

  // ── 401: force-refresh token and retry once
  // (tokenOverride callers cannot force-refresh — there is no live user
  // session to refresh against by the time logout() calls this — so the
  // retry path only applies to the normal, non-override path.)
  if (res.status === 401) {
    const user = tokenOverride ? null : getAuth().currentUser
    if (user) {
      try {
        const retryRes = await fetch(url, {
          ...options,
          headers: await buildHeaders(true),
        })

        if (!retryRes.ok) {
          const body = (await retryRes.json().catch(() => ({}))) as ErrorBody
          throw new ApiError(
            messageFromBody(body, retryRes.status),
            retryRes.status,
            body,
          )
        }

        observe?.(retryRes)
        return retryRes.json() as Promise<T>
      } catch (err) {
        if (err instanceof ApiError) throw err
        throw new ApiError('Authentication failed. Please sign in again.', 401)
      }
    }
    throw new ApiError('You are not authenticated.', 401)
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as ErrorBody
    throw new ApiError(
      withRetryHint(messageFromBody(body, res.status), res),
      res.status,
      body,
      retryAfterSeconds(res),
    )
  }

  observe?.(res)
  return res.json() as Promise<T>
}

// [Issue 6] 429 (rate limited) and 503 (a protective limiter is unavailable) carry
// a Retry-After header. Surface it so callers can back off, and tell the person
// how long to wait instead of leaving them to hammer the button.
function retryAfterSeconds(res: Response): number | undefined {
  if (res.status !== 429 && res.status !== 503) return undefined
  const n = Number(res.headers.get('Retry-After'))
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : undefined
}

function withRetryHint(message: string, res: Response): string {
  const wait = retryAfterSeconds(res)
  if (wait === undefined) return message
  return wait >= 90
    ? `${message} (try again in about ${Math.ceil(wait / 60)} minutes)`
    : `${message} (try again in ${wait} seconds)`
}

/**
 * [Issue 6] A fresh key for one user ACTION (one click on "Run payroll"). Send it as
 * the `Idempotency-Key` header and reuse the same key if that action is retried, so
 * a retry after a timeout returns the original result instead of repeating the work.
 */
export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * [P1-06] The idempotency key of a money action that may have to be sent again (finance plan Part 4 §1.1).
 * `slot` names the action ("payment:<invoiceId>"). The same key comes back until `releaseActionKey(slot)`, so a
 * double click, a retry after a lost connection or a page reload cannot record the money twice. Release it when the
 * action succeeds or the person cancels it. Kept in sessionStorage when available, else in memory.
 */
const actionKeys = new Map<string, string>()
const actionKeySlot = (slot: string) => `idempotency:${slot}`

export function actionKeyFor(slot: string): string {
  let key = actionKeys.get(slot)
  if (!key) {
    try {
      key = globalThis.sessionStorage?.getItem(actionKeySlot(slot)) ?? undefined
    } catch {
      // storage blocked: memory only
    }
  }
  key ??= newIdempotencyKey()
  actionKeys.set(slot, key)
  try {
    globalThis.sessionStorage?.setItem(actionKeySlot(slot), key)
  } catch {
    // storage blocked: memory only
  }
  return key
}

export function releaseActionKey(slot: string): void {
  actionKeys.delete(slot)
  try {
    globalThis.sessionStorage?.removeItem(actionKeySlot(slot))
  } catch {
    // storage blocked: nothing stored
  }
}

/** True when the server refused a key because it already belongs to a different, completed request. */
export function isKeyReuseError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.details as { code?: unknown } | undefined)?.code === 'IDEMPOTENCY_KEY_REUSED'
  )
}

/** True when the server answered from an earlier request that used the same key instead of doing the work again. */
export function isReplayResponse(res: Response): boolean {
  return res.headers.get('Idempotent-Replay') === 'true' || res.headers.get('Idempotent-Replayed') === 'true'
}

/**
 * [P1-08] Send a money action under its idempotency key (see actionKeyFor). The key is released once the server
 * confirms, so the next action on the same record gets a new one; after a lost connection or a double click the same
 * key is sent again and the server answers with the first result, which is reported as a ReplayedActionError.
 */
export async function apiAction<T>(slot: string, path: string, init: RequestInit): Promise<T> {
  try {
    let replayed = false
    const result = await apiFetch<T>(path, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), 'Idempotency-Key': actionKeyFor(slot) },
    }, undefined, (res) => { replayed = isReplayResponse(res) })
    releaseActionKey(slot)
    if (replayed) throw new ReplayedActionError()
    return result
  } catch (err) {
    if (err instanceof ReplayedActionError) throw err
    if (!isKeyReuseError(err)) throw err
    // An earlier attempt with different details DID go through.
    releaseActionKey(slot)
    throw new ApiError(
      'An earlier attempt at this already went through with different details. Reload and check it before trying again.',
      422,
    )
  }
}

// ─── TYPED API ERROR ──────────────────────────────────────

// [PRODUCTION FIX] `details` carries the full parsed response body, not
// just `error` -- a handler like the payment route's 409 "overpayment
// needs confirmation" response includes extra structured data
// (overpayments: [...]) alongside the message, and this used to be
// silently discarded, leaving no way for a caller to actually act on it
// (e.g. show the breakdown in a confirmation dialog) rather than just
// display the message text.
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
    /** [Issue 6] Seconds from the Retry-After header on a 429 / 503, when present. */
    public readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/**
 * [P1-13 review] A money action the server had already done under this key. Reusing a key is how a lost answer is
 * made safe, but a key that outlived its action would also swallow a NEW identical action and let the screen say
 * "recorded" when nothing was. So a replay is never shown as a success: the key is released, the screen is refreshed
 * (QueryProvider) and the person is told that nothing new was added. Sending again then starts a fresh action.
 */
export class ReplayedActionError extends ApiError {
  constructor() {
    super('This was already recorded earlier, so nothing new was added. The screen now shows what is on record.', 409)
    this.name = 'ReplayedActionError'
  }
}

// ─── QUERY KEY FACTORIES ──────────────────────────────────
// All TanStack Query cache keys live here.
// Rules:
//   - Every key starts with a domain string literal for easy invalidation.
//   - Filters / IDs go at the end so broad invalidation works:
//     queryClient.invalidateQueries({ queryKey: queryKeys.students.all() })

export const queryKeys = {
  // ── Students
  students: {
    all: () => ['students'] as const,
    lists: () => ['students', 'list'] as const,
    list: (filters: Record<string, unknown>) =>
      ['students', 'list', filters] as const,
    // The optional period is APPENDED so existing prefix invalidations
    // (['students','detail',id]) still match every period's cache entry.
    detail: (id: string, period?: { academicYear?: string; term?: number }) =>
      (period ? ['students', 'detail', id, period] : ['students', 'detail', id]) as readonly unknown[],
    integrity: () => ['students', 'integrity'] as const,
    retention: () => ['students', 'retention'] as const,
    /** SIS-2 — the placement ledger of one student. */
    placements: (id: string) => ['students', id, 'placements'] as const,
    /** SIS-6 — the story, newest first, one cache entry per chapter filter. */
    timeline: (id: string, chapter: string | null) => ['students', id, 'timeline', chapter] as const,
    /** SIS-6 — one section of the tabbed profile. */
    section: (id: string, section: 'academics' | 'accounts' | 'care') => ['students', id, '360', section] as const,
    /** SIS-4 — what a student still has outstanding, read before they leave. */
    exitClearance: (id: string) => ['students', id, 'exit-clearance'] as const,
    /** R15 — student-role self-lookup (GET /students/me, useStudentMe). */
    me: (period?: { academicYear?: string; term?: number }) =>
      (period ? ['students', 'me', period] : ['students', 'me']) as readonly unknown[],
    attendance: (id: string, term?: number) =>
      ['students', id, 'attendance', term] as const,
    feeStatus: (id: string) => ['students', id, 'fee-status'] as const,
    libraryStatus: (id: string) => ['students', id, 'library-status'] as const,
    riskFlags: (id: string) => ['students', id, 'risk'] as const,
    /** GET /students/at-risk, useHighRiskStudents(). */
    atRisk: (limit?: number, period?: { academicYear?: string; term?: number }) =>
      ['students', 'at-risk', limit ?? 6, period ?? null] as const,
    transcript: (id: string) => ['students', id, 'transcript'] as const,
    photo: (id: string) => ['students', id, 'photo'] as const,
  },

  // ── Student cases (SIS-5)
  cases: {
    all: () => ['cases'] as const,
    list: (filters: Record<string, unknown>) => ['cases', 'list', filters] as const,
    detail: (id: string) => ['cases', 'detail', id] as const,
    owners: () => ['cases', 'owners'] as const,
  },

  // ── Classes
  classes: {
    all: () => ['classes'] as const,
    list: (filters?: Record<string, unknown>) =>
      ['classes', 'list', filters ?? {}] as const,
    detail: (id: string, period?: { academicYear?: string; term?: number }) =>
      (period ? ['classes', 'detail', id, period] : ['classes', 'detail', id]) as readonly unknown[],
    timetable: (id: string, year?: string, term?: number) =>
      ['classes', id, 'timetable', year, term] as const,
    assignments: (id: string) => ['classes', id, 'assignments'] as const,
    /** GET /classes/:id/assignments/:assignmentId - nested under `assignments`, so invalidating the list refreshes it too. */
    assignmentDetail: (id: string, assignmentId: string) => ['classes', id, 'assignments', 'detail', assignmentId] as const,
    /** GET /classes/:id/assignments/:assignmentId/roster (teacher's class list). */
    assignmentRoster: (id: string, assignmentId: string) => ['classes', id, 'assignments', 'roster', assignmentId] as const,
    /** GET /classes/:id/subject-assignments - who teaches each subject in a class. */
    subjectAssignments: (id: string, year?: string) => ['classes', id, 'subject-assignments', year ?? null] as const,
    subjectAssignmentsMine: (academicYear?: string) => ['classes', 'subject-assignments', 'mine', academicYear ?? null] as const,
    /** GET/PUT /classes/:id/subjects — preset subjects + 5-day lock state. */
    subjects: (id: string) => ['classes', id, 'subjects'] as const,
    analytics: (id: string) => ['classes', id, 'analytics'] as const,
    labBookings: (id: string) => ['classes', id, 'lab-bookings'] as const,
    /** GET /classes/my-timetable/today, useMyTimetableToday(). */
    myTimetableToday: () => ['classes', 'my-timetable', 'today'] as const,
  },

  // ── Finances
  finances: {
    all: () => ['finances'] as const,
    // [P1-10] Which finance permission rules are in force (finance.v2.permissions).
    access: () => ['finances', 'access'] as const,
    summary: (year: string, term: number) =>
      ['finances', 'summary', year, term] as const,
    feeStructures: (year: string, studentId?: string, term?: number) =>
      ['finances', 'fee-structures', year, studentId ?? null, term ?? null] as const,
    invoices: (filters: Record<string, unknown>) =>
      ['finances', 'invoices', filters] as const,
    invoice: (id: string) => ['finances', 'invoice', id] as const,
    billingStanding: (year: string, term: number) =>
      ['finances', 'billing-standing', year, term] as const,
    balance: (studentId: string, academicYear: string) =>
      ['finances', 'balance', studentId, academicYear] as const,
    invoiceNotes: (invoiceId: string) =>
      ['finances', 'invoice', invoiceId, 'notes'] as const,
    expenses: (filters: Record<string, unknown>) =>
      ['finances', 'expenses', filters] as const,
    budget: (year: string, term?: number) =>
      ['finances', 'budget', year, term] as const,
    scholarships: (filters?: Record<string, unknown>) =>
      ['finances', 'scholarships', filters ?? {}] as const,
    installment: (invoiceId: string) =>
      ['finances', 'installment', invoiceId] as const,
    debts: () => ['finances', 'debts'] as const,
    postingExceptions: () => ['finances', 'exceptions'] as const,
    libraryFines: (filters?: Record<string, unknown>) =>
      ['finances', 'library-fines', filters ?? {}] as const,
    forecast: (academicYear: string, forwardMonths: number) =>
      ['finances', 'forecast', academicYear, forwardMonths] as const,
    payroll: {
      all: () => ['finances', 'payroll'] as const,
      list: (filters?: Record<string, unknown>) =>
        ['finances', 'payroll', 'list', filters ?? {}] as const,
      detail: (id: string) => ['finances', 'payroll', id] as const,
      payslips: (payrollRunId: string) =>
        ['finances', 'payroll', payrollRunId, 'payslips'] as const,
      // [Payroll redesign] scoped by staffUid so the "Viewing Employee"
      // picker (hr.viewAnyPayslips) doesn't collide with the caller's own
      // cached payslips/salary under one shared key.
      myPayslips: (staffUid?: string) =>
        ['finances', 'payroll', 'my-payslips', staffUid ?? 'self'] as const,
      mySalary: (staffUid?: string) =>
        ['finances', 'payroll', 'my-salary', staffUid ?? 'self'] as const,
      runWindow: (month: number, year: number) =>
        ['finances', 'payroll', 'run-window', month, year] as const,
    },
    salaryStructure: (staffUid: string) =>
      ['finances', 'salary-structure', staffUid] as const,
    // [NEW 2026-09-05] Finance Fee Structure workstation's "Enrolled
    // Add-ons" list — see StudentFeeCommitment in schema.prisma.
    feeCommitments: (studentId: string, academicYear: string) =>
      ['finances', 'fee-commitments', studentId, academicYear] as const,
  },

  // ── Exams
  exams: {
    all: () => ['exams'] as const,
    list: (filters: Record<string, unknown>) =>
      ['exams', 'list', filters] as const,
    detail: (id: string) => ['exams', 'detail', id] as const,
    marks: (examId: string) => ['exams', examId, 'marks'] as const,
    termResults: (filters: Record<string, unknown>) =>
      ['exams', 'term-results', filters] as const,
    annualResults: (filters: Record<string, unknown>) =>
      ['exams', 'annual-results', filters] as const,
    manebBoard: (filters: Record<string, unknown>) =>
      ['exams', 'maneb-board', filters] as const,
    manebRecords: (filters?: Record<string, unknown>) =>
      ['exams', 'maneb', filters ?? {}] as const,
    analytics: {
      class: (classId: string, year: string, term: number) =>
        ['exams', 'analytics', 'class', classId, year, term] as const,
      school: (year: string, term?: number) =>
        ['exams', 'analytics', 'school', year, term] as const,
    },
  },

  // ── HR
  hr: {
    all: () => ['hr'] as const,
    staff: (filters?: Record<string, unknown>) =>
      ['hr', 'staff', filters ?? {}] as const,
    staffDetail: (id: string) => ['hr', 'staff', id] as const,
    // [PRODUCTION FIX] Salary was never fetchable/settable anywhere — see
    // hrService.ts's getSalaryStructure/upsertSalaryStructure.
    salary: (staffId: string) => ['hr', 'staff', staffId, 'salary'] as const,
    allowances: (staffId: string) => ['hr', 'staff', staffId, 'allowances'] as const,
    leaveRequests: (filters?: Record<string, unknown>) =>
      ['hr', 'leave', 'requests', filters ?? {}] as const,
    leaveBalances: (staffId: string, year: number) =>
      ['hr', 'leave', 'balances', staffId, year] as const,
    myLeave:      () => ['hr', 'leave', 'mine'] as const,
    leaveOptions: () => ['hr', 'leave', 'options'] as const,
    onLeaveNow:   () => ['hr', 'leave', 'on-leave'] as const,
    loans: (filters?: Record<string, unknown>) =>
      ['hr', 'loans', filters ?? {}] as const,
    loanDetail: (id: string) => ['hr', 'loans', id] as const,
    performance: (staffId: string) => ['hr', 'performance', staffId] as const,
    salaryStructure: (staffUid: string) =>
      ['hr', 'salary-structure', staffUid] as const,
    // [Salary Structure & Allowances tab, user-requested] finance's staff
    // picker — see hr.ts's GET /hr/salary-roster header comment.
    salaryRoster: () => ['hr', 'salary-roster'] as const,
    /** GET /hr/teacher-roster — academic staff picker (see hr.ts's own
     *  header comment for the full rationale and permission gate). */
    teacherRoster: () => ['hr', 'teacher-roster'] as const,
    /** GET /hr/staff-picker — minimal staff options for any "choose a person" control. */
    staffPicker: () => ['hr', 'staff-picker'] as const,
    contractAlerts: (days?: number) => ['hr', 'contract-alerts', days ?? 60] as const,
    contractAlertsUpcoming: (days?: number) => ['hr', 'contract-alerts-upcoming', days ?? 60] as const,
  },

  // ── Library
  library: {
    all: () => ['library'] as const,
    books: (filters?: Record<string, unknown>) =>
      ['library', 'books', filters ?? {}] as const,
    book: (id: string) => ['library', 'books', id] as const,
    borrowings: (filters?: Record<string, unknown>) =>
      ['library', 'borrowings', filters ?? {}] as const,
    myBorrowings: () => ['library', 'borrowings', 'mine'] as const,
    digitalResources: (filters?: Record<string, unknown>) =>
      ['library', 'digital-resources', filters ?? {}] as const,
    fines: (filters?: Record<string, unknown>) =>
      ['library', 'fines', filters ?? {}] as const,
    myFines: () => ['library', 'fines', 'mine'] as const,
    stats: () => ['library', 'stats'] as const,
    recommendations: (status?: string) =>
      ['library', 'recommendations', status ?? 'all'] as const,
    fineWaivers: (status?: string) =>
      ['library', 'fine-waivers', status ?? 'all'] as const,
  },

  assets: {
    all: () => ['assets'] as const,
    list: (filters?: Record<string, unknown>) =>
      ['assets', 'list', filters ?? {}] as const,
    detail: (id: string) => ['assets', 'detail', id] as const,
    assignments: (assetId: string) => ['assets', assetId, 'assignments'] as const,
    myAssigned: () => ['assets', 'my-assigned'] as const,
    stats: () => ['assets', 'stats'] as const,
    rooms: () => ['assets', 'rooms'] as const,
    requests: (filters?: Record<string, unknown>) => ['assets', 'requests', filters ?? {}] as const,
    myRequests: () => ['assets', 'requests', 'mine'] as const,
    requestsByDepartment: () => ['assets', 'requests', 'by-department'] as const,
    advances: (status?: string) => ['assets', 'advances', status ?? 'all'] as const,
    requestAdvances: (requestId: string) => ['assets', 'requests', requestId, 'advances'] as const,
  },

  // ── Applications
  applications: {
    all: () => ['applications'] as const,
    list: (filters?: Record<string, unknown>) =>
      ['applications', 'list', filters ?? {}] as const,
    detail: (id: string) => ['applications', 'detail', id] as const,
    duplicates: (id: string) => ['applications', 'duplicates', id] as const,
  },

  // ── Approvals Hub
  approvals: {
    all:     ['approvals'] as const,
    list:    (params: unknown) => ['approvals', 'list', params] as const,
    summary: (scope: string)   => ['approvals', 'summary', scope] as const,
    badge:   ()                => ['approvals', 'badge'] as const,
  },

  // ── Announcements
  announcements: {
    all: () => ['announcements'] as const,
    list: (filters?: Record<string, unknown>) =>
      ['announcements', 'list', filters ?? {}] as const,
    pending: () => ['announcements', 'pending'] as const,
    detail: (id: string) => ['announcements', 'detail', id] as const,
    // [NEW] The caller's own DRAFT documents — GET /announcements/drafts.
    drafts: () => ['announcements', 'drafts'] as const,
  },

  // ── Gallery (admin management list — apps/web/src/app/(auth)/gallery)
  gallery: {
    all: () => ['gallery'] as const,
  },

  // ── Notification feed (N4)
  notifications: {
    feed: () => ['notifications', 'feed'] as const,
  },

  // ── Timetable
  timetable: {
    all: () => ['timetable'] as const,
    byClass: (classId: string, year: string, term: number) =>
      ['timetable', 'class', classId, year, term] as const,
    labBookings: (filters?: Record<string, unknown>) =>
      ['timetable', 'lab', filters ?? {}] as const,
    mySchedule: () => ['timetable', 'mine'] as const,
  },

  // ── Analytics (R14 — one entry per analytics.ts route)
  analytics: {
    all: () => ['analytics'] as const,

    admin: () => ['analytics', 'admin'] as const,
    adminLoginTrend: (days: number) => ['analytics', 'admin', 'login-trend', days] as const,
    adminActivityHeatmap: () => ['analytics', 'admin', 'activity-heatmap'] as const,
    adminEntityActivity: (days: number) => ['analytics', 'admin', 'entity-activity', days] as const,
    adminActionBreakdown: (days: number) => ['analytics', 'admin', 'action-breakdown', days] as const,
    adminAuditVolume: (days: number) => ['analytics', 'admin', 'audit-volume', days] as const,

    school: () => ['analytics', 'school'] as const,
    schoolPerformanceTrend: (years: readonly string[]) =>
      ['analytics', 'school', 'performance-trend', [...years].join(',')] as const,
    schoolClassComparison: (year: string, term: number) =>
      ['analytics', 'school', 'class-comparison', year, term] as const,
    schoolSubjectComparison: (year: string, term: number) =>
      ['analytics', 'school', 'subject-comparison', year, term] as const,
    schoolTeacherEffectiveness: (year: string, term: number) =>
      ['analytics', 'school', 'teacher-effectiveness', year, term] as const,
    schoolEnrollmentTrend: (months: number) =>
      ['analytics', 'school', 'enrollment-trend', months] as const,
    schoolFinancialSummary: (year: string) =>
      ['analytics', 'school', 'financial-summary', year] as const,
    schoolAttendanceSummary: (year: string, term: number) =>
      ['analytics', 'school', 'attendance-summary', year, term] as const,

    finance: () => ['analytics', 'finance'] as const,
    financeCollectionByDay: (days: number) =>
      ['analytics', 'finance', 'collection-by-day', days] as const,
    financeCollectionByMonth: (months: number) =>
      ['analytics', 'finance', 'collection-by-month', months] as const,
    financeOutstandingByClass: (year: string, term?: number) =>
      ['analytics', 'finance', 'outstanding-by-class', year, term ?? null] as const,
    financeExpenseBreakdown: (year: string, term?: number) =>
      ['analytics', 'finance', 'expense-breakdown', year, term ?? null] as const,
    financeBudgetVsActual: (year: string, term?: number) =>
      ['analytics', 'finance', 'budget-vs-actual', year, term ?? null] as const,
    financeCashFlow: (year: string) => ['analytics', 'finance', 'cash-flow', year] as const,
    financePayrollTrend: (months: number) =>
      ['analytics', 'finance', 'payroll-trend', months] as const,
    financePayrollBreakdown: (months: number) =>
      ['analytics', 'finance', 'payroll-breakdown', months] as const,
    financeScholarshipSummary: (year: string) =>
      ['analytics', 'finance', 'scholarship-summary', year] as const,

    library: () => ['analytics', 'library'] as const,
    libraryBorrowingTrend: (weeks: number) =>
      ['analytics', 'library', 'borrowing-trend', weeks] as const,
    libraryInventoryHealth: () => ['analytics', 'library', 'inventory-health'] as const,
    libraryTopBorrowed: (limit: number) =>
      ['analytics', 'library', 'top-borrowed', limit] as const,
    libraryDigitalStats: () => ['analytics', 'library', 'digital-stats'] as const,

    admissions: () => ['analytics', 'admissions'] as const,
    applicationsFunnel: () => ['analytics', 'admissions', 'applications-funnel'] as const,

    academic: () => ['analytics', 'academic'] as const,
    academicSubjectPerformance: (year: string, term: number) =>
      ['analytics', 'academic', 'subject-performance', year, term] as const,
    academicMarksDistribution: (examId: string) =>
      ['analytics', 'academic', 'marks-distribution', examId] as const,

    student: () => ['analytics', 'student'] as const,
    studentPerformanceTrend: (studentId: string) =>
      ['analytics', 'student', 'performance-trend', studentId] as const,
    studentAttendance: (studentId: string, year?: string, term?: number) =>
      ['analytics', 'student', 'attendance', studentId, year ?? null, term ?? null] as const,

    maneb: () => ['analytics', 'maneb'] as const,
    manebSchoolStats: (year: string) => ['analytics', 'maneb', 'school-stats', year] as const,
    manebCandidates: (year: string, examType?: string) =>
      ['analytics', 'maneb', 'candidates', year, examType ?? null] as const,

    hr: () => ['analytics', 'hr'] as const,
    hrStaffByDepartment: () => ['analytics', 'hr', 'staff-by-department'] as const,

    capabilities: () => ['analytics', 'capabilities'] as const,
  },

  // ── Reports
  reports: {
    all: () => ['reports'] as const,
    admin: () => ['reports', 'admin'] as const,
    school: (filters?: Record<string, unknown>) =>
      ['reports', 'school', filters ?? {}] as const,
    finance: (filters: Record<string, unknown>) =>
      ['reports', 'finance', filters] as const,
    academic: (filters: Record<string, unknown>) =>
      ['reports', 'academic', filters] as const,
    student: (id: string) => ['reports', 'student', id] as const,
    system: () => ['reports', 'system'] as const,
    auditLogs: (filters: Record<string, unknown>) =>
      ['reports', 'audit-logs', filters] as const,
  },

  // ── Domain reporting (/reporting/<domain>/<endpoint>) — one generic factory so
  // every domain's report hooks share one cache namespace and a whole domain
  // can be invalidated at once: queryKeys.reporting.domain('finance').
  reporting: {
    all: () => ['reporting'] as const,
    domain: (domain: string) => ['reporting', domain] as const,
    endpoint: (domain: string, endpoint: string, params?: Record<string, unknown>) =>
      ['reporting', domain, endpoint, params ?? {}] as const,
  },

  // ── User Management / Admin
  admin: {
    users: (filters?: Record<string, unknown>) =>
      ['admin', 'users', filters ?? {}] as const,
    userDetail: (uid: string) => ['admin', 'users', uid] as const,
    notifPrefs: () => ['admin', 'notif-prefs'] as const,
    systemHealth: () => ['admin', 'system-health'] as const,
    pendingActions: (filters?: Record<string, unknown>) =>
      ['admin', 'pending-actions', filters ?? {}] as const,
  },

  // ── Signed-in user's own profile bits
  me: {
    /** GET /users/me/sex: picks the dashboard profile picture. */
    sex: (uid: string) => ['me', 'sex', uid] as const,
  },

  // ── Calendar
  calendar: {
    all: () => ['calendar'] as const,
    events: (start: string, end: string) =>
      ['calendar', 'events', start, end] as const,
  },

  // ── Settings
  settings: {
    all: () => ['settings'] as const,
    system: () => ['settings', 'system'] as const,
    notifPrefs: () => ['settings', 'notif-prefs'] as const,
    holidays: (year: number) => ['settings', 'holidays', year] as const,
  },

  // ── Public (unauthenticated landing page — /public/* routes)
  public: {
    schoolInfo: () => ['public', 'school-info'] as const,
    manebStats: (year?: string) => ['public', 'maneb-stats', year ?? null] as const,
    announcements: (limit?: number) => ['public', 'announcements', limit ?? null] as const,
    // [NEW] News and Academic Advertisements are now genuinely separate
    // /public/* endpoints (postType-filtered) — see public.ts — rather
    // than slices of the announcements() feed above.
    news: (limit?: number) => ['public', 'news', limit ?? null] as const,
    adverts: (limit?: number) => ['public', 'academic-advertisements', limit ?? null] as const,
    placementStats: (year?: string) => ['public', 'placement-stats', year ?? null] as const,
    placements: (year?: string) => ['public', 'placements', year ?? null] as const,
  },

  // ── Attendance (Postgres-backed, R6)
  attendance: {
    class: (classId: string, date: string) => ['attendance', 'class', classId, date] as const,
    student: (studentId: string) => ['attendance', 'student', studentId] as const,
  },

  // ── Placements (university placement & advisory, R18 — redesigned) ──
  placements: {
    me:        () => ['placements', 'me'] as const,
    registry:  (academicYear?: string) => ['placements', 'registry', academicYear ?? null] as const,
    queue:     (academicYear?: string) => ['placements', 'queue', academicYear ?? null] as const,
    eligible:  (academicYear: string) => ['placements', 'eligible', academicYear] as const,
    catalogue: () => ['placements', 'catalogue'] as const,
    analytics: (academicYear?: string) => ['placements', 'analytics', academicYear ?? null] as const,
  },
  monitoring: {
    summary: () => ['monitoring', 'summary'] as const,
    issues: (status?: string, level?: string, uptimeOnly?: boolean) =>
      ['monitoring', 'issues', status ?? null, level ?? null, uptimeOnly ?? false] as const,
    alerts: () => ['monitoring', 'alerts'] as const,
    replays: (statsPeriod: string) => ['monitoring', 'replays', statsPeriod] as const,
    releases: (statsPeriod: string) => ['monitoring', 'releases', statsPeriod] as const,
    logs: (level?: string) => ['monitoring', 'logs', level ?? null] as const,
    feedback: () => ['monitoring', 'feedback'] as const,
  },
  vercelMonitoring: {
    summary: () => ['vercelMonitoring', 'summary'] as const,
    deployments: (limit?: number) => ['vercelMonitoring', 'deployments', limit ?? null] as const,
    errors: (level?: string) => ['vercelMonitoring', 'errors', level ?? null] as const,
    alerts: () => ['vercelMonitoring', 'alerts'] as const,
  },

  // ── Sessions (Reports > Admin > Sessions tab)
  sessions: {
    list: (window: string, page = 1, pageSize = 15) => ['sessions', 'list', window, page, pageSize] as const,
    summary: () => ['sessions', 'summary'] as const,
    activity: (sessionId: string, page = 1, pageSize = 25) => ['sessions', 'activity', sessionId, page, pageSize] as const,
  },

  // ── Guardian portal, STAFF side (/guardians/*). One root so any link change refreshes every view.
  guardians: {
    all: () => ['guardians'] as const,
    queue: (f: { status?: string | null; reverify?: boolean; skip?: number; search?: string }) => ['guardians', 'queue', f] as const,
    student: (studentId: string) => ['guardians', 'student', studentId] as const,
    onboarding: (batchId: string, action?: string | null, skip?: number) => ['guardians', 'onboarding', batchId, action ?? null, skip ?? 0] as const,
    accessLog: (f: { studentId?: string | null; profileId?: string | null }) => ['guardians', 'access-log', f] as const,
    studentList: (f: { search?: string; sort?: string; skip?: number }) => ['guardians', 'student-list', f] as const,
    recentAccess: () => ['guardians', 'access-log', 'recent'] as const,
  },

  // ── Guardian portal, PARENT side (/parent/*). Keyed by the link id, never the student id.
  parent: {
    all: () => ['parent'] as const,
    me: () => ['parent', 'me'] as const,
    children: () => ['parent', 'children'] as const,
    // `extra` distinguishes the period-specific reads (a term's attendance, one term's report card).
    child: (linkId: string, module: 'profile' | 'results' | 'reportCard' | 'fees' | 'attendance', extra = '') => ['parent', 'child', linkId, module, extra] as const,
  },
} as const