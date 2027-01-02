/**
 * apps/web/src/server/services/history/policyDescriptions.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.3.
 * [PURPOSE]: The shape of each kind of academic policy that history keeps, and the plain words for it: what a saved
 *   version says, and what differs between two versions. Pure functions; no database.
 */
import 'server-only'
import { EXAM_TYPE_LABELS, type ExamTypeKey } from '@shared/constants/exams'
import type { PolicyKind, PolicySection } from '@shared/schemas/history'

export interface ScalePolicyRow {
  examType: string
  grade: string
  minPercent: number
  maxPercent: number
  pass: boolean
  label: string | null
  displayOrder: number
  isActive: boolean
}
export interface PromotionPolicy { minAverage: number; requiredPasses: number }
export interface CaPolicy { enabled: boolean; count: number; weights: number[] }

export interface PolicyPayloads {
  GRADING_SCALE: ScalePolicyRow[]
  PROMOTION_RULES: PromotionPolicy
  CA_CONFIG: CaPolicy
}

export interface PolicyChange { field: string; oldValue: string; newValue: string }

type Fields = Array<[label: string, value: string]>

const percent = (n: number) => `${n}%`
const scaleName = (examType: string) => EXAM_TYPE_LABELS[examType as ExamTypeKey] ?? examType

const scaleFields = (row: ScalePolicyRow): Fields => [
  ['lowest mark', percent(row.minPercent)],
  ['highest mark', percent(row.maxPercent)],
  ['result', row.pass ? 'pass' : 'fail'],
  ['label', row.label || 'none'],
  ['in use', row.isActive ? 'yes' : 'no'],
]

const promotionFields = (policy: PromotionPolicy): Fields => [
  ['Minimum average', percent(policy.minAverage)],
  ['Passes required', String(policy.requiredPasses)],
]

const caFields = (policy: CaPolicy): Fields => [
  ['Continuous assessment', policy.enabled ? 'on' : 'off'],
  ['Assessments per term', String(policy.count)],
  ['Weight of each', policy.weights.map(percent).join(', ')],
]

const settingsFields = <K extends PolicyKind>(kind: K, payload: PolicyPayloads[K]): Fields =>
  kind === 'PROMOTION_RULES' ? promotionFields(payload as PromotionPolicy) : caFields(payload as CaPolicy)

const fieldChanges = (before: Fields, after: Fields, prefix = ''): PolicyChange[] =>
  after.flatMap(([label, newValue], i) => {
    const oldValue = before[i]![1]
    return oldValue === newValue ? [] : [{ field: `${prefix}${label}`, oldValue, newValue }]
  })

export function policyChanges<K extends PolicyKind>(kind: K, before: PolicyPayloads[K], after: PolicyPayloads[K]): PolicyChange[] {
  if (kind !== 'GRADING_SCALE') return fieldChanges(settingsFields(kind, before), settingsFields(kind, after))

  const key = (row: ScalePolicyRow) => `${row.examType}:${row.grade}`
  const name = (row: ScalePolicyRow) => `${scaleName(row.examType)} grade ${row.grade}`
  const was = new Map((before as ScalePolicyRow[]).map((row) => [key(row), row]))
  const now = new Set((after as ScalePolicyRow[]).map(key))
  return [
    ...(after as ScalePolicyRow[]).flatMap((row) => {
      const old = was.get(key(row))
      return old ? fieldChanges(scaleFields(old), scaleFields(row), `${name(row)} `) : [{ field: name(row), oldValue: 'not on the scale', newValue: 'added' }]
    }),
    ...(before as ScalePolicyRow[]).filter((row) => !now.has(key(row))).map((row) => ({ field: name(row), oldValue: 'on the scale', newValue: 'removed' })),
  ]
}

/** The whole of one saved version, grouped the way the screen shows it. */
export function policySections<K extends PolicyKind>(kind: K, payload: PolicyPayloads[K]): PolicySection[] {
  if (kind !== 'GRADING_SCALE') {
    return [{
      title: kind === 'PROMOTION_RULES' ? 'Promotion rules' : 'Continuous assessment',
      lines: settingsFields(kind, payload).map(([label, value]) => `${label}: ${value}`),
    }]
  }
  const rows = payload as ScalePolicyRow[]
  return [...new Set(rows.map((row) => row.examType))].map((examType) => ({
    title: scaleName(examType),
    lines: rows.filter((row) => row.examType === examType).map((row) =>
      `Grade ${row.grade}: ${row.minPercent}% to ${row.maxPercent}%, ${row.pass ? 'pass' : 'fail'}${row.label ? `, ${row.label}` : ''}`),
  }))
}
