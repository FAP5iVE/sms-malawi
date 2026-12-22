// @vitest-environment node
/**
 * Historical Continuity HC-0.2 — every HC line inside a shared function survives (Part 7 §4 rule 7).
 * A red result means "put the seam back", never "delete the test".
 */
import { describe, expect, it } from 'vitest'
import { PLACED_SEAMS, productionFiles, seamViolations, type SourceFile } from './laneRules'

const studentService = 'apps/web/src/server/services/studentService.ts'
const file = (path: string, text: string): SourceFile => ({ path, text })
const identity = [{ id: 'identity', file: studentService }] as const

describe('HC seam markers', () => {
  it('hold in the repository', () => {
    expect(seamViolations(productionFiles(), PLACED_SEAMS)).toEqual([])
  })

  it('are checked against real production files, not an empty list', () => {
    const paths = productionFiles().map((f) => f.path)
    expect(paths).toContain(studentService)
    expect(paths).toContain('packages/shared/types/permissions.ts')
    expect(paths.filter((p) => /__tests__|__integration__|\.test\.|\.itest\./.test(p))).toEqual([])
  })

  it('pass when the registered marker is in its file', () => {
    expect(seamViolations([file(studentService, 'x() // HC-SEAM:identity\n')], identity)).toEqual([])
  })

  it('fail when a registered marker disappears', () => {
    expect(seamViolations([file(studentService, 'x()\n')], identity)).toEqual([
      `HC-SEAM:identity is missing from ${studentService}`,
    ])
  })

  it('fail when the file holding a marker disappears', () => {
    expect(seamViolations([], identity)).toEqual([`HC-SEAM:identity is missing from ${studentService}`])
  })

  it('fail for a marker that was never registered', () => {
    expect(seamViolations([file(studentService, 'a()\nx() // HC-SEAM:identity\n')], [])).toEqual([
      `HC-SEAM:identity at ${studentService}:2 is not registered in PLACED_SEAMS`,
    ])
  })

  it('fail for an id the delivery contract does not name', () => {
    expect(seamViolations([file(studentService, '// HC-SEAM:made-up\n')], [])).toEqual([
      `HC-SEAM:made-up at ${studentService}:1 is not a seam named in Part 7 §5.2`,
    ])
  })

  it('ignore the placeholder spelling used in documentation', () => {
    expect(seamViolations([file(studentService, '// lines are marked HC-SEAM:<id>\n')], [])).toEqual([])
  })
})
