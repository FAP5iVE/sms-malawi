/**
 * resultPublication.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan SIS-1.9.
 * [PURPOSE]: Lets the results screens tell "this term is not published yet" from any other failure.
 */
import { ApiError } from '@/lib/api-client'

export function isNotPublished(error: unknown): boolean {
  return error instanceof ApiError
    && (error.details as { code?: unknown } | null | undefined)?.code === 'RESULTS_NOT_PUBLISHED'
}
