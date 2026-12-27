#!/usr/bin/env node
// =============================================================================
// i18n backlog meter. Counts hardcoded user-visible text and compares it with
// the recorded ceilings:
//
//   - `i18next/no-literal-string` (JSX text in the renderer), per folder, in
//     scripts/eslint-rules/i18n-literal-ceilings.json;
//   - `messages/no-hardcoded-message` (messages made in main-process, shared,
//     CLI, preload and agent-extension code, and renderer .ts helpers), per
//     file, in scripts/eslint-rules/i18n-message-ceilings.json. A file not listed
//     there has a ceiling of 0, so a new file starts clean.
//
//   node scripts/i18n-literal-ceilings.mjs            check: fail if a folder or file is above its ceiling
//   node scripts/i18n-literal-ceilings.mjs --update   record the current counts as the new ceilings
//
// A ceiling only ever goes down: migrate strings, then --update.
// =============================================================================

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ceilingsEslint, LITERAL_RULE, MESSAGE_RULE } from './i18nCeilingsLint.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const update = process.argv.includes('--update')

/** src/renderer/<folder> or src/agent/renderer[/<folder>]. */
function folderOf(file) {
  const parts = path.relative(root, path.dirname(file)).split(path.sep)
  return parts.slice(0, parts[1] === 'agent' ? 4 : 3).join('/')
}
const fileOf = (file) => path.relative(root, file).split(path.sep).join('/')

const METERS = [
  { rule: LITERAL_RULE, file: 'i18n-literal-ceilings.json', group: 'folders', keyOf: folderOf,
    lint: ['src/renderer', 'src/agent/renderer'] },
  { rule: MESSAGE_RULE, file: 'i18n-message-ceilings.json', group: 'files', keyOf: fileOf,
    lint: ['src/main', 'src/shared', 'src/cli', 'src/preload', 'src/runtime', 'src/skills/main', 'src/agent', 'src/renderer'] },
]

const eslint = ceilingsEslint(root)
const results = await eslint.lintFiles([...new Set(METERS.flatMap((meter) => meter.lint))])

let failed = false
for (const meter of METERS) {
  const ceilingsPath = path.join(root, 'scripts', 'eslint-rules', meter.file)
  const counts = {}
  for (const result of results) {
    const n = result.messages.filter((message) => message.ruleId === meter.rule).length
    if (n) counts[meter.keyOf(result.filePath)] = (counts[meter.keyOf(result.filePath)] ?? 0) + n
  }
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
  const total = Object.values(sorted).reduce((sum, n) => sum + n, 0)
  console.log(`${meter.rule} (per ${meter.group === 'files' ? 'file' : 'folder'})`)
  if (update) {
    // The renderer meter keeps its folders listed at 0; the message meter lists only files above 0.
    const previous = meter.group === 'folders' ? JSON.parse(readFileSync(ceilingsPath, 'utf8')).folders : {}
    const recorded = { ...Object.fromEntries(Object.keys(previous).map((key) => [key, 0])), ...sorted }
    const ordered = Object.fromEntries(Object.entries(recorded).sort(([a], [b]) => a.localeCompare(b)))
    writeFileSync(ceilingsPath, JSON.stringify({ rule: meter.rule, total, [meter.group]: ordered }, null, 2) + '\n')
    console.log(`  recorded ceilings for ${Object.keys(ordered).length} ${meter.group}, ${total} warnings in total`)
    continue
  }
  const ceilings = JSON.parse(readFileSync(ceilingsPath, 'utf8'))[meter.group]
  const over = Object.entries(sorted).filter(([key, n]) => n > (ceilings[key] ?? 0))
  if (meter.group === 'folders') {
    for (const [key, n] of Object.entries(sorted)) console.log(`${String(n).padStart(5)} / ${String(ceilings[key] ?? 0).padStart(5)}  ${key}`)
  }
  console.log(`${String(total).padStart(5)} total; ${over.length} ${meter.group === 'files' ? 'file' : 'folder'}(s) above their ceiling`)
  for (const [key, n] of over) console.error(`above ceiling: ${key} has ${n}, ceiling ${ceilings[key] ?? 0}`)
  if (over.length) failed = true
}
if (failed) process.exit(1)
