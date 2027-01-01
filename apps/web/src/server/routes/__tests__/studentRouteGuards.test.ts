// @vitest-environment node
/**
 * studentRouteGuards.test.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan: pins who may reach the routes the
 * plan adds to /students, and that the fixed paths are registered before '/:id'.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { collectAll } from '../../../../test/security/endpointInventory'
import { pageAccessRedirect } from '@shared/constants/pageAccess'

const webRoot = path.resolve(__dirname, '../../../..')
const source = fs.readFileSync(path.join(webRoot, 'src/server/routes/students.ts'), 'utf8')
const endpoints = collectAll(webRoot).express.filter((e) => e.fullPath.startsWith('/api/students'))
const find = (method: string, fullPath: string) =>
  endpoints.find((e) => e.method.toUpperCase() === method && e.fullPath === fullPath)

describe('GET /students/integrity-report (SIS-0.1)', () => {
  it('is signed in, admin only', () => {
    const route = find('GET', '/api/students/integrity-report')
    expect(route).toBeDefined()
    expect(route!.authenticated).toBe(true)
    expect(route!.middleware).toContain("requirePermission('student.view')")
    expect(route!.middleware.some((m) => m.startsWith("requireRole(['admin']"))).toBe(true)
  })

  it('is registered before the /:id route', () => {
    expect(source.indexOf("'/integrity-report'")).toBeGreaterThan(-1)
    expect(source.indexOf("'/integrity-report'")).toBeLessThan(source.indexOf("  '/:id',"))
  })

  it('has its screen open to the same people', () => {
    expect(pageAccessRedirect('/monitoring/data-checks', 'admin', false)).toBeNull()
    expect(pageAccessRedirect('/monitoring/data-checks', 'high_rank', false)).not.toBeNull()
    expect(pageAccessRedirect('/monitoring', 'high_rank', false)).toBeNull()
  })
})
