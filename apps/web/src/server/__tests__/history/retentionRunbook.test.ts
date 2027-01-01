/**
 * retentionRunbook.test.ts
 * [CHANGE TYPE]: NEW FILE. HC INT-6 (contract C3): every history table the Retention review counts has its row in the
 * retention runbook, so a table added later cannot reach the review without saying what happens to it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { retentionContribution } from '@/server/services/history/retention'

const runbook = readFileSync(join(__dirname, '../../../../docs/student-360/runbooks/retention.md'), 'utf8')

describe('retention runbook', () => {
  it('has a row for every history table in the Retention review', async () => {
    const empty = new Proxy({}, { get: () => ({ count: async () => 0 }) })
    const rows = await retentionContribution(empty as Parameters<typeof retentionContribution>[0])
    expect(rows.length).toBeGreaterThan(0)
    for (const { table } of rows) expect(runbook).toContain(`| \`${table}\` |`)
  })
})
