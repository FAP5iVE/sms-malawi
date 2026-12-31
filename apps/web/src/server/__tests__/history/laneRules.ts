/**
 * apps/web/src/server/__tests__/history/laneRules.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-0.2 (docs/historical-continuity/07-parallel-delivery-contract.md §4 to §6).
 * [PURPOSE]: The rules behind the three guard tests that let the Historical Continuity (HC) and Student 360 (SIS)
 *   lanes be built at the same time. They read the source through the TypeScript parser, so a comment or a string
 *   never counts as an import or a query. Test code only.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export interface SourceFile {
  /** Path from the repository root, with forward slashes. */
  path: string
  text: string
}

const WEB = 'apps/web/src'
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..')

// ─── The source that ships ──────────────────────────────────────────────────

const SKIP_DIRS = new Set(['node_modules', '.next', '__tests__', '__integration__', 'stories'])
const SKIP_FILES = /\.(test|itest|stories)\.tsx?$|\.d\.ts$/

let cached: SourceFile[] | null = null

export function productionFiles(): SourceFile[] {
  if (cached) return cached
  const out: SourceFile[] = []
  const walk = (relative: string) => {
    for (const entry of readdirSync(path.join(REPO, relative), { withFileTypes: true })) {
      const child = `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(child)
      } else if (/\.tsx?$/.test(entry.name) && !SKIP_FILES.test(entry.name)) {
        out.push({ path: child, text: readFileSync(path.join(REPO, child), 'utf8') })
      }
    }
  }
  walk(WEB)
  walk('packages/shared')
  cached = out
  return out
}

const parse = (file: SourceFile) =>
  ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, file.path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)

const lineOf = (source: ts.SourceFile, node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1

function walkNodes(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node)
  node.forEachChild((child) => walkNodes(child, visit))
}

// ─── Ownership (Part 7 §2, §4 and §5.2) ─────────────────────────────────────

const HC_PUBLIC = [`${WEB}/server/services/history`, `${WEB}/components/history`]
const HC_OWNED = [
  ...HC_PUBLIC.map((dir) => `${dir}/`),
  `${WEB}/server/routes/history`,
  'packages/shared/schemas/history',
]
const isHcOwned = (file: string) => HC_OWNED.some((prefix) => file.startsWith(prefix))
const isHcModule = (target: string) => HC_PUBLIC.some((dir) => target === dir || target.startsWith(`${dir}/`))

/** Student 360's new services (its Part 4 §1). */
const SIS_MODULES = new Set([
  'enrollmentService', 'lifecycleService', 'studentClearanceService', 'studentTimelineService', 'student360Service',
  'studentDuplicateService', 'studentAccessService',
  'resultPublication', 'studentIntegrityService', 'studentCaseService', 'retentionReportService',
])
const moduleName = (p: string) => path.posix.basename(p).replace(/\.tsx?$/, '')

/** Files where Student 360 owns part of the code, so an HC import needs a marked line (Part 7 §5.2). */
const SHARED_FILES = new Set([
  `${WEB}/server/services/attendanceService.ts`,
  `${WEB}/server/services/studentService.ts`,
  `${WEB}/server/services/reportCardService.ts`,
  `${WEB}/server/services/transcriptService.ts`,
  `${WEB}/server/routes/exams.ts`,
  `${WEB}/server/routes/parent.ts`,
  `${WEB}/components/exams/StudentResultsView.tsx`,
  `${WEB}/components/students/StudentIdentity.tsx`,
  `${WEB}/components/classes/AttendanceSheet.tsx`,
  `${WEB}/app/(auth)/attendance/page.tsx`,
  `${WEB}/app/(auth)/students/[id]/page.tsx`,
])

// ─── Seams ──────────────────────────────────────────────────────────────────

/** The seam ids named in Part 7 §5.2. */
export const SEAM_IDS = [
  'att-upsert', 'att-range', 'identity', 'reportcard', 'transcript', 'doc-serve', 'ui-versions', 'ui-att', 'ui-identity',
  'support-need', 'comment-seal', 'timeline',
  // Integration tasks INT-3 and INT-6 (Part 7 §7): the two lists Student 360 reads from HC.
  'integrity', 'retention',
] as const
export type SeamId = (typeof SEAM_IDS)[number]

export interface PlacedSeam { id: SeamId; file: string }

/** Add one entry in the same change that writes the `// HC-SEAM:<id>` line. None exist until HC-1. */
export const PLACED_SEAMS: readonly PlacedSeam[] = [
  { id: 'att-range', file: `${WEB}/server/services/attendanceService.ts` },
  { id: 'att-upsert', file: `${WEB}/server/services/attendanceService.ts` },
  { id: 'ui-att', file: `${WEB}/components/classes/AttendanceSheet.tsx` },
  { id: 'identity', file: `${WEB}/server/services/studentService.ts` },
  { id: 'support-need', file: `${WEB}/server/services/studentService.ts` },
  { id: 'ui-identity', file: `${WEB}/app/(auth)/students/[id]/page.tsx` },
  { id: 'timeline', file: `${WEB}/server/services/studentTimelineService.ts` },
  { id: 'comment-seal', file: `${WEB}/server/services/reportCardService.ts` },
  { id: 'reportcard', file: `${WEB}/server/services/reportCardService.ts` },
  { id: 'transcript', file: `${WEB}/server/services/transcriptService.ts` },
  { id: 'doc-serve', file: `${WEB}/server/services/reportCardService.ts` },
  { id: 'ui-versions', file: `${WEB}/components/exams/StudentResultsView.tsx` },
  { id: 'ui-versions', file: `${WEB}/components/students/record/AcademicsTab.tsx` }, // moved by INT-4
  { id: 'integrity', file: `${WEB}/server/services/studentIntegrityService.ts` },
  { id: 'retention', file: `${WEB}/server/services/retentionReportService.ts` },
]

const SEAM_MARKER = /HC-SEAM:([a-z][a-z-]*)/g

export function seamViolations(files: readonly SourceFile[], placed: readonly PlacedSeam[]): string[] {
  const found: Array<{ id: string; file: string; line: number }> = []
  for (const file of files) {
    if (isHcOwned(file.path) || !file.text.includes('HC-SEAM:')) continue
    file.text.split('\n').forEach((text, i) => {
      for (const match of text.matchAll(SEAM_MARKER)) found.push({ id: match[1]!, file: file.path, line: i + 1 })
    })
  }

  const missing = placed
    .filter((seam) => !found.some((f) => f.id === seam.id && f.file === seam.file))
    .map((seam) => `HC-SEAM:${seam.id} is missing from ${seam.file}`)

  const stray = found
    .filter((f) => !placed.some((seam) => seam.id === f.id && seam.file === f.file))
    .map((f) => (SEAM_IDS as readonly string[]).includes(f.id)
      ? `HC-SEAM:${f.id} at ${f.file}:${f.line} is not registered in PLACED_SEAMS`
      : `HC-SEAM:${f.id} at ${f.file}:${f.line} is not a seam named in Part 7 §5.2`)

  return [...missing, ...stray]
}

// ─── Imports between the lanes ──────────────────────────────────────────────

function moduleSpecifiers(source: ts.SourceFile): Array<{ specifier: string; line: number }> {
  const out: Array<{ specifier: string; line: number }> = []
  walkNodes(source, (node) => {
    let literal: ts.Node | undefined
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) literal = node.moduleSpecifier
    else if (ts.isCallExpression(node)) {
      const lazy = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const required = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      if (lazy || required) literal = node.arguments[0]
    }
    if (literal && ts.isStringLiteralLike(literal)) out.push({ specifier: literal.text, line: lineOf(source, literal) })
  })
  return out
}

/** The repository path an import points at, or null for a package. */
function resolveImport(fromFile: string, specifier: string): string | null {
  if (specifier.startsWith('@/')) return `${WEB}/${specifier.slice(2)}`
  if (specifier.startsWith('@shared/')) return `packages/shared/${specifier.slice('@shared/'.length)}`
  if (specifier.startsWith('.')) return path.posix.join(path.posix.dirname(fromFile), specifier)
  return null
}

/** Imports the integration tasks wired on purpose (Part 7 §7): the file, and the one Student 360 module it may use. */
const INTEGRATED_IMPORTS: Readonly<Record<string, string>> = {
  [`${WEB}/server/services/history/ports.ts`]: 'enrollmentService', // INT-5
}

export function crossImportViolations(files: readonly SourceFile[]): string[] {
  const out: string[] = []
  for (const file of files) {
    const hc = isHcOwned(file.path)
    const guarded = !hc && (SHARED_FILES.has(file.path) || SIS_MODULES.has(moduleName(file.path)))
    if (!hc && !guarded) continue

    const lines = file.text.split('\n')
    for (const { specifier, line } of moduleSpecifiers(parse(file))) {
      const target = resolveImport(file.path, specifier)
      if (!target) continue
      if (hc && SIS_MODULES.has(moduleName(target)) && INTEGRATED_IMPORTS[file.path] !== moduleName(target)) {
        out.push(`${file.path}:${line} HC file imports Student 360 module "${specifier}"`)
      } else if (guarded && isHcModule(target) && !lines[line - 1]!.includes('HC-SEAM:')) {
        out.push(`${file.path}:${line} imports HC module "${specifier}" without an HC-SEAM marker`)
      }
    }
  }
  return out
}

// ─── Support-need readers (contract C5) ─────────────────────────────────────

const READ_METHODS = new Set([
  'findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'groupBy', 'aggregate',
])
const RELATION_READ_KEYS = new Set(['where', 'select', 'include', 'orderBy', 'take', 'skip', 'cursor', 'distinct', 'some', 'none', 'every'])
const FILTER_NAMES = new Set(['activeSupportNeedWhere', 'endedAt'])

export interface SupportNeedRead { file: string; line: number }

function mentionsFilter(node: ts.Node): boolean {
  let hit = false
  walkNodes(node, (n) => { if (ts.isIdentifier(n) && FILTER_NAMES.has(n.text)) hit = true })
  return hit
}

/** `prisma.studentSupportNeed.findMany(...)` and friends. */
const isDirectRead = (node: ts.Node) =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  READ_METHODS.has(node.expression.name.text) &&
  ts.isPropertyAccessExpression(node.expression.expression) &&
  node.expression.expression.name.text === 'studentSupportNeed'

/** `include: { supportNeeds: true }`, `supportNeeds: { some: {} }` and friends, read through the student. */
function isRelationRead(node: ts.Node): boolean {
  if (!ts.isPropertyAssignment(node) || !ts.isIdentifier(node.name) || node.name.text !== 'supportNeeds') return false
  const value = node.initializer
  if (value.kind === ts.SyntaxKind.TrueKeyword) return true
  return ts.isObjectLiteralExpression(value) &&
    value.properties.some((p) => p.name !== undefined && ts.isIdentifier(p.name) && RELATION_READ_KEYS.has(p.name.text))
}

export function unfilteredSupportNeedReads(files: readonly SourceFile[]): SupportNeedRead[] {
  const out: SupportNeedRead[] = []
  for (const file of files) {
    if (!/studentSupportNeed|supportNeeds/.test(file.text)) continue
    const source = parse(file)
    walkNodes(source, (node) => {
      if ((isDirectRead(node) || isRelationRead(node)) && !mentionsFilter(node)) {
        out.push({ file: file.path, line: lineOf(source, node) })
      }
    })
  }
  return out
}

/**
 * Readers that may stay unfiltered, by file. HC-1.5 added `endedAt` and filtered every reader, so this is empty and
 * stays empty: the counts must match exactly, and a new unfiltered reader fails.
 */
export const PENDING_READERS: Readonly<Record<string, number>> = {}

/**
 * Readers that must see ended needs as well, on purpose. The retention review (SIS-7.1) counts every need that still
 * holds written details; its second read is the `supportNeeds` column of an application, not this table.
 */
export const ALL_NEEDS_READERS: Readonly<Record<string, number>> = {
  [`${WEB}/server/services/retentionReportService.ts`]: 2,
}

export function pendingReaderViolations(
  found: readonly SupportNeedRead[],
  pending: Readonly<Record<string, number>>,
): string[] {
  const files = new Set([...found.map((f) => f.file), ...Object.keys(pending)])
  return [...files].flatMap((file) => {
    const lines = found.filter((f) => f.file === file).map((f) => f.line)
    const expected = pending[file] ?? 0
    if (lines.length === expected) return []
    const advice = lines.length > expected ? 'Filter new readers with activeSupportNeedWhere.' : 'Reduce PENDING_READERS.'
    return [`${file}: ${lines.length} unfiltered support-need reads (lines ${lines.join(', ') || 'none'}), expected ${expected}. ${advice}`]
  })
}
