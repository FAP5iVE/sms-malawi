// @vitest-environment node
/**
 * Historical Continuity HC-0.2 — the two lanes do not import each other before an integration task
 * (Part 7 §4 rule 3). The only exception is a line marked `// HC-SEAM:<id>`.
 */
import { describe, expect, it } from 'vitest'
import { crossImportViolations, productionFiles, type SourceFile } from './laneRules'

const svc = 'apps/web/src/server/services'
const file = (path: string, text: string): SourceFile => ({ path, text })
const found = (path: string, text: string) => crossImportViolations([file(path, text)])

describe('lane imports', () => {
  it('hold in the repository', () => {
    expect(crossImportViolations(productionFiles())).toEqual([])
  })

  it('let the placement port use the one module INT-5 gave it, and no other', () => {
    const path = `${svc}/history/ports.ts`
    expect(found(path, `import { x } from '@/server/services/enrollmentService'\n`)).toEqual([])
    expect(found(path, `import { x } from '@/server/services/lifecycleService'\n`)).toHaveLength(1)
  })

  it('fail when an HC service imports a Student 360 module', () => {
    const path = `${svc}/history/retention.ts`
    expect(found(path, `import { x } from '@/server/services/enrollmentService'\n`)).toEqual([
      `${path}:1 HC file imports Student 360 module "@/server/services/enrollmentService"`,
    ])
  })

  it('fail when an HC component imports a Student 360 module by a relative path', () => {
    const path = 'apps/web/src/components/history/List.tsx'
    expect(found(path, `import { x } from '../../server/services/studentTimelineService'\n`)).toHaveLength(1)
  })

  it('fail when a shared function file imports HC code on an unmarked line', () => {
    const path = `${svc}/studentService.ts`
    expect(found(path, `import { captureInTx } from './history/identityHistory'\n`)).toEqual([
      `${path}:1 imports HC module "./history/identityHistory" without an HC-SEAM marker`,
    ])
  })

  it('allow that same import when the line is marked', () => {
    const line = `import { captureInTx } from './history/identityHistory' // HC-SEAM:identity\n`
    expect(found(`${svc}/studentService.ts`, line)).toEqual([])
  })

  it('accept the marker on the closing line of a multi-line import', () => {
    const text = `import {\n  a,\n  b,\n} from '@/server/services/history/x' // HC-SEAM:identity\n`
    expect(found(`${svc}/studentService.ts`, text)).toEqual([])
  })

  it('fail when a Student 360 service loads an HC component lazily', () => {
    expect(found(`${svc}/student360Service.ts`, `const m = import('@/components/history/List')\n`)).toHaveLength(1)
  })

  it('leave HC-owned services free to use HC code', () => {
    expect(found(`${svc}/gradeService.ts`, `import { x } from '@/server/services/history/policy'\n`)).toEqual([])
  })

  it('ignore a commented-out import', () => {
    expect(found(`${svc}/history/ports.ts`, `// import { x } from '@/server/services/enrollmentService'\n`)).toEqual([])
  })
})
