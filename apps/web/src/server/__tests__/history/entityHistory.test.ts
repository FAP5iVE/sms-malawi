// @vitest-environment node
/**
 * Historical Continuity HC-3.1 — paged reads of audit entries, and the History list's projection of them: only
 * whitelisted actions and fields ever leave the server. The real services run against a small in-memory database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(async () => {
  const { createMemoryDb } = await import('./memoryDb')
  return createMemoryDb()
})

vi.mock('@/lib/prisma', async () => ({ prisma: (await h).client }))

const db = await h
const { queryByEntityPage } = await import('@/server/services/auditService')
const history = await import('@/server/services/history/entityHistoryService')

const T = (minute: number) => new Date(Date.UTC(2026, 2, 2, 8, minute))

const audit = (id: string, entityType: string, entityId: string, action: string, minute: number, metadata: unknown = null, extra: Record<string, unknown> = {}) =>
  db.insert('auditLog', { id, entityType, entityId, action, actorUid: 'uid-head', actorRole: 'high_rank', createdAt: T(minute), metadata, ...extra })

const changed = (before: Record<string, unknown>, after: Record<string, unknown>) => ({ before, after })

beforeEach(() => {
  db.reset()
  db.insert('staffProfile', { id: 'st-head', uid: 'uid-head', firstName: 'Head', lastName: 'Teacher', role: 'high_rank' })
})

describe('queryByEntityPage', () => {
  const ids = async (options?: Parameters<typeof queryByEntityPage>[2]) =>
    (await queryByEntityPage('Asset', 'a1', options)).map((row) => row.id)

  beforeEach(() => {
    audit('e1', 'Asset', 'a1', 'asset.create', 1)
    audit('e2', 'Asset', 'a1', 'asset.update', 2)
    audit('e3', 'Asset', 'a1', 'asset.update', 2)
    audit('e4', 'Asset', 'a1', 'asset.dispose', 3)
    audit('other', 'Asset', 'a2', 'asset.create', 4)
  })

  it('reads one entity newest first, the id breaking a tie', async () => {
    expect(await ids()).toEqual(['e4', 'e3', 'e2', 'e1'])
  })

  it('continues strictly after the row it is given', async () => {
    expect(await ids({ limit: 2 })).toEqual(['e4', 'e3'])
    expect(await ids({ limit: 2, before: { createdAt: T(2), id: 'e3' } })).toEqual(['e2', 'e1'])
  })

  it('neither repeats nor skips a row when entries are added between two pages', async () => {
    const first = await queryByEntityPage('Asset', 'a1', { limit: 2 })
    audit('e5', 'Asset', 'a1', 'asset.update', 5)
    audit('e6', 'Asset', 'a1', 'asset.update', 6)
    const last = first.at(-1)!

    expect(await ids({ limit: 10, before: { createdAt: last.createdAt, id: last.id } })).toEqual(['e2', 'e1'])
  })

  it('returns only the actions asked for', async () => {
    expect(await ids({ actions: ['asset.dispose', 'asset.create'] })).toEqual(['e4', 'e1'])
  })

  it('never returns more than 100 rows', async () => {
    for (let i = 0; i < 120; i++) audit(`m${i}`, 'Asset', 'a9', 'asset.update', 10)
    expect(await queryByEntityPage('Asset', 'a9', { limit: 500 })).toHaveLength(100)
  })
})

describe('the History list of a staff member', () => {
  const list = (before?: string) => history.list({ kind: 'staff', id: 'st1' }, before)

  it('says who changed which HR field, from what to what', async () => {
    audit('e1', 'StaffProfile', 'st1', 'hr.staff_edited', 1, changed({ jobTitle: 'Teacher' }, { jobTitle: 'Head of Science' }))

    const { entries, nextCursor } = await list()

    expect(nextCursor).toBeNull()
    expect(entries).toEqual([{
      id: 'e1', at: '2026-03-02T08:01:00.000Z', by: 'Head Teacher', byRole: 'High Rank Staff',
      sentence: 'Job title changed: Teacher → Head of Science',
      changes: [{ field: 'jobTitle', label: 'Job title', from: 'Teacher', to: 'Head of Science' }],
    }])
  })

  it('writes dates and statuses in words, and names all the fields when there are several', async () => {
    audit('e1', 'StaffProfile', 'st1', 'hr.staff_edited', 1, changed(
      { department: 'Sciences', contractExpiry: null }, { department: 'Languages', contractExpiry: '2027-12-12' },
    ))

    const [entry] = (await list()).entries

    expect(entry!.sentence).toBe('Department and contract end date changed')
    expect(entry!.changes).toEqual([
      { field: 'department', label: 'Department', from: 'Sciences', to: 'Languages' },
      { field: 'contractExpiry', label: 'Contract end date', from: 'Not set', to: '12 Dec 2027' },
    ])
  })

  it('never passes on pay, bank or national ID data, whatever an audit row holds', async () => {
    const pay = { salary: 950_000, basicSalary: '950000', bankAccount: '1002003004', nrbNumber: 'NRB12345', exitReason: 'DISMISSED' }
    audit('e1', 'StaffProfile', 'st1', 'hr.staff_edited', 1, {
      ...changed({ jobTitle: 'Teacher', ...pay }, { jobTitle: 'Bursar', ...pay, salary: 1_200_000 }),
      context: { note: 'salary 1200000', ...pay },
    })
    audit('e2', 'StaffProfile', 'st1', 'hr.salary_updated', 2, changed({ jobTitle: 'x', salary: 1 }, { jobTitle: 'y', salary: 2 }))
    audit('e3', 'StaffProfile', 'st1', 'hr.staff_terminated', 3, changed(
      { status: 'ACTIVE' }, { status: 'TERMINATED', exitReason: 'DISMISSED', exitDate: '2026-03-02' },
    ))

    const { entries } = await list()

    expect(entries.map((entry) => entry.id)).toEqual(['e3', 'e1'])
    expect(entries[0]!.sentence).toBe('Employment ended')
    expect(entries[0]!.changes).toEqual([{ field: 'status', label: 'Employment status', from: 'Active', to: 'Terminated' }])
    expect(entries[1]!.changes.map((change) => change.field)).toEqual(['jobTitle'])
    expect(JSON.stringify(entries)).not.toMatch(/950|1200000|1002003004|NRB12345|DISMISSED|salary/i)
  })

  it('leaves out a value that is not plain text, a number or yes/no', async () => {
    audit('e1', 'StaffProfile', 'st1', 'hr.staff_edited', 1, changed({ jobTitle: 'Teacher' }, { jobTitle: { salary: 5 } }))
    expect((await list()).entries).toEqual([])
  })

  it('leaves out an entry that changed none of the listed fields', async () => {
    audit('e1', 'StaffProfile', 'st1', 'hr.staff_edited', 1, changed({ jobTitle: 'Teacher' }, { jobTitle: 'Teacher' }))
    audit('e2', 'StaffProfile', 'st1', 'hr.staff_compliance_edited', 2, { context: { fieldsChanged: ['tcmLicenceNo'] } })
    expect((await list()).entries).toEqual([])
  })

  it('pages twenty at a time, filling each page even when rows in between have nothing to show', async () => {
    for (let i = 1; i <= 45; i++) {
      audit(`e${String(i).padStart(3, '0')}`, 'StaffProfile', 'st1', 'hr.staff_edited', i, changed({ jobTitle: `T${i - 1}` }, { jobTitle: `T${i}` }))
    }
    // 150 newer rows with nothing to show sit in front of every change.
    for (let i = 0; i < 150; i++) audit(`n${String(i).padStart(3, '0')}`, 'StaffProfile', 'st1', 'hr.staff_edited', 50, changed({}, {}))

    const first = await list()
    const second = await list(first.nextCursor!)
    const third = await list(second.nextCursor!)

    expect(first.entries).toHaveLength(20)
    expect(first.entries[0]!.id).toBe('e045')
    expect(second.entries[0]!.id).toBe('e025')
    expect(third.entries.map((entry) => entry.id)).toEqual(['e005', 'e004', 'e003', 'e002', 'e001'])
    expect(third.nextCursor).toBeNull()
  })

  it('has no next page when the last change exactly fills one', async () => {
    for (let i = 1; i <= 20; i++) audit(`e${i}`, 'StaffProfile', 'st1', 'hr.staff_edited', i, changed({ jobTitle: 'a' }, { jobTitle: 'b' }))
    expect((await list()).nextCursor).toBeNull()
  })

  it('says a staff member when the person who made the change has no staff profile', async () => {
    audit('e1', 'StaffProfile', 'st1', 'hr.staff_edited', 1, changed({ jobTitle: 'a' }, { jobTitle: 'b' }), { actorUid: 'uid-gone', actorRole: 'admin' })
    expect((await list()).entries[0]).toMatchObject({ by: 'A staff member', byRole: 'System Administrator' })
  })
})

describe('the History list of a user account', () => {
  const list = () => history.list({ kind: 'user', id: 'uid-9' })

  it('lists creation, a role change, a suspension and the account being enabled again', async () => {
    audit('e1', 'User', 'uid-9', 'user.created', 1, { after: { role: 'lower_rank', disabled: false, requiresPasswordChange: true } })
    audit('e2', 'User', 'uid-9', 'user.role_changed', 2, changed({ role: 'lower_rank' }, { role: 'high_rank' }))
    audit('e3', 'User', 'uid-9', 'user.suspended', 3, changed({ disabled: false }, { disabled: true }))
    audit('e4', 'User', 'uid-9', 'user.reactivated', 4, changed({ disabled: true }, { disabled: false }))
    audit('e5', 'User', 'uid-9', 'user.claims_updated', 5, changed({ requiresPasswordChange: true }, { requiresPasswordChange: false }),
      { actorUid: 'uid-9', actorRole: 'lower_rank' })

    const { entries } = await list()

    expect(entries.map((entry) => entry.sentence)).toEqual([
      'Must change password changed: Yes → No',
      'Account enabled',
      'Account disabled',
      'Role changed: Lower Rank Staff → High Rank Staff',
      'Account created',
    ])
    expect(entries[0]!.by).toBe('The account holder')
    expect(entries[4]!.changes[0]).toEqual({ field: 'role', label: 'Role', from: null, to: 'Lower Rank Staff' })
  })

  it('still records a repeated action whose old value is no longer known', async () => {
    audit('e1', 'User', 'uid-9', 'user.suspended', 1, changed({ disabled: true }, { disabled: true }))
    audit('e2', 'User', 'uid-9', 'user.role_changed', 2, changed({ role: 'hr' }, { role: 'hr' }))

    const { entries } = await list()

    expect(entries.map((entry) => entry.sentence)).toEqual(['Role set to HR Staff', 'Account disabled'])
    expect(entries[0]!.changes).toEqual([{ field: 'role', label: 'Role', from: null, to: 'HR Staff' }])
  })

  it('includes a student login being switched off and on with the student record, in time order', async () => {
    db.insert('student', { id: 's1', firebaseUid: 'uid-9' })
    audit('e1', 'User', 'uid-9', 'user.created', 1, { after: { role: 'student' } })
    audit('s-off', 'Student', 's1', 'student.auth_synced', 2, { context: { disabled: true } })
    audit('s-fail', 'Student', 's1', 'student.auth_sync_failed', 3, { context: { disabled: false } })
    audit('e2', 'User', 'uid-9', 'user.role_changed', 4, changed({ role: 'student' }, { role: 'academic' }))
    audit('s-on', 'Student', 's1', 'student.auth_synced', 5, { context: { disabled: false } })

    const { entries } = await list()

    expect(entries.map((entry) => [entry.id, entry.sentence])).toEqual([
      ['s-on', "Account enabled to match the student's record"],
      ['e2', 'Role changed: Student → Academic Staff'],
      ['s-off', 'Account disabled because the student left the school'],
      ['e1', 'Account created'],
    ])
  })
})

describe('the History list of an asset', () => {
  const list = () => history.list({ kind: 'asset', id: 'a1' })

  it('lists changes of condition, status and location and nothing else', async () => {
    audit('e1', 'Asset', 'a1', 'asset.create', 1, { after: { name: 'Projector', condition: 'NEW', status: 'IN_STORE', location: null } })
    audit('e2', 'Asset', 'a1', 'asset.update', 2, changed(
      { condition: 'NEW', status: 'IN_STORE', location: null }, { condition: 'NEW', location: 'Lab 2', acquisitionCost: 750_000, supplier: 'Acme' },
    ))
    audit('e3', 'Asset', 'a1', 'asset.markCondition', 3, changed({ condition: 'NEW' }, { condition: 'DAMAGED', notes: 'Cracked lens' }))
    audit('e4', 'Asset', 'a1', 'asset.dispose', 4, changed({ status: 'IN_STORE' }, { status: 'DISPOSED' }))

    const { entries } = await list()

    expect(entries.map((entry) => entry.sentence)).toEqual([
      'Disposed of', 'Condition changed: New → Damaged', 'Location changed: Not set → Lab 2', 'Added to the register',
    ])
    expect(JSON.stringify(entries)).not.toMatch(/750|Acme|Cracked|Projector/)
  })

  it('includes a disposal approved in the fixed-asset register, with no money in it', async () => {
    db.insert('fixedAssetRecord', { id: 'r1', assetId: 'a1' })
    db.insert('fixedAssetDisposal', { id: 'd0', recordId: 'r1', status: 'REJECTED', kind: 'SALE', decidedAt: T(2), decidedByUid: 'uid-head' })
    db.insert('fixedAssetDisposal', { id: 'd1', recordId: 'r1', status: 'APPROVED', kind: 'LOST', decidedAt: T(3), decidedByUid: 'uid-head', proceeds: 4321, reason: 'Stolen' })

    const { entries } = await list()

    expect(entries).toEqual([{
      id: 'd1', at: '2026-03-02T08:03:00.000Z', by: 'Head Teacher', byRole: 'High Rank Staff',
      sentence: 'Recorded as lost in the fixed-asset register',
      changes: [{ field: 'status', label: 'Status', from: null, to: 'Lost' }],
    }])
  })
})
