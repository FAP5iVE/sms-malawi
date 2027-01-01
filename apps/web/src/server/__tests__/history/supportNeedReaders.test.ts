// @vitest-environment node
/**
 * Historical Continuity HC-0.2 — contract C5 (Part 7 §6). Once support needs are ended instead of deleted
 * (HC-1.5), every reader must leave ended needs out. A reader passes when its query uses
 * `activeSupportNeedWhere` or mentions `endedAt`.
 */
import { describe, expect, it } from 'vitest'
import {
  ALL_NEEDS_READERS, PENDING_READERS, pendingReaderViolations, productionFiles, unfilteredSupportNeedReads, type SourceFile,
} from './laneRules'

const path = 'apps/web/src/server/services/careService.ts'
const file = (text: string): SourceFile => ({ path, text })
const reads = (text: string) => unfilteredSupportNeedReads([file(text)])

describe('support-need readers', () => {
  it('in the repository all leave ended needs out', () => {
    const expected = { ...PENDING_READERS, ...ALL_NEEDS_READERS }
    expect(pendingReaderViolations(unfilteredSupportNeedReads(productionFiles()), expected)).toEqual([])
  })

  it.each(['findMany', 'findFirst', 'findUnique', 'count', 'groupBy', 'aggregate'])('flag an unfiltered %s', (method) => {
    expect(reads(`\nawait prisma.studentSupportNeed.${method}({ where: { studentId } })\n`)).toEqual([{ file: path, line: 2 }])
  })

  it('flag a read through a transaction client with no arguments', () => {
    expect(reads(`await tx.studentSupportNeed.findMany()\n`)).toHaveLength(1)
  })

  it.each([
    `await prisma.student.findUnique({ where: { id }, include: { supportNeeds: true } })`,
    `await prisma.student.findUnique({ where: { id }, select: { supportNeeds: { orderBy: { createdAt: 'asc' } } } })`,
    `await prisma.student.count({ where: { supportNeeds: { some: {} } } })`,
  ])('flag a read through the student relation: %s', (query) => {
    expect(reads(query)).toHaveLength(1)
  })

  it.each([
    `await prisma.studentSupportNeed.findMany({ where: { ...activeSupportNeedWhere, studentId } })`,
    `await prisma.studentSupportNeed.findMany({ where: { studentId, endedAt: null } })`,
    `await prisma.student.findUnique({ select: { supportNeeds: { where: activeSupportNeedWhere } } })`,
    `await prisma.student.count({ where: { supportNeeds: { some: { endedAt: null } } } })`,
  ])('pass a filtered read: %s', (query) => {
    expect(reads(query)).toEqual([])
  })

  it('do not accept endedAt in a comment as a filter', () => {
    expect(reads(`await prisma.studentSupportNeed.findMany({ /* endedAt */ where: { studentId } })`)).toHaveLength(1)
  })

  it.each([
    `await prisma.student.create({ data: { supportNeeds: { create: rows } } })`,
    `const schema = z.object({ supportNeeds: z.array(item) })`,
    `const out = { supportNeeds: row.supportNeeds.map(toApi) }`,
    `await prisma.studentSupportNeed.create({ data })`,
  ])('ignore writes, schemas and mapping: %s', (code) => {
    expect(reads(code)).toEqual([])
  })

  it('fail when a listed file gains another unfiltered reader, naming the lines', () => {
    const found = [{ file: path, line: 3 }, { file: path, line: 9 }]
    expect(pendingReaderViolations(found, { [path]: 1 })).toEqual([
      `${path}: 2 unfiltered support-need reads (lines 3, 9), expected 1. Filter new readers with activeSupportNeedWhere.`,
    ])
  })

  it('fail when a listed reader has been fixed but the list was not reduced', () => {
    expect(pendingReaderViolations([], { [path]: 1 })).toEqual([
      `${path}: 0 unfiltered support-need reads (lines none), expected 1. Reduce PENDING_READERS.`,
    ])
  })
})
