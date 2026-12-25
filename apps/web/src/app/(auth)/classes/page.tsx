/**
 * [CHANGE TYPE]: TARGETED EDIT (output in full — header, list, and actions
 *   all change)
 * [FILE]: apps/web/src/app/(auth)/classes/page.tsx
 * [R-PHASE]: R6 — Academics II: Classes, Assignments & the Attendance Rebuild
 * [PURPOSE]:
 *   1. Added an "Add Class" entry point (button + dialog) wired to
 *      useCreateClass() — the hook and backend route were already
 *      correctly built but had zero UI caller.
 *   2. Added Edit/Archive actions per class card, gated by usePermissions()
 *      (class.edit/class.softDelete — admin correctly excluded, high_rank/
 *      lower_rank included, per the real permission matrix).
 *   3. Replaced the hardcoded useClasses('2025/2026') call and the local
 *      [1,2,3,4] Form-number literal with values derived from the live
 *      classes list itself (distinct academicYear/form values actually
 *      present), with a real academic-year selector and a clear empty
 *      state ("No classes found for {year}") instead of a silent blank
 *      list for any other year.
 *   4. Added a "Show archived" toggle — listClasses()'s new
 *      includeArchived parameter (this same phase) would otherwise be a
 *      backend capability with zero UI caller, the exact defect class this
 *      audit repeatedly flags elsewhere.
 * [DEPENDS ON]: apps/web/src/hooks/useClasses.ts (useCreateClass,
 *   useUpdateClass, useArchiveClass), apps/web/src/hooks/usePermissions.ts
 *
 * [CHANGE TYPE]: TARGETED EDIT (production fix, 2026-08-27).
 * [PURPOSE]: The Add/Edit Class dialog's "Academic Year" field was a
 *   free-text `<input placeholder="2025/2026">` — nothing stopped a typo'd
 *   format ("2025-2026", "25/26") from being submitted, which would then
 *   fail every downstream parseAcademicYear() call that expects the exact
 *   "YYYY/YYYY" shape. Replaced with the shared <AcademicYearSelect>
 *   (apps/web/src/components/shared/AcademicYearSelect.tsx) — the same
 *   fix already applied to apply/page.tsx's Academic Year field. `watch`
 *   added to the form-hook destructure so the select's out-of-window
 *   safety net can see the field's current value when editing an existing
 *   class from a prior academic year.
 * [DEPENDS ON]: apps/web/src/components/shared/AcademicYearSelect.tsx (new)
 */
'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useForm, useWatch } from 'react-hook-form'
import type { Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { CreateClassSchema } from '@shared/schemas/student'
import type { CreateClassInput } from '@shared/schemas/student'
import { useClasses, useCreateClass, useUpdateClass, useArchiveClass, useRestoreClass } from '@/hooks/useClasses'
import { ApiError } from '@/lib/api-client'
import { usePermissions } from '@/hooks/usePermissions'
import { RoleGuard } from '@/components/shared/RoleGuard'
import { ModuleSurface } from '@/components/shared/ModuleSurface'
import { PermissionGuard } from '@/components/shared/PermissionGuard'
import { Field, inputCls } from '@/components/students/StudentFormSections'
import { AcademicYearSelect } from '@/components/shared/AcademicYearSelect'
import { useEffectiveViewingPeriod } from '@/hooks/useViewingPeriod'
import { TeacherSelect } from '@/components/shared/TeacherSelect'
import { ClassSubjectsField } from '@/components/classes/ClassSubjectsField'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import { StatusText } from '@/components/shared/StatusText'
import { useStudentMe } from '@/hooks/useStudents'
import type { ApiClass } from '@shared/types/api'
import { Users, ChevronRight, UserPlus, Pencil, Archive, Inbox, ArchiveRestore, GraduationCap, Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY
} from '@/components/shared/Modal'

// [BUGFIX 2026-09-16] These were bg-*-50/border-*-200 — at that lightness
// the tint reads as barely-there/washed-out against the page background
// ("too faded, too muted"). One step darker on both background and border
// keeps the same four-color rotation and stays legible against the black
// class-teacher/student-count text added below, without going as bold as a
// solid fill.
export default function ClassesPage() {
  return (
    <RoleGuard
      allowed={['admin', 'high_rank', 'lower_rank', 'academic', 'exam_officer', 'student']}
    >
      <ClassesContent />
    </RoleGuard>
  )
}

function ClassesContent() {
  const [showArchived, setShowArchived] = useState(false)
  // [R15 fix] Archiving a class has no confirmation step at all — unlike
  // students' bulk-archive path, which routes through ConfirmDialog. A class
  // affects every enrolled student's roster/timetable/attendance history, so
  // this needed protection at least as strong as the student path, not less.
  // Restoring an already-archived class is left unconfirmed (non-destructive,
  // fully reversible) — only the archive direction is gated.
  const [pendingArchiveClass, setPendingArchiveClass] = useState<{ id: string; name: string } | null>(null)
  /** Why the server refused to archive the class in the open confirmation (SIS-1.3). */
  const [archiveBlocked, setArchiveBlocked] = useState<string | null>(null)
  const [showAddForm, setShowAddForm] = useState(false)
  const [editingClass, setEditingClass] = useState<{ id: string; name: string; form: number; stream?: string; teacherId?: string; room?: string; academicYear: string } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const { data: classes, isLoading } = useClasses(undefined, true)
  const archive = useArchiveClass()
  const restore = useRestoreClass()
  const { can } = usePermissions()

  // [UNIVERSAL PERIOD FILTER] The year this list shows is the app-wide
  // header filter, not a page-local select (which defaulted to "newest year
  // that has classes" and so disagreed with every other page). Forms are
  // still derived from live data below.
  const { academicYear: activeYear } = useEffectiveViewingPeriod()

  const yearClasses = useMemo(
    () => (classes ?? []).filter((c) => {
      if (activeYear && c.academicYear !== activeYear) return false
      if (!showArchived && c.status === 'ARCHIVED') return false
      return true
    }),
    [classes, activeYear, showArchived]
  )

  // A student's own class: found at once, not by opening cards. useStudentMe only runs for
  // the student role, so for staff `myClass` is always undefined and nothing changes.
  const { data: me } = useStudentMe()
  const myClass = me?.classId ? yearClasses.find((c) => c.id === me.classId) : undefined

  const forms = useMemo(
    () => Array.from(new Set(yearClasses.map((c) => c.form))).sort((a, b) =>
      myClass ? (a === myClass.form ? -1 : b === myClass.form ? 1 : a - b) : a - b),
    [yearClasses, myClass]
  )

  function handleArchive(id: string, onSuccess?: () => void) {
    setActionError(null)
    setArchiveBlocked(null)
    archive.mutate(id, {
      onError: (err) => {
        const message = err instanceof Error ? err.message : 'Failed to archive class.'
        // 409 keeps the confirmation open and says how many students are in the way.
        if (err instanceof ApiError && err.status === 409 && pendingArchiveClass) setArchiveBlocked(message)
        else {
          setActionError(message)
          setPendingArchiveClass(null)
        }
      },
      onSuccess,
    })
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="font-heading text-2xl font-bold text-brand-navy">Classes</h1>
          <p className="text-sm text-muted mt-0.5">
            {activeYear ? `Academic year ${activeYear}` : 'No classes yet'}
          </p>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <label className="flex items-center gap-2 text-sm text-muted min-h-[44px]">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="rounded border-base"
            />
            Show archived
          </label>

          <PermissionGuard permission="class.create">
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="flex items-center gap-2 min-h-[44px] px-5 rounded-xl text-sm font-heading font-semibold bg-btn-brand text-btn-brand-fg hover:bg-btn-brand-hover transition-colors"
            >
              <UserPlus className="w-4 h-4" aria-hidden />
              Add class
            </button>
          </PermissionGuard>
        </div>
      </div>

      {myClass && (
        <p className="text-sm text-body" data-testid="my-class-banner">
          You are in{' '}
          <Link href={`/classes/${myClass.id}`} className="font-heading font-semibold text-brand-navy underline underline-offset-2 hover:text-brand-teal">
            {myClass.name}
          </Link>
          .
        </p>
      )}

      <ModuleSurface>
      {actionError && (
        <p role="alert" className="text-sm text-tone-coral bg-brand-coral/8 rounded-xl px-4 py-3">
          {actionError}
        </p>
      )}

      {!isLoading && yearClasses.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <Inbox className="w-8 h-8 text-muted" aria-hidden />
          <div>
            <p className="font-heading font-semibold text-body">
              {activeYear ? `No classes found for ${activeYear}` : 'No classes found'}
            </p>
            <p className="text-sm text-muted mt-1">
              {showArchived ? 'Try a different academic year.' : 'Try showing archived classes, or a different academic year.'}
            </p>
          </div>
        </div>
      ) : (
        forms.map((form) => {
          const formClasses = yearClasses
            .filter((c) => c.form === form)
            .sort((a, b) => Number(b.id === myClass?.id) - Number(a.id === myClass?.id))
          return (
            <div key={form}>
              <h2 className="font-heading font-semibold text-sm text-brand-navy mb-3">Form {form}</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {isLoading
                  ? Array.from({ length: 2 }).map((_, i) => (
                      <div key={i} className="skeleton h-28 rounded-xl" />
                    ))
                  : formClasses.map((cls) => (
                      <div
                        key={cls.id}
                        className={`app-tint rounded-xl p-4 flex flex-col gap-3 relative ${cls.status === 'ARCHIVED' ? 'opacity-60' : ''} ${cls.id === myClass?.id ? 'ring-2 ring-inset ring-brand-navy' : ''}`}
                      >
                        <Link href={`/classes/${cls.id}`} className="flex items-start justify-between">
                          <div>
                            <p className="font-heading font-bold text-brand-navy">
                              {cls.name}
                              {cls.status === 'ARCHIVED' && (
                                <StatusText tone="neutral" className="ml-2 font-sans font-normal">Archived</StatusText>
                              )}
                              {cls.id === myClass?.id && (
                                <StatusText tone="info" className="ml-2 font-sans font-normal">My class</StatusText>
                              )}
                            </p>
                            <p className="text-xs text-muted mt-0.5">
                              {cls.room ?? 'No room assigned'}
                            </p>
                            <p className="flex items-center gap-1 text-xs text-muted mt-0.5">
                              <GraduationCap className="w-3 h-3 shrink-0" aria-hidden />
                              {cls.teacherName ?? 'No class teacher assigned'}
                            </p>
                          </div>
                          <ChevronRight className="w-4 h-4 text-muted mt-0.5" aria-hidden />
                        </Link>
                        <div className="flex items-center justify-between">
                          <span className="flex items-center gap-1.5 text-sm text-muted">
                            <Users className="w-3.5 h-3.5" aria-hidden />
                            {cls._count?.students ?? 0} students
                          </span>
                          {(can('class.edit') || can('class.softDelete')) && (
                            <div className="flex items-center gap-1">
                              {can('class.edit') && (
                                <button
                                  type="button"
                                  onClick={() => setEditingClass(cls)}
                                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-body transition-colors"
                                  aria-label={`Edit ${cls.name}`}
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {can('class.softDelete') && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    cls.status === 'ARCHIVED'
                                      ? restore.mutate(cls.id)
                                      : setPendingArchiveClass({ id: cls.id, name: cls.name })
                                  }
                                  disabled={archive.isPending || restore.isPending}
                                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-tone-coral transition-colors disabled:opacity-50"
                                  aria-label={cls.status === 'ARCHIVED' ? `Restore ${cls.name}` : `Archive ${cls.name}`}
                                >
                                  {(archive.isPending && archive.variables === cls.id) || (restore.isPending && restore.variables === cls.id)
                                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                                    : cls.status === 'ARCHIVED' ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
              </div>
            </div>
          )
        })
      )}

      {showAddForm && (
        <ClassFormDialog
          classes={classes ?? []}
          activeYear={activeYear}
          onClose={() => setShowAddForm(false)}
          onCreated={(cls) => {
            setShowAddForm(false)
            // Straight into edit mode for the class just created — this is
            // the "when creating a class ... there should be the option to
            // set subjects for that class" flow: subjects/teacher can only
            // be set once the class has an id (PUT /classes/:id/subjects),
            // so the fastest path from "create" to "set subjects" is
            // reopening this same dialog already scoped to the new class.
            setEditingClass({
              id: cls.id, name: cls.name, form: cls.form, stream: cls.stream,
              teacherId: cls.teacherId, room: cls.room, academicYear: cls.academicYear,
            })
          }}
        />
      )}
      {editingClass && (
        <ClassFormDialog
          classes={classes ?? []}
          activeYear={activeYear}
          classToEdit={editingClass}
          onClose={() => setEditingClass(null)}
        />
      )}

      <ConfirmDialog
        open={pendingArchiveClass !== null}
        title={`Archive ${pendingArchiveClass?.name ?? 'this class'}?`}
        description={archiveBlocked ?? "Its timetable and attendance history are kept, and an administrator can restore the class. A class with students still placed in it cannot be archived."}
        confirmLabel="Archive class"
        confirmingLabel="Archiving…"
        confirming={archive.isPending}
        destructive
        onConfirm={() => {
          // Dialog stays open with a spinner until the server answers.
          if (pendingArchiveClass) handleArchive(pendingArchiveClass.id, () => setPendingArchiveClass(null))
        }}
        onCancel={() => {
          setPendingArchiveClass(null)
          setArchiveBlocked(null)
        }}
      />
      </ModuleSurface>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// CLASS FORM DIALOG — shared create/edit dialog
// ─────────────────────────────────────────────────────────────────────────────

interface ClassFormDialogProps {
  onClose: () => void
  classToEdit?: { id: string; name: string; form: number; stream?: string; teacherId?: string; room?: string; academicYear: string } | null
  /** Live classes list — used to grey out staff who already head another
   *  ACTIVE class this academic year (server also enforces this; see
   *  classService.assertNotAlreadyClassTeacher). */
  classes: ApiClass[]
  activeYear: string | null
  /** Fired instead of onClose on a successful create, so the caller can
   *  transition straight into editing the new class (see the "set
   *  subjects right after creating" flow above this component). */
  onCreated?: (cls: ApiClass) => void
}

function ClassFormDialog({ onClose, classToEdit, classes, activeYear, onCreated }: ClassFormDialogProps) {
  const isEdit = !!classToEdit
  const { mutate: createClass, isPending: isCreating } = useCreateClass()
  const { mutate: updateClass, isPending: isUpdating } = useUpdateClass()
  const isPending = isCreating || isUpdating
  const [submitError, setSubmitError] = useState<string | null>(null)
  const { can } = usePermissions()
  const canAssignTeacher = can('class.assignTeacher')
  const canManageSubjects = can('class.manageSubjectPresets')

  const {
    register,
    handleSubmit,
    control,
    setValue,
    formState: { errors },
  } = useForm<CreateClassInput>({
    resolver: zodResolver(CreateClassSchema) as Resolver<CreateClassInput>,
    defaultValues: classToEdit
      ? {
          name: classToEdit.name,
          form: classToEdit.form,
          stream: classToEdit.stream,
          teacherId: classToEdit.teacherId,
          room: classToEdit.room,
          academicYear: classToEdit.academicYear,
        }
      : { academicYear: activeYear ?? undefined },
  })

  const formYear = useWatch({ control, name: 'academicYear' })
  const formTeacherId = useWatch({ control, name: 'teacherId' })
  // A staff member may head at most one ACTIVE class per academicYear —
  // classService.assertNotAlreadyClassTeacher's client-side mirror. Only
  // classes in the same target year count, and the class being edited
  // never disables its own current teacher.
  const disabledTeacherUids = new Set(
    classes
      .filter((c) => c.status === 'ACTIVE' && c.teacherId && c.academicYear === formYear && c.id !== classToEdit?.id)
      .map((c) => c.teacherId!),
  )

  function onSubmit(data: CreateClassInput) {
    setSubmitError(null)
    if (isEdit) {
      updateClass(
        { id: classToEdit!.id, ...data },
        {
          onSuccess: () => onClose(),
          onError: (err) => setSubmitError(err instanceof Error ? err.message : 'Failed to save changes.'),
        }
      )
    } else {
      createClass(data, {
        onSuccess: (cls) => (onCreated ? onCreated(cls) : onClose()),
        onError: (err) => setSubmitError(err instanceof Error ? err.message : 'Failed to create class.'),
      })
    }
  }

  return (
    <Modal
      title={isEdit ? 'Edit class' : 'Add class'}
      onClose={onClose}
      size="m"
      onSubmit={handleSubmit(onSubmit)}
      busy={isPending}
      bodyClassName="flex flex-col gap-4"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold text-muted hover:bg-page transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isPending}
            className={MODAL_BTN_PRIMARY}
          >
            {isPending ? 'Saving…' : isEdit ? 'Save changes' : 'Create class'}
          </button>
        </>
      }
    >
      <Field label="Class name" error={errors.name?.message} required>
        <input type="text" {...register('name')} placeholder="Form 1A" className={inputCls} />
      </Field>
      <Field label="Form" error={errors.form?.message} required>
        <select {...register('form', { valueAsNumber: true })} className={inputCls}>
          {[1, 2, 3, 4].map((f) => (
            <option key={f} value={f}>Form {f}</option>
          ))}
        </select>
      </Field>
      <Field label="Stream" error={errors.stream?.message}>
        <input type="text" {...register('stream')} placeholder="Science (optional)" className={inputCls} />
      </Field>
      <Field label="Room" error={errors.room?.message}>
        <input type="text" {...register('room')} placeholder="Room 12 (optional)" className={inputCls} />
      </Field>
      {/* [BUGFIX 2026-09-16] Was a free-text "Teacher Firebase UID"
          input — replaced with a searchable, name-based staff picker
          (GET /hr/teacher-roster, academic staff only). Only shown to
          roles that actually hold class.assignTeacher (high_rank) —
          classService enforces the same boundary server-side, so
          showing this to lower_rank would only produce a confusing
          403 on save. */}
      {canAssignTeacher ? (
        <Field label="Class teacher" error={errors.teacherId?.message}>
          <TeacherSelect
            value={formTeacherId}
            onChange={(uid) => setValue('teacherId', uid, { shouldValidate: true, shouldDirty: true })}
            disabledUids={disabledTeacherUids}
            disabledReason={(t) => `${t.firstName} ${t.lastName} is already the class teacher of another class for ${formYear}.`}
            placeholder="Search for a teacher (optional)"
          />
        </Field>
      ) : (
        <p className="text-xs text-muted -mt-1">
          Only a high-ranking staff member can assign a class teacher.
        </p>
      )}
      <Field label="Academic year" error={errors.academicYear?.message} required>
        <AcademicYearSelect
          value={formYear}
          {...register('academicYear')}
          className={inputCls}
        />
      </Field>

      {submitError && (
        <p role="alert" className="text-xs text-tone-coral bg-brand-coral/8 border border-brand-coral/20 rounded-xl px-4 py-3">
          {submitError}
        </p>
      )}

      {/* Subjects can only be set once the class has an id — new
          classes are routed straight into edit mode after creation
          (see onCreated above) specifically so this section is
          reachable in the same flow. */}
      {isEdit && (
        <div className="pt-2 border-t border-base">
          <p className="block text-xs font-semibold text-muted uppercase tracking-wider mb-2">
            Subjects Taken by This Class
          </p>
          <ClassSubjectsField classId={classToEdit!.id} readOnly={!canManageSubjects} />
        </div>
      )}
    </Modal>
  )
}