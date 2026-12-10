/**
 * apps/web/src/hooks/useReceivables.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3 (receivables).
 * [PURPOSE]: What the billing screens need to know about the receivables rules in force.
 *   useReceivablesV2()  true / false once known (undefined while loading): is finance.v2.receivables on? The same
 *                       answer the server uses to choose the payment body it accepts.
 */
import { useQuery } from '@tanstack/react-query'
import { useAuthStore } from '@/store/authStore'
import { apiFetch, queryKeys } from '@/lib/api-client'

export function useReceivablesV2(): boolean | undefined {
  const { role, initialized } = useAuthStore()
  const query = useQuery({
    queryKey: queryKeys.finances.access(),
    queryFn: () => apiFetch<{ permissionsV2: boolean; receivablesV2?: boolean }>('/finances/access'),
    enabled: initialized && !!role && role !== 'parent',
    staleTime: 60_000,
  })
  if (!query.data) return undefined
  return query.data.receivablesV2 === true
}
