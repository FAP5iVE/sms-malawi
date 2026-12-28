/**
 * apps/web/src/server/services/examService.ts
 *
 * [CHANGE TYPE]: MAJOR REWRITE of four areas within the file (unrelated
 *   exports such as exam CRUD basics, approveResults/releaseResults/
 *   unlockMarks/getStudentResults/getClassAnalytics/MANEB are unaffected).
 * [R-PHASE]: R7 — Academics III: Exam Pipeline Repair & Grading Engine
 *   Unification
 * [PURPOSE]:
 *   (1) Removed the private calcGrade() function and the MSCE_GRADES/
 *   JCE_GRADES constants entirely. computeTermResults() now imports and
 *   awaits gradeService.ts's exported, async, database-backed calcGrade()
 *   — this is the single change that makes the Phase 1B grading-settings
 *   admin UI finally affect real computed results; previously that panel
 *   was decorative, since every real result was computed through this
 *   file's own hardcoded, pre-gradeService table.
 *   (2) enterMarks(): now advances Exam.status through IN_PROGRESS →
 *   MARKS_DRAFT as marks are entered, not only ExamMark.isDraft — an exam
 *   previously stayed frozen at SCHEDULED forever regardless of real
 *   marks-entry progress, since this function never touched Exam.status
 *   at all. Only advances forward (SCHEDULED/IN_PROGRESS/MARKS_PENDING →
 *   MARKS_DRAFT); never regresses an exam already past draft-marks entry.
 *   (3) finalizeMarks(): now validates mark *validity*, not merely row
 *   *existence* — rejects finalization if any ExamMark row has
 *   `mark: null && absent: false`. The previous check only confirmed a
 *   row existed per active student, which an uninitialized client-side
 *   entry could satisfy without ever containing a real mark value.
 *   (4) Removed the PDF report-card generation function and its private
 *   HTML-building helper and browser-launcher, and the standalone student
 *   promotion-engine function, entirely — confirmed duplicate/overlapping
 *   implementations of logic that belongs solely to reportCardService.ts
 *   (Phase 3B) and promotionService.ts (Phase 3C) respectively. Leaving
 *   both implementations live was the direct cause of the
 *   two-independent-PDF-pipelines conflict Phase 3A flagged. Their now-dead
 *   imports (puppeteer-core, @sparticuz/chromium, uploadFile,
 *   STORAGE_BUCKETS) are removed with them — both packages remain genuine
 *   dependencies (receiptService.ts has its own independent puppeteer
 *   usage; reportCardService.ts uses jsPDF instead), only this file's
 *   import lines are dead. This file's MANEB record management exports are
 *   *not* duplicates and are *not* removed — they are this file's correct,
 *   sole implementation.
 *   Consequential (necessary to keep the build passing once the standalone
 *   promotion function above is removed): exams.ts's POST /promote route —
 *   its only caller — is deleted outright rather than repointed, since a
 *   complete, correct, already-wired implementation already exists at the
 *   dedicated /promotion route (server/routes/promotion.ts →
 *   promotionService.ts's own export of the same name) with zero relation
 *   to the broken route; keeping both would reintroduce the exact
 *   duplicate-implementation problem this phase removes.
 *   Consequential (needed for exams/page.tsx's explicit "All classes"
 *   fix): the exam-listing function's classId parameter is now optional,
 *   building the Prisma filter conditionally, so selecting "All classes"
 *   can run one aggregated query instead of the route always requiring a
 *   class.
 *   Consequential (needed for MarksEntrySheet.tsx's explicit
 *   draft-restore fix): added a new exported function to read back
 *   previously-saved ExamMark rows for an exam — none existed before.
 *   Consequential (explicit follow-up instruction — the internal exam
 *   pipeline must never be used for a term MANEB itself grades):
 *   createExam() now rejects creating an END_TERM exam for Form 2 Term 3
 *   or Form 4 Term 3 (the JCE/MSCE national sittings — see
 *   @shared/constants/malawi's MANEB_NATIONAL_FORM_TERM) and rejects
 *   creating a MANEB_JCE/MANEB_MSCE-typed exam at all, at any form/term —
 *   those two enum values exist on Exam.type but MANEB results must only
 *   ever be recorded via ManebRecord, never through ExamMark/
 *   computeTermResults(). computeTermResults() itself now refuses to run
 *   for a MANEB national term for the same reason, even if an Exam row
 *   for one exists from before this guard was added.
 *   Added `import 'server-only'`; removed the leftover
 *   `// ← WAS '../lib/prisma'`-style refactor-artifact comments on every
 *   import line.
 * [DEPENDS ON]: apps/web/src/server/services/gradeService.ts (calcGrade),
 *   @shared/constants/malawi (getManebExamType)
 *
 * [MAINT 2026-10-22 — Continuous Assessment aggregation]: new
 *   getCaConfig()/resolveCaSlot() and a rewritten computeTermResults().
 *   Settings (Exam & Grading) decide whether continuous assessments feed the
 *   end-of-term result, how many there are, and each one's weight (see
 *   SETTING_KEYS.EXAM_CA_*). createExam()/updateExam() require a valid, unused
 *   caSlot for a CA exam while aggregation is on. The arithmetic lives in
 *   @shared/constants/exams (computeSubjectTermMark - exact, half-up, no
 *   floating-point drift); this file only gathers the inputs and persists.
 *
 * [R8 ADDENDUM — Academics IV: Report Cards, Transcripts, Promotion & Risk
 *   Assessment]: listExams() now also returns className/totalStudents/
 *   feeBlockedCount/marksEntered per exam — ResultsReleaseWorkflow.tsx
 *   needs these for its per-exam release-readiness summary and previously
 *   had no source for any of them.
 *
 * [MAINT 2026-09-16 — Class Subject Presets]: createExam()/updateExam() now
 *   also call classService.assertSubjectOfferedByClass(classId, subject) —
 *   the exam's subject must be one of the class's preset subjects (see
 *   classService.ts's Class Subject Presets section), the same shared gate
 *   createTimetableSlot/createSubjectAssignment use. This applies to every
 *   actor, not just teachers scoped by assertOwnsSubject above — an
 *   oversight role (exam_officer/high_rank) can no longer schedule an exam
 *   for a subject the class doesn't offer either.
 */
import 'server-only'

import { prisma }           from '@/lib/prisma'
import { logger }           from '@/lib/logger'
import { checkBalanceGate } from '@/server/services/feeService'
import { isTermPublished }  from '@/server/services/termPublication'
import { calcGrade, computeManebAggregate, computeInternalTermOutcome } from '@/server/services/gradeService'
import { getManebExamType } from '@shared/constants/malawi'
import {
  isCaExamType, validateCaConfig, computeSubjectTermMark,
  type CaConfig, type MarkComponent,
} from '@shared/constants/exams'
import * as settingsService from '@/server/services/settingsService'
import { SETTING_KEYS } from '@shared/types/settings'
import * as classService    from '@/server/services/classService'
import * as auditService    from '@/server/services/auditService'
import * as announcementService from '@/server/services/announcementService'
import * as manebRegistration from '@/server/services/manebRegistrationService'
import {
  hasSealedResults, isFullyReleased, lockResultSet, resultSetState, sealClassResults, SEAL_TRANSACTION,
  type ResultSetState,
} from '@/server/services/history/resultSealing'
import { REOPEN_REASON_MIN, type ReleaseClassProblem, type SealedClass } from '@shared/schemas/history'
import type { UserRole }    from '@shared/types/roles'
import type { CreateExamInput, UpdateExamInput, BulkMarkEntryInput, CreateManebRecordInput } from '@shared/schemas/exam'
import type { Decimal } from '@prisma/client/runtime/library'
import { Prisma, type ExamStatus } from '@prisma/client'
import {
  sortBest, buildStudentStanding, buildTopPerformersBody,
  type CohortMember, type StudentStanding,
} from '@/server/services/analytics/examLogic'

function toNumber(v: Decimal | number | null | undefined): number {
  if (v === null || v === undefined) return 0
  return typeof v === 'number' ? v : Number(v)
}

// A rule violation the user can fix (bad input, wrong stage of the workflow).
// The global error handler hides the message of any status >= 500 in
// production, so a plain `new Error(...)` reached the UI as the useless
// "An internal server error occurred." Giving these a 4xx status lets the
// real reason ("Missing marks for 3 student(s)…") reach the toast.
function httpError(status: 400 | 403 | 404 | 409, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status })
}

// ─── EXAM ACTOR + SUBJECT-OWNERSHIP GUARD (AC-2..AC-6) ───
// Every mutating/oversight entry point now takes the acting user's uid AND
// role. admin / high_rank / exam_officer oversee every class and subject and
// are not subject-scoped; a teacher (academic) may act on an exam only for
// the (classId, subject) pairs assigned to them in ClassSubjectAssignment.
export type ExamActor = { uid: string; role: UserRole }

const OVERSIGHT_ROLES: readonly UserRole[] = ['admin', 'high_rank', 'exam_officer']

async function assertOwnsSubject(
  actor: ExamActor, classId: string, subject: string, academicYear: string,
): Promise<void> {
  if (OVERSIGHT_ROLES.includes(actor.role)) return
  const owns = await classService.isTeacherAssignedToSubject(actor.uid, classId, subject, academicYear)
  if (!owns) {
    throw Object.assign(
      new Error(`You are not assigned to teach ${subject} in this class, so you cannot manage its exams or marks.`),
      { status: 403 },
    )
  }
}

// ─── CONTINUOUS ASSESSMENT CONFIG + SLOT RULES ──────────
/** Current CA configuration. Throws 409 if aggregation is ON but the stored
 *  count/weights are inconsistent - a broken config must never silently
 *  produce wrong marks. */
export async function getCaConfig(): Promise<CaConfig> {
  const v = await settingsService.getMany([
    SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED,
    SETTING_KEYS.EXAM_CA_COUNT,
    SETTING_KEYS.EXAM_CA_WEIGHTS,
  ])
  const cfg: CaConfig = {
    enabled: v[SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED],
    count:   v[SETTING_KEYS.EXAM_CA_COUNT],
    weights: v[SETTING_KEYS.EXAM_CA_WEIGHTS],
  }
  if (cfg.enabled) {
    const problem = validateCaConfig(cfg)
    if (problem) {
      throw Object.assign(
        new Error(`Continuous assessment settings are invalid: ${problem} Fix them in Settings > Exam & Grading.`),
        { status: 409 },
      )
    }
  }
  return cfg
}

/** Validates/normalises the caSlot of an exam about to be written and returns
 *  the value to store. `excludeExamId` exempts the exam being edited from its
 *  own slot. */
async function resolveCaSlot(
  args: { type: string; caSlot: number | null | undefined; classId: string; subject: string; academicYear: string; term: number },
  excludeExamId?: string,
): Promise<number | null> {
  const cfg = await getCaConfig()
  const isCa = isCaExamType(args.type)

  if (!isCa) {
    if (args.caSlot != null)
      throw Object.assign(new Error('Only continuous assessments (test, quiz, assignment, midterm) can have a CA slot.'), { status: 400 })
    return null
  }
  if (!cfg.enabled) return null            // aggregation off: slots are not used

  if (args.caSlot == null)
    throw Object.assign(new Error(`Choose which continuous assessment this is (CA 1 to CA ${cfg.count}) - continuous assessments count toward the end-of-term result.`), { status: 400 })
  if (args.caSlot < 1 || args.caSlot > cfg.count)
    throw Object.assign(new Error(`CA slot must be between 1 and ${cfg.count}.`), { status: 400 })

  const clash = await prisma.exam.findFirst({
    where: {
      classId: args.classId, subject: args.subject, academicYear: args.academicYear,
      term: args.term, caSlot: args.caSlot,
      ...(excludeExamId ? { id: { not: excludeExamId } } : {}),
    },
    select: { title: true },
  })
  if (clash)
    throw Object.assign(new Error(`CA ${args.caSlot} for ${args.subject} this term is already used by "${clash.title}". Pick another slot.`), { status: 409 })
  return args.caSlot
}

// ─── CREATE EXAM ─────────────────────────────────────────
// Form 2 Term 3 (JCE) and Form 4 Term 3 (MSCE) are MANEB national
// examinations — the school does not set, mark, or grade them, so no
// internal Exam of type END_TERM may be created for those slots; results
// for them arrive via ManebRecord (createManebRecord()) instead. The two
// MANEB_* exam types are reserved for that same import path and may never
// be created through this internal pipeline at all, regardless of
// form/term — creating one here would let MANEB marks flow through
// ExamMark/computeTermResults(), the exact parallel-grading-path this
// phase closes.
export async function createExam(data: CreateExamInput, actor: ExamActor) {
  if (data.type === 'MANEB_JCE' || data.type === 'MANEB_MSCE') {
    throw httpError(400,
      `${data.type === 'MANEB_JCE' ? 'JCE' : 'MSCE'} results come from MANEB, not internal marks entry. Record them via the MANEB panel (createManebRecord) once MANEB releases results.`
    )
  }

  const targetClass = await prisma.class.findUniqueOrThrow({ where: { id: data.classId }, select: { form: true } })
  const manebType = getManebExamType(targetClass.form, data.term)
  if (manebType && data.type === 'END_TERM') {
    throw httpError(400,
      `Form ${targetClass.form} Term ${data.term} is the national ${manebType} examination, administered by MANEB — the school does not set an internal end-of-term exam for this slot. Record results via the MANEB panel once MANEB releases them.`
    )
  }

  // AC-4: a teacher may schedule an exam only for a (class, subject) they are
  // assigned to; oversight roles bypass. (MANEB guards above run first.)
  await assertOwnsSubject(actor, data.classId, data.subject, data.academicYear)

  // [NEW 2026-09-16 — Class Subject Presets] The subject must be one of
  // this class's preset subjects (or the class has no presets configured
  // yet) — the same shared gate createTimetableSlot and
  // createSubjectAssignment use, so an exam can never be scheduled for a
  // subject the class doesn't offer, regardless of the actor's role.
  await classService.assertSubjectOfferedByClass(data.classId, data.subject)

  // Continuous-assessment slot (see getCaConfig/resolveCaSlot).
  const caSlot = await resolveCaSlot({
    type: data.type, caSlot: data.caSlot, classId: data.classId,
    subject: data.subject, academicYear: data.academicYear, term: data.term,
  })

  const exam = await prisma.exam.create({
    data: { ...data, caSlot, date: new Date(data.date), createdByUid: actor.uid },
    include: { class: { select: { name: true, form: true } } },
  })
  await auditService.log({
    action: 'exam.created', entityType: 'Exam', entityId: exam.id,
    actorUid: actor.uid, actorRole: actor.role,
    metadata: { after: { classId: exam.classId, subject: exam.subject, type: exam.type, term: exam.term } },
  })
  logger.info({ event: 'exam.create', examId: exam.id, actorUid: actor.uid })
  return exam
}

// classId is optional — omitted entirely, the query aggregates across
// every class for the given academicYear/term (the exams list page's
// "All classes…" filter, previously disabled outright rather than
// supported by this function).
// classId is optional — omitted entirely, the query aggregates across
// every class for the given academicYear/term (the exams list page's
// "All classes…" filter, previously disabled outright rather than
// supported by this function). Also returns className/totalStudents/
// feeBlockedCount/marksEntered — ResultsReleaseWorkflow.tsx (R8) needs
// these to render its per-exam release-readiness summary; the underlying
// joins were straightforward additions to a query that already had to
// touch Class and ExamMark.
export async function listExams(classId: string | undefined, academicYear: string, term: number, actor: ExamActor) {
  const where: Prisma.ExamWhereInput = { academicYear, term, ...(classId ? { classId } : {}) }

  // AC-3: a student sees only their OWN class's RESULTS_RELEASED exams.
  // The Exams page enforces the same rule in the UI (no class picker for
  // students; the tab is hidden for a non-active student with no class) but
  // THIS is the guard that matters: it holds for any direct API call too.
  //   • no class assigned            -> nothing
  //   • asks for a DIFFERENT class   -> nothing (previously the param was
  //                                     silently overwritten, which hid the
  //                                     mistake and made the endpoint look
  //                                     like it honoured the filter)
  if (actor.role === 'student') {
    const me = await prisma.student.findFirst({ where: { firebaseUid: actor.uid }, select: { classId: true } })
    if (!me?.classId) return []
    if (classId && classId !== me.classId) return []
    where.classId = me.classId
    where.status = 'RESULTS_RELEASED'
  }

  const exams = await prisma.exam.findMany({
    where,
    include: {
      class: { select: { name: true } },
      _count: { select: { marks: true } },
    },
    orderBy: { date: 'asc' },
  })

  // AC-3/AC-6: a teacher sees exams for their assigned (class, subject) pairs,
  // plus any RESULTS_RELEASED exam school-wide (post-release they may view all
  // classes' results). Oversight roles see everything.
  let visible = exams
  if (actor.role === 'academic') {
    const assigned = await classService.getTeacherSubjectAssignments(actor.uid, academicYear)
    visible = exams.filter((e) => assigned.has(`${e.classId}|${e.subject}`) || e.status === 'RESULTS_RELEASED')
  }

  return Promise.all(
    visible.map(async (exam) => {
      const [totalStudents, feeBlockedCount] = await Promise.all([
        prisma.student.count({ where: { classId: exam.classId, status: 'ACTIVE' } }),
        prisma.invoice.count({
          where: {
            academicYear,
            term,
            balance: { gt: 0 },
            student: { classId: exam.classId, status: 'ACTIVE' },
          },
        }),
      ])
      return {
        ...exam,
        className:     exam.class.name,
        totalStudents,
        feeBlockedCount,
        marksEntered:  exam._count.marks,
      }
    }),
  )
}

// ─── UPDATE / DELETE EXAM ────────────────────────────────────────────────
// WHO may change an exam, and UNTIL WHEN:
//   • WHO   — oversight roles (admin / high_rank / exam_officer) and the
//             teacher assigned to the exam's (class, subject) — see
//             assertOwnsSubject. A teacher's `exam.edit` / `exam.delete`
//             permission alone never reaches another teacher's exam.
//   • UNTIL — the teacher CONFIRMS (finalizes) the marks. Up to that point
//             (SCHEDULED → IN_PROGRESS → MARKS_PENDING → MARKS_DRAFT) the
//             exam can still be edited or deleted; from MARKS_FINAL onward it
//             is locked for good (approval / release build on those marks).
//             An exam an exam officer later "unlocks" is back to
//             MARKS_PENDING, but it was confirmed once, so it stays
//             undeletable (see FINALIZED guard in deleteExam).
// Any change to classId/subject/term/type re-runs the MANEB guard so an exam
// cannot be mutated into a national MANEB slot (or a MANEB_* type) that
// createExam() would have rejected.
const EXAM_EDIT_LOCKED_STATUSES: ExamStatus[] = ['MARKS_FINAL', 'RESULTS_APPROVED', 'RESULTS_RELEASED']

export async function updateExam(id: string, data: UpdateExamInput, actor: ExamActor) {
  const existing = await prisma.exam.findUniqueOrThrow({
    where:  { id },
    select: {
      classId: true, subject: true, academicYear: true, term: true, status: true, type: true, caSlot: true,
      _count: { select: { marks: true } },
    },
  })

  // Re-labelling WHICH continuous assessment an exam is (its caSlot) never
  // changes a mark, so it stays possible after finalization - otherwise a CA
  // finalised before aggregation was switched on could never be slotted.
  // Every other field is locked once marks are final.
  const changedKeys = Object.entries(data).filter(([, v]) => v !== undefined).map(([k]) => k)
  const onlyCaSlot  = changedKeys.length > 0 && changedKeys.every((k) => k === 'caSlot')
  if (EXAM_EDIT_LOCKED_STATUSES.includes(existing.status) && !onlyCaSlot) {
    throw httpError(409, 'The marks for this exam have been confirmed, so it can no longer be edited.')
  }

  // Ownership on the current (class, subject).
  await assertOwnsSubject(actor, existing.classId, existing.subject, existing.academicYear)

  const nextClassId = data.classId ?? existing.classId
  const nextSubject = data.subject ?? existing.subject
  const nextYear    = data.academicYear ?? existing.academicYear
  const nextTerm    = data.term ?? existing.term
  const nextType    = data.type ?? existing.type

  // Moving to a different (class, subject) requires ownership of the target too.
  if (nextClassId !== existing.classId || nextSubject !== existing.subject) {
    await assertOwnsSubject(actor, nextClassId, nextSubject, nextYear)
  }

  // Marks that were already typed in belong to the students of the CURRENT
  // class and to this exam's scale. Moving the exam to another class would
  // orphan them, and shrinking the maximum below a recorded mark would leave
  // an impossible mark behind - refuse both with a clear reason instead.
  if (existing._count.marks > 0) {
    if (data.classId !== undefined && data.classId !== existing.classId) {
      throw httpError(409, 'Marks have already been entered for this exam, so it cannot be moved to another class. Delete it and schedule a new one instead.')
    }
    if (data.maxMark !== undefined) {
      const highest = await prisma.examMark.aggregate({ where: { examId: id }, _max: { mark: true } })
      const top = toNumber(highest._max.mark)
      if (data.maxMark < top) {
        throw httpError(409, `A mark of ${top} has already been entered, so the maximum mark cannot be lowered below ${top}.`)
      }
    }
  }

  // [NEW 2026-09-16 — Class Subject Presets] Same shared gate createExam
  // uses — re-checked on every update (not just class/subject changes)
  // since it's a cheap query and keeps the rule uniform.
  await classService.assertSubjectOfferedByClass(nextClassId, nextSubject)

  // MANEB re-guard.
  if (nextType === 'MANEB_JCE' || nextType === 'MANEB_MSCE') {
    throw httpError(400, `${nextType === 'MANEB_JCE' ? 'JCE' : 'MSCE'} results come from MANEB, not internal marks entry — record them via the MANEB panel.`)
  }
  const targetClass = await prisma.class.findUniqueOrThrow({ where: { id: nextClassId }, select: { form: true } })
  const manebType = getManebExamType(targetClass.form, nextTerm)
  if (manebType && nextType === 'END_TERM') {
    throw httpError(400, `Form ${targetClass.form} Term ${nextTerm} is the national ${manebType} examination, administered by MANEB — the school does not set an internal end-of-term exam for this slot.`)
  }

  // Re-resolve the CA slot only when something that determines it changed;
  // a plain title/venue edit must not suddenly demand a slot.
  const slotInputsChanged =
    data.caSlot !== undefined || nextType !== existing.type || nextClassId !== existing.classId ||
    nextSubject !== existing.subject || nextYear !== existing.academicYear || nextTerm !== existing.term
  const nextCaSlot = slotInputsChanged
    ? await resolveCaSlot({
        type: nextType,
        // Switching to a non-CA type drops the slot rather than erroring.
        caSlot: data.caSlot !== undefined ? data.caSlot : (isCaExamType(nextType) ? existing.caSlot : null),
        classId: nextClassId, subject: nextSubject, academicYear: nextYear, term: nextTerm,
      }, id)
    : undefined

  const exam = await prisma.exam.update({
    where: { id },
    data: {
      ...(nextCaSlot         !== undefined ? { caSlot: nextCaSlot }                : {}),
      ...(data.type          !== undefined ? { type: data.type }                   : {}),
      ...(data.subject       !== undefined ? { subject: data.subject }             : {}),
      ...(data.classId       !== undefined ? { classId: data.classId }             : {}),
      ...(data.title         !== undefined ? { title: data.title }                 : {}),
      ...(data.date          !== undefined ? { date: new Date(data.date) }         : {}),
      ...(data.timeStart     !== undefined ? { timeStart: data.timeStart }         : {}),
      ...(data.timeEnd       !== undefined ? { timeEnd: data.timeEnd }             : {}),
      ...(data.venue         !== undefined ? { venue: data.venue }                 : {}),
      ...(data.maxMark       !== undefined ? { maxMark: data.maxMark }             : {}),
      ...(data.weightPercent !== undefined ? { weightPercent: data.weightPercent } : {}),
      ...(data.academicYear  !== undefined ? { academicYear: data.academicYear }   : {}),
      ...(data.term          !== undefined ? { term: data.term }                   : {}),
    },
  })
  await auditService.log({
    action: 'exam.updated', entityType: 'Exam', entityId: id,
    actorUid: actor.uid, actorRole: actor.role,
    metadata: { before: { classId: existing.classId, subject: existing.subject, term: existing.term, type: existing.type }, after: { classId: exam.classId, subject: exam.subject, term: exam.term, type: exam.type } },
  })
  logger.info({ event: 'exam.edited', examId: id, actorUid: actor.uid })
  return exam
}

export async function deleteExam(id: string, actor: ExamActor) {
  const existing = await prisma.exam.findUniqueOrThrow({
    where:  { id },
    select: {
      classId: true, subject: true, academicYear: true, status: true,
      _count: { select: { marks: true } },
    },
  })

  // Ownership first: someone who may not touch this exam should not learn
  // anything about its state from the error they get back.
  await assertOwnsSubject(actor, existing.classId, existing.subject, existing.academicYear)

  if (EXAM_EDIT_LOCKED_STATUSES.includes(existing.status)) {
    throw httpError(409, 'The marks for this exam have been confirmed, so it can no longer be deleted.')
  }
  // An exam officer's "unlock" rewinds a confirmed exam to MARKS_PENDING, but
  // its marks still carry the finalizedAt stamp from the teacher's
  // confirmation - treat "was ever confirmed" as permanent.
  const everFinalized = await prisma.examMark.count({ where: { examId: id, finalizedAt: { not: null } } })
  if (everFinalized > 0) {
    throw httpError(409, 'The marks for this exam were confirmed earlier, so it can no longer be deleted.')
  }

  // Only the teacher's own unconfirmed (draft) marks can be left at this
  // point; they go with the exam, atomically.
  const discardedDraftMarks = existing._count.marks
  await prisma.$transaction([
    prisma.examMark.deleteMany({ where: { examId: id } }),
    prisma.exam.delete({ where: { id } }),
  ])
  await auditService.log({
    action: 'exam.deleted', entityType: 'Exam', entityId: id,
    actorUid: actor.uid, actorRole: actor.role,
    metadata: { before: { classId: existing.classId, subject: existing.subject, status: existing.status, discardedDraftMarks } },
  })
  logger.info({ event: 'exam.deleted', examId: id, actorUid: actor.uid, discardedDraftMarks })
  return { success: true, discardedDraftMarks }
}

// ─── ENTER MARKS (bulk upsert) ────────────────────────────

// Only these statuses may advance to MARKS_DRAFT as a result of marks
// being entered — an exam already past draft-marks entry (MARKS_FINAL and
// beyond) is never regressed by a later enterMarks() call.
const ADVANCEABLE_TO_MARKS_DRAFT: ExamStatus[] = ['SCHEDULED', 'IN_PROGRESS', 'MARKS_PENDING']

// Once marks are finalized (MARKS_FINAL and beyond) they are locked — a
// teacher can view but not re-enter them (AC-5). Correcting a finalized mark
// is a review-stage action for exam_officer/high_rank (a later phase), not a
// silent re-entry through this path.
const MARKS_LOCKED_STATUSES: ExamStatus[] = ['MARKS_FINAL', 'RESULTS_APPROVED', 'RESULTS_RELEASED']

type MarkEntryInput = BulkMarkEntryInput['entries'][number]

/** Rejects a batch that is empty, spans several exams, or breaks the exam's
 *  maximum. Shared by enterMarks (draft) and finalizeMarks (with entries). */
function assertValidMarkBatch(examId: string, title: string, maxMark: number, entries: MarkEntryInput[]): void {
  if (entries.length === 0) throw httpError(400, 'There are no marks to save.')
  if (entries.some((e) => e.examId !== examId)) {
    throw httpError(400, 'All marks in one submission must belong to the same exam.')
  }
  for (const e of entries) {
    if (e.mark !== undefined && e.mark > maxMark)
      throw httpError(400, `Mark ${e.mark} exceeds the maximum of ${maxMark} for "${title}".`)
  }
}

/** Every submitted student must be an active member of the exam's class -
 *  a sheet built for the wrong class (or a stale/tampered request) must not
 *  write marks against students who never sat this exam. */
function assertEntriesBelongToClass(entries: MarkEntryInput[], activeStudentIds: ReadonlySet<string>): void {
  const stray = entries.filter((e) => !activeStudentIds.has(e.studentId))
  if (stray.length > 0) {
    throw httpError(400, `${stray.length} of the submitted students are not active members of this exam's class.`)
  }
}

function markUpserts(
  db: Pick<typeof prisma, 'examMark'>,
  entries: MarkEntryInput[], isDraft: boolean, actorUid: string,
) {
  return entries.map((e) =>
    db.examMark.upsert({
      where: { examId_studentId: { examId: e.examId, studentId: e.studentId } },
      create: { ...e, mark: e.mark ?? null, comment: e.comment ?? null, enteredByUid: actorUid, isDraft },
      update: { mark: e.mark ?? null, absent: e.absent ?? false, comment: e.comment ?? null, isDraft, enteredByUid: actorUid },
    }),
  )
}

export async function enterMarks(data: BulkMarkEntryInput, actor: ExamActor) {
  const { entries, isDraft } = data
  if (entries.length === 0) throw httpError(400, 'There are no marks to save.')
  const exam = await prisma.exam.findUniqueOrThrow({ where: { id: entries[0]!.examId } })

  // AC-2: only the assigned subject teacher (or an oversight role) may enter.
  await assertOwnsSubject(actor, exam.classId, exam.subject, exam.academicYear)

  // AC-5: no edits after marks are finalized.
  if (MARKS_LOCKED_STATUSES.includes(exam.status)) {
    throw httpError(409, 'Marks for this exam are finalized and can no longer be edited.')
  }

  assertValidMarkBatch(exam.id, exam.title, toNumber(exam.maxMark), entries)
  const classStudents = await prisma.student.findMany({
    where: { classId: exam.classId, status: 'ACTIVE' }, select: { id: true },
  })
  assertEntriesBelongToClass(entries, new Set<string>(classStudents.map((s: { id: string }) => s.id)))
  const upserted = await prisma.$transaction(markUpserts(prisma, entries, isDraft, actor.uid))

  if (isDraft && ADVANCEABLE_TO_MARKS_DRAFT.includes(exam.status)) {
    await prisma.exam.update({ where: { id: exam.id }, data: { status: 'MARKS_DRAFT' } })
  }

  logger.info({ event: 'marks.enter', examId: exam.id, count: entries.length, isDraft, actorUid: actor.uid })
  return upserted
}

// ─── READ MARKS (draft-restore for MarksEntrySheet.tsx) ──
// AC-3: reading an exam's marks is subject-ownership-scoped — a teacher may
// read back only marks for exams they are assigned to; oversight roles bypass.
export async function getMarksForExam(examId: string, actor: ExamActor) {
  const exam = await prisma.exam.findUniqueOrThrow({
    where: { id: examId }, select: { classId: true, subject: true, academicYear: true },
  })
  await assertOwnsSubject(actor, exam.classId, exam.subject, exam.academicYear)
  return prisma.examMark.findMany({
    where: { examId },
    orderBy: { studentId: 'asc' },
  })
}

// ─── FINALIZE MARKS ──────────────────────────────────────
// `entries` (optional): the marks sheet as it is on the teacher's screen. When
// given, they are saved and the exam is finalized in ONE transaction, so the
// teacher's "Finalize" click can never end up half-done (marks saved as final
// but the exam still open) and never depends on what happened to be saved as
// a draft earlier. Without entries, whatever is already saved is finalized.
export async function finalizeMarks(examId: string, actor: ExamActor, entries?: MarkEntryInput[]) {
  const exam = await prisma.exam.findUniqueOrThrow({
    where: { id: examId },
    include: { class: { include: { students: { where: { status: 'ACTIVE' } } } } },
  })

  // AC-5: only the assigned subject teacher (or an oversight role) may finalize.
  await assertOwnsSubject(actor, exam.classId, exam.subject, exam.academicYear)

  if (MARKS_LOCKED_STATUSES.includes(exam.status)) {
    throw httpError(409, 'The marks for this exam are already finalized.')
  }
  if (entries && entries.length > 0) {
    assertValidMarkBatch(exam.id, exam.title, toNumber(exam.maxMark), entries)
  }

  const activeIds = new Set<string>(exam.class.students.map((s: { id: string }) => s.id))
  const batch = entries ?? []
  assertEntriesBelongToClass(batch, activeIds)

  // What the sheet WILL contain once the batch is applied: saved rows, with
  // the submitted entries layered on top. Validated BEFORE anything is
  // written, so a refusal leaves the exam exactly as it was.
  const saved = await prisma.examMark.findMany({
    where:  { examId },
    select: { studentId: true, mark: true, absent: true },
  })
  const resulting = new Map<string, { mark: number | null; absent: boolean }>(
    saved.map((m) => [m.studentId, { mark: m.mark === null ? null : toNumber(m.mark), absent: m.absent }]),
  )
  for (const e of batch) resulting.set(e.studentId, { mark: e.mark ?? null, absent: e.absent ?? false })

  const missing = [...activeIds].filter((id) => !resulting.has(id))
  if (missing.length > 0)
    throw httpError(409, `Missing marks for ${missing.length} student(s). Enter all marks first.`)

  // Row *existence* alone is not enough — a row can exist with mark: null
  // and absent: false (an uninitialized client-side entry that was upserted
  // with defaults but never actually given a real value). Reject those too.
  const invalid = [...activeIds].filter((id) => {
    const r = resulting.get(id)
    return !r || (r.mark === null && !r.absent)
  })
  if (invalid.length > 0)
    throw httpError(409, `${invalid.length} student(s) have no mark entered and are not marked absent. Enter a mark or mark them absent before finalizing.`)

  // One atomic batch: every upsert, the lock stamp, and the status change
  // commit together or not at all.
  await prisma.$transaction([
    ...markUpserts(prisma, batch, false, actor.uid),
    prisma.examMark.updateMany({ where: { examId }, data: { isDraft: false, finalizedAt: new Date() } }),
    prisma.exam.update({ where: { id: examId }, data: { status: 'MARKS_FINAL' } }),
  ])

  await auditService.log({
    action: 'exam.marks_finalized', entityType: 'Exam', entityId: examId,
    actorUid: actor.uid, actorRole: actor.role,
    metadata: { context: { classId: exam.classId, subject: exam.subject } },
  })
  logger.info({ event: 'marks.finalized', examId, actorUid: actor.uid })
  return { finalized: true, examId }
}

export async function approveResults(examId: string, actor: ExamActor) {
  const exam = await prisma.exam.findUniqueOrThrow({ where: { id: examId } })
  if (exam.status !== 'MARKS_FINAL') throw httpError(409, 'Marks must be finalized before approval.')
  await prisma.exam.update({ where: { id: examId }, data: { status: 'RESULTS_APPROVED' } })
  await auditService.log({
    action: 'exam.results_approved', entityType: 'Exam', entityId: examId,
    actorUid: actor.uid, actorRole: actor.role,
    metadata: { context: { classId: exam.classId, subject: exam.subject } },
  })
  logger.info({ event: 'results.approved', examId, actorUid: actor.uid })
}

export async function releaseResults(examId: string, actor: ExamActor) {
  const exam = await prisma.exam.findUniqueOrThrow({ where: { id: examId } })
  if (exam.status !== 'RESULTS_APPROVED') throw httpError(409, 'Results must be approved before release.')
  await prisma.exam.update({ where: { id: examId }, data: { status: 'RESULTS_RELEASED' } })
  await auditService.log({
    action: 'exam.results_released', entityType: 'Exam', entityId: examId,
    actorUid: actor.uid, actorRole: actor.role,
    metadata: { context: { classId: exam.classId, subject: exam.subject, term: exam.term } },
  })
  logger.info({ event: 'results.released', examId, actorUid: actor.uid })

  // [HC-2.1] If this completes results that had been published and then reopened, calculate and seal the corrected
  // version now; otherwise the old version would stand until Release End-of-Term was pressed.
  const set = { classId: exam.classId, academicYear: exam.academicYear, term: exam.term }
  if ((await isFullyReleased(prisma, set)) && (await resultSetState(prisma, set)) === 'reopened') {
    try {
      await computeTermResults(set.classId, set.academicYear, set.term, actor.uid, { allowReleased: true })
      await sealClassResults(set.classId, set.academicYear, set.term, actor)
    } catch (err) {
      // The exam is released either way. Release End-of-Term retries and reports what is wrong.
      logger.error({ event: 'term_results.seal_failed', ...set, error: String(err) })
    }
  }
}

// Rewinds a finalized/approved/released exam back to MARKS_PENDING and flips
// its marks to draft — a substantive results edit. AC-1: NOT an admin action;
// gated on exam.unlockMarks (exam_officer / high_rank) at the route. Always
// audited as a high-severity result mutation.
// [HC-2.1] The status change, the draft flip and the audit entry happen together. A reason is required once anything
// has been published, and the class's results for the term stop being "finalised" until they are released again.
export async function unlockMarks(examId: string, actor: ExamActor, opts: { reason?: string } = {}) {
  const reason = opts.reason?.trim() || null
  const fromStatus = await prisma.$transaction(async (tx) => {
    const exam = await tx.exam.findUniqueOrThrow({
      where: { id: examId }, select: { classId: true, subject: true, academicYear: true, term: true },
    })
    const set = { classId: exam.classId, academicYear: exam.academicYear, term: exam.term }
    await lockResultSet(tx, set)
    // Read again under the lock: a release may have run while this waited.
    const { status } = await tx.exam.findUniqueOrThrow({ where: { id: examId }, select: { status: true } })
    const published = status === 'RESULTS_RELEASED' || (await hasSealedResults(tx, set))
    if (published && (reason?.length ?? 0) < REOPEN_REASON_MIN) {
      throw httpError(400, 'These results have been published. Say why they are being reopened.')
    }
    await tx.exam.update({ where: { id: examId }, data: { status: 'MARKS_PENDING' } })
    await tx.examMark.updateMany({ where: { examId }, data: { isDraft: true } })
    await tx.termResult.updateMany({ where: set, data: { currentRevisionId: null } })
    await auditService.log({
      action: 'exam.marks_unlocked', entityType: 'Exam', entityId: examId,
      actorUid: actor.uid, actorRole: actor.role,
      metadata: {
        before: { status },
        context: { classId: exam.classId, subject: exam.subject, ...(reason ? { reason } : {}) },
      },
    }, tx)
    return status
  }, SEAL_TRANSACTION)
  logger.info({ event: 'marks.unlocked', examId, fromStatus, actorUid: actor.uid })
}

/** What a learner is told when the term is not out yet (SIS-1.9). */
function resultsNotPublishedError() {
  return Object.assign(new Error('Results for this term have not been published yet.'), {
    status: 403, code: 'RESULTS_NOT_PUBLISHED',
  })
}

/** `publishedOnly` is set for a learner's own read; staff see computed results before release. */
export interface ResultReadOptions { publishedOnly?: boolean }

// ─── GET STUDENT RESULTS — FEE GATE ENFORCED ─────────────
export async function getStudentResults(
  studentId: string, academicYear: string, term: number, options: ResultReadOptions = {},
) {
  // CRITICAL: Never bypass this check. 403 means fees unpaid.
  const gateOpen = await checkBalanceGate(studentId, term, academicYear)
  if (!gateOpen) {
    const err = new Error('Outstanding fee balance. Pay fees to view results.') as Error & { status: number }
    err.status = 403
    throw err
  }
  const termResult = await prisma.termResult.findFirst({ where: { studentId, academicYear, term } })
  if (!termResult) return null
  if (options.publishedOnly && !(await isTermPublished(prisma, termResult.classId, academicYear, term))) {
    throw resultsNotPublishedError()
  }

  // SR-2: class benchmark (no other students' names) — the class average and
  // size for this student's own class + term, so the results view can show
  // "your average vs class average" and "position of N".
  const siblings = await prisma.termResult.findMany({
    where:  { classId: termResult.classId, academicYear, term },
    select: { average: true, aggregatePoints: true },
  })
  const classSize = siblings.length
  const classAverage = classSize > 0
    ? Math.round((siblings.reduce((sum, r) => sum + toNumber(r.average), 0) / classSize) * 100) / 100
    : null

  // MSCE track: the meaningful class benchmark is the average AGGREGATE, not
  // the average percentage — a Form 3/4 student compares points to points.
  const siblingPoints = siblings
    .map((r) => r.aggregatePoints)
    .filter((p): p is number => p !== null)
  const classAveragePoints = siblingPoints.length > 0
    ? Math.round((siblingPoints.reduce((sum, p) => sum + p, 0) / siblingPoints.length) * 10) / 10
    : null

  // classForm lets the client label the overall result correctly ("Points"
  // for Forms 3-4, "Grade" for Forms 1-2) without guessing from the class
  // name string.
  const cls = await prisma.class.findUnique({
    where:  { id: termResult.classId },
    select: { form: true },
  })

  return {
    ...termResult,
    // Decimal columns serialise to strings over JSON, which is why the
    // student's own Average rendered as an em dash while the computed
    // classAverage (a real number) rendered fine. Coerced here so every
    // consumer receives numbers.
    totalMark:      toNumber(termResult.totalMark),
    average:        toNumber(termResult.average),
    classForm:      cls?.form ?? null,
    classAverage,
    classAveragePoints,
    classSize,
  }
}

// ─── STUDENT: STANDING WITHIN OWN CLASS ──────────────────
// What a student sees in Exams > Analytics once results are out: the top ten
// of THEIR OWN class (names, as on the announcement), and how their marks sit
// against the class best, the class average and the class lowest — overall and
// subject by subject.
//
// Deliberately NOT returned: any bottom-ten list, or any name/id attached to
// the lowest figures. "Lowest" is a bare number so a student can see the range
// they sit in without anyone being singled out. Same fee gate as
// getStudentResults(). A results row can exist before release, so a learner's
// read also passes publishedOnly (SIS-1.9).
export interface StudentClassStanding {
  classId:      string
  className:    string
  form:         number
  gradingTrack: 'JCE' | 'MSCE'
  /** True when the class is ranked on MSCE aggregate points (lower is better). */
  rankedByPoints: boolean
  standing:     StudentStanding
  topTen:       { position: number; name: string; value: number; points: number | null; isYou: boolean }[]
}

export async function getStudentClassStanding(
  studentId: string, academicYear: string, term: number, options: ResultReadOptions = {},
): Promise<StudentClassStanding | null> {
  const gateOpen = await checkBalanceGate(studentId, term, academicYear)
  if (!gateOpen) {
    throw Object.assign(new Error('Outstanding fee balance. Pay fees to view results.'), { status: 403 })
  }
  const mine = await prisma.termResult.findFirst({
    where: { studentId, academicYear, term }, select: { classId: true },
  })
  if (!mine) return null
  if (options.publishedOnly && !(await isTermPublished(prisma, mine.classId, academicYear, term))) {
    throw resultsNotPublishedError()
  }

  const [cls, rows] = await Promise.all([
    prisma.class.findUnique({ where: { id: mine.classId }, select: { name: true, form: true } }),
    prisma.termResult.findMany({
      where:  { classId: mine.classId, academicYear, term },
      select: { studentId: true, average: true, aggregatePoints: true, subjectResults: true },
    }),
  ])
  if (!cls) return null

  const students = await prisma.student.findMany({
    where:  { id: { in: rows.map((r) => r.studentId) } },
    select: { id: true, firstName: true, lastName: true },
  })
  const nameById = new Map(students.map((s) => [s.id, `${s.firstName} ${s.lastName}`]))

  const cohort: CohortMember[] = rows.map((r) => {
    const sr = (r.subjectResults as Record<string, { average: number }> | null) ?? {}
    return {
      studentId: r.studentId,
      name:      nameById.get(r.studentId) ?? '—',
      average:   toNumber(r.average),
      points:    r.aggregatePoints,
      subjects:  Object.fromEntries(Object.entries(sr).map(([k, v]) => [k, Number(v.average)])),
    }
  })

  const track: 'JCE' | 'MSCE' = cls.form >= 3 ? 'MSCE' : 'JCE'
  const byPoints = track === 'MSCE'
  const standing = buildStudentStanding(studentId, cohort, byPoints)
  if (!standing) return null

  const topTen = sortBest(cohort.map((c) => ({ ...c, value: c.average })), byPoints)
    .slice(0, 10)
    .map((c, i) => ({
      position: i + 1, name: c.name, value: c.average, points: c.points,
      isYou: c.studentId === studentId,
    }))

  return {
    classId: mine.classId, className: cls.name, form: cls.form,
    gradingTrack: track, rankedByPoints: byPoints, standing, topTen,
  }
}

// Exam statuses at which an exam's marks are final (not draft) - the only
// ones a continuous assessment may be counted from.
const CA_FINAL_STATUSES: ExamStatus[] = ['MARKS_FINAL', 'RESULTS_APPROVED', 'RESULTS_RELEASED']

type ExamWithMarks = Prisma.ExamGetPayload<{ include: { marks: true } }>

/** One student's score on one exam as the pure calculator expects it. A
 *  student with no ExamMark row, no mark, or marked absent scores 0. */
function toMarkComponent(exam: ExamWithMarks, studentId: string): MarkComponent {
  const row = exam.marks.find((m) => m.studentId === studentId)
  return {
    mark:   row && row.mark !== null ? toNumber(row.mark) : null,
    max:    toNumber(exam.maxMark),
    absent: row?.absent ?? false,
  }
}

export interface ComputeTermResultsOptions {
  /** [HC-2.1] Set by the release flow, which seals the class itself. Without it, published and finalised results
   *  cannot be recalculated, and a fully released class is sealed once calculated. */
  allowReleased?: boolean
  /** Role recorded on the sealing audit entry. */
  actorRole?: string
  /** Aggregation ON only. When a subject has a CA slot with no finalised exam,
   *  the default is to refuse (the school must finish its assessments). With
   *  this flag the missing slot's weight moves to the end-of-term exam for
   *  that subject and the gap is reported back. */
  allowIncompleteCa?: boolean
}

// ─── COMPUTE TERM RESULTS ────────────────────────────────
// Refuses to run for a MANEB national term (Form 2 Term 3 / Form 4 Term 3)
// - those results come from MANEB itself (ManebRecord), never from
// aggregating internally-marked Exam/ExamMark rows, even if some were
// mistakenly created before createExam()'s own guard was added.
//
// [MAINT 2026-10-22 - Continuous Assessment aggregation] Reads the CA
// settings (Settings > Exam & Grading):
//   OFF -> a subject's term mark is its released end-of-term exam alone.
//   ON  -> a subject's term mark = CA subtotal + end-of-term exam points, using
//          each CA slot's configured weight (see @shared/constants/exams for
//          the exact rule and rounding). Only CA exams whose marks are FINAL
//          count; drafts never leak into a result.
// Subjects are those with a RELEASED end-of-term exam this term (unchanged).
// All arithmetic is delegated to computeSubjectTermMark(); the overall
// average/total are computed here in integer hundredths, never with
// accumulated floats, and the overall grade is taken from the rounded
// average so what is printed is what was graded.
export async function computeTermResults(
  classId: string, academicYear: string, term: number, actorUid: string,
  opts: ComputeTermResultsOptions = {},
) {
  const classRecord = await prisma.class.findUniqueOrThrow({ where: { id: classId }, select: { form: true } })
  const classForm: number = classRecord.form // e.g. 1, 2, 3, or 4

  const manebType = getManebExamType(classForm, term)
  if (manebType) {
    throw httpError(400,
      `Form ${classForm} Term ${term} is the national ${manebType} examination — results come from MANEB, not internal computation. Record them via the MANEB panel once MANEB releases them.`
    )
  }

  const set = { classId, academicYear, term }
  if (!opts.allowReleased && (await isFullyReleased(prisma, set)) && (await resultSetState(prisma, set)) === 'sealed') {
    throw httpError(409, 'These results are published and finalised. Reopen an exam first, then release them again.')
  }

  const ca = await getCaConfig()   // throws 409 if aggregation is on but misconfigured

  const classmates = await prisma.student.findMany({ where: { classId, status: 'ACTIVE' } })
  const allExams = await prisma.exam.findMany({
    where:   { classId, academicYear, term },
    include: { marks: true },
  })

  // Subjects + their end-of-term exam(s): RELEASED end-of-term exams only.
  const endBySubject = new Map<string, ExamWithMarks[]>()
  for (const e of allExams) {
    if (e.type !== 'END_TERM' || e.status !== 'RESULTS_RELEASED') continue
    const list = endBySubject.get(e.subject) ?? []
    list.push(e)
    endBySubject.set(e.subject, list)
  }
  if (endBySubject.size === 0) {
    throw Object.assign(
      new Error(`No released end-of-term exams exist for this class in Term ${term} - there is nothing to compute. Release the end-of-term results first.`),
      { status: 409 },
    )
  }

  // Continuous assessments (aggregation ON): usable = a CA type, slotted within
  // the configured count, marks final.
  const caBySubjectSlot = new Map<string, Map<number, ExamWithMarks>>()
  const caNotes: string[] = []
  if (ca.enabled) {
    for (const e of allExams) {
      if (!isCaExamType(e.type)) continue
      const usable = e.caSlot !== null && e.caSlot >= 1 && e.caSlot <= ca.count && CA_FINAL_STATUSES.includes(e.status)
      if (!usable) {
        const why = e.caSlot === null ? 'has no CA slot'
          : e.caSlot > ca.count ? `uses CA ${e.caSlot}, but only ${ca.count} CA(s) are configured`
          : 'marks are not finalised'
        caNotes.push(`${e.subject}: "${e.title}" ${why} and was not counted.`)
        continue
      }
      const bySlot = caBySubjectSlot.get(e.subject) ?? new Map<number, ExamWithMarks>()
      bySlot.set(e.caSlot!, e)
      caBySubjectSlot.set(e.subject, bySlot)
    }

    // Readiness: every subject needs a usable exam in every slot.
    const gaps: string[] = []
    for (const subject of endBySubject.keys()) {
      const slots = caBySubjectSlot.get(subject)
      const lacking: number[] = []
      for (let slot = 1; slot <= ca.count; slot++) if (!slots?.has(slot)) lacking.push(slot)
      if (lacking.length > 0) gaps.push(`${subject}: CA ${lacking.join(', CA ')}`)
    }
    if (gaps.length > 0 && !opts.allowIncompleteCa) {
      throw Object.assign(
        new Error(
          `Continuous assessment is switched on, but some subjects are missing a finalised CA: ${gaps.join('; ')}. ` +
          `Create/finalise those assessments first, or compute anyway to move the missing CA weight onto the end-of-term exam.`,
        ),
        { status: 409, missingCa: gaps },
      )
    }
    for (const g of gaps) caNotes.push(`Missing CA - ${g} (weight moved to the end-of-term exam).`)
  }

  // [HC-2.1] A student who has since joined this class already has a result for this term from their old one. With
  // no mark in these exams, recalculating would overwrite it with zeros, so they are left out.
  const elsewhere = new Set(
    (await prisma.termResult.findMany({
      where: { studentId: { in: classmates.map((s) => s.id) }, academicYear, term, classId: { not: classId } },
      select: { studentId: true },
    })).map((r) => r.studentId),
  )
  const sat = new Set([...endBySubject.values()].flat().flatMap((e) => e.marks.map((m) => m.studentId)))
  const students = classmates.filter((s) => !elsewhere.has(s.id) || sat.has(s.id))

  const results: { studentId: string; average: number; points: number | null }[] = []

  for (const student of students) {
    type SubjectResult = {
      average: number; grade: string; pass: boolean
      ca?:   { slots: Array<number | null>; points: number; weight: number }
      exam?: { points: number; weight: number }
    }
    const subjectResults: Record<string, SubjectResult> = {}
    let totalCents = 0

    for (const [subject, endExams] of endBySubject) {
      const slotExams = caBySubjectSlot.get(subject)
      const r = computeSubjectTermMark({
        aggregate: ca.enabled,
        weights:   ca.enabled ? ca.weights : [],
        ca:        ca.enabled
          ? ca.weights.map((_, i) => { const ex = slotExams?.get(i + 1); return ex ? toMarkComponent(ex, student.id) : null })
          : [],
        exam:      endExams.map((ex) => toMarkComponent(ex, student.id)),
      })
      // gradeService.calcGrade() is the single grade-boundary authority — fed the
      // ROUNDED term mark, exactly what the report card prints.
      const { grade, pass } = await calcGrade(r.finalPercent, 'INTERNAL', classForm)
      subjectResults[subject] = {
        average: r.finalPercent, grade, pass,
        ...(r.aggregated
          ? {
              ca:   { slots: r.caSlotPercents, points: r.caPoints, weight: r.caWeight },
              exam: { points: r.examPoints, weight: r.examWeight },
            }
          : {}),
      }
      totalCents += Math.round(r.finalPercent * 100)
    }

    const subjectCount = Object.keys(subjectResults).length
    // Mean of the (already 2 d.p.) subject marks, rounded half-up in integers.
    const overallCents = Math.floor((2 * totalCents + subjectCount) / (2 * subjectCount))
    const overallAvg   = overallCents / 100
    const totalMark    = totalCents / 100

    // [MSCE CORRECTION] The overall result is NOT calcGrade(overallAvg).
    // Forms 3-4 are assessed on the MSCE 1-9 scale, whose overall result is
    // the sum of the point values of the six best subjects — averaging the
    // percentages and re-grading that average produces a number that looks
    // like an MSCE grade but is not one, and it was passing every student
    // because the average always landed in a passing band. Forms 1-2 keep
    // the JCE-style overall letter grade. gradeService owns both branches.
    const gradeMap = Object.fromEntries(
      Object.entries(subjectResults).map(([subject, s]) => [subject, s.grade]),
    )
    const outcome = await computeInternalTermOutcome(classForm, gradeMap, overallAvg)

    const fields = {
      totalMark,
      average:           overallAvg,
      grade:             outcome.overallGrade,
      aggregatePoints:   outcome.aggregatePoints,
      aggregateSubjects: outcome.aggregateSubjects,
      gradingTrack:      outcome.track,
      passStatus:        outcome.pass,
      subjectResults,
    }
    // totalMark is refreshed on UPDATE too (it used to be written on create
    // only, so a recompute left a stale total on the report card).
    await prisma.termResult.upsert({
      where:  { studentId_academicYear_term: { studentId: student.id, academicYear, term } },
      create: { studentId: student.id, classId, academicYear, term, ...fields },
      update: fields,
    })
    results.push({ studentId: student.id, average: overallAvg, points: outcome.aggregatePoints })
  }

  // [MSCE CORRECTION] Ranking direction differs by track. On the MSCE track
  // a LOWER aggregate is better, so ranking by average descending put the
  // worst candidates at the top. Students with no valid six-subject
  // aggregate rank last rather than being treated as a perfect score.
  const msceTrack = classForm >= 3
  results.sort((a, b) => {
    if (msceTrack) {
      const ap = a.points ?? Number.POSITIVE_INFINITY
      const bp = b.points ?? Number.POSITIVE_INFINITY
      if (ap !== bp) return ap - bp
      return b.average - a.average   // tie-break on average, higher is better
    }
    return b.average - a.average
  })

  // classPosition/classTotal were declared on TermResult but never written —
  // which is why every generated report card read "Position: 0th / 0".
  // Written here alongside `position` from the same ranked pass.
  const classTotal = results.length
  await prisma.$transaction(
    results.map((r, i) => prisma.termResult.update({
      where: { studentId_academicYear_term: { studentId: r.studentId, academicYear, term } },
      data: { position: i + 1, classPosition: i + 1, classTotal },
    }))
  )
  logger.info({ event: 'term_results.computed', classId, academicYear, term, count: results.length, caAggregated: ca.enabled, actorUid })

  if (!opts.allowReleased && (await isFullyReleased(prisma, set))) {
    try {
      await sealClassResults(classId, academicYear, term, { uid: actorUid, role: opts.actorRole ?? 'exam_officer' })
    } catch (err) {
      logger.error({ event: 'term_results.seal_failed', classId, academicYear, term, error: String(err) })
      caNotes.push('The results were calculated but not finalised. Press Release End-of-Term to finalise them.')
    }
  }
  return { computed: results.length, caAggregated: ca.enabled, notes: caNotes }
}

// ─── MANEB ────────────────────────────────────────────────
export async function createManebRecord(data: CreateManebRecordInput, actor: ExamActor) {
  // Integrity: the studentId must resolve to a real Student — a typo'd id
  // would otherwise create an orphan MANEB record.
  const student = await prisma.student.findUnique({ where: { id: data.studentId }, select: { id: true, firstName: true, lastName: true } })
  if (!student) {
    throw Object.assign(new Error(`No student found for id ${data.studentId}.`), { status: 400 })
  }

  // Marks can only be entered for a candidate on the registered list for this exam and year.
  // The registration also supplies the examination number and centre, so they are entered once.
  const registration = await manebRegistration.findLiveRegistration(data.studentId, data.academicYear, data.examType)
  if (!registration) {
    throw Object.assign(
      new Error(`${student.firstName} ${student.lastName} is not on the registered ${data.examType} list for ${data.academicYear}. Register them first, then enter their marks.`),
      { status: 400 },
    )
  }
  const candidateNo = registration.candidateNo ?? data.candidateNo?.trim()
  if (!candidateNo) {
    throw Object.assign(
      new Error(`${student.firstName} ${student.lastName} has no examination number yet. Enter it on the registration, then enter their marks.`),
      { status: 400 },
    )
  }
  if (registration.candidateNo && data.candidateNo && data.candidateNo.trim() !== registration.candidateNo) {
    throw Object.assign(
      new Error(`The examination number ${data.candidateNo.trim()} does not match the registered number ${registration.candidateNo} for ${student.firstName} ${student.lastName}.`),
      { status: 400 },
    )
  }
  const centerNo = registration.centerNo
    ?? data.centerNo?.trim()
    ?? String((await settingsService.get(SETTING_KEYS.EXAM_MANEB_CENTRE_NUMBER)) ?? '').trim()
  const centerName = data.centerName?.trim()
    ?? String((await settingsService.get(SETTING_KEYS.EXAM_MANEB_CENTRE_NAME)) ?? '').trim()
  if (!centerNo || !centerName) {
    throw Object.assign(new Error('The MANEB centre number and name are not set. Add them in Settings, then enter marks.'), { status: 400 })
  }

  // GR-1: overallGrade / aggregatePoints are computed server-side from the
  // subject grades (sum of best-6 points incl. English) — the client-supplied
  // overallGrade is ignored so it can never diverge from the real aggregate.
  const { overallGrade: _ignoredClientOverall, ...rest } = data
  void _ignoredClientOverall
  const aggregate = await computeManebAggregate(data.examType, data.subjectGrades)

  const record = await prisma.manebRecord.create({
    data: {
      ...rest,
      candidateNo,
      centerNo,
      centerName,
      registrationId:  registration.id,
      overallGrade:    aggregate.classification,
      aggregatePoints: aggregate.points,
    },
  })
  // First time the number is known: keep it on the registration, the single source for placement.
  if (!registration.candidateNo) {
    await prisma.manebRegistration.update({ where: { id: registration.id }, data: { candidateNo } })
  }
  await auditService.log({
    action: 'maneb.record_created', entityType: 'ManebRecord', entityId: record.id,
    actorUid: actor.uid, actorRole: actor.role,
    metadata: { after: { studentId: record.studentId, examType: record.examType, candidateNo: record.candidateNo } },
  })
  logger.info({ event: 'maneb.record.create', recordId: record.id, actorUid: actor.uid })
  // When this was the last registered candidate without marks, the list closes by itself.
  await manebRegistration.closeListWhenComplete(data.academicYear, data.examType, actor)
  return record
}

export async function listManebRecords(academicYear: string, examType?: 'JCE' | 'MSCE') {
  const records = await prisma.manebRecord.findMany({
    where: { academicYear, ...(examType ? { examType } : {}) },
    orderBy: { candidateNo: 'asc' },
  })
  // MN-2: ManebRecord.studentId is a plain FK (no declared relation) — resolve
  // names with one batch lookup so the UI shows the student's name, not the raw id.
  const studentIds = Array.from(new Set(records.map((r) => r.studentId)))
  const students = studentIds.length
    ? await prisma.student.findMany({
        where:  { id: { in: studentIds } },
        select: { id: true, firstName: true, lastName: true, registrationNo: true },
      })
    : []
  const byId = new Map(students.map((s) => [s.id, s]))
  return records.map((r) => {
    const st = byId.get(r.studentId)
    return {
      ...r,
      studentName:    st ? `${st.firstName} ${st.lastName}` : null,
      registrationNo: st?.registrationNo ?? null,
    }
  })
}

/**
 * [R18] Bulk MANEB record import. A thin, sequential loop over the existing
 * createManebRecord() — the single, audit-confirmed sole write path for MANEB
 * results — so every created row goes through exactly the same validation and
 * logging as a single create. Rows are validated and inserted independently:
 * a failed row (e.g. a duplicate candidateNo, which is @unique) is collected
 * into `errors` and does not abort the remaining rows. Returns the created
 * records and a per-row error list for the caller to surface. This does NOT
 * introduce a second MANEB write path — it is a batching wrapper only.
 */
export async function bulkCreateManebRecords(rows: CreateManebRecordInput[], actor: ExamActor) {
  const created: Awaited<ReturnType<typeof createManebRecord>>[] = []
  const errors: Array<{ index: number; candidateNo: string; error: string }> = []

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (!row) continue
    try {
      created.push(await createManebRecord(row, actor))
    } catch (err) {
      errors.push({
        index: i,
        candidateNo: row.candidateNo ?? '',
        error: err instanceof Error ? err.message : 'Unknown error creating MANEB record',
      })
    }
  }

  logger.info({ event: 'maneb.record.bulk_create', created: created.length, failed: errors.length, actorUid: actor.uid })
  return { created, errors }
}

// ─── GR-1: RECOMPUTE MANEB AGGREGATES (existing records) ─
// Recomputes overallGrade + aggregatePoints from stored subjectGrades for
// every MANEB record in a year — used once after the GR-1 rollout so records
// created before server-side computation get correct aggregates. New records
// are already computed on create/import.
export async function recomputeManebAggregates(academicYear: string, actor: ExamActor): Promise<{ updated: number }> {
  const records = await prisma.manebRecord.findMany({
    where:  { academicYear },
    select: { id: true, examType: true, subjectGrades: true },
  })
  let updated = 0
  for (const r of records) {
    const grades = (r.subjectGrades as Record<string, string> | null) ?? {}
    const aggregate = await computeManebAggregate(r.examType as 'JCE' | 'MSCE', grades)
    await prisma.manebRecord.update({
      where: { id: r.id },
      data:  { overallGrade: aggregate.classification, aggregatePoints: aggregate.points },
    })
    updated += 1
  }
  await auditService.log({
    action: 'maneb.aggregates_recomputed', entityType: 'ManebRecord', entityId: academicYear,
    actorUid: actor.uid, actorRole: actor.role,
    metadata: { context: { academicYear, updated } },
  })
  logger.info({ event: 'maneb.recompute', academicYear, updated, actorUid: actor.uid })
  return { updated }
}

// ─── ANALYTICS ───────────────────────────────────────────
export async function getClassAnalytics(classId: string, academicYear: string, term: number) {
  const results = await prisma.termResult.findMany({ where: { classId, academicYear, term } })
  if (results.length === 0) return null
  const passed = results.filter((r) => r.passStatus).length
  const averages = results.map((r) => toNumber(r.average))
  const classAvg = averages.reduce((a, b) => a + b, 0) / averages.length
  const top10 = [...results].sort((a, b) => toNumber(b.average) - toNumber(a.average)).slice(0, 10)
  return {
    totalStudents: results.length,
    passRate: Math.round((passed / results.length) * 100),
    classAverage: Math.round(classAvg * 100) / 100,
    top10: top10.map((r) => ({ studentId: r.studentId, average: toNumber(r.average), grade: r.grade, position: r.position })),
  }
}

// ─────────────────────────────────────────────────────────
//  P4 — RELEASE WORKFLOW (RW-1, RW-2, RW-4, RW-5)
// ─────────────────────────────────────────────────────────

// RW-2: which students in a class are fee-blocked for a term (the identities
// behind ResultsReleaseWorkflow's "N student(s) blocked by unpaid fees" count).
// Matches the same invoice-balance rule listExams uses for the count.
export async function listFeeBlockedStudents(classId: string, academicYear: string, term: number) {
  const invoices = await prisma.invoice.findMany({
    where: {
      academicYear, term,
      balance: { gt: 0 },
      student: { classId, status: 'ACTIVE' },
    },
    select: {
      balance: true,
      student: { select: { id: true, firstName: true, lastName: true, registrationNo: true } },
    },
  })

  const byStudent = new Map<string, { studentId: string; name: string; registrationNo: string; balance: number }>()
  for (const inv of invoices) {
    const st = inv.student
    const prev = byStudent.get(st.id) ?? { studentId: st.id, name: `${st.firstName} ${st.lastName}`, registrationNo: st.registrationNo, balance: 0 }
    prev.balance += toNumber(inv.balance)
    byStudent.set(st.id, prev)
  }
  return Array.from(byStudent.values()).sort((a, b) => b.balance - a.balance)
}

// RW-1: exam_officer / high_rank correct individual marks DURING REVIEW, after
// the teacher has finalized and before release. Permitted only while the exam is
// in the review window (MARKS_FINAL or RESULTS_APPROVED); marks stay final
// (isDraft: false). Gated at the route on exam.correctMarksInReview (oversight
// roles only — no subject-ownership requirement, and NOT admin). Fully audited.
const REVIEW_EDITABLE_STATUSES: ExamStatus[] = ['MARKS_FINAL', 'RESULTS_APPROVED']

export async function correctMarksInReview(
  examId: string,
  entries: BulkMarkEntryInput['entries'],
  actor: ExamActor,
) {
  const exam = await prisma.exam.findUniqueOrThrow({ where: { id: examId } })
  if (!REVIEW_EDITABLE_STATUSES.includes(exam.status)) {
    throw Object.assign(
      new Error('Marks can only be corrected while an exam is under review (finalized or approved, before release).'),
      { status: 409 },
    )
  }
  const max = toNumber(exam.maxMark)
  for (const e of entries) {
    if (e.mark !== undefined && e.mark > max) throw httpError(400, `Mark ${e.mark} exceeds the maximum of ${max} for "${exam.title}".`)
  }

  const updated = await prisma.$transaction(
    entries.map((e) =>
      prisma.examMark.update({
        where: { examId_studentId: { examId, studentId: e.studentId } },
        data:  { mark: e.mark ?? null, absent: e.absent ?? false, comment: e.comment ?? null, isDraft: false, enteredByUid: actor.uid },
      })
    ),
  )
  await auditService.log({
    action: 'exam.marks_corrected_in_review', entityType: 'Exam', entityId: examId,
    actorUid: actor.uid, actorRole: actor.role,
    metadata: { context: { classId: exam.classId, subject: exam.subject, count: entries.length } },
  })
  logger.info({ event: 'marks.corrected_in_review', examId, count: entries.length, actorUid: actor.uid })
  return updated
}

// RW-5 helper: per-class top-N performers for a term, from computed TermResults.
// Names only (the announcement never shows marks). Ranked per class on the
// class's own track: MSCE classes by aggregate points (LOWER is better), JCE
// classes by average. The old query ordered everything by average descending,
// which put the WORST MSCE candidates at the top of a Form 3/4 list.
export interface ClassTopPerformers {
  classId: string
  className: string
  form: number
  students: { studentId: string; name: string; average: number; points: number | null; position: number }[]
}

export async function getTopPerformersByClass(
  academicYear: string, term: number, limit = 10,
): Promise<ClassTopPerformers[]> {
  const results = await prisma.termResult.findMany({
    where:  { academicYear, term },
    select: { studentId: true, classId: true, average: true, aggregatePoints: true },
  })
  if (results.length === 0) return []

  const classIds = Array.from(new Set(results.map((r) => r.classId)))
  const studentIds = results.map((r) => r.studentId)
  const [classes, students] = await Promise.all([
    prisma.class.findMany({ where: { id: { in: classIds } }, select: { id: true, name: true, form: true } }),
    prisma.student.findMany({ where: { id: { in: studentIds } }, select: { id: true, firstName: true, lastName: true } }),
  ])
  const nameById = new Map(students.map((s) => [s.id, `${s.firstName} ${s.lastName}`]))

  const out: ClassTopPerformers[] = []
  for (const cls of classes) {
    const rows = results
      .filter((r) => r.classId === cls.id)
      .map((r) => ({
        studentId: r.studentId,
        name:      nameById.get(r.studentId) ?? '—',
        value:     toNumber(r.average),
        points:    r.aggregatePoints,
      }))
    if (rows.length === 0) continue
    out.push({
      classId: cls.id, className: cls.name, form: cls.form,
      students: sortBest(rows, cls.form >= 3).slice(0, limit).map((r, i) => ({
        studentId: r.studentId, name: r.name, average: r.value, points: r.points, position: i + 1,
      })),
    })
  }
  return out.sort((a, b) => a.form - b.form || a.className.localeCompare(b.className))
}

// RW-4 + RW-5: release ALL end-of-term exams for a term "in unison" — only once
// every end-of-term exam is approved (all classes reviewed) — then compute the
// term results for every class that was released and post ONE announcement of
// each class's top ten (names only, no marks).
//
// Computing here is what makes the announcement possible at all:
// computeTermResults() only reads RELEASED end-of-term exams, so before this
// step existed the term results (and therefore the top ten) did not exist yet
// at the moment the announcement was composed. A class whose results cannot be
// computed (e.g. continuous assessment switched on but incomplete) is reported
// in `notComputed` and left out of the announcement; it can be computed by hand
// from the Exams tab. The announcement is only posted when this call actually
// released something, so re-pressing the button never posts a duplicate.
export async function releaseTermEndResults(academicYear: string, term: number, actor: ExamActor) {
  const endTermExams = await prisma.exam.findMany({
    where:  { academicYear, term, type: 'END_TERM' },
    select: { id: true, status: true, classId: true },
  })
  if (endTermExams.length === 0) {
    throw Object.assign(new Error(`No end-of-term exams exist for Term ${term}.`), { status: 409 })
  }

  // RW-4: nothing may be released until every end-of-term exam is at least
  // approved (reviewed). This enforces the "all classes in unison" rule.
  const notReady = endTermExams.filter((e) => e.status !== 'RESULTS_APPROVED' && e.status !== 'RESULTS_RELEASED')
  if (notReady.length > 0) {
    throw Object.assign(
      new Error(`${notReady.length} end-of-term exam(s) are not yet approved. All classes must submit and have results reviewed before releasing in unison.`),
      { status: 409 },
    )
  }

  const toRelease = endTermExams.filter((e) => e.status === 'RESULTS_APPROVED')
  if (toRelease.length > 0) {
    await prisma.$transaction(
      toRelease.map((e) => prisma.exam.update({ where: { id: e.id }, data: { status: 'RESULTS_RELEASED' } })),
    )
  }
  await auditService.log({
    action: 'exam.term_results_released', entityType: 'Exam', entityId: `${academicYear}:T${term}`,
    actorUid: actor.uid, actorRole: actor.role,
    metadata: { context: { academicYear, term, released: toRelease.length } },
  })

  // Compute results for every class that had an end-of-term exam released in
  // this call, so the rankings reflect exactly what was just released.
  // [HC-2.1] Then seal every released class that is not finalised yet, so that
  // pressing Release again repairs a class that failed part-way.
  const notComputed: ReleaseClassProblem[] = []
  const notSealed: ReleaseClassProblem[] = []
  const sealed: SealedClass[] = []
  const justReleased = new Set(toRelease.map((e) => e.classId))
  const classIds = Array.from(new Set(endTermExams.map((e) => e.classId)))
  const names = new Map(
    (await prisma.class.findMany({ where: { id: { in: classIds } }, select: { id: true, name: true } }))
      .map((c) => [c.id, c.name]),
  )
  for (const classId of classIds) {
    const set = { classId, academicYear, term }
    const className = names.get(classId) ?? classId
    const problem = (reason: string) => ({ classId, className, reason })
    const state = await resultSetState(prisma, set)
    const fresh = justReleased.has(classId)
    if (!fresh && state === 'sealed') continue

    if (fresh || (await needsCalculation(set, state))) {
      try {
        const { computed } = await computeTermResults(classId, academicYear, term, actor.uid, { allowReleased: true })
        if (computed === 0 && state !== 'empty') {
          notSealed.push(problem('The students who sat these exams are no longer in this class, so the results could not be calculated again.'))
          continue
        }
      } catch (err) {
        notComputed.push(problem(err instanceof Error ? err.message : 'Could not compute results.'))
        continue
      }
    }

    try {
      const { created, ...outcome } = await sealClassResults(classId, academicYear, term, actor)
      if (outcome.students > 0) sealed.push(outcome)
      logger.info({ event: 'term_results.sealed', classId, academicYear, term, created })
    } catch (err) {
      logger.error({ event: 'term_results.seal_failed', classId, academicYear, term, error: String(err) })
      notSealed.push(problem('The results were released but could not be finalised. Press Release End-of-Term again.'))
    }
  }

  // RW-5: one announcement, each class's top ten, structured for reading.
  let announced = false
  let announcementId: string | null = null
  if (toRelease.length > 0) {
    const topByClass = await getTopPerformersByClass(academicYear, term, 10)
    const withStudents = topByClass.filter((c) => c.students.length > 0)
    if (withStudents.length > 0) {
      const created = await announcementService.createAnnouncement({
        title:         `Term ${term} Top Performers — ${academicYear}`,
        body:          buildTopPerformersBody(term, academicYear, withStudents, 10),
        targetAll:     true,
        createdByUid:  actor.uid,
        createdByRole: actor.role,
        publicWebsite: false,
      }, true)
      announced = true
      announcementId = (created as { id?: string } | null)?.id ?? null
    }
  }

  logger.info({ event: 'exam.term_released', academicYear, term, released: toRelease.length, announced, notComputed: notComputed.length, actorUid: actor.uid })
  return { released: toRelease.length, announced, announcementId, notComputed, sealed, notSealed }
}

/** [HC-2.1] Whether a released class that is not finalised must be calculated before it can be sealed. */
async function needsCalculation(
  set: { classId: string; academicYear: string; term: number }, state: ResultSetState,
): Promise<boolean> {
  if (state === 'reopened' || state === 'incomplete') return true
  if (state !== 'empty') return false
  // Never calculated: only if the students now in the class are the ones who sat it.
  const [exams, students] = await Promise.all([
    prisma.exam.findMany({ where: { ...set, type: 'END_TERM' }, select: { id: true } }),
    prisma.student.findMany({ where: { classId: set.classId, status: 'ACTIVE' }, select: { id: true } }),
  ])
  const marks = await prisma.examMark.count({
    where: { examId: { in: exams.map((e) => e.id) }, studentId: { in: students.map((s) => s.id) } },
  })
  return marks > 0
}

// ─────────────────────────────────────────────────────────
//  P7 — ANALYTICS (AN-1 top/bottom + AN-3 summary)
// ─────────────────────────────────────────────────────────

export interface RankedStudent {
  studentId:      string
  name:           string
  registrationNo: string
  classId:        string
  className:      string
  /** The percentage figure (overall term average, or the selected subject's
   *  average). Always present. */
  value:          number
  /** MSCE-track rows only — the aggregate the ranking actually used. Null on
   *  the JCE track and when no six-subject aggregate exists. */
  points:         number | null
  position:       number
}

/** Per-class summary used when no single class is selected. Replaces the
 *  old school-wide merged ranking: a Form 2 result and a Form 4 result are
 *  produced by two different grading systems (JCE letters vs MSCE points)
 *  over two different syllabuses, so ordering them in one Top 10 compares
 *  quantities that are not comparable. Each class is summarised on its own
 *  terms instead, and rankings are only ever produced within one class. */
export interface ClassAnalyticsSummary {
  classId:      string
  className:    string
  form:         number
  gradingTrack: 'JCE' | 'MSCE'
  total:        number
  classAverage: number | null
  /** MSCE-track classes only — mean aggregate points for the class. */
  averagePoints: number | null
  passRate:     number | null
  atRiskCount:  number
}

/** One subject compared across the streams of a form (Form 1A vs Form 1B). */
export interface SubjectStreamComparison {
  subject: string
  /** Mean across every stream combined. */
  overall: number | null
  byClass: { classId: string; className: string; average: number; passRate: number; count: number }[]
}

export interface ExamAnalyticsResult {
  metric:            'overall' | 'subject'
  subject:           string | null
  /** What the rankings cover: one class, every stream of one form combined,
   *  or the whole school (summary only — never ranked). */
  scope:             'school' | 'class' | 'form'
  /** Set only when a single class is selected. */
  classId:           string | null
  className:         string | null
  form:              number | null
  gradingTrack:      'JCE' | 'MSCE' | null
  /** True when no class was selected: `perClass` is populated and top/bottom
   *  are deliberately empty, because a cross-form ranking is not meaningful. */
  schoolWide:        boolean
  /** Why a selection returned nothing, when it did — so the UI can say
   *  something better than "No results computed for this selection yet." */
  emptyReason:       string | null
  total:             number
  classAverage:      number | null
  averagePoints:     number | null
  passRate:          number | null
  atRiskCount:       number
  gradeDistribution: { grade: string; count: number }[]
  top:               RankedStudent[]
  bottom:            RankedStudent[]
  perClass:          ClassAnalyticsSummary[]
  /** Form scope only — subject-by-subject comparison between the streams. */
  subjectComparison: SubjectStreamComparison[]
}

// AN-1 (top/bottom-10, filters, tie-safe) + AN-3 (pass rate, grade distribution,
// at-risk). Oversight roles see any class; a teacher is scoped to classes they
// teach (class-teacher-of-that-class). Ranking is deterministic: value desc then
// name — so ties never reorder between calls.
export async function getExamAnalytics(
  academicYear: string,
  term: number,
  opts: { classId?: string; form?: number; subject?: string; limit?: number },
  actor: ExamActor,
): Promise<ExamAnalyticsResult> {
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 50)

  // Scope: non-oversight (teacher) may only view a class they teach.
  if (!OVERSIGHT_ROLES.includes(actor.role)) {
    if (!opts.classId) {
      throw Object.assign(
        new Error(opts.form
          ? 'Combined-stream analytics are available to exam office and leadership. Select a single class you teach.'
          : 'Select a class you teach to view its analytics.'),
        { status: 403 },
      )
    }
    const assignments = await classService.getTeacherSubjectAssignments(actor.uid, academicYear)
    const teachesClass = Array.from(assignments).some((key) => key.startsWith(`${opts.classId}|`))
    if (!teachesClass) {
      throw Object.assign(new Error('You can only view analytics for classes you teach.'), { status: 403 })
    }
  }

  // A single class wins over a form; a form means "every stream of that form
  // in this academic year, combined" (Form 1A + Form 1B). Streams of one form
  // share a syllabus and a grading track, so ranking them together IS
  // meaningful — unlike ranking across forms.
  const formClassIds = !opts.classId && opts.form
    ? (await prisma.class.findMany({ where: { academicYear, form: opts.form }, select: { id: true } })).map((c) => c.id)
    : null
  const scope: 'school' | 'class' | 'form' = opts.classId ? 'class' : opts.form ? 'form' : 'school'
  const schoolWide = scope === 'school'

  const results = await prisma.termResult.findMany({
    where:  {
      academicYear, term,
      ...(opts.classId ? { classId: opts.classId } : formClassIds ? { classId: { in: formClassIds } } : {}),
    },
    select: {
      studentId: true, classId: true, average: true, grade: true,
      aggregatePoints: true, gradingTrack: true, passStatus: true, subjectResults: true,
    },
  })

  // Class metadata for every class in play — needed to know each row's
  // grading track (JCE letters vs MSCE points) and to name classes.
  const classIdsInScope = opts.classId
    ? [opts.classId]
    : Array.from(new Set(results.map((r) => r.classId)))
  const classRows = await prisma.class.findMany({
    where:  { id: { in: classIdsInScope } },
    select: { id: true, name: true, form: true },
  })
  const classById = new Map(classRows.map((c) => [c.id, c]))

  const trackOf = (classId: string, stored: string | null): 'JCE' | 'MSCE' =>
    (stored as 'JCE' | 'MSCE' | null) ?? ((classById.get(classId)?.form ?? 1) >= 3 ? 'MSCE' : 'JCE')

  const selectedClass = opts.classId ? classById.get(opts.classId) ?? null : null
  const selectedTrack: 'JCE' | 'MSCE' | null = selectedClass
    ? (selectedClass.form >= 3 ? 'MSCE' : 'JCE')
    : opts.form && scope === 'form' ? (opts.form >= 3 ? 'MSCE' : 'JCE') : null

  // Value per student: subject average when a subject filter is set, else
  // overall average. `points` is carried alongside so MSCE-track classes can
  // be ranked on the aggregate rather than the percentage.
  const rows = results
    .map((r) => {
      let value: number | null
      if (opts.subject) {
        const sr = r.subjectResults as Record<string, { average: number; grade: string; pass: boolean }> | null
        const cell = sr ? sr[opts.subject] : undefined
        value = cell ? Number(cell.average) : null
      } else {
        value = toNumber(r.average)
      }
      return {
        studentId: r.studentId,
        classId:   r.classId,
        grade:     r.grade,
        points:    r.aggregatePoints,
        track:     trackOf(r.classId, r.gradingTrack),
        passStatus: r.passStatus,
        value,
      }
    })
    .filter((r): r is {
      studentId: string; classId: string; grade: string; points: number | null
      track: 'JCE' | 'MSCE'; passStatus: boolean; value: number
    } => r.value !== null)

  const total = rows.length

  // ── Empty: say WHY, rather than the flat "No results computed for this
  //    selection yet." that covered four different causes indistinguishably
  //    (class not computed, subject not taught, wrong term, wrong year).
  if (total === 0) {
    let emptyReason: string
    if (opts.classId && !selectedClass) {
      emptyReason = 'That class does not exist in the selected academic year.'
    } else if (opts.classId && results.length === 0) {
      emptyReason = `No results have been computed for ${selectedClass?.name ?? 'this class'} in Term ${term} of ${academicYear} yet. Open the Exams tab, select the class, and use "Compute Results" once its exams are released.`
    } else if (scope === 'form' && results.length === 0) {
      emptyReason = `No results have been computed for any Form ${opts.form} class in Term ${term} of ${academicYear} yet. Results are computed when the term's end-of-term exams are released.`
    } else if (opts.subject) {
      emptyReason = `No ${opts.subject} results were recorded for this selection in Term ${term}. Either the subject is not taught to this class, or its exam has not been released and computed yet.`
    } else {
      emptyReason = `No results have been computed for Term ${term} of ${academicYear} yet.`
    }
    return {
      metric: opts.subject ? 'subject' : 'overall', subject: opts.subject ?? null,
      scope,
      classId: opts.classId ?? null, className: selectedClass?.name ?? null,
      form: selectedClass?.form ?? (scope === 'form' ? opts.form ?? null : null), gradingTrack: selectedTrack,
      schoolWide, emptyReason,
      total: 0, classAverage: null, averagePoints: null, passRate: null,
      atRiskCount: 0, gradeDistribution: [], top: [], bottom: [], perClass: [], subjectComparison: [],
    }
  }

  // ── Summary figures (apply to whatever scope was requested).
  const classAverage = Math.round((rows.reduce((sum, r) => sum + r.value, 0) / total) * 100) / 100
  const passRate     = Math.round((rows.filter((r) => r.passStatus).length / total) * 100)
  const atRiskCount  = rows.filter((r) => !r.passStatus).length

  const pointRows    = rows.map((r) => r.points).filter((p): p is number => p !== null)
  const averagePoints = pointRows.length > 0
    ? Math.round((pointRows.reduce((a, b) => a + b, 0) / pointRows.length) * 10) / 10
    : null

  // ── Per-class breakdown, always computed. This is what school-wide shows
  //    INSTEAD of a merged ranking.
  const perClass: ClassAnalyticsSummary[] = Array.from(
    rows.reduce((acc, r) => {
      const bucket = acc.get(r.classId) ?? []
      bucket.push(r)
      acc.set(r.classId, bucket)
      return acc
    }, new Map<string, typeof rows>()),
  ).map(([classId, bucket]) => {
    const meta = classById.get(classId)
    const pts  = bucket.map((b) => b.points).filter((p): p is number => p !== null)
    return {
      classId,
      className:    meta?.name ?? '—',
      form:         meta?.form ?? 0,
      gradingTrack: (meta?.form ?? 1) >= 3 ? 'MSCE' as const : 'JCE' as const,
      total:        bucket.length,
      classAverage: Math.round((bucket.reduce((s, b) => s + b.value, 0) / bucket.length) * 100) / 100,
      averagePoints: pts.length > 0
        ? Math.round((pts.reduce((a, b) => a + b, 0) / pts.length) * 10) / 10
        : null,
      passRate:     Math.round((bucket.filter((b) => b.passStatus).length / bucket.length) * 100),
      atRiskCount:  bucket.filter((b) => !b.passStatus).length,
    }
  }).sort((a, b) => a.form - b.form || a.className.localeCompare(b.className))

  // ── Grade distribution. On the MSCE track `grade` is deliberately empty
  //    (Forms 3-4 have no overall grade), so distribution is banded by
  //    aggregate points instead of producing one meaningless blank bucket.
  const distMap = new Map<string, number>()
  for (const r of rows) {
    let key: string
    if (r.track === 'MSCE') {
      if (r.points == null) key = 'No aggregate'
      else if (r.points <= 12) key = '6-12 (best)'
      else if (r.points <= 24) key = '13-24'
      else if (r.points <= 36) key = '25-36'
      else key = '37-54'
    } else {
      key = r.grade || '—'
    }
    distMap.set(key, (distMap.get(key) ?? 0) + 1)
  }
  const gradeDistribution = Array.from(distMap.entries())
    .map(([grade, count]) => ({ grade, count }))
    .sort((a, b) => a.grade.localeCompare(b.grade))

  // ── Rankings. ONLY produced for a single selected class. A school-wide
  //    Top 10 would rank a Form 2 JCE letter result against a Form 4 MSCE
  //    aggregate — different scales, different syllabuses, not comparable.
  if (schoolWide) {
    return {
      metric: opts.subject ? 'subject' : 'overall', subject: opts.subject ?? null,
      scope,
      classId: null, className: null, form: null, gradingTrack: null,
      schoolWide: true, emptyReason: null,
      total, classAverage, averagePoints, passRate, atRiskCount,
      gradeDistribution, top: [], bottom: [], perClass, subjectComparison: [],
    }
  }

  const studentIds = rows.map((r) => r.studentId)
  const students = await prisma.student.findMany({
    where: { id: { in: studentIds } },
    select: { id: true, firstName: true, lastName: true, registrationNo: true },
  })
  const nameById = new Map(students.map((s) => [s.id, `${s.firstName} ${s.lastName}`]))
  const regById  = new Map(students.map((s) => [s.id, s.registrationNo]))

  const enriched = rows.map((r) => ({
    studentId:      r.studentId,
    name:           nameById.get(r.studentId) ?? '—',
    registrationNo: regById.get(r.studentId) ?? '',
    classId:        r.classId,
    className:      classById.get(r.classId)?.name ?? '—',
    value:          Math.round(r.value * 100) / 100,
    points:         r.points,
  }))

  // Ranking key. On the MSCE track, and only when looking at the overall
  // result (not a single subject), the ranking quantity is the AGGREGATE and
  // a LOWER total is better. Students with no valid six-subject aggregate
  // sort last rather than sorting as if they scored a perfect 6.
  const rankByPoints = selectedTrack === 'MSCE' && !opts.subject
  const byBest = sortBest(enriched, rankByPoints)
  const byWorst = [...byBest].reverse()

  // Form scope: the same subject measured in each stream, side by side. Uses
  // every subject (not just the filtered one) so the table is always complete.
  let subjectComparison: SubjectStreamComparison[] = []
  if (scope === 'form') {
    const bySubject = new Map<string, Map<string, { sum: number; pass: number; n: number }>>()
    for (const r of results) {
      const sr = r.subjectResults as Record<string, { average: number; pass: boolean }> | null
      if (!sr) continue
      for (const [subj, cell] of Object.entries(sr)) {
        const perClassMap = bySubject.get(subj) ?? new Map<string, { sum: number; pass: number; n: number }>()
        const acc = perClassMap.get(r.classId) ?? { sum: 0, pass: 0, n: 0 }
        acc.sum += Number(cell.average); acc.pass += cell.pass ? 1 : 0; acc.n += 1
        perClassMap.set(r.classId, acc)
        bySubject.set(subj, perClassMap)
      }
    }
    subjectComparison = Array.from(bySubject.entries()).map(([subject, perClassMap]) => {
      const all = Array.from(perClassMap.values())
      const n = all.reduce((t, a) => t + a.n, 0)
      return {
        subject,
        overall: n > 0 ? Math.round((all.reduce((t, a) => t + a.sum, 0) / n) * 100) / 100 : null,
        byClass: Array.from(perClassMap.entries())
          .map(([classId, a]) => ({
            classId,
            className: classById.get(classId)?.name ?? '—',
            average:   Math.round((a.sum / a.n) * 100) / 100,
            passRate:  Math.round((a.pass / a.n) * 100),
            count:     a.n,
          }))
          .sort((x, y) => x.className.localeCompare(y.className)),
      }
    }).sort((a, b) => a.subject.localeCompare(b.subject))
  }

  const top    = byBest.slice(0, limit).map((r, i) => ({ ...r, position: i + 1 }))
  const bottom = byWorst.slice(0, limit).map((r, i) => ({ ...r, position: i + 1 }))

  return {
    metric: opts.subject ? 'subject' : 'overall', subject: opts.subject ?? null,
    scope,
    classId: opts.classId ?? null, className: selectedClass?.name ?? null,
    form: selectedClass?.form ?? (scope === 'form' ? opts.form ?? null : null), gradingTrack: selectedTrack,
    schoolWide: false, emptyReason: null,
    total, classAverage, averagePoints, passRate, atRiskCount,
    gradeDistribution, top, bottom, perClass, subjectComparison,
  }
}
