/**
 * apps/web/src/hooks/useFinanceLists.ts
 *
 * The staff lists: all payments, the transaction register and the accounts overview. Read only.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { apiFetch, queryKeys } from '@/lib/api-client'
import type { ApiAccountOverview, ApiPaymentList, ApiRegisterList } from '@shared/types/api'

export const LIST_PAGE_SIZE = 25

/** Only the filters that are filled in go on the address. */
function search(filters: Record<string, string>, page: number): string {
  const query = new URLSearchParams({ page: String(page), pageSize: String(LIST_PAGE_SIZE) })
  for (const [key, value] of Object.entries(filters)) {
    if (value.trim()) query.set(key, value.trim())
  }
  return query.toString()
}

export function usePaymentList(filters: Record<string, string>, page: number) {
  const query = search(filters, page)
  return useQuery({
    // Under finances.all, so recording or reversing a payment refreshes it.
    queryKey: [...queryKeys.finances.all(), 'payment-list', query],
    queryFn: () => apiFetch<ApiPaymentList>(`/finances/payments?${query}`),
    placeholderData: keepPreviousData,
  })
}

export function useRegisterList(filters: Record<string, string>, page: number) {
  const query = search(filters, page)
  return useQuery({
    queryKey: [...queryKeys.finances.all(), 'register', query],
    queryFn: () => apiFetch<ApiRegisterList>(`/finances/register?${query}`),
    placeholderData: keepPreviousData,
  })
}

export function useAccountsOverview() {
  return useQuery({
    queryKey: [...queryKeys.finances.all(), 'accounts-overview'],
    queryFn: () => apiFetch<ApiAccountOverview[]>('/finances/accounts-overview'),
  })
}
