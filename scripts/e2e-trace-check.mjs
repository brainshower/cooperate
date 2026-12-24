#!/usr/bin/env node
// =============================================================================
// e2e-trace-check — do the E2E tests and the phase Test Plans agree?
//
// The E2E standard (.agents/skills/e2e-tests/references/standard.md §1–2; background in
// e2e-test-suite-review §5.9):
//
//   Code → docs  every case ID in a test title or `covers` annotation exists in the
//                Test Plan its file header names; every header's Test Plan exists;
//                every REQ the header cites appears in that plan.
//   Docs → code  every E2E case a Test Plan lists against an e2e/ spec is covered by
//                exactly one test.
//
// A header may name several plans (`Test Plans: a.md §x, b.md §y`). Each ID then
// resolves to the one of them that defines it; if both define it (short IDs), the
// test says which with `{ annotation: { type: 'plan', description: '<plan file>' } }`.
//
// Case IDs are resolved through the file header's Test Plan, never globally: short
// IDs such as T-E-008 are defined in many plans.
//
// Usage:  node scripts/e2e-trace-check.mjs [--list <playwright-list.json>] [--json]
//         [--strict]
// Without --list it runs `playwright test --list --reporter=json` (every tier, and the engine lane).
// Reports only; --strict exits 1 when any problem is found (for the PR gate, once
// the suite has been reviewed).
// =============================================================================

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isIssueUrl } from './eslint-rules/e2e-test-body.mjs'

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(APP_ROOT, '..')
const E2E_DIR = path.join(APP_ROOT, 'e2e')
const reviewConfig = new URL('./private-test-review-paths.json', import.meta.url)
export const reviewPaths = existsSync(reviewConfig) ? Object.fromEntries(
  Object.entries(JSON.parse(readFileSync(reviewConfig, 'utf8'))).map(([key, file]) => [key, path.resolve(REPO_ROOT, file)]),
) : null
const PHASE_DOCS = reviewPaths?.development
const KEY_FILE = reviewPaths?.planKeys
const archived = (file) => file.split(/[\\/]/).includes('archive')

const ID_SOURCE = String.raw`(?:T-[EIAUM]-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*|INV-\d+|AUX-[^\s,;)]+)`
const ID_LIST = new RegExp(ID_SOURCE, 'g')
const TITLE_ID = new RegExp(`^(${ID_SOURCE})\\s`)
const CITATION_DETAIL = new RegExp(`^(?:§|\\d|${ID_SOURCE}|$)`)

/** Escape an ID for use inside a RegExp. */
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** An ID as a whole token: not part of a longer ID (T-E-01 is not T-E-012 or T-E-01.2). */
const tokenPattern = (id) => new RegExp(`(?<![\\w.-])${escape(id)}(?![\\w]|\\.\\w)`)

export function readList(listFile) {
  // The engine lane (E2E_ENGINES=1) lists only its own specs, and every other run leaves them out.
  const list = (env) => execFileSync(path.join(APP_ROOT, 'node_modules', '.bin', 'playwright'), ['test', '--list', '--reporter=json'], {
    cwd: APP_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, E2E_INCLUDE_PERF: '1', E2E_INCLUDE_PROFILE: '1', ...env }, stdio: ['ignore', 'pipe', 'ignore'],
  })
  const raws = listFile ? [readFileSync(listFile, 'utf8')] : [list({ E2E_ENGINES: '' }), list({ E2E_ENGINES: '1' })]
  const tests = []
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const annotations = spec.tests?.[0]?.annotations ?? []
      const covers = annotations.filter((a) => a.type === 'covers').flatMap((a) => String(a.description ?? '').match(ID_LIST) ?? [])
      const plan = annotations.find((a) => a.type === 'plan')?.description
      const issue = annotations.some((a) => a.type === 'issue' && isIssueUrl(a.description))
      tests.push({ file: spec.file, line: spec.line, title: spec.title, covers, issue, ...(plan ? { plan: String(plan) } : {}) })
    }
    for (const child of suite.suites ?? []) walk(child)
  }
  for (const raw of raws) for (const suite of JSON.parse(raw).suites ?? []) walk(suite)
  return tests
}

/** Plan fields in the leading comment block, including explicit continuation lines. */
export function headerPlanFields(source) {
  const fields = []
  let started = false
  let field
  for (const [i, line] of source.split('\n').entries()) {
    if (!started && !line.trim()) continue
    if (!/^\s*\/\//.test(line)) break
    started = true
    const start = line.match(/^(\s*\/\/\s*Test Plans?:[^\S\r\n]*)(.*)$/)
    if (start) {
      field = { line: i + 1, endLine: i + 1, prefix: start[1], text: start[2] }
      fields.push(field)
      continue
    }
    const next = line.replace(/^\s*\/\/\s*/, '')
    if (field && /[,;]\s*$/.test(field.text) && /^(?:and\s+)?(?:[^,;]+?\.md\b|[a-z0-9][a-z0-9.-]*\s+§|§)/.test(next)) {
      field.text += ' ' + next.replace(/^and\s+/, '')
      field.endLine = i + 1
    } else {
      field = undefined
    }
  }
  return fields
}

/** Split a citation without splitting a list of sections belonging to the same plan. */
export function planCitations(text) {
  const citesPaths = /\.md\b/.test(text)
  const pieces = []
  for (const piece of text.split(/[,;]\s*/)) {
    const starts = citesPaths ? /\.md\b|^[a-z0-9][a-z0-9.-]*\s+§/.test(piece) : !CITATION_DETAIL.test(piece)
    if (pieces.length && !starts) pieces[pieces.length - 1] += `, ${piece}`
    else pieces.push(piece)
  }
  return pieces.map((text) => {
    const legacy = text.match(/^(.*?\.md)\b(.*)$/)
    if (legacy) return { text, cite: legacy[1].trim(), tail: legacy[2], isPath: true }
    const keyed = text.match(/^(\S+)(.*)$/)
    return { text, cite: keyed?.[1] ?? '', tail: keyed?.[2] ?? '', isPath: false }
  })
}

/** The leading `//` block of a spec, before any code. */
export function readHeader(source) {
  const lines = []
  for (const line of source.split('\n')) {
    if (/^\s*\/\//.test(line)) lines.push(line.replace(/^\s*\/\/\s?/, ''))
    else if (line.trim() === '' && lines.length === 0) continue
    else break
  }
  const text = lines.join('\n')
  return {
    present: lines.length > 0,
    noTrace: /^[ \t]*NO-TRACE:[ \t]*\S/m.test(text),
    plans: headerPlanFields(source).flatMap(({ text }) => planCitations(text).map(({ cite }) => cite).filter(Boolean)),
    reqs: [...new Set(text.match(/\bREQ-\d+/g) ?? [])],
    reqRanges: [...text.matchAll(/\bREQ-(\d+)\s*[–-]\s*REQ-(\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]),
  }
}

/** Find a plan named in a header: repo-relative, app-relative, or by file name. */
export function resolvePlan(cited, planIndex, planKeys) {
  if (archived(cited)) return null
  if (planKeys?.has(cited)) return planKeys.get(cited)
  for (const base of [REPO_ROOT, APP_ROOT]) {
    const candidate = path.resolve(base, cited)
    if (planIndex.includes(candidate)) return candidate
  }
  if (path.isAbsolute(cited) || cited.split('/').includes('..') && !cited.startsWith('../docs/development/')) return null
  const byName = planIndex.filter((p) => path.basename(p) === path.basename(cited))
  return byName.length === 1 ? byName[0] : null
}

function workspacePlanFile(citation) {
  if (!PHASE_DOCS || !citation.endsWith('.md') || archived(citation)) return null
  for (const base of [REPO_ROOT, APP_ROOT]) {
    const candidate = path.resolve(base, citation)
    if (!candidate.startsWith(PHASE_DOCS + path.sep) || !existsSync(candidate)) continue
    if (realpathSync(candidate) === candidate && statSync(candidate).isFile()) return candidate
  }
  return null
}

function discoverPlans(dir) {
  if (!dir || !existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory() && entry.name !== 'archive') out.push(...discoverPlans(full))
    else if (entry.isFile() && /Test Plan\.md$/.test(entry.name)) out.push(full)
  }
  return out
}

export function listPlans(dir) {
  const discovered = discoverPlans(dir ?? PHASE_DOCS)
  if (dir || !KEY_FILE || !existsSync(E2E_DIR)) return discovered.sort()
  const recorded = existsSync(KEY_FILE) ? JSON.parse(readFileSync(KEY_FILE, 'utf8')) : {}
  const cited = readdirSync(E2E_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.spec.ts'))
    .flatMap((entry) => readHeader(readFileSync(path.join(E2E_DIR, entry.name), 'utf8')).plans)
    .map((citation) => workspacePlanFile(Object.hasOwn(recorded, citation) ? recorded[citation] : citation)).filter(Boolean)
  return [...new Set([...discovered, ...cited])].sort()
}

export function validatePlanKeys(entries, { discovered = listPlans(), resolve = workspacePlanFile } = {}) {
  const keys = new Map()
  const paths = new Set()
  for (const [key, citation] of Object.entries(entries)) {
    const resolved = typeof citation === 'string' && !archived(citation) ? resolve(citation) : null
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(key) || !resolved || !discovered.includes(resolved)) {
      throw new Error(`invalid plan path or key: ${key} → ${citation}`)
    }
    if (paths.has(resolved)) throw new Error(`multiple keys for ${citation}`)
    keys.set(key, resolved)
    paths.add(resolved)
  }
  const missing = discovered.filter((file) => !paths.has(file))
  if (missing.length) throw new Error(`missing key for ${missing.join(', ')}`)
  return keys
}

export function loadPlanKeys(discovered) {
  return KEY_FILE && existsSync(KEY_FILE)
    ? validatePlanKeys(JSON.parse(readFileSync(KEY_FILE, 'utf8')), { discovered })
    : undefined
}

/** E2E case rows with the spec path after the ID or the checkpoint number. */
export function plannedE2ECases(planText) {
  const cases = []
  for (const line of planText.split('\n')) {
    const cells = line.split('|').map((c) => c.trim())
    if (cells.length < 4) continue
    const id = cells[1].replace(/[*`]/g, '')
    if (!new RegExp(`^${ID_SOURCE}$`).test(id) || !/^T-[EIA]-/.test(id)) continue
    const fileColumn = /^\d+$/.test(cells[2]) ? cells[3] : cells[2]
    const spec = fileColumn.match(/e2e\/([\w.-]+\.spec\.ts)/)
    if (spec) cases.push({ id, file: spec[1] })
  }
  return cases
}

export function check(tests, { readSpec, planIndex = listPlans(), planKeys, readPlan = (p) => readFileSync(p, 'utf8') } = {}) {
  const problems = []
  const add = (kind, where, message) => problems.push({ kind, where, message })
  const files = [...new Set(tests.map((t) => t.file))].sort()
  const headers = new Map()
  const planText = new Map()
  const textOf = (plan) => { if (!planText.has(plan)) planText.set(plan, readPlan(plan)); return planText.get(plan) }

  // Code → docs.
  for (const file of files) {
    const header = readHeader(readSpec(file))
    if (header.plans.length === 0 && tests.filter((test) => test.file === file).every((test) => test.issue)) header.noTrace = true
    const plans = header.plans.map((cited) => ({ cited, resolved: resolvePlan(cited, planIndex, planKeys) }))
    headers.set(file, { ...header, plans })
    if (header.noTrace) continue
    if (header.plans.length === 0) add('no-plan', file, 'header names no Test Plan, so its case IDs cannot be resolved')
    for (const plan of plans) if (!plan.resolved) add('plan-missing', file, `Test Plan not found: ${plan.cited}`)
    const resolved = plans.filter((p) => p.resolved).map((p) => p.resolved)
    if (resolved.length === 0) continue
    const corpus = resolved.map(textOf).join('\n')
    for (const req of header.reqs) {
      if (!tokenPattern(req).test(corpus)) add('req-missing', file, `${req} is cited in the header but not in its Test Plan`)
    }
    // Each ID resolves to the one header plan that defines it. With several plans that
    // share short IDs, a test names its plan with a `plan` annotation; otherwise the ID
    // is ambiguous and counts toward no plan.
    for (const test of tests.filter((t) => t.file === file)) {
      const primary = TITLE_ID.exec(test.title)?.[1]
      const named = test.plan ? resolved.filter((p) => p === planKeys?.get(test.plan) || p.endsWith(test.plan) || path.basename(p) === test.plan) : null
      if (named && named.length !== 1) add('plan-annotation', `${file}:${test.line}`, `plan annotation "${test.plan}" matches ${named.length} of the header's plans`)
      test.resolution = new Map()
      for (const id of [primary, ...test.covers].filter(Boolean)) {
        // A plan defines an ID when the ID heads a row of its case tables; a plan that only
        // mentions it (a cross-reference) defines it only if no plan has the row.
        const rowOf = new RegExp(`^\\|\\s*\\**\`?${escape(id)}\`?\\**\\s*\\|`, 'm')
        const byRow = resolved.filter((p) => rowOf.test(textOf(p)))
        let defining = byRow.length > 0 ? byRow : resolved.filter((p) => tokenPattern(id).test(textOf(p)))
        // The plan annotation only settles IDs that several header plans define.
        if (defining.length > 1 && named?.length === 1) defining = defining.filter((p) => p === named[0])
        if (defining.length === 1) test.resolution.set(id, defining[0])
        else if (defining.length === 0) add('id-missing', `${file}:${test.line}`, `${id} is not in ${(named?.length === 1 && byRow.length > 1 ? named : resolved).map((p) => path.basename(p)).join(', ')}`)
        else add('id-ambiguous', `${file}:${test.line}`, `${id} is defined in ${defining.map((p) => path.basename(p)).join(' and ')}; add { type: 'plan', description: '<plan file>' } to the test`)
      }
    }
  }

  // Docs → code: each planned E2E case covered by exactly one test that cites that plan.
  const coverage = []
  for (const plan of planIndex) {
    const cases = plannedE2ECases(textOf(plan))
    if (cases.length === 0) continue
    const citing = tests.filter((t) => t.resolution && [...t.resolution.values()].includes(plan))
    let covered = 0
    for (const c of cases) {
      // Tests generated in a loop share their source line: they count as one test.
      const hits = [...new Map(citing.filter((t) => t.resolution.get(c.id) === plan).map((t) => [`${t.file}:${t.line}`, t])).values()]
      if (hits.length === 1) covered++
      else if (hits.length === 0) add('case-uncovered', path.relative(REPO_ROOT, plan), `${c.id} (${c.file}) has no test that cites this plan`)
      else add('case-duplicated', path.relative(REPO_ROOT, plan), `${c.id} is covered by ${hits.length} tests: ${hits.map((h) => `${h.file}:${h.line}`).join(', ')}`)
    }
    coverage.push({ plan: path.relative(REPO_ROOT, plan), cases: cases.length, covered })
  }

  const untraced = tests.filter((t) => !headers.get(t.file)?.noTrace && !TITLE_ID.test(t.title))
  return {
    tests: tests.length, files: files.length,
    filesWithoutHeader: files.filter((f) => !headers.get(f).present).length,
    filesNoTrace: files.filter((f) => headers.get(f).noTrace).length,
    testsWithoutId: untraced.length,
    coverage, problems,
  }
}

function main(argv) {
  const listAt = argv.indexOf('--list')
  const tests = readList(listAt >= 0 ? argv[listAt + 1] : undefined)
  const planIndex = listPlans()
  const planKeys = loadPlanKeys(planIndex)
  const result = check(tests, { planIndex, planKeys, readSpec: (file) => readFileSync(path.join(E2E_DIR, file), 'utf8') })
  if (argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    const byKind = Object.entries(Object.groupBy(result.problems, (p) => p.kind))
    console.log(`E2E trace check — ${result.tests} tests in ${result.files} files`)
    console.log(`  tests without a case ID: ${result.testsWithoutId}; files without a header: ${result.filesWithoutHeader}; NO-TRACE files: ${result.filesNoTrace}`)
    console.log(`  problems: ${result.problems.length}${byKind.length ? ` (${byKind.map(([k, v]) => `${k} ${v.length}`).join(', ')})` : ''}`)
    console.log('\nPlan coverage (E2E cases listed against e2e/ specs → covered by exactly one test):')
    for (const c of result.coverage) console.log(`  ${String(c.covered).padStart(3)}/${String(c.cases).padEnd(3)} ${c.plan}`)
    for (const [kind, list] of byKind) {
      console.log(`\n${kind} (${list.length}):`)
      for (const p of list) console.log(`  ${p.where} — ${p.message}`)
    }
  }
  if (argv.includes('--strict') && result.problems.length > 0) process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
