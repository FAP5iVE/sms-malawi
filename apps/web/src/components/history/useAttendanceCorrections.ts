/**
 * apps/web/src/components/history/useAttendanceCorrections.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.2 (Part 6 rows A4, A5).
 * [PURPOSE]: Reading correction history.
 */
import { useQuery } from '@tanstack/react-query'
import { ApiError, apiFetch, queryKeys } from '@/lib/api-client'
import type { AttendanceCorrectionDay } from '@shared/schemas/history'

/** "Not allowed" is an answer, not a fault: retrying it never helps. */
const retry = (failures: number, error: Error) =>
  !(error instanceof ApiError && [401, 403, 404].includes(error.status)) && failures < 2

export function useClassCorrections(classId: string, date: string, enabled: boolean) {
  return useQuery({
    // Under the register's own key, so saving marks refreshes it too.
    queryKey: [...queryKeys.attendance.class(classId, date), 'corrections'],
    queryFn: () => apiFetch<AttendanceCorrectionDay[]>(`/attendance/corrections?${new URLSearchParams({ classId, date })}`),
    enabled,
    retry,
  })
}

export function useStudentCorrections(studentId: string, year: string, term: number) {
  return useQuery({
    queryKey: [...queryKeys.attendance.student(studentId), 'corrections', year, term],
    queryFn: () => apiFetch<AttendanceCorrectionDay[]>(
      `/students/${studentId}/attendance-corrections?${new URLSearchParams({ year, term: String(term) })}`,
    ),
    staleTime: 0,
    retry,
  })
}
