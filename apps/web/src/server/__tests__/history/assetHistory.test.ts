// @vitest-environment node
/**
 * Historical Continuity HC-3.4 — every change to an asset's condition, status or location is recorded with the old
 * and new value, in the same transaction as the change, and read back at GET /assets/:id/history. Custody records
 * are written as before. The real services run against a small in-memory database.
 */
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(async () => {
  const { createMemoryDb } = await import('./memoryDb')
  return { db: createMemoryDb() }
})

vi.mock('@/lib/prisma', async () => ({ prisma: (await h).db.client }))
vi.mock('@/server/services/algoliaService', () => ({ indexAsset: vi.fn(), updateAsset: vi.fn() }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/attendanceService', () => ({ resolveTermDateRange: vi.fn() }))
vi.mock('@/server/services/history/attendanceCorrections', () => ({ getClassDayCorrections: vi.fn(), getStudentCorrections: vi.fn() }))
vi.mock('@/server/services/history/academicTerms', () => ({ getTermCalendar: vi.fn(), saveTermCalendar: vi.fn() }))
vi.mock('@/server/services/history/policyRevisions', () => ({ listPolicyRevisions: vi.fn() }))

const { db } = await h
const assets = await import('@/server/services/assetService')
const history = await import('@/server/services/history/entityHistoryService')

const list = () => history.list({ kind: 'asset', id: 'asset-9' })
const sentences = async () => (await list()).entries.map((entry) => entry.sentence)
const asset = () => db.rows('asset').find((row) => row.id === 'asset-9')!
const auditOf = (entityType: string) =>
  db.rows('auditLog').filter((row) => row.entityType === entityType).map((row) => ({ action: row.action, entityId: row.entityId, metadata: row.metadata }))
const toStore = { assignedToType: 'DEPARTMENT' as const, departmentOrRoom: 'Science', quantity: 1 }

beforeEach(() => {
  db.reset()
  db.insert('asset', { id: 'asset-9', name: 'Projector', category: 'ICT', quantity: 1, condition: 'GOOD', status: 'IN_STORE', location: 'Store', notes: null })
})

describe('changes to an asset', () => {
  it('lists an edit of condition and location with the old and new values', async () => {
    await assets.updateAsset('asset-9', { name: 'Projector', condition: 'FAIR', location: 'Lab 2' }, 'uid-admin', 'admin')

    const page = await list()
    expect(page.entries).toHaveLength(1)
    expect(page.entries[0]!.changes).toEqual([
      { field: 'condition', label: 'Condition', from: 'Good', to: 'Fair' },
      { field: 'location', label: 'Location', from: 'Store', to: 'Lab 2' },
    ])
  })

  it('leaves out an edit that changed none of them', async () => {
    await assets.updateAsset('asset-9', { name: 'Projector 2', location: 'Store' }, 'uid-admin', 'admin')

    expect(await sentences()).toEqual([])
    expect(asset().name).toBe('Projector 2')
  })

  it('lists a condition mark and a disposal', async () => {
    await assets.markCondition('asset-9', { condition: 'DAMAGED' }, 'uid-admin', 'admin')
    await assets.disposeAsset('asset-9', {}, 'uid-admin', 'admin')

    const page = await list()
    expect(page.entries.map((entry) => [entry.sentence, entry.changes.map((change) => `${change.from} > ${change.to}`)])).toEqual([
      ['Disposed of', ['In store > Disposed']],
      ['Condition changed: Good → Damaged', ['Good > Damaged']],
    ])
  })

  it('records what a new asset started as', async () => {
    const made = await assets.createAsset({ name: 'Desk', category: 'FURNITURE', quantity: 1, condition: 'NEW', location: 'Room 1' } as never, 'uid-admin', 'admin')

    const [entry] = (await history.list({ kind: 'asset', id: made.id })).entries
    expect(entry!.sentence).toBe('Added to the register')
    expect(entry!.changes.map((change) => `${change.label}: ${change.to}`)).toEqual(
      expect.arrayContaining(['Condition: New', 'Location: Room 1']),
    )
  })

  it('lists allocation and return as status changes and leaves custody records as they were', async () => {
    const assignment = await assets.allocateAsset('asset-9', toStore, 'uid-admin', 'admin')
    await assets.returnAsset(assignment.id, { conditionOnReturn: 'DAMAGED' }, 'uid-admin', 'admin')

    const page = await list()
    expect(page.entries.map((entry) => entry.changes.map((change) => `${change.label}: ${change.from} > ${change.to}`))).toEqual([
      ['Condition: Good > Damaged', 'Status: Allocated > Under repair'],
      ['Status: In store > Allocated'],
    ])
    expect(db.rows('assetAssignment')).toHaveLength(1)
    expect(db.rows('assetAssignment')[0]).toMatchObject({ status: 'RETURNED', conditionOnReturn: 'DAMAGED', departmentOrRoom: 'Science' })
    expect(auditOf('AssetAssignment')).toEqual([
      { action: 'asset.allocate', entityId: assignment.id, metadata: { after: { assetId: 'asset-9', assignedToType: 'DEPARTMENT', departmentOrRoom: 'Science' } } },
      { action: 'asset.return', entityId: assignment.id, metadata: { after: { conditionOnReturn: 'DAMAGED' } } },
    ])
  })
})

describe('when a change cannot be recorded', () => {
  it.each([
    ['an edit', () => assets.updateAsset('asset-9', { condition: 'FAIR' }, 'uid-admin', 'admin')],
    ['a condition mark', () => assets.markCondition('asset-9', { condition: 'FAIR' }, 'uid-admin', 'admin')],
    ['a disposal', () => assets.disposeAsset('asset-9', {}, 'uid-admin', 'admin')],
    ['an allocation', () => assets.allocateAsset('asset-9', toStore, 'uid-admin', 'admin')],
  ])('%s does not happen at all', async (_name, change) => {
    db.failures['auditLog.create'] = 1

    await expect(change()).rejects.toThrow('auditLog.create failed')

    expect(asset()).toMatchObject({ condition: 'GOOD', status: 'IN_STORE' })
    expect(db.rows('assetAssignment')).toEqual([])
  })
})

describe('GET /assets/:id/history', () => {
  let server: Server
  let base = ''
  beforeAll(async () => {
    const { default: express } = await import('express')
    const { assetHistoryRouter } = await import('@/server/routes/history')
    const app = express()
    app.use('/assets/:id/history', (req, _res, next) => {
      req.user = { uid: 'uid-caller', role: req.headers['x-test-role'] } as never
      next()
    }, assetHistoryRouter)
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/assets/asset-9/history`
  })
  afterAll(() => { server.close() })

  const get = (role: string) => fetch(base, { headers: { 'x-test-role': role } })

  it('is read by those who can view the asset register', async () => {
    await assets.markCondition('asset-9', { condition: 'FAIR' }, 'uid-admin', 'admin')

    for (const role of ['admin', 'high_rank']) {
      const res = await get(role)
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ entries: [{ sentence: 'Condition changed: Good → Fair' }] })
    }
    for (const role of ['student', 'parent']) expect((await get(role)).status).toBe(403)
  })
})
