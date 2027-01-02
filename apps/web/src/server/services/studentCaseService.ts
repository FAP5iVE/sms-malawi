/**
 * apps/web/src/server/services/studentCaseService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5 (docs/student-360, Part 3 §5, Part 4 §11, Part 5 §4.8; decision D-12).
 * [PURPOSE]: A case records what the school did about a student the system flagged or a teacher worries about.
 *   Hard limits: opened by a person only, one per student and area while it is not closed, notes are only added,
 *   a closed case is never reopened, no escalation, no notifications, no job.
 *
 * WHO SEES WHAT (decided here, not in the screens)
 *   • Welfare cases: only holders of student.viewWelfare. To everyone else they do not exist (404, never listed).
 *   • Other cases: holders of student.viewRiskStatus, or the person the case belongs to.
 *   • Writing: student.manageCases; a welfare case also needs student.editWelfare.
 *   • A stored risk snapshot is redacted on every read, like the live risk badge.
 */
import 'server-only'

import { Prisma, type StaffRole } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as auditService from '@/server/services/auditService'
import * as riskService from '@/server/services/riskService'
import { hasPermission, type Permission } from '@shared/types/permissions'
import { USER_ROLES, type UserRole } from '@shared/types/roles'
import { todayInSchool } from '@shared/utils/assignment'
import type { CaseListQuery, OpenCaseInput, UpdateCaseInput } from '@shared/schemas/studentCase'
import type { CaseDomain } from '@shared/constants/studentCases'
import type {
  ApiCaseOwner,
  ApiCaseRiskSnapshot,
  ApiOpenCaseLabel,
  ApiStudentCase,
  ApiStudentCaseDetail,
  ApiStudentCaseListResponse,
} from '@shared/types/api'

export interface CaseViewer {
  uid: string
  role: UserRole
  superUser?: boolean | undefined
}

const CLOSED_MESSAGE = 'This case is closed. Open a new one if there is something more to do.'
const CHANGED_MESSAGE = 'Someone else changed this case. Reload it and try again.'
const UNKNOWN_STAFF = 'Staff member'

const fail = (status: number, message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { status, ...extra })

const notFound = () => fail(404, 'Case not found.')

const can = (viewer: CaseViewer, permission: Permission) =>
  hasPermission(viewer.role, permission, viewer.superUser === true)

function canWrite(viewer: CaseViewer, domain: CaseDomain): boolean {
  if (!can(viewer, 'student.manageCases')) return false
  if (domain !== 'WELFARE') return true
  return can(viewer, 'student.viewWelfare') && can(viewer, 'student.editWelfare')
}

/** The cases this viewer is allowed to know about. Every read goes through it. */
export function visibleWhere(viewer: CaseViewer): Prisma.StudentCaseWhereInput {
  const general: Prisma.StudentCaseWhereInput = can(viewer, 'student.viewRiskStatus')
    ? { domain: { not: 'WELFARE' } }
    : { domain: { not: 'WELFARE' }, ownerUid: viewer.uid }
  return can(viewer, 'student.viewWelfare') ? { OR: [{ domain: 'WELFARE' }, general] } : general
}

// ── Staff ────────────────────────────────────────────────────────────────────

/** Roles that may be given a case, read from the permission map so the two never disagree. */
function ownerRoles(domain?: CaseDomain): StaffRole[] {
  return USER_ROLES.filter((role) => {
    if (role === 'parent') return false
    if (!hasPermission(role, 'student.manageCases')) return false
    if (domain !== 'WELFARE') return true
    return hasPermission(role, 'student.viewWelfare') && hasPermission(role, 'student.editWelfare')
  }) as StaffRole[]
}

export async function listOwners(viewer: CaseViewer): Promise<ApiCaseOwner[]> {
  const staff = await prisma.staffProfile.findMany({
    where:   { status: 'ACTIVE', role: { in: ownerRoles() } },
    select:  { uid: true, firstName: true, lastName: true, jobTitle: true, role: true },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
  })
  const welfare = new Set<string>(ownerRoles('WELFARE'))
  const owners = staff.map((s) => ({
    uid:      s.uid,
    name:     `${s.firstName} ${s.lastName}`,
    jobTitle: s.jobTitle,
    welfare:  welfare.has(s.role),
  }))
  // An account with no staff profile (the school's own admin) can still take a case itself.
  if (can(viewer, 'student.manageCases') && !owners.some((o) => o.uid === viewer.uid)) {
    owners.unshift({ uid: viewer.uid, name: 'Me', jobTitle: '', welfare: canWrite(viewer, 'WELFARE') })
  }
  return owners
}

async function assertMayOwn(ownerUid: string, domain: CaseDomain, viewer: CaseViewer): Promise<void> {
  if (ownerUid === viewer.uid && canWrite(viewer, domain)) return
  const staff = await prisma.staffProfile.findUnique({ where: { uid: ownerUid }, select: { role: true, status: true } })
  if (!staff || staff.status !== 'ACTIVE' || !ownerRoles(domain).includes(staff.role)) {
    throw fail(400, domain === 'WELFARE'
      ? 'A welfare case can only be given to someone who may record welfare details.'
      : 'That person cannot be given a case.')
  }
}

async function staffNames(uids: ReadonlyArray<string | null>): Promise<(uid: string) => string> {
  const wanted = [...new Set(uids.filter((uid): uid is string => !!uid))]
  const staff = wanted.length
    ? await prisma.staffProfile.findMany({
        where:  { uid: { in: wanted } },
        select: { uid: true, firstName: true, lastName: true },
      })
    : []
  const names = new Map(staff.map((s) => [s.uid, `${s.firstName} ${s.lastName}`]))
  return (uid) => names.get(uid) ?? UNKNOWN_STAFF
}

// ── Reading ──────────────────────────────────────────────────────────────────

const STUDENT_SELECT = { select: { firstName: true, lastName: true, registrationNo: true } } as const

type CaseRow = Prisma.StudentCaseGetPayload<{ include: { student: typeof STUDENT_SELECT } }>

const dayOf = (date: Date | null): string | null => (date ? date.toISOString().slice(0, 10) : null)
const toDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`)

function toApi(row: CaseRow, name: (uid: string) => string, viewer: CaseViewer, today: string): ApiStudentCase {
  const dueDate = dayOf(row.dueDate)
  return {
    id:             row.id,
    studentId:      row.studentId,
    studentName:    `${row.student.firstName} ${row.student.lastName}`,
    registrationNo: row.student.registrationNo,
    domain:         row.domain,
    source:         row.source,
    status:         row.status,
    title:          row.title,
    ownerUid:       row.ownerUid,
    ownerName:      name(row.ownerUid),
    openedByName:   name(row.openedByUid),
    openedAt:       row.openedAt.toISOString(),
    dueDate,
    overdue:        row.status !== 'CLOSED' && dueDate !== null && dueDate < today,
    closedAt:       row.closedAt?.toISOString() ?? null,
    outcomeType:    row.outcomeType,
    outcome:        row.outcome,
    academicYear:   row.academicYear,
    term:           row.term,
    canWrite:       canWrite(viewer, row.domain),
  }
}

/** Reads of welfare cases are recorded. Never throws: a failed audit write must not hide the case. */
async function auditWelfareRead(rows: ReadonlyArray<{ id: string; domain: CaseDomain }>, viewer: CaseViewer) {
  const ids = rows.filter((r) => r.domain === 'WELFARE').map((r) => r.id)
  if (ids.length === 0) return
  await auditService.logAfterCommit({
    action:     'case.welfare_viewed',
    entityType: 'StudentCase',
    entityId:   ids[0]!,
    actorUid:   viewer.uid,
    actorRole:  viewer.role,
    metadata:   { context: { caseIds: ids } },
  })
}

export async function listCases(
  query: CaseListQuery,
  page: { page: number; pageSize: number; skip: number },
  viewer: CaseViewer,
): Promise<ApiStudentCaseListResponse> {
  const today = todayInSchool()
  const filters: Prisma.StudentCaseWhereInput[] = [visibleWhere(viewer)]
  if (query.owner)     filters.push({ ownerUid: query.owner === 'me' ? viewer.uid : query.owner })
  if (query.status)    filters.push({ status: query.status })
  if (query.state)     filters.push({ status: query.state === 'closed' ? 'CLOSED' : { not: 'CLOSED' } })
  if (query.domain)    filters.push({ domain: query.domain })
  if (query.studentId) filters.push({ studentId: query.studentId })
  if (query.overdue === 'true') filters.push({ status: { not: 'CLOSED' }, dueDate: { lt: toDate(today) } })
  const where: Prisma.StudentCaseWhereInput = { AND: filters }

  const [total, rows] = await Promise.all([
    prisma.studentCase.count({ where }),
    prisma.studentCase.findMany({
      where,
      include: { student: STUDENT_SELECT },
      // Closed cases newest first; otherwise the soonest due first.
      orderBy: query.state === 'closed'
        ? [{ closedAt: 'desc' }, { id: 'asc' }]
        : [{ dueDate: { sort: 'asc', nulls: 'last' } }, { openedAt: 'desc' }, { id: 'asc' }],
      skip: page.skip,
      take: page.pageSize,
    }),
  ])
  const name = await staffNames(rows.flatMap((r) => [r.ownerUid, r.openedByUid]))
  await auditWelfareRead(rows, viewer)

  return {
    cases: rows.map((r) => toApi(r, name, viewer, today)),
    total,
    page:  page.page,
    pages: Math.max(1, Math.ceil(total / page.pageSize)),
  }
}

/** The stored snapshot, minus what this viewer may not read. */
function snapshotFor(value: Prisma.JsonValue, viewer: CaseViewer): ApiCaseRiskSnapshot | null {
  const risk = riskService.riskViewerFor(viewer.role, viewer.superUser === true)
  if (!risk.canViewRisk || value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const stored = value as unknown as ApiCaseRiskSnapshot
  return {
    level:   stored.level,
    score:   stored.score,
    factors: riskService.redactFactors(stored.factors ?? [], risk.visibility),
  }
}

export async function getCase(id: string, viewer: CaseViewer): Promise<ApiStudentCaseDetail> {
  const row = await prisma.studentCase.findFirst({
    where:   { AND: [{ id }, visibleWhere(viewer)] },
    include: { student: STUDENT_SELECT, notes: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
  })
  if (!row) throw notFound()
  const name = await staffNames([row.ownerUid, row.openedByUid, row.closedByUid, ...row.notes.map((n) => n.authorUid)])
  await auditWelfareRead([row], viewer)

  return {
    ...toApi(row, name, viewer, todayInSchool()),
    riskSnapshot: snapshotFor(row.riskSnapshot, viewer),
    closedByName: row.closedByUid ? name(row.closedByUid) : null,
    notes: row.notes.map((n) => ({
      id:         n.id,
      authorName: name(n.authorUid),
      authorRole: n.authorRole,
      body:       n.body,
      createdAt:  n.createdAt.toISOString(),
    })),
  }
}

/**
 * Unclosed cases of these students for the risk views. Welfare cases are never included: risk has no welfare input
 * and must not hint at one. The caller has already checked student.viewRiskStatus.
 */
export async function openCaseLabels(studentIds: string[]): Promise<Map<string, ApiOpenCaseLabel[]>> {
  const labels = new Map<string, ApiOpenCaseLabel[]>()
  if (studentIds.length === 0) return labels
  const rows = await prisma.studentCase.findMany({
    where:   { studentId: { in: studentIds }, status: { not: 'CLOSED' }, domain: { not: 'WELFARE' } },
    select:  { id: true, studentId: true, domain: true, ownerUid: true },
    orderBy: [{ openedAt: 'asc' }, { id: 'asc' }],
  })
  const name = await staffNames(rows.map((r) => r.ownerUid))
  for (const row of rows) {
    const list = labels.get(row.studentId) ?? []
    list.push({ id: row.id, domain: row.domain, ownerName: name(row.ownerUid) })
    labels.set(row.studentId, list)
  }
  return labels
}

// ── Writing ──────────────────────────────────────────────────────────────────

const RISK_DOMAIN_OF: Partial<Record<CaseDomain, riskService.RiskDomain>> = {
  ACADEMIC: 'ACADEMICS', ATTENDANCE: 'ATTENDANCE', FEES: 'FEES', LIBRARY: 'LIBRARY',
}

const openCaseIn = (studentId: string, domain: CaseDomain) =>
  prisma.studentCase.findFirst({ where: { studentId, domain, status: { not: 'CLOSED' } }, select: { id: true } })

const alreadyOpen = (caseId: string) =>
  fail(409, 'There is already an open case of this kind for this student.', { caseId })

export async function openCase(studentId: string, input: OpenCaseInput, viewer: CaseViewer): Promise<{ id: string }> {
  if (!canWrite(viewer, input.domain)) throw fail(403, 'You cannot open this kind of case.')

  const student = await prisma.student.findUnique({ where: { id: studentId }, select: { id: true, status: true } })
  if (!student) throw fail(404, 'Student not found.')
  if (student.status === 'ARCHIVED') throw fail(409, 'This student has left the school, so no new case can be opened.')
  if (input.dueDate && input.dueDate < todayInSchool()) throw fail(400, 'The due date cannot be in the past.')
  await assertMayOwn(input.ownerUid, input.domain, viewer)

  const existing = await openCaseIn(studentId, input.domain)
  if (existing) throw alreadyOpen(existing.id)

  // The year, term and risk picture as they are now; taken by the server, never from the request.
  const period = await riskService.resolveRiskPeriod()
  const assessment = (await riskService.assessStudents([studentId], period)).get(studentId)
  const snapshot = assessment
    ? {
        level:   assessment.riskLevel,
        score:   assessment.riskScore,
        factors: assessment.factors.map((f) => ({ id: f.id, domain: f.domain, severity: f.severity, detail: f.detail })),
      }
    : null
  const flagged = assessment?.factors.some((f) => f.domain === RISK_DOMAIN_OF[input.domain]) ?? false

  try {
    return await prisma.$transaction(async (tx) => {
      const created = await tx.studentCase.create({
        data: {
          studentId,
          domain:       input.domain,
          source:       flagged ? 'RISK_ALERT' : 'MANUAL',
          title:        input.title,
          ownerUid:     input.ownerUid,
          openedByUid:  viewer.uid,
          dueDate:      input.dueDate ? toDate(input.dueDate) : null,
          riskSnapshot: snapshot ? (snapshot as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          academicYear: period.academicYear,
          term:         period.term,
        },
        select: { id: true },
      })
      await auditService.log({
        action:     'case.opened',
        entityType: 'StudentCase',
        entityId:   created.id,
        actorUid:   viewer.uid,
        actorRole:  viewer.role,
        metadata:   { context: { studentId, domain: input.domain, ownerUid: input.ownerUid } },
      }, tx)
      return created
    })
  } catch (err) {
    // Two people opened the same kind of case at once; the index let one of them through.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const winner = await openCaseIn(studentId, input.domain)
      if (winner) throw alreadyOpen(winner.id)
    }
    throw err
  }
}

/** The case, if this viewer may see it, may write to it, and it is not closed. */
async function writableCase(id: string, viewer: CaseViewer) {
  const row = await prisma.studentCase.findFirst({
    where:  { AND: [{ id }, visibleWhere(viewer)] },
    select: { id: true, studentId: true, domain: true, status: true, ownerUid: true, dueDate: true, updatedAt: true },
  })
  if (!row) throw notFound()
  if (!canWrite(viewer, row.domain)) throw fail(403, 'You can read this case but not change it.')
  if (row.status === 'CLOSED') throw fail(409, CLOSED_MESSAGE)
  return row
}

export async function addNote(id: string, body: string, viewer: CaseViewer): Promise<{ id: string }> {
  const row = await writableCase(id, viewer)
  return prisma.$transaction(async (tx) => {
    // Touching the case first locks it, so a note cannot land after someone closes it.
    const touched = await tx.studentCase.updateMany({
      where: { id, status: { not: 'CLOSED' } },
      data:  { updatedAt: new Date() },
    })
    if (touched.count === 0) throw fail(409, CLOSED_MESSAGE)
    const note = await tx.studentCaseNote.create({
      data:   { caseId: id, authorUid: viewer.uid, authorRole: viewer.role, body },
      select: { id: true },
    })
    await auditService.log({
      action:     'case.note_added',
      entityType: 'StudentCase',
      entityId:   id,
      actorUid:   viewer.uid,
      actorRole:  viewer.role,
      metadata:   { context: { studentId: row.studentId, noteId: note.id } },
    }, tx)
    return note
  })
}

export async function updateCase(id: string, input: UpdateCaseInput, viewer: CaseViewer): Promise<void> {
  const row = await writableCase(id, viewer)
  const data: Prisma.StudentCaseUpdateManyMutationInput = {}
  const before: Record<string, string | null> = {}
  const after: Record<string, string | null> = {}

  if (input.ownerUid !== undefined && input.ownerUid !== row.ownerUid) {
    await assertMayOwn(input.ownerUid, row.domain, viewer)
    data.ownerUid = input.ownerUid
    before['ownerUid'] = row.ownerUid
    after['ownerUid'] = input.ownerUid
  }
  if (input.dueDate !== undefined && input.dueDate !== dayOf(row.dueDate)) {
    if (input.dueDate && input.dueDate < todayInSchool()) throw fail(400, 'The due date cannot be in the past.')
    data.dueDate = input.dueDate ? toDate(input.dueDate) : null
    before['dueDate'] = dayOf(row.dueDate)
    after['dueDate'] = input.dueDate
  }
  if (input.status !== undefined && input.status !== row.status) {
    data.status = input.status
    before['status'] = row.status
    after['status'] = input.status
    if (input.status === 'CLOSED') {
      data.outcomeType = input.outcomeType ?? null
      data.outcome = input.outcome ?? null
      data.closedAt = new Date()
      data.closedByUid = viewer.uid
    }
  }
  if (Object.keys(after).length === 0) return

  await prisma.$transaction(async (tx) => {
    // Only if nobody changed it since it was read.
    const updated = await tx.studentCase.updateMany({ where: { id, updatedAt: row.updatedAt }, data })
    if (updated.count === 0) throw fail(409, CHANGED_MESSAGE)
    await auditService.log({
      action:     input.status === 'CLOSED' ? 'case.closed' : 'case.updated',
      entityType: 'StudentCase',
      entityId:   id,
      actorUid:   viewer.uid,
      actorRole:  viewer.role,
      metadata:   { before, after, context: { studentId: row.studentId } },
    }, tx)
  })
}
