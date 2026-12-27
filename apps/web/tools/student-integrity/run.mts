/**
 * apps/web/tools/student-integrity/run.mts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 plan SIS-0.1 (Part 4 §12): a command-line entry point for
 *   the same checks the Data checks page runs. Read only. Prints counts and ids,
 *   never names, so the output can be pasted into a log.
 *
 * [RUN]  DATABASE_URL=… pnpm --filter web students:integrity
 *        Exits with code 1 when a high-priority check finds anything.
 */
import { runIntegrityReport } from '../../src/server/services/studentIntegrityService'

const report = await runIntegrityReport()

console.log(`Student integrity report, ${report.generatedAt}, academic year ${report.academicYear}`)
for (const check of report.checks) {
  const count = check.unavailable ? '  n/a' : String(check.count).padStart(5)
  console.log(`${check.code}  ${check.severity.padEnd(6)}  ${count}  ${check.description}`)
  for (const sample of check.samples) console.log(`         ${sample.entity} ${sample.id}`)
}

process.exit(report.checks.some((c) => c.severity === 'high' && c.count > 0) ? 1 : 0)
