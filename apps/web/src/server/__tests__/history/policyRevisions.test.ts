// @vitest-environment node
/**
 * Historical Continuity HC-1.3 — history of the grading scale, promotion rules and continuous-assessment settings:
 * a change makes one revision and one audit row, an identical re-save makes neither.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface ScaleRow {
  id: string; examType: string; grade: string; minPercent: number; maxPercent: number
  pass: boolean; label: string | null; displayOrder: number; isActive: boolean; updatedByUid: string | null
}
interface Revision {
  id: string; kind: string; payload: unknown; contentHash: string
  reason: string | null; createdByUid: string | null; createdAt: Date
}

const state = vi.hoisted(() => ({
  scales: [] as unknown[],
  settings: new Map<string, unknown>(),
  revisions: [] as unknown[],
  audit: [] as Array<Record<string, unknown>>,
  events: [] as string[],
  invalidated: [] as string[],
  failAudit: false,
}))

vi.mock('@/lib/prisma', () => {
  const scales = () => state.scales as ScaleRow[]
  const revisions = () => state.revisions as Revision[]
  const prisma = {
    gradingScale: {
      findMany: async (args?: { where?: { examType?: { in: string[] } } }) => {
        state.events.push('read:scales')
        const types = args?.where?.examType?.in
        return structuredClone(scales().filter((r) => !types || types.includes(r.examType)))
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<ScaleRow> }) =>
        Object.assign(scales().find((r) => r.id === where.id)!, data),
      upsert: async ({ where, create, update }: {
        where: { examType_grade: { examType: string; grade: string } }
        create: Partial<ScaleRow>; update: Partial<ScaleRow>
      }) => {
        const found = scales().find((r) => r.examType === where.examType_grade.examType && r.grade === where.examType_grade.grade)
        if (found) return Object.assign(found, update)
        const row = { id: `n${scales().length}`, label: null, isActive: true, updatedByUid: null, ...create }
        state.scales.push(row)
        return row
      },
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        state.scales = scales().filter((r) => !where.id.in.includes(r.id))
        return { count: where.id.in.length }
      },
    },
    systemSettings: {
      findMany: async ({ where }: { where: { key: { in: string[] } } }) =>
        where.key.in.filter((k) => state.settings.has(k)).map((key) => ({ key, value: state.settings.get(key) })),
      upsert: async ({ where, update }: { where: { key: string }; update: { value: unknown } }) => {
        state.settings.set(where.key, update.value)
        return {}
      },
    },
    academicPolicyRevision: {
      findFirst: async ({ where }: { where: { kind: string } }) =>
        revisions().filter((r) => r.kind === where.kind).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null,
      findMany: async ({ where, take }: { where: { kind: string }; take?: number }) =>
        revisions().filter((r) => r.kind === where.kind).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, take),
      create: async ({ data }: { data: Omit<Revision, 'id'> }) => {
        const row = { id: `rev${revisions().length + 1}`, ...structuredClone(data) }
        state.revisions.push(row)
        return row
      },
      count: async () => revisions().length,
    },
    staffProfile: {
      findMany: async () => [{ uid: 'u1', firstName: 'Grace', lastName: 'Banda' }],
    },
    academicTerm: { count: async () => 0 },
    attendanceCorrection: { count: async () => 0 },
    termResultRevision: { count: async () => 0, findMany: async () => [] },
    studentDocument: { count: async () => 0, findMany: async () => [] },
    studentIdentityRevision: { count: async () => 0 },
    studentSupportNeed: { count: async () => 0 },
    $queryRaw: async () => { state.events.push('lock'); return [{ held: 1 }] },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const snapshot = structuredClone({ scales: state.scales, settings: state.settings, revisions: state.revisions })
      try {
        return await fn(prisma)
      } catch (err) {
        Object.assign(state, snapshot)
        throw err
      }
    },
  }
  return { prisma }
})

vi.mock('@/server/services/auditService', () => ({
  log: async (entry: Record<string, unknown>, db: unknown) => {
    if (state.failAudit) throw new Error('audit down')
    if (!db) throw new Error('audit row must be written inside the transaction')
    state.audit.push(entry)
  },
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { DEFAULT_GRADING_SCALES, resetToDefaults, updateGradeScales } from '@/server/services/gradeService'
import { listPolicyRevisions, saveExamPolicy } from '@/server/services/history/policyRevisions'
import { canonicalJson, contentHash } from '@/server/services/history/canonical'
import { retentionContribution } from '@/server/services/history/retention'
import { prisma } from '@/lib/prisma'
import { SETTING_KEYS } from '@shared/types/settings'

const actor = { uid: 'u1', role: 'admin' }
const scaleRows = () => state.scales as ScaleRow[]
const revisions = () => state.revisions as Revision[]
const scale = (examType: string, grade: string) => scaleRows().find((r) => r.examType === examType && r.grade === grade)!
const edit = (examType: string, grade: string, to: Partial<ScaleRow>) => {
  const r = scale(examType, grade)
  const current = { minPercent: r.minPercent, maxPercent: r.maxPercent, pass: r.pass, label: r.label }
  return { id: r.id, ...current, ...to, expected: current }
}

beforeEach(() => {
  state.scales = DEFAULT_GRADING_SCALES.map((s, i) => ({ id: `g${i}`, isActive: true, updatedByUid: null, ...s }))
  state.settings = new Map()
  state.revisions = []
  state.audit = []
  state.events = []
  state.failAudit = false
})

describe('canonical content hash', () => {
  it('ignores the order of object keys and nothing else', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: null }] })).toBe('{"a":[{"c":null,"d":2}],"b":1}')
    expect(contentHash({ a: 1, b: 2 })).toBe(contentHash({ b: 2, a: 1 }))
    expect(contentHash([1, 2])).not.toBe(contentHash([2, 1]))
    expect(contentHash({ a: 1 })).toMatch(/^[0-9a-f]{64}$/)
    // A date is written as its ISO text, not as an empty object.
    expect(canonicalJson({ at: new Date('2026-01-02T00:00:00.000Z') })).toBe('{"at":"2026-01-02T00:00:00.000Z"}')
  })
})

describe('grading scale history', () => {
  it('records nothing when the same values are saved again', async () => {
    const changed = await updateGradeScales([edit('MSCE', '1', {})], { actor })

    expect(changed).toBe(false)
    expect(revisions()).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('keeps the scale in use before the first recorded change, then the new one', async () => {
    const before = scale('MSCE', '1').minPercent
    await updateGradeScales([edit('MSCE', '1', { minPercent: before - 5 })], { actor, reason: 'Board decision' })

    expect(revisions()).toHaveLength(2)
    const [was, now] = revisions()
    expect(was).toMatchObject({ kind: 'GRADING_SCALE', createdByUid: null, reason: null })
    expect(now).toMatchObject({ kind: 'GRADING_SCALE', createdByUid: 'u1', reason: 'Board decision' })
    expect(now!.createdAt.getTime()).toBeGreaterThan(was!.createdAt.getTime())
    expect(was!.contentHash).not.toBe(now!.contentHash)
    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]).toMatchObject({
      action: 'grading_scale.updated', entityType: 'AcademicPolicy', entityId: 'GRADING_SCALE', actorUid: 'u1', actorRole: 'admin',
      metadata: {
        context: { revisionId: now!.id, reason: 'Board decision' },
        changes: [{ field: 'MANEB MSCE (Form 4) grade 1 lowest mark', oldValue: `${before}%`, newValue: `${before - 5}%` }],
      },
    })
  })

  it('makes exactly one revision and one audit row for each later change, however many rows it touches', async () => {
    await updateGradeScales([edit('MSCE', '1', { minPercent: 70 })], { actor })
    state.audit = []
    await updateGradeScales([edit('MSCE', '2', { minPercent: 60 }), edit('JCE', 'A', { minPercent: 72 })], { actor })

    expect(revisions()).toHaveLength(3)
    expect(state.audit).toHaveLength(1)
    expect(scale('JCE', 'A')).toMatchObject({ minPercent: 72, updatedByUid: 'u1' })
  })

  it('records what was really in use when it was changed outside this screen', async () => {
    await updateGradeScales([edit('MSCE', '1', { minPercent: 70 })], { actor })
    scale('MSCE', '1').minPercent = 65 // a direct database fix
    await updateGradeScales([edit('MSCE', '1', { minPercent: 68 })], { actor })

    expect(revisions()).toHaveLength(4)
    expect(revisions()[2]).toMatchObject({ createdByUid: null })
  })

  it('takes the lock before it reads the scale it compares against', async () => {
    await updateGradeScales([edit('MSCE', '1', { minPercent: 70 })], { actor })

    expect(state.events[0]).toBe('lock')
  })

  it('refuses to overwrite a value someone else changed meanwhile', async () => {
    const stale = edit('MSCE', '1', { minPercent: 70 })
    scale('MSCE', '1').minPercent = 66

    await expect(updateGradeScales([stale], { actor })).rejects.toMatchObject({ status: 409 })
    expect(scale('MSCE', '1').minPercent).toBe(66)
    expect(revisions()).toHaveLength(0)
  })

  it('refuses a row that no longer exists', async () => {
    const gone = { ...edit('MSCE', '1', { minPercent: 70 }), id: 'nope' }

    await expect(updateGradeScales([gone], { actor })).rejects.toMatchObject({ status: 409 })
  })

  it('saves nothing when the audit row cannot be written', async () => {
    state.failAudit = true

    await expect(updateGradeScales([edit('MSCE', '1', { minPercent: 40 })], { actor })).rejects.toThrow('audit down')
    expect(revisions()).toHaveLength(0)
    expect(scale('MSCE', '1').minPercent).not.toBe(40)
  })

  it('records a reset, including a retired grade it removes', async () => {
    state.scales.push({ id: 'old', examType: 'JCE', grade: 'E', minPercent: 1, maxPercent: 2, pass: true, label: 'Old', displayOrder: 9, isActive: true, updatedByUid: null })

    await resetToDefaults({ actor, reason: 'Back to MANEB' })

    expect(scaleRows().some((r) => r.grade === 'E' && r.examType === 'JCE')).toBe(false)
    expect(revisions()).toHaveLength(2)
    expect(JSON.stringify(revisions()[0]!.payload)).toContain('"Old"')
    expect(state.audit).toEqual([expect.objectContaining({ action: 'grading_scale.reset' })])
  })

  it('records nothing for a reset when the scale already is the default', async () => {
    await resetToDefaults({ actor })

    expect(revisions()).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })
})

describe('promotion rules and continuous assessment history', () => {
  const promotion = (min: number, passes: number) => [
    { key: SETTING_KEYS.PROMOTION_MIN_AVERAGE, value: min },
    { key: SETTING_KEYS.PROMOTION_REQUIRED_PASSES, value: passes },
  ]

  it('records nothing when the defaults are saved unchanged', async () => {
    await saveExamPolicy([
      ...promotion(35, 5),
      { key: SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED, value: false },
    ], { actor })

    expect(state.settings.get(SETTING_KEYS.PROMOTION_MIN_AVERAGE)).toBe(35)
    expect(revisions()).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('records only the kind that changed', async () => {
    await saveExamPolicy([...promotion(40, 5), { key: SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED, value: false }], { actor, reason: 'New rule' })

    expect(revisions().map((r) => r.kind)).toEqual(['PROMOTION_RULES', 'PROMOTION_RULES'])
    expect(revisions()[1]).toMatchObject({ payload: { minAverage: 40, requiredPasses: 5 }, reason: 'New rule' })
    expect(state.audit).toEqual([expect.objectContaining({ action: 'promotion_rules.updated', entityId: 'PROMOTION_RULES' })])
  })

  it('records continuous assessment separately', async () => {
    await saveExamPolicy([
      { key: SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED, value: true },
      { key: SETTING_KEYS.EXAM_CA_COUNT, value: 2 },
      { key: SETTING_KEYS.EXAM_CA_WEIGHTS, value: [20, 10] },
    ], { actor })

    expect(revisions()[1]).toMatchObject({ kind: 'CA_CONFIG', payload: { enabled: true, count: 2, weights: [20, 10] } })
    expect(state.audit).toEqual([expect.objectContaining({ action: 'ca_config.updated' })])
  })

  it('saves no setting when one value is invalid', async () => {
    await expect(saveExamPolicy(promotion(40, -1), { actor })).rejects.toMatchObject({ status: 400 })
    expect(state.settings.size).toBe(0)
    expect(revisions()).toHaveLength(0)
  })
})

describe('reading the history', () => {
  it('lists newest first with who, why and what changed', async () => {
    await updateGradeScales([edit('MSCE', '1', { minPercent: 70 })], { actor, reason: 'Board decision' })

    const [latest, first] = await listPolicyRevisions('GRADING_SCALE')

    expect(latest).toMatchObject({ byName: 'Grace Banda', reason: 'Board decision' })
    expect(latest!.changes).toEqual([expect.stringMatching(/grade 1 lowest mark: \d+% to 70%$/)])
    expect(first).toMatchObject({ byName: null, reason: null, changes: [] })
    expect(first!.sections[0]!.lines.length).toBeGreaterThan(0)
  })

  it('counts the revisions for the retention review', async () => {
    await updateGradeScales([edit('MSCE', '1', { minPercent: 70 })], { actor })

    const rows = await retentionContribution(prisma as never)

    expect(rows).toContainEqual({ table: 'academic_policy_revisions', rule: 'school configuration: kept', eligibleCount: 0, totalCount: 2 })
  })
})
