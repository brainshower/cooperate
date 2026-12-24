import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readArtifacts, makeReport, checkCeilings } from './profile/telemetryReport.mjs'
import { writeJson } from './profile/artifacts.mjs'
export function main(dir = process.argv[2]) {
  if (!dir) throw new Error('Usage: node scripts/e2e-telemetry-report.mjs <dir>')
  const { artifacts, warnings } = readArtifacts(dir, 'telemetry')
  const report = makeReport(artifacts)
  console.table(report.rows.map(({ environment: _environment, file: _file, ...row }) => row))
  for (const warning of warnings) console.warn(warning)
  writeJson(path.join(dir, 'summary.json'), { ...report, warnings })
  writeFileSync(path.join(dir, 'summary.md'), report.markdown + '\n## Incomplete input\n\n' + (warnings.join('\n\n') || 'None.') + '\n')
  if (process.env.CATE_E2E_TELEMETRY_GUARD === '1') {
    const ceilings = JSON.parse(readFileSync(process.env.CATE_E2E_TELEMETRY_CEILINGS ?? fileURLToPath(new URL('./profile/ceilings.json', import.meta.url)), 'utf8'))
    const failures = checkCeilings(report.rows, ceilings)
    failures.forEach(f => console.error(f))
    if (failures.length) process.exitCode = 1
  }
  return report
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
