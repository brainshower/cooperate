#!/usr/bin/env node
// =============================================================================
// e2e-status — one command, run on one or more E2E tests, says what each needs.
//
// Prints JSON Lines: one record per spec file (its tests inside), one per Test Plan
// with uncovered cases, then a summary with the exit code. `--table` prints a view for
// people instead. Design: E2E Traceability Plan §4; the checks and record shapes are in e2eStatus.mjs.
//
// Usage (from cate/):
//   node scripts/e2e-status.mjs <file>[:<line>]… [--family <name>] [--grep <text>] [--all]
//        [--list <playwright list json>]… [--results <playwright json results>]
//        [--context] [--verbose] [--table] [--no-types]
// Exit: 1 when a selected file or test needs a fix (or, with ../docs/, a selected plan
// has uncovered cases); 0 otherwise; 2 on a usage error; 3 if the script itself fails.
// Never runs the tests themselves.
// =============================================================================

import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyEdits, convertPlanKeys } from './e2e-codemod.mjs'
import { auditTestIds, listTestIdSources } from './e2e-test-ids.mjs'
import { requirementReader, requirementSection } from './e2e-requirements.mjs'
import { ESLint } from 'eslint'
import { listPlans, loadPlanKeys, reviewPaths } from './e2e-trace-check.mjs'
import { USAGE, buildStatus, formatJsonl, formatTable, parseArgs, parseList, parseRegister, parseResults, parseTsc, reviewedBodyHash, selectedAutoEdits, selectTests, testRanges } from './e2eStatus.mjs'

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(APP_ROOT, '..')
const E2E_DIR = path.join(APP_ROOT, 'e2e')
const DEPENDENCY_BIN = path.join(APP_ROOT, 'node_modules', '.bin')
const REGISTER = reviewPaths?.e2eRegister

/** Every tier and lane: perf, profile and @focus tests in one list, the engine lane in another. */
function listSuite() {
  const list = (env) => execFileSync(path.join(DEPENDENCY_BIN, 'playwright'), ['test', '--list', '--reporter=json'], {
    cwd: APP_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, E2E_REAL_FOCUS: '1', E2E_SKIP_PERF: '', ...env },
  })
  return [list({ E2E_INCLUDE_PERF: '1', E2E_INCLUDE_PROFILE: '1', E2E_ENGINES: '' }), list({ E2E_ENGINES: '1' })]
}

async function lintFiles(files) {
  const eslint = new ESLint({ cwd: APP_ROOT })
  const results = await eslint.lintFiles(files.map((f) => path.join(E2E_DIR, f)))
  return new Map(results.map((r) => [path.relative(E2E_DIR, r.filePath), r.messages.map((m) => ({
    ruleId: m.ruleId ?? null, messageId: m.messageId, line: m.line ?? 1, column: m.column ?? 1, message: m.message, fixable: Boolean(m.fix), fix: m.fix,
  }))]))
}

function typeErrors() {
  try {
    execFileSync(path.join(DEPENDENCY_BIN, 'tsc'), ['--noEmit', '--pretty', 'false', '-p', 'config/tsconfig.e2e.json'], { cwd: APP_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
    return new Map()
  } catch (error) {
    if (typeof error.stdout !== 'string' || !error.stdout.trim() || error.signal) throw error
    const diagnostics = parseTsc(error.stdout)
    if (diagnostics.size === 0) throw error
    return diagnostics
  }
}

async function main(argv, fixedSelection, fixPass = 0) {
  const args = parseArgs(argv)
  if (!args.ok) { console.error(`e2e-status: ${args.error}\n${USAGE}`); return 2 }
  const tests = parseList(args.lists.length ? args.lists.map((f) => readFileSync(f, 'utf8')) : listSuite())
  const sources = new Map()
  const readSpec = (file) => {
    if (!/^[\w.-]+\.spec\.ts$/.test(file)) throw new Error(`invalid spec filename: ${file}`)
    if (!sources.has(file)) {
      const target = path.join(E2E_DIR, file)
      if (!lstatSync(target).isFile()) throw new Error(`invalid spec: ${file}`)
      sources.set(file, readFileSync(target, 'utf8'))
    }
    return sources.get(file)
  }
  const selectionKey = (test) => test.file + '\0' + test.fullTitle
  const { tests: selected, errors } = fixedSelection
    ? { tests: tests.filter((test) => fixedSelection.has(selectionKey(test))), errors: [] }
    : selectTests(tests, args.selectors, readSpec)
  if (errors.length) { console.error(errors.map((e) => `e2e-status: ${e}`).join('\n')); return 2 }
  const files = [...new Set(selected.map((t) => t.file))].sort()
  // One heavy job at a time: lint, then types.
  const lint = await lintFiles(files)
  const types = args.types && !args.fix ? typeErrors() : null
  const planIndex = listPlans()
  const planTexts = new Map()
  const readPlan = (file) => {
    if (!planTexts.has(file)) planTexts.set(file, readFileSync(file, 'utf8'))
    return planTexts.get(file)
  }
  const readRequirements = reviewPaths && requirementReader(readPlan, reviewPaths.development)
  const oldSources = new Map()
  const readSpecAt = (commit, file) => {
    const key = commit + ':' + file
    if (!oldSources.has(key)) {
      let source = null
      try {
        source = execFileSync('git', ['show', `${commit}:e2e/${file}`], { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      } catch {
        // No old body is available if the commit or filename is absent from this checkout.
      }
      oldSources.set(key, source)
    }
    return oldSources.get(key)
  }
  const priv = reviewPaths && existsSync(reviewPaths.development) ? {
    planIndex,
    planKeys: loadPlanKeys(planIndex),
    readPlan,
    readRequirements,
    requirementText: (id, plans) => {
      const matches = [...new Set(plans.map((plan) => requirementSection(readRequirements(plan), id)).filter(Boolean))]
      return matches.length === 1 ? matches[0] : null
    },
    reviewBody: (row) => reviewedBodyHash(row, readSpecAt),
    register: REGISTER && existsSync(REGISTER) ? parseRegister(readFileSync(REGISTER, 'utf8')) : null,
  } : null
  const results = args.results ? parseResults(readFileSync(args.results, 'utf8')) : null
  const appIds = new Map(listTestIdSources().map((file) => [file, readFileSync(path.join(APP_ROOT, file), 'utf8')]))
  const idSpecs = args.selectors.all ? [...new Set(tests.map((test) => test.file))].sort() : files
  const testIds = auditTestIds(new Map(idSpecs.map((file) => [`e2e/${file}`, readSpec(file)])), appIds)
  const fixtures = new Map()
  const readFixture = (file) => {
    if (!fixtures.has(file)) {
      const source = path.resolve(E2E_DIR, file)
      const valid = source.startsWith(path.join(E2E_DIR, 'fixtures') + path.sep) &&
        existsSync(source) && lstatSync(source).isFile() && realpathSync(source) === source
      fixtures.set(file, valid ? readFileSync(source, 'utf8') : undefined)
    }
    return fixtures.get(file)
  }
  const records = buildStatus({ tests, selected, readSpec, lint, types, priv, results, testIds, readFixture, options: { context: args.context, verbose: args.verbose, all: args.selectors.all } })
  if (args.fix) {
    let changed = false
    for (const record of records.filter((entry) => entry.file)) {
      const file = path.basename(record.file)
      const source = readSpec(file)
      const lintEdits = selectedAutoEdits({ record, lint: lint.get(file) ?? [] })
      const selectedStarts = new Set(record.tests.map((test) => Number(test.test.split(':').at(-1))))
      const lines = new Set(testRanges(source).filter((range) => selectedStarts.has(range.line))
        .flatMap(({ line, endLine }) => Array.from({ length: endLine - line + 1 }, (_, offset) => line + offset)))
      const planEdits = priv?.planKeys
        ? convertPlanKeys(source, { file: record.file, plans: priv.planKeys, lines, convertHeader: record.fix.some((item) => item.check === 'header/plan-key' && item.auto) }).edits
        : []
      const compatible = lintEdits.filter(({ range: [start, end] }) =>
        !planEdits.some(({ range: [left, right] }) => start < right && end > left))
      const updated = applyEdits(source, [...planEdits, ...compatible])
      if (source !== updated) {
        writeFileSync(path.join(E2E_DIR, file), updated)
        changed = true
      }
    }
    if (changed && args.lists.length > 0) console.error('e2e-status: regenerating Playwright list after fixes')
    return main(
      argv.filter((arg, index) => (arg !== '--fix' || changed && fixPass < 4) && (!changed || (arg !== '--list' && argv[index - 1] !== '--list'))),
      new Set(selected.map(selectionKey)),
      fixPass + 1,
    )
  }
  process.stdout.write(args.table ? formatTable(records) : formatJsonl(records))
  return records.at(-1).exit
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (error) => { console.error(`e2e-status: ${error.stack ?? error.message}`); process.exitCode = 3 })
