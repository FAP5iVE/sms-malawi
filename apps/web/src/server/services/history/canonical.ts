/**
 * apps/web/src/server/services/history/canonical.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.3 (docs/historical-continuity/02-architecture-and-data-model.md §8); HC-2 reuses it.
 * [PURPOSE]: One text form for a piece of data, so the same content always has the same hash. Object keys are sorted
 *   (PostgreSQL does not keep their order in a jsonb column); list order is kept, so callers sort their rows first.
 */
import 'server-only'
import { createHash } from 'node:crypto'

export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value !== 'object') return JSON.stringify(value)
  const record = value as Record<string, unknown> & { toJSON?: () => unknown }
  if (typeof record.toJSON === 'function') return canonicalJson(record.toJSON())
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
}

export const contentHash = (value: unknown): string => createHash('sha256').update(canonicalJson(value)).digest('hex')
