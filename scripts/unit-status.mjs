#!/usr/bin/env node
// =============================================================================
// unit-status — one command, run on one or more unit test files, says what each needs.
//
// Prints JSON Lines: one record per test file, then a summary. `--table` prints a view for
// people instead. A file is `fix` (lint, types, its trace or a duplicate case ID, or with
// --results its tests), `review` (a reviewer must decide: not reviewed, changed since its
// review, review flags, drafts, open findings) or `ok`. Design: the Unit Test Review Plan
// §6.2 (unit-test-review); the checks are in unitStatus.mjs.
//
// Usage (from cate/): npm run test:unit:status -- <file>… | --all [options]  (see USAGE)
// Exit: 1 when a selected file is `fix`; 0 otherwise; 2 on a usage error; 3 if the script
// itself fails. Never runs the tests themselves.
//
// The private half (plan keys, case IDs against their plans, the register, requirement
// hashes) runs only where ../docs/ exists; elsewhere those checks are skipped.
// =============================================================================

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import { requirementReader } from './e2e-requirements.mjs'
import { listPlans, loadPlanKeys, reviewPaths } from './e2e-trace-check.mjs'
import {
  USAGE, baselineMarkdown, baselineRecords, buildRecord, caseIdIndex, diffBaseline, duplicateIds, formatJsonl, formatTable,
  headerPlanKeys, openFindings, parseArgs, parseRegister, parseResults, parseTsc, planProblems, syncRegister, areaOf,
} from './unitStatus.mjs'
import { caseIndex, currentRequirementHashes, headerPathKeys, planTextReader, subPhasePlan } from './unitPlans.mjs'

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(APP_ROOT, '..')
const BIN = path.join(APP_ROOT, 'node_modules', '.bin')
const REGISTER = reviewPaths?.unitRegister
const PRIVATE = Boolean(reviewPaths && existsSync(reviewPaths.development))
const LANES = [['unit', 'vitest.config.ts'], ['engines', 'config/vitest.engines.config.ts'], ['harness-journal', 'config/vitest.harness-journal.config.ts'], ['live', 'config/vitest.live.config.ts']]

const relative = (file) => path.relative(APP_ROOT, path.resolve(APP_ROOT, file)).split(path.sep).join('/')

/** Every test file any Vitest config runs, with its lane (the first config that lists it). */
function listSuite() {
  const lanes = new Map()
  for (const [lane, config] of LANES) {
    const out = execFileSync(path.join(BIN, 'vitest'), ['list', '--filesOnly', '--json', '--config', config], {
      cwd: APP_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    })
    for (const { file } of JSON.parse(out)) {
      const rel = relative(file)
      if (!lanes.has(rel)) lanes.set(rel, lane)
    }
  }
  return lanes
}

/** Type errors and the type-checked files, from tsc over the app and the e2e project. */
function typeCheck(needE2E) {
  const run = (project) => {
    try {
      return execFileSync(path.join(BIN, 'tsc'), ['--noEmit', '--pretty', 'false', '--listFiles', '-p', project], {
        cwd: APP_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
        // The whole-project check needs more than Node's default heap.
        env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=8192`.trim() },
      })
    } catch (error) {
      if (typeof error.stdout !== 'string' || error.signal) throw error
      return error.stdout
    }
  }
  const outputs = [run('tsconfig.json'), ...(needE2E ? [run('config/tsconfig.e2e.json')] : [])]
  const errors = new Map()
  const files = new Set()
  for (const output of outputs) {
    const parsed = parseTsc(output, APP_ROOT)
    for (const [file, list] of parsed.errors) errors.set(file, [...(errors.get(file) ?? []), ...list])
    for (const file of parsed.files) files.add(file)
  }
  return { errors, files }
}

async function lint(files) {
  const eslint = new ESLint({ cwd: APP_ROOT })
  const results = await eslint.lintFiles(files.map((file) => path.join(APP_ROOT, file)))
  return new Map(results.map((result) => [relative(result.filePath), result.messages.map((message) => ({ ruleId: message.ruleId ?? (message.fatal ? 'parse' : 'unused-disable'), line: message.line ?? 1, message: message.message }))]))
}

/** The private half: plans by key, a plan reader, the register's rows and open findings. */
function privateHalf() {
  if (!PRIVATE) return null
  const plans = loadPlanKeys(listPlans()) ?? new Map()
  const readPlan = (file) => readFileSync(path.isAbsolute(file) ? file : path.join(REPO_ROOT, file), 'utf8')
  const registerText = existsSync(REGISTER) ? readFileSync(REGISTER, 'utf8') : null
  const readRequirements = requirementReader(readPlan, reviewPaths.development)
  let index = null
  return {
    plans, readPlan,
    requirementText: planTextReader({ plans, readRequirements, readFile: (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null), listDir: (dir) => readdirSync(dir) }),
    // Every plan's cases, read only when a confirmed record needs its case's plan.
    caseIndex: () => (index ??= caseIndex(new Map([...plans].map(([key, file]) => [key, readPlan(file)])))),
    registerText,
    rows: registerText ? parseRegister(registerText) : new Map(),
    open: registerText ? openFindings(registerText) : new Set(),
  }
}

/** Current hashes of the requirements a row's confirmed records name, keyed `<line>|<id>`. */
function requirementHashes(file, row, source, priv) {
  if (!row?.requirements.length) return new Map()
  return currentRequirementHashes({
    file, source, records: row.requirements, index: priv.caseIndex(),
    headerKeys: [...new Set([...headerPlanKeys(source), ...headerPathKeys(source, priv.plans)])],
    requirementText: priv.requirementText, otherPlan: (key, n) => subPhasePlan(priv.plans, key, n),
  })
}

async function main(argv) {
  const args = parseArgs(argv)
  if (!args.ok) { console.error(`unit-status: ${args.error}\n${USAGE}`); return 2 }
  if (args.writeBaseline && !args.all) { console.error(`unit-status: --write-baseline needs --all\n${USAGE}`); return 2 }
  const lanes = listSuite()
  const unknown = args.files.map(relative).filter((file) => !lanes.has(file))
  if (unknown.length > 0) {
    console.error(`unit-status: not a test file any Vitest config runs: ${unknown.join(', ')}\n(the configs: ${LANES.map(([, config]) => config).join(', ')})`)
    return 2
  }
  const priv = privateHalf()
  if (args.syncRegister) {
    if (!priv?.registerText) { console.error(`unit-status: no register at ${REGISTER ? path.relative(REPO_ROOT, REGISTER) : 'the private review checkout'}; create it from .agents/skills/unit-tests/references/register-template.md first`); return 2 }
    const files = [...lanes].map(([file, lane]) => ({ file, area: areaOf(file, lane) }))
    writeFileSync(REGISTER, syncRegister(priv.registerText, files))
    if (!args.all && args.files.length === 0) return 0
  }
  const selected = (args.all ? [...lanes.keys()] : args.files.map(relative)).sort()
  const sources = new Map([...lanes.keys()].map((file) => [file, readFileSync(path.join(APP_ROOT, file), 'utf8')]))
  const index = caseIdIndex([...sources].map(([file, source]) => ({ file, source })))
  const lintMessages = await lint(selected)
  const types = args.types ? typeCheck(selected.some((file) => file.startsWith('e2e/'))) : null
  const results = args.results ? parseResults(readFileSync(args.results, 'utf8'), APP_ROOT) : null

  const records = selected.map((file) => {
    const source = sources.get(file)
    const row = priv?.rows.get(file)
    const checkable = /\.tsx?$/.test(file)
    return buildRecord({
      file, lane: lanes.get(file), source, lint: lintMessages.get(file) ?? [],
      typeChecked: types && checkable ? types.files.has(file) : null,
      typeErrors: types?.errors.get(file) ?? [],
      results: results ? (results.get(file) ?? 'absent') : null,
      row, openFindings: priv?.open ?? new Set(),
      planProblems: priv ? planProblems(source, priv) : [],
      duplicates: duplicateIds(file, index),
      requirementHashes: priv ? requirementHashes(file, row, source, priv) : new Map(),
    })
  })

  const summary = { files: records.length, fix: 0, review: 0, ok: 0, private: Boolean(priv), types: Boolean(types) }
  for (const record of records) summary[record.state]++
  const changes = args.baseline ? diffBaseline(records, readFileSync(args.baseline, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))) : null

  if (args.writeBaseline) {
    const baseline = baselineRecords(records)
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: APP_ROOT, encoding: 'utf8' }).trim()
    writeFileSync(args.writeBaseline, formatJsonl(baseline))
    writeFileSync(args.writeBaseline.replace(/\.jsonl$/, '') + '.md', baselineMarkdown(baseline, { commit, date: new Date().toISOString().slice(0, 10) }))
  }
  if (args.table) {
    process.stdout.write(formatTable(records))
    if (changes) process.stdout.write(`\nCHANGED AGAINST THE BASELINE\n${changes.map((c) => `${c.file}  ${c.state}  ${Object.entries(c.lint).map(([rule, delta]) => `${rule} ${delta}`).join(', ')}`).join('\n')}\n`)
    process.stdout.write(`\n${summary.files} files: ${summary.fix} fix, ${summary.review} review, ${summary.ok} ok${summary.types ? '' : ' (types not checked)'}${summary.private ? '' : ' (no private docs: trace and register skipped)'}\n`)
  } else {
    process.stdout.write(formatJsonl([...records, ...(changes ? [{ baselineChanges: changes }] : []), { summary }]))
  }
  return summary.fix > 0 ? 1 : 0
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (error) => { console.error(`unit-status failed: ${error.stack ?? error}`); process.exitCode = 3 })
