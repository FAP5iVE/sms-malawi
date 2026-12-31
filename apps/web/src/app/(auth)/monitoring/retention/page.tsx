/**
 * apps/web/src/app/(auth)/monitoring/retention/page.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-7.1 (Part 5 §4.10, manifest row 6A-24); HC INT-6.
 * [PURPOSE]: Admin screen over GET /students/retention-report: each retention rule, what has passed its period and
 *   who it belongs to. Read-only; the runbook says how the records are cleared.
 */
'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, ChevronDown, ChevronUp } from 'lucide-react'
import { RoleGuard } from '@/components/shared/RoleGuard'
import { ModuleSurface } from '@/components/shared/ModuleSurface'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import { RecordLinks } from '@/components/monitoring/RecordLinks'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useRetentionReport } from '@/hooks/useStudents'
import type { ApiRetentionGroup, ApiRetentionRule } from '@shared/types/api'

function statusOf(rule: ApiRetentionRule): { tone: StatusTone; word: string } {
  if (rule.due === null) return { tone: 'success', word: 'Always kept' }
  if (rule.due > 0) return { tone: 'warning', word: `${rule.due} due` }
  return rule.groups.some((g) => g.kind === 'decide')
    ? { tone: 'warning', word: 'Needs a decision' }
    : { tone: 'success', word: 'Nothing due' }
}

function Group({ group, id }: { group: ApiRetentionGroup; id: string }) {
  const [open, setOpen] = useState(false)
  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 text-sm text-body">
          {group.label}
          <span className="text-muted"> · {group.count === 1 ? '1 record' : `${group.count} records`}</span>
        </p>
        <Button
          type="button"
          variant="outline"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${open ? 'Hide' : 'Show'} records: ${group.label}`}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
          {open ? 'Hide records' : 'Show records'}
        </Button>
      </div>
      {open && (
        <div id={id} className="app-tint mt-3 rounded-xl p-3">
          <RecordLinks samples={group.samples} />
          {group.count > group.samples.length && (
            <p className="mt-2 text-sm text-muted">
              {group.samples.length === 1 ? '1 person' : `${group.samples.length} people`} listed for {group.count} records.
            </p>
          )}
        </div>
      )}
    </li>
  )
}

function RuleRow({ rule }: { rule: ApiRetentionRule }) {
  const status = statusOf(rule)
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold text-brand-navy">{rule.title}</h2>
        <StatusText tone={status.tone}>{status.word}</StatusText>
      </div>
      <p className="mt-1 text-sm text-muted">{rule.policy}</p>
      {rule.groups.length > 0 && (
        <ul className="mt-2 divide-y divide-base">
          {rule.groups.map((g, index) => <Group key={g.label} group={g} id={`${rule.id}-${index}`} />)}
        </ul>
      )}
    </li>
  )
}

function RetentionReview() {
  const { data, isLoading, isError, isFetching, refetch } = useRetentionReport()

  if (isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Checking retention periods">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div role="alert" className="space-y-3">
        <p className="text-sm">The retention review could not be loaded.</p>
        <Button type="button" variant="outline" onClick={() => refetch()}>Try again</Button>
      </div>
    )
  }

  const due = data.rules.filter((r) => (r.due ?? 0) > 0).length
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted" aria-live="polite">
          {due === 0 ? 'Nothing is past its retention period.' : `${due === 1 ? '1 rule has' : `${due} rules have`} records past their period.`}{' '}
          Checked {new Date(data.generatedAt).toLocaleString('en-GB')}.
        </p>
        <Button type="button" variant="outline" loading={isFetching} onClick={() => refetch()}>
          Check again
        </Button>
      </div>
      {data.undated && (
        <ul className="border-b border-base">
          <Group group={data.undated} id="undated" />
        </ul>
      )}
      <ul className="divide-y divide-base">
        {data.rules.map((r) => <RuleRow key={r.id} rule={r} />)}
      </ul>
      <section className="border-t border-base pt-4">
        <h2 className="font-semibold text-brand-navy">History tables</h2>
        <p className="mt-1 text-sm text-muted">Earlier versions the system keeps, and how many are past their period.</p>
        <ul className="mt-2 divide-y divide-base">
          {data.history.map((row) => (
            <li key={row.table} className="py-2 text-sm">
              <p className="text-body">
                {row.label}
                <span className="text-muted"> · {row.eligibleCount} past their period of {row.totalCount}</span>
              </p>
              <p className="text-xs text-muted">{row.rule}</p>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}

export default function RetentionReviewPage() {
  return (
    <RoleGuard allowed={['admin']}>
      <div className="space-y-5">
        <div>
          <Link href="/monitoring" className="app-action inline-flex min-h-11 items-center gap-1.5 text-sm">
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back to monitoring
          </Link>
          <h1 className="font-heading text-2xl font-bold text-brand-navy">Retention review</h1>
          <p className="mt-0.5 text-sm text-muted">
            Records past the periods in the privacy notice. This page only reads: nothing is removed automatically.
          </p>
        </div>
        <ModuleSurface>
          <RetentionReview />
        </ModuleSurface>
      </div>
    </RoleGuard>
  )
}
