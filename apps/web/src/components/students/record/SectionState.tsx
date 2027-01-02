/**
 * apps/web/src/components/students/record/SectionState.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-6.2 to 6.5.
 * [PURPOSE]: The loading and failed states of the profile's tabs, written the way ClassHistoryCard writes them.
 */
'use client'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export const sectionHeading = 'mb-3 font-heading text-sm font-semibold text-body'

export function SectionLoading({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  )
}

export function SectionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="space-y-2">
      <p className="text-sm">{message}</p>
      <Button type="button" variant="outline" className="min-h-11" onClick={onRetry}>Try again</Button>
    </div>
  )
}
