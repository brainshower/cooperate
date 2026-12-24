#!/usr/bin/env node
// Usage: node scripts/e2e-draft-requirements.mjs <status selection>
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { draftStatusRows } from './e2e-requirements.mjs'

const args = process.argv.slice(2)
if (args.some((arg) => ['--fix', '--table', '--verbose'].includes(arg))) {
  console.error('Select tests using the status selectors. This command emits draft JSON and writes no spec files.')
  process.exit(2)
}
const statusPath = fileURLToPath(new URL('./e2e-status.mjs', import.meta.url))
const result = spawnSync(process.execPath, [statusPath, ...args, '--context', '--no-types'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
if (result.error || result.status > 1 || result.signal) {
  console.error(result.error?.message ?? result.stderr ?? result.signal)
  process.exit(result.status || 3)
}
const records = result.stdout.trim().split('\n').map(JSON.parse)
for (const draft of draftStatusRows(records)) console.log(JSON.stringify(draft))
