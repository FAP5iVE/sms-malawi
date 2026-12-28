'use client'

/**
 * apps/web/src/components/history/useSupportNeeds.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.5; parity row A8.
 * [PURPOSE]: Past special needs, and ending a current one. Both sit under the welfare query's key, so whatever
 *   refreshes the welfare card refreshes these too.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api-client'
import type { EndSupportNeedInput, SupportNeedRecord } from '@shared/schemas/history'

export function usePastSupportNeeds(studentId: string) {
  return useQuery({
    queryKey: ['student-welfare', studentId, 'support-needs'] as const,
    queryFn: () => apiFetch<SupportNeedRecord[]>(`/students/${studentId}/support-needs?includeEnded=true`),
    select: (needs) => needs.filter((need) => need.endedAt !== null),
  })
}

export function useEndSupportNeed(studentId: string) {
  const qc = useQueryClient()
  return useMutation({
    meta: { successMessage: 'Special need ended', failureTitle: 'Could not end the special need' },
    mutationFn: ({ needId, ...input }: { needId: string } & EndSupportNeedInput) =>
      apiFetch<{ ok: true }>(`/students/${studentId}/support-needs/${needId}/end`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    // Settled, not success: a refusal usually means the card is out of date.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['student-welfare', studentId] })
      qc.invalidateQueries({ queryKey: ['student-welfare-summary'] })
    },
  })
}
