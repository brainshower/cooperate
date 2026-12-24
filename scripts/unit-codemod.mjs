#!/usr/bin/env node
// =============================================================================
// unit-codemod — the unit-test fixes a script can make that ESLint's own fixers don't.
//
// 1. A colon after a title's case ID becomes a space (the `unit/case-id` fixer, run alone).
// 2. The header's plan line: the standard `// Test Plan: <key> §<section>` line, written
//    from the plan cases the file's IDs resolve to (unitPlans.mjs). It is written only when
//    every ID resolves on positive evidence; an old-style line is replaced only when it holds
//    nothing but the citation. Everything else is reported for the reviewer.
//
// Usage (from cate/): node scripts/unit-codemod.mjs <test file>… | --all [--write]
//   Prints one JSON line per file it would change or can't, then a summary; --write applies.
//   --all: every file the unit-test lint covers (the engine suites stay out until plan B.4).
// The header part needs the private Test Plans; without them only the colons.
// Design: the Unit Test Review Plan §8.1 (A.5).
// =============================================================================

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import { listPlans, loadPlanKeys, reviewPaths } from './e2e-trace-check.mjs'
import { caseIndex, headerPathKeys, planLine, resolveCase, withPlanLine } from './unitPlans.mjs'
import { headerPlanKeys, testCarriers } from './unitStatus.mjs'

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DOCS = reviewPaths?.development
const USAGE = 'usage: node scripts/unit-codemod.mjs <test file>… | --all [--write]'

const args = process.argv.slice(2)
const write = args.includes('--write')
const all = args.includes('--all')
const named = args.filter((arg) => !arg.startsWith('--'))
if ((all ? named.length > 0 : named.length === 0) || args.some((arg) => arg.startsWith('--') && !['--write', '--all'].includes(arg))) {
  console.error(USAGE)
  process.exit(2)
}

const relative = (file) => path.relative(APP_ROOT, path.resolve(APP_ROOT, file)).split(path.sep).join('/')
const eslint = new ESLint({ cwd: APP_ROOT, fix: true, ruleFilter: ({ ruleId }) => ruleId === 'unit/case-id' })

async function inScope(file) {
  const config = await eslint.calculateConfigForFile(path.join(APP_ROOT, file))
  return Boolean(config?.rules?.['unit/case-id'] && config.rules['unit/case-id'][0] !== 0)
}

let files = named.map(relative)
if (all) {
  const tracked = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx', '*.test.mjs', '*.itest.ts'], { cwd: APP_ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
  files = []
  for (const file of tracked) if (await inScope(file)) files.push(file)
}

const privateDocs = DOCS && existsSync(DOCS)
const plans = privateDocs ? loadPlanKeys(listPlans()) ?? new Map() : new Map()
const index = caseIndex(new Map([...plans].map(([key, file]) => [key, readFileSync(String(file), 'utf8')])))

/** The header edit for a file: { source, action } or { problem }, plus the IDs that didn't resolve. */
function header(source, file) {
  const headerKeys = [...new Set([...headerPlanKeys(source), ...headerPathKeys(source, plans)])]
  const ids = [...new Set(testCarriers(source, file).flatMap((carrier) => [carrier.id, ...carrier.covers]).filter(Boolean))]
  if (ids.length === 0) return { source, action: 'none', unresolved: [] }
  const resolved = []
  const unresolved = []
  for (const id of ids) {
    const found = resolveCase(id, file, index, { headerKeys })
    if (found.key) resolved.push(found)
    else unresolved.push({ id, ...found })
  }
  if (unresolved.some((entry) => entry.candidates)) return { problem: 'some IDs could match several plans: pick the plan by hand', unresolved }
  if (resolved.length === 0) return { problem: 'no ID is in a Test Plan', unresolved }
  return { ...withPlanLine(source, planLine(resolved)), unresolved }
}

const summary = { files: files.length, colons: 0, insert: 0, replace: 0, same: 0, none: 0, problems: 0, unresolvedIds: 0, written: 0 }
for (const file of files) {
  const original = readFileSync(path.join(APP_ROOT, file), 'utf8')
  const head = privateDocs ? header(original, file) : { source: original, action: 'none', unresolved: [] }
  const base = head.source ?? original
  const [result] = await eslint.lintText(base, { filePath: path.join(APP_ROOT, file) })
  const output = result.output ?? base
  const colons = result.output ? (base.match(/(['"`])T-[UI]-\S+?:/g) ?? []).length - (output.match(/(['"`])T-[UI]-\S+?:/g) ?? []).length : 0
  summary.colons += colons
  summary.unresolvedIds += head.unresolved.length
  if (head.problem) summary.problems++
  else summary[head.action]++
  const changed = output !== original
  if (changed || head.problem || head.unresolved.length > 0) {
    console.log(JSON.stringify({ file, colons, header: head.problem ? { problem: head.problem } : head.action, unresolved: head.unresolved }))
  }
  if (write && changed) {
    writeFileSync(path.join(APP_ROOT, file), output)
    summary.written++
  }
}
console.log(JSON.stringify({ summary }))
