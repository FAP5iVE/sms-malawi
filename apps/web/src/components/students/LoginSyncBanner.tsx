/**
 * apps/web/src/components/students/LoginSyncBanner.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-4.4 (Part 5 §4.4; D-09).
 * [PURPOSE]: Says when a student's login did not follow their status, with the admin's "Re-sync login".
 */
'use client'

import { Loader2 } from 'lucide-react'
import { useResyncStudentLogin } from '@/hooks/useStudents'
import { useAuthStore } from '@/store/authStore'

export function LoginSyncBanner({ studentId }: { studentId: string }) {
  const isAdmin = useAuthStore((s) => s.role) === 'admin'
  const resync = useResyncStudentLogin(studentId)
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-body print:hidden"
    >
      <p className="min-w-0 flex-1 basis-48">
        <span className="font-semibold">Account sync needs attention.</span>{' '}
        This student’s login does not match their status.{isAdmin ? '' : ' Ask an administrator to re-sync it.'}
      </p>
      {isAdmin && (
        <button
          type="button"
          disabled={resync.isPending}
          onClick={() => resync.mutate()}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-base bg-surface px-3.5 text-sm font-medium text-body transition-colors hover:bg-page disabled:opacity-40"
        >
          {resync.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          Re-sync login
        </button>
      )}
    </div>
  )
}
