/**
 * apps/web/src/server/services/promotionService.ts — Phase D1
 *
 * [CHANGE TYPE]: MAJOR REWRITE of the pass-count, threshold-reading, and
 *   subject-evaluation logic (the overall runPromotion()/commitPromotion()
 *   orchestration and looping structure are unaffected).
 * [R-PHASE]: R8 — Academics IV: Report Cards, Transcripts, Promotion & Risk
 *   Assessment
 * [PURPOSE]:
 *   1. CRITICAL FATAL-BUG FIX: countSubjectPasses(annualResult.passStatus)
 *      passed a Boolean field to a function expecting an array —
 *      AnnualResult has no subjectResults field at all, and nothing in the
 *      codebase has ever populated AnnualResult in the first place, so
 *      every student also hit the separate "no annual result" skip branch.
 *      Both problems are fixed together: this file now derives each
 *      student's real per-subject pass/fail from their actual results
 *      (TermResult for internally-assessed forms, ManebRecord for
 *      MANEB-assessed forms — see #2) and upserts AnnualResult itself
 *      during commit, rather than assuming a row that nothing ever wrote.
 *   2. Implements the real MANEB/MSCE/JCE promotion rules, not merely a
 *      generic "average ≥ threshold" gate:
 *        Form 1 → Form 2 and Form 2 → Form 3 (JCE-style rule): pass at
 *        least 6 subjects, including English.
 *        Form 3 → Form 4 (MSCE-style rule): pass 6 subjects including
 *        English with ≥1 Distinction/Credit-tier grade among them
 *        (condition a), OR pass 5 subjects including English with ≥3
 *        Distinction/Credit-tier grades among them (condition b).
 *        Form 4: unconditionally AWAITING_MANEB regardless of internal
 *        performance — Form 4 is the terminal form; the actual MSCE
 *        certificate award is MANEB's own determination once national
 *        results are imported (ManebRecord), entirely outside this
 *        engine's scope.
 *      Since Form 2's and Form 4's Term 3 is the JCE/MSCE national exam
 *      (school-administered assessment does not exist for that slot — see
 *      examService.ts/R7), Form 2's promotion evaluation reads the
 *      student's imported ManebRecord (JCE), not internal TermResult data;
 *      Form 1 and Form 3 (both internally assessed at Term 3) read their
 *      Term 3 TermResult.subjectResults. A student whose determining
 *      result does not exist yet (JCE not yet imported; Term 3 internal
 *      result not yet computed) is SKIPPED_NO_RESULT, not silently
 *      evaluated against incomplete or wrong-source data.
 *      "Distinction/Credit-tier" is resolved via gradeService.
 *      isDistinctionOrCredit() (this same phase) — data-driven off the
 *      real, admin-editable grading scale, not a hardcoded letter/number
 *      list.
 *   3. getPromotionThresholds(): the broken `import { settingsService }
 *      from '@/server/services/settingsService'` (settingsService.ts has
 *      no such named export at all — every one of its exports is a plain
 *      named function; this import resolved to undefined, so
 *      `settingsService.get(...)` would throw before the `.catch()` on the
 *      surrounding promise could ever run) is replaced with the standard
 *      `import * as settingsService` module-namespace import used
 *      everywhere else in the codebase, reading SETTING_KEYS.
 *      PROMOTION_MIN_AVERAGE/PROMOTION_REQUIRED_PASSES (already-registered
 *      typed keys — the "unregistered raw string keys" issue was this
 *      file bypassing the typed accessor via raw string literals requiring
 *      an explicit `<number>` override to compile, not the keys
 *      themselves being unregistered) instead of raw string literals.
 *      These two settings remain informational context on the preview
 *      (surfaced for admin visibility) — the actual pass/fail determinant
 *      is the real subject-count/English/distinction-tier rule above, not
 *      an average-percentage bar (MANEB's real promotion policy has none).
 *   4. commitPromotion() now upserts AnnualResult (previously an
 *      update-only call against rows nothing had ever created, so it
 *      silently affected zero rows every time) — this is also what makes
 *      reportCardService.ts's promotionStatus/nextClass fields real for
 *      the first time.
 * [DEPENDS ON]: apps/web/src/server/services/gradeService.ts
 *   (isDistinctionOrCredit, getGradeInfo), @shared/constants/malawi
 *   (getManebExamType)
 *
 * Student Promotion Engine.
 *
 * End-of-year workflow:
 *   1. Exam Officer calls runPromotion(academicYear, actorUid, preview=true)
 *      → Returns a PromotionPreview with per-student outcomes (no DB writes
 *        beyond the PromotionRun preview snapshot).
 *   2. Exam Officer reviews the preview on the PromotionEngine UI component.
 *   3. Admin / Exam Officer calls commitPromotion(academicYear, actorUid)
 *      → Atomically applies all student status/class changes and upserts
 *        AnnualResult from the preview snapshot.
 *
 * Promotion outcomes per student:
 *   Form 1 → PASS → moved to Form 2 (next class)
 *   Form 2 → PASS → moved to Form 3
 *   Form 3 → PASS → moved to Form 4
 *   Form 4 → status = AWAITING_MANEB_RESULTS, classId unchanged
 *   Any form → FAIL → Student.classId unchanged (repeats same form)
 *
 * A PromotionRun record is created on first call and updated on commit.
 * Only one PromotionRun per academicYear may exist.
 */

import 'server-only'
import type { ApiPromotionDrift } from '@shared/types/api'
import { prisma }              from '@/lib/prisma'
import { logger }              from '@/lib/logger'
import * as enrollmentService  from '@/server/services/enrollmentService'
import * as settingsService    from '@/server/services/settingsService'
import { SETTING_KEYS }        from '@shared/types/settings'
import { parseAcademicYear }   from '@shared/constants/malawi'
import { isDistinctionOrCredit, getGradeInfo, type ExamTypeKey } from '@/server/services/gradeService'

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type PromotionOutcome =
  | 'PROMOTED'
  | 'REPEATED'
  | 'AWAITING_MANEB'
  | 'ALREADY_AWAITING'
  | 'SKIPPED_NO_RESULT'

export interface StudentPromotionResult {
  studentId:       string
  registrationNo:  string
  fullName:        string
  currentClassId:  string
  currentClass:    string
  currentForm:     number
  annualAverage:   number
  passStatus:      boolean
  subjectPasses:   number
  outcome:         PromotionOutcome
  nextClassId?:    string
  nextClassName?:  string
  /** REPEATED students only: the NEXT academic year's class for the SAME
   *  form, when next-year classes exist. Classes are per academic year, so a
   *  repeater whose classId is left pointing at last year's class silently
   *  drops off every later year's roll — commitPromotion() moves them here. */
  repeatClassId?:  string
  reason:          string
}

export interface PromotionPreview {
  academicYear:   string
  totalStudents:  number
  promoted:       number
  repeated:       number
  awaitingManeb:  number
  skipped:        number
  students:       StudentPromotionResult[]
  minAverage:     number
  minPasses:      number
}

interface SubjectOutcome {
  subject:              string
  pass:                 boolean
  distinctionOrCredit:  boolean
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Maps form number to the next form number (Form 4 has no next form) */
const NEXT_FORM: Record<number, number | null> = { 1: 2, 2: 3, 3: 4, 4: null }

/** Informational only — the real pass/fail determinant is the subject-
 *  count/English/distinction-tier rule below, not an average percentage. */
async function getPromotionThresholds(): Promise<{ minAverage: number; minPasses: number }> {
  const [minAverage, minPasses] = await Promise.all([
    settingsService.get(SETTING_KEYS.PROMOTION_MIN_AVERAGE),
    settingsService.get(SETTING_KEYS.PROMOTION_REQUIRED_PASSES),
  ])
  return { minAverage, minPasses }
}

function countSubjectPasses(subjects: SubjectOutcome[]): number {
  return subjects.filter((s) => s.pass).length
}

/** Form 1 & Form 3 — internally assessed at Term 3. Reads the student's
 *  Term 3 TermResult.subjectResults (already graded by examService.
 *  computeTermResults() via gradeService.calcGrade() — the sole grading
 *  authority). Returns null if no Term 3 result exists yet. */
async function getInternalSubjectOutcomes(
  studentId:    string,
  academicYear: string,
  classForm:    number,
): Promise<SubjectOutcome[] | null> {
  const term3 = await prisma.termResult.findFirst({
    where:  { studentId, academicYear, term: 3 },
    select: { subjectResults: true },
  })
  if (!term3) return null

  const examTypeKey: ExamTypeKey = classForm >= 3 ? 'INTERNAL_F3F4' : 'INTERNAL_F1F2'
  const results = term3.subjectResults as Record<string, { average: number; grade: string; pass: boolean }>
  if (!results || Object.keys(results).length === 0) return null

  return Promise.all(
    Object.entries(results).map(async ([subject, data]) => ({
      subject,
      pass: data.pass,
      distinctionOrCredit: await isDistinctionOrCredit(examTypeKey, data.grade),
    })),
  )
}

/** Form 2 — assessed by the JCE national exam at Term 3 (no internal exam
 *  exists for that slot — see examService.ts/R7). Reads the student's
 *  imported ManebRecord. MANEB reports an already-assigned grade per
 *  subject, never a raw percentage — gradeService.getGradeInfo() resolves
 *  pass/fail and distinction/credit tier directly from the grade letter.
 *  Returns null if JCE results have not been imported yet. */
async function getManebSubjectOutcomes(
  studentId:    string,
  academicYear: string,
): Promise<SubjectOutcome[] | null> {
  const record = await prisma.manebRecord.findFirst({
    where: { studentId, academicYear, examType: 'JCE' },
  })
  if (!record) return null

  const grades = record.subjectGrades as Record<string, string>
  if (!grades || Object.keys(grades).length === 0) return null

  return Promise.all(
    Object.entries(grades).map(async ([subject, grade]) => {
      const info = await getGradeInfo('JCE', grade)
      return {
        subject,
        pass: info?.pass ?? false,
        distinctionOrCredit: info ? await isDistinctionOrCredit('JCE', grade) : false,
      }
    }),
  )
}

/** Form 1 → 2 and Form 2 → 3: pass at least 6 subjects, including English. */
function evaluateJCEStyleRule(subjects: SubjectOutcome[]): { passes: boolean; reason: string } {
  const passed = subjects.filter((s) => s.pass)
  const englishPassed = passed.some((s) => s.subject.toLowerCase() === 'english')
  const passes = passed.length >= 6 && englishPassed

  if (passes) return { passes: true, reason: `Passed ${passed.length} subjects including English` }
  if (!englishPassed) return { passes: false, reason: 'English was not passed — English is a compulsory pass for promotion' }
  return { passes: false, reason: `Passed only ${passed.length} subject(s) — at least 6 are required` }
}

/** Form 3 → 4: (a) pass 6 subjects including English with ≥1 Distinction/
 *  Credit grade, OR (b) pass 5 subjects including English with ≥3
 *  Distinction/Credit grades. */
function evaluateMSCEStyleRule(subjects: SubjectOutcome[]): { passes: boolean; reason: string } {
  const passed = subjects.filter((s) => s.pass)
  const englishPassed = passed.some((s) => s.subject.toLowerCase() === 'english')
  const distinctionOrCreditCount = passed.filter((s) => s.distinctionOrCredit).length

  if (!englishPassed) {
    return { passes: false, reason: 'English was not passed — English is a compulsory pass for promotion' }
  }
  if (passed.length >= 6 && distinctionOrCreditCount >= 1) {
    return {
      passes: true,
      reason: `Passed ${passed.length} subjects including English, with ${distinctionOrCreditCount} Distinction/Credit grade(s) (condition a)`,
    }
  }
  if (passed.length >= 5 && distinctionOrCreditCount >= 3) {
    return {
      passes: true,
      reason: `Passed ${passed.length} subjects including English, with ${distinctionOrCreditCount} Distinction/Credit grades (condition b)`,
    }
  }
  return {
    passes: false,
    reason: `Passed ${passed.length} subject(s) with ${distinctionOrCreditCount} Distinction/Credit grade(s) — needs 6 passes (1+ Distinction/Credit) or 5 passes (3+ Distinctions/Credits)`,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// RUN PROMOTION (preview or commit)
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// PR-2: PROMOTION ELIGIBILITY GATE
// A promotion run (preview or commit) is only valid in Term 3, once every
// Term 3 end-of-term exam has been RESULTS_RELEASED. In Terms 1–2, or while
// any Term 3 end-of-term result is still unreleased, promotion is blocked and
// the reason is surfaced so the UI can disable the control and explain why.
// ─────────────────────────────────────────────────────────────────────────────

export interface PromotionEligibility {
  eligible:        boolean
  term:            number
  reason:          string | null
  endTermTotal:    number
  endTermReleased: number
}

export async function getPromotionEligibility(academicYear: string): Promise<PromotionEligibility> {
  const term = Number(await settingsService.get(SETTING_KEYS.CURRENT_TERM))
  const [endTermTotal, endTermReleased] = await Promise.all([
    prisma.exam.count({ where: { academicYear, term: 3, type: 'END_TERM' } }),
    prisma.exam.count({ where: { academicYear, term: 3, type: 'END_TERM', status: 'RESULTS_RELEASED' } }),
  ])

  let reason: string | null = null
  if (term !== 3) {
    reason = 'Promotion can only run in Term 3.'
  } else if (endTermTotal === 0) {
    reason = 'No Term 3 end-of-term exams exist yet.'
  } else if (endTermReleased < endTermTotal) {
    reason = `${endTermTotal - endTermReleased} Term 3 end-of-term exam(s) are not yet released.`
  }

  const eligible = term === 3 && endTermTotal > 0 && endTermReleased === endTermTotal
  return { eligible, term, reason, endTermTotal, endTermReleased }
}

export async function runPromotion(
  academicYear: string,
  actorUid:     string,
  preview       = true,
): Promise<PromotionPreview> {
  const eligibility = await getPromotionEligibility(academicYear)
  if (!eligibility.eligible) {
    throw Object.assign(new Error(eligibility.reason ?? 'Promotion is not currently available.'), { status: 409 })
  }

  const { minAverage, minPasses } = await getPromotionThresholds()

  // Only the students actually on THIS academic year's roll. Classes are per
  // academic year (Class.academicYear), so "every ACTIVE student in the
  // school" is only equivalent to "this year's students" while exactly one
  // year of classes exists — with several years present it re-promotes
  // students who belong to other years.
  const students = await prisma.student.findMany({
    where:   { status: 'ACTIVE', class: { academicYear } },
    include: { class: { select: { id: true, name: true, form: true, stream: true } } },
  })

  // DESTINATION CLASSES. Promotion moves a student into the NEXT academic
  // year's class for the next form. This used to build ONE map of form →
  // "the first ACTIVE class the query returned" across ALL years and
  // streams, so every promoted student in the school landed in the same
  // single class (the oldest year's stream A) — e.g. Form 2A holding 81
  // students while Form 2B held 2, and later years' classes left empty.
  //
  // When the next academic year has no classes yet (a deployment that
  // hasn't created them), fall back to the previous behaviour: promote into
  // this year's own next-form class, and leave repeaters where they are.
  const activeClasses = await prisma.class.findMany({
    where:  { status: 'ACTIVE' },
    select: { id: true, name: true, form: true, stream: true, academicYear: true },
  })
  const nextYear = (() => {
    const { startYear, endYear } = parseAcademicYear(academicYear)
    return `${startYear + 1}/${endYear + 1}`
  })()
  const nextYearClasses = activeClasses.filter((c) => c.academicYear === nextYear)
  const carriesOverToNextYear = nextYearClasses.length > 0
  const destinationPool = carriesOverToNextYear
    ? nextYearClasses
    : activeClasses.filter((c) => c.academicYear === academicYear)

  // Keeps a cohort together: a stream-A student goes to the next form's
  // stream A when it exists; otherwise (or as a tie-break) the least-filled
  // class of that form, so no single class absorbs everyone.
  const placedInto = new Map<string, number>()
  const pickDestination = (form: number, stream: string | null) => {
    const ofForm = destinationPool.filter((c) => c.form === form)
    if (ofForm.length === 0) return undefined
    const sameStream = ofForm.filter((c) => (c.stream ?? null) === stream)
    const pool = sameStream.length > 0 ? sameStream : ofForm
    const chosen = [...pool].sort(
      (a, b) => (placedInto.get(a.id) ?? 0) - (placedInto.get(b.id) ?? 0) || a.name.localeCompare(b.name),
    )[0]!
    placedInto.set(chosen.id, (placedInto.get(chosen.id) ?? 0) + 1)
    return chosen
  }

  const results: StudentPromotionResult[] = []
  let promoted = 0, repeated = 0, awaitingManeb = 0, skipped = 0

  for (const student of students) {
    const klass = student.class
    const fullName = `${student.firstName} ${student.lastName}`

    if (!klass) {
      results.push({
        studentId: student.id, registrationNo: student.registrationNo, fullName,
        currentClassId: '', currentClass: '—', currentForm: 0,
        annualAverage: 0, passStatus: false, subjectPasses: 0,
        outcome: 'SKIPPED_NO_RESULT', reason: 'No class assigned',
      })
      skipped++
      continue
    }

    const classForm = klass.form

    // Form 4 — terminal form. Always AWAITING_MANEB regardless of internal
    // performance; the real MSCE certificate determination is MANEB's own,
    // via ManebRecord import, entirely outside this engine.
    if (classForm === 4) {
      results.push({
        studentId: student.id, registrationNo: student.registrationNo, fullName,
        currentClassId: klass.id, currentClass: klass.name, currentForm: classForm,
        annualAverage: 0, passStatus: false, subjectPasses: 0,
        outcome: 'AWAITING_MANEB', reason: 'Completed Form 4 — awaiting MANEB MSCE results',
      })
      awaitingManeb++
      continue
    }

    const subjects = classForm === 2
      ? await getManebSubjectOutcomes(student.id, academicYear)
      : await getInternalSubjectOutcomes(student.id, academicYear, classForm)

    if (!subjects) {
      const reason = classForm === 2
        ? 'JCE results not yet imported from MANEB'
        : 'No Term 3 result found for this academic year'
      results.push({
        studentId: student.id, registrationNo: student.registrationNo, fullName,
        currentClassId: klass.id, currentClass: klass.name, currentForm: classForm,
        annualAverage: 0, passStatus: false, subjectPasses: 0,
        outcome: 'SKIPPED_NO_RESULT', reason,
      })
      skipped++
      continue
    }

    const ruleResult = classForm === 3 ? evaluateMSCEStyleRule(subjects) : evaluateJCEStyleRule(subjects)
    const subjectPasses = countSubjectPasses(subjects)
    // Indicative percentage (subjects passed ÷ subjects taken) — informational
    // display only; the actual determinant is ruleResult above.
    const average = subjects.length > 0 ? (subjectPasses / subjects.length) * 100 : 0

    const nextForm = NEXT_FORM[classForm]
    let outcome: PromotionOutcome
    let nextClassId: string | undefined
    let nextClassName: string | undefined
    let reason: string

    let repeatClassId: string | undefined
    if (ruleResult.passes) {
      const nextCls = nextForm ? pickDestination(nextForm, klass.stream ?? null) : undefined
      if (!nextCls) {
        outcome = 'REPEATED'
        reason  = `No Form ${nextForm} class found — student held back`
        repeated++
        if (carriesOverToNextYear) repeatClassId = pickDestination(classForm, klass.stream ?? null)?.id
      } else {
        outcome       = 'PROMOTED'
        nextClassId   = nextCls.id
        nextClassName = nextCls.name
        reason        = ruleResult.reason
        promoted++
      }
    } else {
      outcome = 'REPEATED'
      reason  = ruleResult.reason
      repeated++
      if (carriesOverToNextYear) repeatClassId = pickDestination(classForm, klass.stream ?? null)?.id
    }

    results.push({
      studentId: student.id, registrationNo: student.registrationNo, fullName,
      currentClassId: klass.id, currentClass: klass.name, currentForm: classForm,
      annualAverage: average, passStatus: ruleResult.passes, subjectPasses,
      outcome, nextClassId, nextClassName, repeatClassId, reason,
    })
  }

  const preview_: PromotionPreview = {
    academicYear,
    totalStudents:  students.length,
    promoted,
    repeated,
    awaitingManeb,
    skipped,
    students:       results,
    minAverage,
    minPasses,
  }

  // Persist or update the PromotionRun record (even for previews, to show in UI)
  await prisma.promotionRun.upsert({
    where:  { academicYear },
    create: {
      academicYear,
      status:        'PREVIEW',
      totalStudents: students.length,
      promoted,
      repeated,
      graduated:     awaitingManeb,
      log:           results as unknown as object[],
      triggeredBy:   actorUid,
    },
    update: {
      status:        'PREVIEW',
      totalStudents: students.length,
      promoted,
      repeated,
      graduated:     awaitingManeb,
      log:           results as unknown as object[],
      triggeredBy:   actorUid,
    },
  })

  logger.info(
    { event: 'promotion.preview', academicYear, promoted, repeated, awaitingManeb, skipped, actorUid, preview },
    'Promotion preview generated',
  )

  return preview_
}

/** Students changed after the preview was run. Nothing was written. */
export class PromotionDriftError extends Error {
  readonly status = 409
  constructor(readonly drift: ApiPromotionDrift[]) {
    super(
      `${drift.length} ${drift.length === 1 ? 'student has' : 'students have'} changed since this preview was run. Nothing was committed. Run the preview again.`,
    )
    this.name = 'PromotionDriftError'
  }
}

/** Every previewed student whose status or class is no longer what the preview saw. */
async function findPromotionDrift(log: StudentPromotionResult[]): Promise<ApiPromotionDrift[]> {
  const rows = await prisma.student.findMany({
    where:  { id: { in: log.map((e) => e.studentId) } },
    select: { id: true, status: true, classId: true, class: { select: { name: true } } },
  })
  const current = new Map(rows.map((r) => [r.id, r]))

  return log.flatMap((entry) => {
    const expected = {
      status:    entry.outcome === 'ALREADY_AWAITING' ? 'AWAITING_MANEB_RESULTS' : 'ACTIVE',
      classId:   entry.currentClassId || null,
      className: entry.currentClass || null,
    }
    const row = current.get(entry.studentId)
    if (row && row.status === expected.status && (row.classId ?? null) === expected.classId) return []
    return [{
      studentId:      entry.studentId,
      registrationNo: entry.registrationNo,
      fullName:       entry.fullName,
      expected,
      actual: row
        ? { status: row.status, classId: row.classId ?? null, className: row.class?.name ?? null }
        : null,
    }]
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// COMMIT PROMOTION
// Applies all student status/class changes and upserts AnnualResult from
// the preview snapshot, atomically. Must be called after runPromotion
// (preview must exist).
// ─────────────────────────────────────────────────────────────────────────────

export async function commitPromotion(
  academicYear: string,
  actorUid:     string,
): Promise<{ committed: number }> {
  const eligibility = await getPromotionEligibility(academicYear)
  if (!eligibility.eligible) {
    throw Object.assign(new Error(eligibility.reason ?? 'Promotion is not currently available.'), { status: 409 })
  }

  const run = await prisma.promotionRun.findUnique({ where: { academicYear } })
  if (!run) throw new Error(`No promotion preview found for ${academicYear}. Run preview first.`)
  if (run.status === 'COMMITTED') throw new Error(`Promotion for ${academicYear} is already committed.`)

  const log = run.log as unknown as StudentPromotionResult[]

  // SIS-1.7: the preview is applied only to the students it was drawn from.
  const drift = await findPromotionDrift(log)
  if (drift.length > 0) throw new PromotionDriftError(drift)

  // The drift check ran before this transaction, so each student write names the state the preview saw. A student
  // archived or moved in between matches nothing, and the whole commit fails with nothing applied.
  const asPreviewed = (entry: StudentPromotionResult) =>
    ({ id: entry.studentId, status: 'ACTIVE' as const, classId: entry.currentClassId })

  const mutations = log.flatMap((entry) => {
    if (entry.outcome === 'SKIPPED_NO_RESULT' || !entry.currentClassId) return []

    const promotedFlag = entry.outcome === 'PROMOTED' || entry.outcome === 'AWAITING_MANEB'
    const finalGrade =
      entry.outcome === 'PROMOTED'       ? 'PASS' :
      entry.outcome === 'AWAITING_MANEB' ? 'AWAITING MANEB' :
      'REPEAT'

    const annualResultUpsert = prisma.annualResult.upsert({
      where: { studentId_academicYear: { studentId: entry.studentId, academicYear } },
      create: {
        studentId:      entry.studentId,
        classId:        entry.currentClassId,
        academicYear,
        annualAverage:  entry.annualAverage,
        finalGrade,
        passStatus:     entry.passStatus,
        promoted:       promotedFlag,
        nextClassId:    entry.nextClassId ?? null,
      },
      update: {
        annualAverage:  entry.annualAverage,
        finalGrade,
        passStatus:     entry.passStatus,
        promoted:       promotedFlag,
        nextClassId:    entry.nextClassId ?? null,
      },
    })

    // One year-outcome row per student per year (repeater history, repetition
    // rate by form). Written in the same transaction as the result and the class
    // move, so history can never disagree with where the student now sits.
    // ALREADY_AWAITING students keep the row from the year they were first
    // recorded, so they are not re-written here.
    const yearOutcome =
      entry.outcome === 'PROMOTED' || entry.outcome === 'REPEATED' || entry.outcome === 'AWAITING_MANEB'
        ? entry.outcome
        : null
    const yearOutcomeUpsert = yearOutcome
      ? [prisma.studentYearOutcome.upsert({
          where:  { studentId_academicYear: { studentId: entry.studentId, academicYear } },
          create: {
            studentId:      entry.studentId,
            academicYear,
            form:           entry.currentForm,
            outcome:        yearOutcome,
            promotionRunId: run.id,
          },
          update: { form: entry.currentForm, outcome: yearOutcome, promotionRunId: run.id },
        })]
      : []

    if (entry.outcome === 'AWAITING_MANEB') {
      return [
        annualResultUpsert,
        ...yearOutcomeUpsert,
        prisma.student.update({ where: asPreviewed(entry), data: { status: 'AWAITING_MANEB_RESULTS' } }),
      ]
    }
    if (entry.outcome === 'PROMOTED' && entry.nextClassId) {
      return [
        annualResultUpsert,
        ...yearOutcomeUpsert,
        prisma.student.update({ where: asPreviewed(entry), data: { classId: entry.nextClassId } }),
      ]
    }
    // REPEATED — annual result recorded. With next-year classes in place the
    // student repeats the SAME form in next year's class; otherwise (no
    // next-year classes yet) classId is intentionally left unchanged.
    if (entry.outcome === 'REPEATED' && entry.repeatClassId) {
      return [
        annualResultUpsert,
        ...yearOutcomeUpsert,
        prisma.student.update({ where: asPreviewed(entry), data: { classId: entry.repeatClassId } }),
      ]
    }
    return [annualResultUpsert, ...yearOutcomeUpsert]
  })

  // SIS-2.7: the students who change class close one placement row and open another, set-based, in this same
  // transaction. A repeater with no next-year class stays where they are, so their row stays open.
  const moves = log.flatMap((entry): enrollmentService.PromotionMove[] => {
    if (!entry.currentClassId) return []
    if (entry.outcome === 'PROMOTED' && entry.nextClassId) {
      return [{ studentId: entry.studentId, classId: entry.nextClassId, outcome: 'PROMOTED' as const }]
    }
    if (entry.outcome === 'REPEATED' && entry.repeatClassId) {
      return [{ studentId: entry.studentId, classId: entry.repeatClassId, outcome: 'REPEATED' as const }]
    }
    return []
  })
  await enrollmentService.assertOpenPlacements(moves.map((m) => m.studentId))
  const ledger = await enrollmentService.promotionWrites(moves, actorUid)

  try {
    await prisma.$transaction([
      ...mutations,
      ...ledger,
      prisma.promotionRun.update({
        where: { academicYear },
        data:  { status: 'COMMITTED', committedAt: new Date() },
      }),
    ])
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'P2025') throw err
    throw Object.assign(
      new Error('A student changed while the promotion was being committed. Nothing was applied. Commit again to see who.'),
      { status: 409 },
    )
  }

  const committed = log.filter(
    (e) => e.outcome === 'PROMOTED' || e.outcome === 'AWAITING_MANEB',
  ).length

  logger.info(
    { event: 'promotion.committed', academicYear, committed, actorUid },
    'Promotion committed',
  )

  return { committed }
}

// ─────────────────────────────────────────────────────────────────────────────
// GET RUN STATUS
// ─────────────────────────────────────────────────────────────────────────────

export async function getPromotionRun(academicYear: string) {
  return prisma.promotionRun.findUnique({ where: { academicYear } })
}