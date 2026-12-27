/**
 * apps/web/src/app/(auth)/monitoring/data-checks/page.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 plan SIS-0.1 (Part 5 §4.9, manifest row 6A-23).
 * [PURPOSE]: Admin screen over GET /students/integrity-report: each check with
 *   its severity and count, and links to the records that fail it.
 *   SIS-2.3 adds the one repair, "Fix missing placements"; everything else only reads.
 */
'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, ChevronDown, ChevronUp } from 'lucide-react'
import { RoleGuard } from '@/components/shared/RoleGuard'
import { ModuleSurface } from '@/components/shared/ModuleSurface'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useReconcilePlacements, useStudentIntegrityReport } from '@/hooks/useStudents'
import type { ApiIntegrityCheck, ApiIntegritySample } from '@shared/types/api'

function statusOf(check: ApiIntegrityCheck): { tone: StatusTone; word: string } {
  if (check.unavailable) return { tone: 'warning', word: 'Not checked' }
  if (check.count === 0) return { tone: 'success', word: 'Clear' }
  return check.severity === 'high'
    ? { tone: 'danger', word: 'High priority' }
    : { tone: 'warning', word: 'Needs review' }
}

function sampleHref(sample: ApiIntegritySample): string {
  return sample.entity === 'student' ? `/students/${sample.id}` : `/applications/${sample.id}`
}

function CheckRow({ check }: { check: ApiIntegrityCheck }) {
  const [open, setOpen] = useState(false)
  const status = statusOf(check)
  const listId = `check-${check.code}`
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-brand-navy">{check.description}</p>
          <p className="mt-1 flex flex-wrap items-center gap-3 text-sm text-muted">
            <span>{check.code}</span>
            {!check.unavailable && <span>{check.count === 1 ? '1 record' : `${check.count} records`}</span>}
            <StatusText tone={status.tone}>{status.word}</StatusText>
          </p>
        </div>
        {check.count > 0 && (
          <Button
            type="button"
            variant="outline"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
            {open ? 'Hide records' : 'Show records'}
          </Button>
        )}
      </div>
      {open && check.count > 0 && (
        <div id={listId} className="app-tint mt-3 rounded-xl p-3">
          <ul>
            {check.samples.map((sample, index) => (
              <li key={`${sample.entity}-${sample.id}-${index}`}>
                <Link href={sampleHref(sample)} className="app-action flex min-h-11 items-center text-sm">
                  {sample.label ?? (sample.entity === 'student' ? 'Open student' : 'Open application')}
                </Link>
              </li>
            ))}
          </ul>
          {check.count > check.samples.length && (
            <p className="mt-2 text-sm text-muted">
              Showing the first {check.samples.length} of {check.count}. Fix these, then run the checks again.
            </p>
          )}
        </div>
      )}
    </li>
  )
}

function DataChecks() {
  const { data, isLoading, isError, isFetching, refetch } = useStudentIntegrityReport(true)
  const reconcile = useReconcilePlacements()

  if (isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Running data checks">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div role="alert" className="space-y-3">
        <p className="text-sm">The data checks could not run.</p>
        <Button type="button" variant="outline" onClick={() => refetch()}>Try again</Button>
      </div>
    )
  }

  const failing = data.checks.filter((c) => c.count > 0).length
  const notRun = data.checks.filter((c) => c.unavailable).length
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted" aria-live="polite">
          {failing === 0
            ? (notRun === 0 ? 'No problems found.' : 'No problems found in the checks that ran.')
            : `${failing === 1 ? '1 check needs' : `${failing} checks need`} attention.`}{' '}
          {notRun > 0 && `${notRun === 1 ? '1 check' : `${notRun} checks`} could not run. `}
          Checked {new Date(data.generatedAt).toLocaleString('en-GB')} for {data.academicYear}.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" loading={reconcile.isPending} onClick={() => reconcile.mutate()}>
            Fix missing placements
          </Button>
          <Button type="button" variant="outline" loading={isFetching} onClick={() => refetch()}>
            Run checks again
          </Button>
        </div>
      </div>
      {reconcile.data && (
        <p className="text-sm" role="status">
          {reconcile.data.opened === 0
            ? 'No placements were missing.'
            : reconcile.data.opened === 1
              ? 'Opened 1 missing placement.'
              : `Opened ${reconcile.data.opened} missing placements.`}
        </p>
      )}
      <ul className="divide-y divide-base">
        {data.checks.map((c) => <CheckRow key={c.code} check={c} />)}
      </ul>
    </>
  )
}

export default function DataChecksPage() {
  return (
    <RoleGuard allowed={['admin']}>
      <div className="space-y-5">
        <div>
          <Link href="/monitoring" className="app-action inline-flex min-h-11 items-center gap-1.5 text-sm">
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back to monitoring
          </Link>
          <h1 className="font-heading text-2xl font-bold text-brand-navy">Data checks</h1>
          <p className="mt-0.5 text-sm text-muted">
            Student records that do not add up. The checks only read. &ldquo;Fix missing placements&rdquo; adds the class
            history row for students who have a class but no row.
          </p>
        </div>
        <ModuleSurface>
          <DataChecks />
        </ModuleSurface>
      </div>
    </RoleGuard>
  )
}
