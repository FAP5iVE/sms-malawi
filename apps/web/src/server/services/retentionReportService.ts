/**
 * apps/web/src/server/services/retentionReportService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-7.1 (docs/student-360, Part 1 D-22, Part 4 §12b); HC INT-6.
 * [PURPOSE]: Lists what has passed its retention period, per rule, with counts and up to 20 people to open.
 *   Read-only: nothing is deleted or changed here. Redaction is done by hand from the runbook
 *   (docs/student-360/runbooks/retention.md), and a record it has cleared drops out of this list.
 */
import 'server-only'

import { prisma } from '@/lib/prisma'
import { studentsOwingFees } from '@/server/services/studentClearanceService'
import { INTEGRITY_SAMPLE_SIZE, labelSamples } from '@/server/services/studentIntegrityService'
import { retentionContribution } from '@/server/services/history/retention' // HC-SEAM:retention
import type {
  ApiIntegritySample,
  ApiRetentionGroup,
  ApiRetentionReport,
  ApiRetentionRule,
} from '@shared/types/api'

/** What the runbook writes over a required text field it clears. Optional fields are set to null. */
export const REDACTED = 'Redacted'

export const LEAVER_MONTHS = 24
export const APPLICATION_MONTHS = 12

/** The latest date whose period of `months` has run out at `now`. */
export function cutoff(now: Date, months: number): Date {
  const date = new Date(now)
  date.setUTCMonth(date.getUTCMonth() - months)
  // 29 February has no anniversary most years: take the end of that month, not the start of the next.
  if (date.getUTCDate() !== now.getUTCDate()) date.setUTCDate(0)
  return date
}

const filled = (value: string | null | undefined) => !!value && value.trim() !== ''
const held = (value: string | null | undefined) => filled(value) && value !== REDACTED

function group(
  kind: ApiRetentionGroup['kind'],
  label: string,
  entity: ApiIntegritySample['entity'],
  /** One id per record; the same person may appear more than once. */
  owners: string[],
): ApiRetentionGroup {
  const people = [...new Set(owners)].sort()
  return { kind, label, count: owners.length, samples: people.slice(0, INTEGRITY_SAMPLE_SIZE).map((id) => ({ entity, id })) }
}

function rule(
  id: ApiRetentionRule['id'],
  title: string,
  policy: string,
  groups: Array<{ group: ApiRetentionGroup; owners: string[] }>,
): ApiRetentionRule {
  const due = new Set(groups.flatMap((g) => (g.group.kind === 'due' ? g.owners : [])))
  return { id, title, policy, due: due.size, groups: groups.map((g) => g.group).filter((g) => g.count > 0) }
}

const entry = (
  kind: ApiRetentionGroup['kind'],
  label: string,
  owners: string[],
  entity: ApiIntegritySample['entity'] = 'student',
) => ({ group: group(kind, label, entity, owners), owners })

const kept = (id: ApiRetentionRule['id'], title: string, policy: string): ApiRetentionRule =>
  ({ id, title, policy, due: null, groups: [] })

// ── Who has left ──────────────────────────────────────────

/** Students who have left (archived) or graduated, with the date the period counts from. */
async function leavers() {
  const rows = await prisma.student.findMany({
    where:  { status: { in: ['ARCHIVED', 'GRADUATED'] } },
    select: {
      id: true, status: true, exitDate: true, firebaseUid: true,
      enrollments:  { where: { endReason: 'GRADUATED' }, select: { endDate: true }, orderBy: { endDate: 'desc' }, take: 1 },
      yearOutcomes: { where: { outcome: 'GRADUATED' }, select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
    },
    orderBy: { id: 'asc' },
  })
  return rows.map((s) => ({
    id: s.id,
    status: s.status,
    hasLogin: s.firebaseUid !== null,
    // A graduate with no placement row (graduated before the class history existed) is dated by the year outcome.
    leftOn: s.status === 'ARCHIVED' ? s.exitDate : (s.enrollments[0]?.endDate ?? s.yearOutcomes[0]?.createdAt ?? null),
  }))
}

// ── Support needs, welfare and cases ──────────────────────

/** Free text on an application's support needs; the need types themselves are not free text. */
function needsText(value: unknown): boolean {
  return Array.isArray(value) && value.some((n: { accommodation?: string; assistiveDevice?: string } | null) =>
    filled(n?.accommodation) || filled(n?.assistiveDevice))
}

async function welfareRule(ids: string[]): Promise<ApiRetentionRule> {
  const where = { studentId: { in: ids } }
  const [needs, students, enrollments, applications, cases, notes] = ids.length === 0
    ? [[], [], [], [], [], []]
    : await Promise.all([
        prisma.studentSupportNeed.findMany({
          where,
          select: { studentId: true, accommodation: true, assistiveDevice: true, endedReason: true },
        }),
        prisma.student.findMany({
          where:  { id: { in: ids } },
          select: { id: true, vulnerabilityNote: true, medicalAlert: true, exitNote: true },
        }),
        prisma.studentEnrollment.findMany({ where: { ...where, exitNote: { not: null } }, select: { studentId: true } }),
        prisma.application.findMany({
          where:  { convertedStudentId: { in: ids } },
          select: { convertedStudentId: true, vulnerabilityNote: true, medicalAlert: true, supportNeeds: true },
        }),
        prisma.studentCase.findMany({ where, select: { studentId: true, title: true, outcome: true, riskSnapshot: true } }),
        prisma.studentCaseNote.findMany({
          where:  { case: { studentId: { in: ids } }, body: { not: REDACTED } },
          select: { case: { select: { studentId: true } } },
        }),
      ])

  return rule('welfare', 'Support needs, welfare and cases',
    'Kept while enrolled and for 2 years after leaving or graduating. Then the written details are removed; the fact that support was given, and its outcome, remain.',
    [
      entry('due', 'Support needs with written details', needs
        .filter((n) => filled(n.accommodation) || filled(n.assistiveDevice) || filled(n.endedReason))
        .map((n) => n.studentId)),
      entry('due', 'Welfare and medical notes on the student record', students
        .filter((s) => filled(s.vulnerabilityNote) || filled(s.medicalAlert))
        .map((s) => s.id)),
      entry('due', 'Welfare notes on the admission application', applications
        .filter((a) => filled(a.vulnerabilityNote) || filled(a.medicalAlert) || needsText(a.supportNeeds))
        .map((a) => a.convertedStudentId!)),
      entry('due', 'Notes written about leaving', [
        ...students.filter((s) => held(s.exitNote)).map((s) => s.id),
        ...enrollments.map((e) => e.studentId),
      ]),
      entry('due', 'Cases with a written title, outcome or risk snapshot', cases
        .filter((c) => c.title !== REDACTED || held(c.outcome) || c.riskSnapshot !== null)
        .map((c) => c.studentId)),
      entry('due', 'Case notes', notes.map((n) => n.case.studentId)),
    ])
}

// ── Parent portal records ─────────────────────────────────

/** The parent portal's own copies of the contact details, for the children whose details are due or held. */
async function portalSources(ids: string[], owing: Set<string>) {
  const links = ids.length === 0
    ? []
    : await prisma.guardianLink.findMany({
        where:  { studentId: { in: ids } },
        select: {
          studentId: true, relationshipNote: true, statusReason: true, verifiedSnapshot: true,
          profile: {
            select: {
              id: true, fullName: true, nationalId: true, firebaseUid: true,
              contacts: { select: { value: true } },
              links:    { select: { studentId: true } },
              requests: { select: { note: true, reviewNote: true } },
            },
          },
        },
        orderBy: { id: 'asc' },
      })
  // A snapshot taken after the card was cleared says nothing about anyone.
  const copied = (snapshot: unknown) => held((snapshot as { fullName?: string } | null)?.fullName)
  const notes = links.filter((l) => copied(l.verifiedSnapshot) || filled(l.relationshipNote) || filled(l.statusReason))

  // A profile goes only when every child on it is past the period and owes nothing: it is shared by siblings.
  const past = new Set(ids)
  const profiles = new Map(links.map((l) => [l.profile.id, { ...l.profile, studentId: l.studentId }]))
  const finished = [...profiles.values()].filter((p) => p.links.every((l) => past.has(l.studentId) && !owing.has(l.studentId)))
  const stillHolds = (p: (typeof finished)[number]) =>
    held(p.fullName) || p.nationalId !== null || p.contacts.some((c) => c.value !== REDACTED)
    || p.requests.some((q) => filled(q.note) || filled(q.reviewNote))

  return [
    { label: 'Copies and notes on parent portal links', owners: notes.map((l) => l.studentId) },
    { label: 'Parent portal accounts to close first', owners: finished.filter((p) => p.firebaseUid !== null).map((p) => p.studentId) },
    { label: 'Parent profiles to clear', owners: finished.filter((p) => p.firebaseUid === null && stillHolds(p)).map((p) => p.studentId) },
  ]
}

// ── Guardian contact details ──────────────────────────────

async function guardianRule(ids: string[], owing: Set<string>): Promise<ApiRetentionRule> {
  const [cards, students, applications] = ids.length === 0
    ? [[], [], []]
    : await Promise.all([
        prisma.studentGuardian.findMany({
          where:  { studentId: { in: ids }, fullName: { not: REDACTED } },
          select: { studentId: true },
        }),
        prisma.student.findMany({ where: { id: { in: ids } }, select: { id: true, guardianName: true } }),
        prisma.application.findMany({
          where:  { convertedStudentId: { in: ids }, guardianName: { not: REDACTED } },
          select: { convertedStudentId: true },
        }),
      ])

  const sources = [
    { label: 'Guardian contact cards', owners: cards.map((c) => c.studentId) },
    { label: 'Guardian named on the student record', owners: students.filter((s) => held(s.guardianName)).map((s) => s.id) },
    { label: 'Guardian details on the admission application', owners: applications.map((a) => a.convertedStudentId!) },
    ...(await portalSources(ids, owing)),
  ]
  const owingHolders = [...new Set(sources.flatMap((s) => s.owners.filter((id) => owing.has(id))))]

  return rule('guardians', 'Parent and guardian contact details',
    'Kept while enrolled and for 2 years after leaving or graduating, unless fees are still owing.',
    [
      ...sources.map((s) => entry('due', s.label, s.owners.filter((id) => !owing.has(id)))),
      entry('held', 'Kept for now: fees still owing', owingHolders),
    ])
}

// ── Applications that did not lead to enrolment ───────────

async function applicationRule(now: Date): Promise<ApiRetentionRule> {
  const limit = cutoff(now, APPLICATION_MONTHS)
  const rows = await prisma.application.findMany({
    where:  { status: { not: 'ADMITTED' } },
    select: { id: true, status: true, reviewedAt: true, updatedAt: true, firstName: true, lastName: true },
    orderBy: { id: 'asc' },
  })
  const open = rows.filter((a) => !(a.firstName === REDACTED && a.lastName === REDACTED))
  const denied = open.filter((a) => a.status === 'DENIED' && (a.reviewedAt ?? a.updatedAt) <= limit)
  const stale = open.filter((a) => a.status !== 'DENIED' && a.updatedAt <= limit)

  return rule('applications', 'Applications that did not lead to enrolment',
    'Anonymised 12 months after the decision. An application never decided is listed for someone to decide first.',
    [
      entry('due', 'Refused applications', denied.map((a) => a.id), 'application'),
      entry('decide', 'Untouched for 12 months and never decided: decide these first', stale.map((a) => a.id), 'application'),
    ])
}

// ── Report ────────────────────────────────────────────────

const HISTORY_LABELS: Record<string, string> = {
  academic_policy_revisions:  'Academic policy versions',
  student_documents:          'Issued report cards and transcripts',
  academic_terms:             'Term dates',
  attendance_corrections:     'Attendance corrections',
  student_identity_revisions: 'Earlier identity and contact details',
  term_result_revisions:      'Result versions',
  student_support_needs:      'Ended support needs',
}

export async function runRetentionReport(now: Date = new Date()): Promise<ApiRetentionReport> {
  const limit = cutoff(now, LEAVER_MONTHS)
  const left = await leavers()
  const past = left.filter((s) => s.leftOn !== null && s.leftOn <= limit)
  const pastIds = past.map((s) => s.id)
  const owing = await studentsOwingFees(pastIds)
  const undatedIds = left.filter((s) => s.leftOn === null).map((s) => s.id)

  const [welfare, guardians, applications, history] = await Promise.all([
    welfareRule(pastIds),
    guardianRule(pastIds, owing),
    applicationRule(now),
    retentionContribution(prisma, { welfare: pastIds, contacts: pastIds.filter((id) => !owing.has(id)) }),
  ])
  // Graduates keep their portal accounts while they are in use.
  const logins = rule('logins', 'Portal accounts of students who left without graduating',
    'Disabled when the student leaves and deleted 2 years later. Accounts of graduates stay while they are in use.',
    [entry('due', 'Accounts still to delete', past.filter((s) => s.status === 'ARCHIVED' && s.hasLogin).map((s) => s.id))])

  const rules: ApiRetentionRule[] = [
    kept('academic', 'Academic record',
      'Identity, class history, term and annual results, outcomes and transcripts are kept permanently.'),
    welfare,
    guardians,
    applications,
    logins,
    kept('finance', 'Financial and audit records', 'Kept as accounting and legal obligations require.'),
  ]
  const undated = undatedIds.length === 0
    ? null
    : group('decide', 'Left or graduated with no date recorded, so no period can be counted', 'student', undatedIds)

  await labelSamples([...rules.flatMap((r) => r.groups), ...(undated ? [undated] : [])].flatMap((g) => g.samples))

  return {
    generatedAt: now.toISOString(),
    rules,
    history: history.map((row) => ({ ...row, label: HISTORY_LABELS[row.table] ?? row.table })),
    undated,
  }
}
