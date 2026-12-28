/**
 * apps/web/src/hooks/useCases.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5.3.
 * [PURPOSE]: Reading and writing student cases. Every write refreshes the case lists and the at-risk list, which
 *   shows who is following a student up.
 */
'use client'

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { apiFetch, queryKeys } from '@/lib/api-client'
import { STALE } from '@/components/providers/QueryProvider'
import type { OpenCaseInput, UpdateCaseInput } from '@shared/schemas/studentCase'
import type { ApiCaseOwner, ApiStudentCaseDetail, ApiStudentCaseListResponse } from '@shared/types/api'

export interface CaseFilters {
  owner?: string
  state?: 'open' | 'closed'
  domain?: string
  studentId?: string
  overdue?: 'true'
  page?: number
  pageSize?: number
}

export function useCases(filters: CaseFilters, enabled = true) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  return useQuery({
    queryKey: queryKeys.cases.list({ ...filters }),
    queryFn:  () => apiFetch<ApiStudentCaseListResponse>(`/cases?${params}`),
    staleTime: STALE.FAST,
    enabled,
  })
}

export function useCase(id: string) {
  return useQuery({
    queryKey: queryKeys.cases.detail(id),
    queryFn:  () => apiFetch<ApiStudentCaseDetail>(`/cases/${id}`),
    staleTime: STALE.FAST,
    enabled: id !== '',
  })
}

export function useCaseOwners(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.cases.owners(),
    queryFn:  () => apiFetch<{ owners: ApiCaseOwner[] }>('/cases/owners'),
    staleTime: STALE.MEDIUM,
    enabled,
  })
}

function refresh(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: queryKeys.cases.all() })
  void qc.invalidateQueries({ queryKey: queryKeys.students.all() })
}

// The callers show a failure inside their dialog (mutate's onError), so it stays next to what was typed.

export function useOpenCase(studentId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: OpenCaseInput) =>
      apiFetch<{ id: string }>(`/students/${studentId}/cases`, { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: () => refresh(qc),
    // A 409 means someone else opened it first: the lists on screen are out of date.
    onError:   () => refresh(qc),
  })
}

export function useAddCaseNote(caseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: string) =>
      apiFetch<{ id: string }>(`/cases/${caseId}/notes`, { method: 'POST', body: JSON.stringify({ body }) }),
    onSuccess: () => refresh(qc),
    onError:   () => refresh(qc),
  })
}

export function useUpdateCase(caseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: UpdateCaseInput) =>
      apiFetch<{ ok: true }>(`/cases/${caseId}`, { method: 'PATCH', body: JSON.stringify(input) }),
    onSuccess: () => refresh(qc),
    onError:   () => refresh(qc),
  })
}
