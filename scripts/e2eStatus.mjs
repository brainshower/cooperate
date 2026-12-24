// =============================================================================
// e2eStatus — the logic behind scripts/e2e-status.mjs: one record per spec file
// (its tests inside), one per plan with uncovered cases, then a summary, as JSON
// Lines an agent can act on. Design: E2E Traceability Plan §4 (output, checks) and §5 (what a
// test carries). The CLI gathers the inputs; everything here is pure, so it is
// tested with small synthetic inputs (e2eStatus.test.mjs).
//
// Not built yet, as the plan names them:
// TODO(plan §4.1): --sarif, with the public CI (project 7).
// =============================================================================

import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { draftRequirements } from './e2e-requirements.mjs'
import { REQUIREMENT, isIssueUrl } from './eslint-rules/e2e-test-body.mjs'
import { check, headerPlanFields, planCitations, resolvePlan } from './e2e-trace-check.mjs'
import { familyOf, parseFindings, parseRows, sectionRange } from './e2e-register.mjs'

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(APP_ROOT, '..')

/** The few project facts the checks need, in one place. */
export const CONFIG = {
  // Specs whose fake workspaces really contain folders named like the private record's docs.
  privateDocsAllow: ['pinned-folders.spec.ts', 'agent-slideout.spec.ts'],
  // Lanes, as playwright.config.ts assigns them (keep the two in step).
  lanes: {
    engine: ['extension-help', 'extension-mcp-source', 'extension-migration', 'extension-skills', 'source-cli', 'source-finding', 'source-item-bindings', 'source-new-file', 'source-write-safety'].map((n) => `${n}.spec.ts`),
    profile: [/^perf-leak-.*\.spec\.ts$/, /^perf-profile-.*\.spec\.ts$/],
    perf: ['perf-stress.spec.ts', 'worktree-territory-perf.spec.ts', 'canvas-gestures-perf.spec.ts', 'perf-loop.spec.ts'],
  },
  // The standard's section for lint rules that enforce a named rule; the rest are §8.
  ruleSections: { 'playwright/require-annotation-reason': 'standard §6', 'playwright/no-skipped-test': 'standard §6', 'playwright/no-focused-test': 'standard §6' },
  closedFindings: ['Fixed', 'Superseded'],
}

const PRIVATE_DOCS = /docs\/(?:development|research)\b/
const HOME_PATH = /\/(?:Users|home)\/[A-Za-z][\w.-]*/
const WELL_FORMED_KEY = /^[a-z0-9][a-z0-9.-]*$/
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const testKey = (t) => `${t.file}\0${String(t.line).padStart(6, '0')}\0${t.fullTitle}`
const at = (file, line) => `e2e/${file}:${line}`
const item = (check, rule, where, problem, todo, auto = false) => ({ check, rule, at: where, problem, do: todo, auto })
const lineOf = (i) => Number(i.at.slice(i.at.lastIndexOf(':') + 1))
const sortItems = (items) => items.sort((a, b) => lineOf(a) - lineOf(b) || cmp(a.check, b.check) || cmp(a.problem, b.problem))

// ---- arguments ------------------------------------------------------------------

export const USAGE = `usage: node scripts/e2e-status.mjs <selection…> [options]
  selection (combine any): <file> | <file>:<line> | --family <name> | --grep <title text> | --all
  options: --list <playwright list json> (repeatable)  --results <playwright json results>
           --context  --verbose  --table  --no-types  --fix`

export function parseArgs(argv) {
  const out = { ok: true, selectors: { files: [], families: [], greps: [], all: false }, lists: [], results: null, context: false, verbose: false, table: false, types: true, fix: false }
  const fail = (error) => ({ ok: false, error })
  const valued = { '--family': (v) => out.selectors.families.push(v), '--grep': (v) => out.selectors.greps.push(v), '--list': (v) => out.lists.push(v), '--results': (v) => { out.results = v } }
  const flags = { '--fix': () => { out.fix = true }, '--all': () => { out.selectors.all = true }, '--context': () => { out.context = true }, '--verbose': () => { out.verbose = true }, '--table': () => { out.table = true }, '--no-types': () => { out.types = false } }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (valued[arg]) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) return fail(`${arg} needs a value`)
      valued[arg](argv[++i])
    } else if (flags[arg]) flags[arg]()
    else if (arg.startsWith('-')) return fail(`unknown option ${arg}`)
    else {
      const colon = arg.lastIndexOf(':')
      const file = (colon > 0 ? arg.slice(0, colon) : arg).replace(/^\.\//, '').replace(/^.*?(?:^|\/)e2e\//, '')
      if (colon > 0 && !/^\d+$/.test(arg.slice(colon + 1))) return fail(`not a line number: ${arg}`)
      out.selectors.files.push(colon > 0 ? { file, line: Number(arg.slice(colon + 1)) } : { file })
    }
  }
  const s = out.selectors
  if (!s.all && s.files.length + s.families.length + s.greps.length === 0) return fail('select tests: <file>, <file>:<line>, --family, --grep or --all')
  return out
}

// ---- test list, lanes, plan keys, line ranges ---------------------------------------------

/** Walk Playwright JSON (list or results) into one entry per test, with its describe path. */
function walkSpecs(text, visit) {
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) visit(spec, [...titles, spec.title].join(' › '))
    for (const child of suite.suites ?? []) walk(child, child.file === suite.file && child.title !== child.file ? [...titles, child.title] : titles)
  }
  for (const suite of JSON.parse(text).suites ?? []) walk(suite, [])
}

/** Tests from one or more `playwright test --list --reporter=json` outputs, merged and sorted. */
export function parseList(texts) {
  const tests = new Map()
  for (const text of texts) {
    walkSpecs(text, (spec, fullTitle) => {
      const annotations = (spec.tests?.[0]?.annotations ?? []).map((a) => ({ type: a.type, description: String(a.description ?? '') }))
      const covers = annotations.filter((a) => a.type === 'covers').flatMap((a) => a.description.match(/(?:T-[EIAUM]-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*|INV-\d+|AUX-[^\s,;)]+)/g) ?? [])
      const plan = annotations.find((a) => a.type === 'plan')?.description
      const test = { file: spec.file, line: spec.line, column: spec.column ?? 1, title: spec.title, fullTitle, tags: spec.tags ?? [], annotations, covers, ...(plan ? { plan } : {}) }
      if (!tests.has(testKey(test))) tests.set(testKey(test), test)
    })
  }
  return [...tests.values()].sort((a, b) => cmp(testKey(a), testKey(b)))
}

export function laneOf(file) {
  const name = path.basename(file)
  const { engine, profile, perf } = CONFIG.lanes
  if (engine.includes(name)) return 'engine'
  if (profile.some((p) => p.test(name))) return 'profile'
  if (perf.includes(name)) return 'perf'
  return 'default'
}

/** A plan's key: its file name without " Test Plan.md" (or ".md"), lower case, spaces → hyphens. */
export const planKey = (planPath) => path.basename(planPath).replace(/ Test Plan\.md$/, '').replace(/\.md$/, '').toLowerCase().replace(/\s+/g, '-')

export function planKeyIndex(planPaths) {
  const groups = Map.groupBy([...planPaths].sort(), planKey)
  const byKey = new Map()
  const keyOf = new Map()
  const collisions = []
  for (const [key, list] of [...groups].sort(([a], [b]) => cmp(a, b))) {
    for (const p of list) keyOf.set(p, key)
    if (list.length === 1) byKey.set(key, list[0])
    else collisions.push({ key, plans: list })
  }
  return { byKey, keyOf, collisions }
}

const TEST_MODIFIERS = new Set(['skip', 'fixme', 'fail', 'only', 'slow'])

function specCalls(source) {
  const file = ts.createSourceFile('spec.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const bindings = new Set(['test'])
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    const imports = statement.importClause?.namedBindings
    if (!imports || !ts.isNamedImports(imports)) continue
    for (const entry of imports.elements) {
      if ((entry.propertyName ?? entry.name).text === 'test') bindings.add(entry.name.text)
    }
  }
  const calls = []
  const isTest = (callee) => (ts.isIdentifier(callee) && bindings.has(callee.text)) ||
    (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && bindings.has(callee.expression.text) && TEST_MODIFIERS.has(callee.name.text))
  const visit = (node) => {
    if (ts.isCallExpression(node) && isTest(node.expression) && node.arguments.length >= 2) {
      const last = node.arguments.at(-1)
      if (ts.isArrowFunction(last) || ts.isFunctionExpression(last)) {
        const start = file.getLineAndCharacterOfPosition(node.getStart(file))
        calls.push({ line: start.line + 1, column: start.character + 1, endLine: file.getLineAndCharacterOfPosition(node.getEnd()).line + 1, body: last.body, title: ts.isStringLiteralLike(node.arguments[0]) ? node.arguments[0].text : null,
          titlePrefix: ts.isTemplateExpression(node.arguments[0]) ? node.arguments[0].head.text : null })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return calls.sort((a, b) => a.line - b.line || a.column - b.column)
}

export const contentHash = (text) => createHash('sha256').update(text.replaceAll('\r\n', '\n').trim()).digest('hex')

function bodyHash(body) {
  const tokens = []
  const visit = (node) => {
    if (ts.isJSDoc(node)) return
    const children = node.getChildren()
    if (children.length > 0) children.forEach(visit)
    else if (node.kind !== ts.SyntaxKind.SyntaxList) tokens.push(node.getText())
  }
  visit(body)
  return contentHash(JSON.stringify(tokens))
}

export const testRanges = (source) => specCalls(source).map(({ line, column, endLine }) => ({ line, column, endLine }))

export function testBodyHash(source, line, column) {
  const calls = specCalls(source).filter((call) => call.line === line)
  const call = calls.find((entry) => entry.column === column) ?? calls[0]
  return call ? bodyHash(call.body) : null
}

const rangeOfTest = (ranges, test) => {
  const r = ranges.find((x) => x.line === test.line)
  return r ? [r.line, r.endLine] : [test.line, test.line]
}

export function selectTests(tests, selectors, readSpec) {
  const chosen = new Map()
  const errors = []
  const take = (list) => { for (const t of list) chosen.set(testKey(t), t) }
  if (selectors.all) take(tests)
  for (const { file, line } of selectors.files) {
    const inFile = tests.filter((t) => t.file === file)
    if (inFile.length === 0) { errors.push(`e2e/${file}: no test in the list for this file`); continue }
    if (line === undefined) { take(inFile); continue }
    const range = testRanges(readSpec(file)).find((r) => r.line <= line && line <= r.endLine)
    const hits = range ? inFile.filter((t) => t.line === range.line) : []
    if (hits.length === 0) errors.push(`e2e/${file}:${line}: no test covers this line`)
    take(hits)
  }
  for (const family of selectors.families) {
    const hits = tests.filter((t) => familyOf(t.file) === family)
    if (hits.length === 0) errors.push(`--family ${family}: no spec in this family`)
    take(hits)
  }
  for (const text of selectors.greps) {
    const hits = tests.filter((t) => t.fullTitle.toLowerCase().includes(text.toLowerCase()))
    if (hits.length === 0) errors.push(`--grep ${text}: no test title contains this`)
    take(hits)
  }
  return { tests: [...chosen.values()].sort((a, b) => cmp(testKey(a), testKey(b))), errors }
}

// ---- tool outputs ----------------------------------------------------------------------

/** `tsc --pretty false` output → Map of e2e-relative file → [{ line, message }]. */
export function parseTsc(output) {
  const map = new Map()
  for (const m of output.matchAll(/^e2e\/(.+?)\((\d+),\d+\): error (TS\d+: .*)$/gm)) {
    if (!map.has(m[1])) map.set(m[1], [])
    map.get(m[1]).push({ line: Number(m[2]), message: m[3] })
  }
  return map
}

export function reviewedBodyHash(row, readSpecAt) {
  if (!row.commit) return null
  const source = readSpecAt(row.commit, row.file)
  if (!source) return null
  const title = row.title.split(' › ').at(-1)
  const calls = specCalls(source)
  const matches = calls.filter((call) => call.title === title || call.titlePrefix && title.startsWith(call.titlePrefix))
  const match = matches.length === 1 ? matches[0] : matches.find((call) => call.line === row.line)
  return match ? bodyHash(match.body) : null
}

/** The register's §5 test rows (with the latest batch named) and each finding's status. */
export function parseRegister(text) {
  const [a, b] = sectionRange(text, '## 5. Tests')
  const reports = text.slice(b).split(/^### Batch (\d+)\b/gm)
  const commits = new Map()
  for (let i = 1; i < reports.length; i += 2) {
    const review = reports[i + 1].match(/Commit at review[*: \n`]+([a-f0-9]{7,40})\b/i)
    const start = reports[i + 1].match(/Commit at start[*: \n`]+([a-f0-9]{7,40})\b/i)
    if (review || start) commits.set(Number(reports[i]), (review ?? start)[1])
  }
  const rows = parseRows(text.slice(a, b).split('\n')).map((r) => {
    const batches = [...r.change.matchAll(/\bBatch (\d+)/gi)].map((m) => Number(m[1]))
    const batch = batches.length ? Math.max(...batches) : null
    const commit = commits.get(batch)
    return { file: r.file, line: r.line, title: r.title, verdict: r.verdict, note: r.change, batch, ...(commit ? { commit } : {}) }
  })
  return { rows, status: new Map(parseFindings(text).map((f) => [f.id, f.status])) }
}

/** A Playwright JSON results file → Map of "file › full title" → last run, in words. */
export function parseResults(text) {
  const runs = new Map()
  walkSpecs(text, (spec, fullTitle) => {
    if (!spec.tests?.length) return
    const key = `${spec.file} › ${fullTitle}`
    if (!runs.has(key)) runs.set(key, [])
    runs.get(key).push(...spec.tests)
  })
  const map = new Map()
  for (const [key, tests] of runs) {
    const [test] = tests
    const retries = Math.max(0, (test.results?.length ?? 1) - 1)
    const words = { expected: 'passed', unexpected: 'failed', flaky: `flaky (passed on retry ${retries})`, skipped: 'skipped' }
    const expected = tests.filter((run) => run.status === 'expected').length
    const suffix = ` (${expected}/${tests.length} passed)`
    let result = words[test.status] ?? String(test.status)
    if (tests.length > 1) {
      if (tests.some((run) => run.status === 'unexpected')) result = 'failed' + suffix
      else if (tests.some((run) => run.status === 'flaky')) result = 'flaky' + suffix
      else if (expected > 0) result = 'passed' + suffix
    } else if (test.status === 'unexpected' && retries > 0) {
      result = `failed (${retries + 1} runs)`
    }
    map.set(key, result)
  }
  return map
}

// ---- header -----------------------------------------------------------------------------

/** The `Test Plan:` lines of a spec's leading comment block, with each citation. */
function planLines(source) {
  return headerPlanFields(source).map((field) => ({ ...field, parts: planCitations(field.text) }))
}

function headerItems(file, source, index, priv) {
  const items = []
  const collided = new Set(index.collisions.map((c) => c.key))
  for (const pl of planLines(source)) {
    const where = at(file, pl.line)
    if (pl.parts.some((p) => p.isPath)) {
      const notes = []
      const keyed = pl.parts.map((p) => {
        if (!p.isPath) return p.text
        const resolved = priv ? resolvePlan(p.cite, priv.planIndex, index.byKey) : null
        const key = resolved ? index.keyOf.get(resolved) ?? planKey(resolved) : planKey(p.cite)
        if (collided.has(key)) notes.push(`key "${key}" would name several plans`)
        if (priv && !resolved) notes.push(`plan not found: ${p.cite}`)
        return key + p.tail
      })
      const replacement = `${pl.prefix}${keyed.join(', ')}`.trim()
      items.push(item('header/plan-key', 'standard §1', where, `header cites a Test Plan path${notes.length ? `; ${notes.join('; ')}` : ''}`, `replace with: ${replacement}`, notes.length === 0))
    }
    for (const p of pl.parts.filter((x) => !x.isPath)) {
      const known = priv ? index.byKey.has(p.cite) : WELL_FORMED_KEY.test(p.cite)
      if (known) continue
      const why = collided.has(p.cite) ? `plan key "${p.cite}" names several plans` : priv ? `plan key "${p.cite}" names no known Test Plan` : `"${p.cite}" is not a well-formed plan key`
      items.push(item('header/plan-key', 'standard §1', where, why, 'cite the plan by its key (its file name without " Test Plan.md", lower case, hyphens), with the section', false))
    }
  }
  return items
}

// ---- the records --------------------------------------------------------------------------

function lintItem(file, m) {
  const where = at(file, m.line)
  if (m.ruleId === 'e2e/purpose-header') return item(m.messageId === 'missing' ? 'header/missing' : 'header/fields', 'standard §1', where, m.message, 'complete the header: "<Feature> — <scope> — Phase <id> (REQ-…)" then "Test Plan: <key> §<section>", or a NO-TRACE line', Boolean(m.fixable))
  if (m.ruleId === 'e2e/case-id') return item('title/case-id', 'standard §2', where, m.message, 'start the title with its Test Plan case ID; other IDs go in a covers annotation')
  if (m.ruleId === null || m.ruleId === undefined) return item(/^Parsing error/.test(m.message) ? 'lint/parse' : 'lint/directive', 'standard §8', where, m.message, 'fix the source so ESLint can check it')
  return item(`lint/${m.ruleId}`, CONFIG.ruleSections[m.ruleId] ?? 'standard §8', where, m.message,
    m.fixable ? 'apply the ESLint fix (npx eslint --fix)' : 'fix it, or disable the line with the reason (`-- <reason>`, alignment A6)', Boolean(m.fixable))
}

function tierItems(file, fileTests) {
  const lane = laneOf(file)
  const want = lane === 'perf' || lane === 'profile' ? lane : null
  const items = []
  const missing = want ? fileTests.filter((t) => !t.tags.includes(want)) : []
  if (missing.length) items.push(item('tier/tag', 'standard §5', at(file, missing[0].line), `${missing.length} of ${fileTests.length} tests in the ${lane} lane lack @${want}`, `tag each test (or the describe) { tag: '@${want}' }`))
  const stray = fileTests.filter((t) => ['perf', 'profile'].filter((tag) => tag !== want).some((tag) => t.tags.includes(tag)))
  if (stray.length) items.push(item('tier/tag', 'standard §5', at(file, stray[0].line), `${stray.length} tests carry @perf or @profile but the file runs in the ${lane} lane`, 'drop the tag, or move the spec into that lane in playwright.config.ts'))
  return items
}

function judgmentOf(test, priv, results, body, requirementTexts) {
  const rows = (priv.register?.rows ?? []).filter((r) => r.file === test.file && r.title === test.fullTitle && r.verdict !== 'Removed')
  const row = rows.at(-1)
  const note = row?.note ?? ''
  const status = priv.register?.status ?? new Map()
  const openFindings = [...new Set(note.match(/\bE2E-\d{3}\b/g) ?? [])].filter((id) => !CONFIG.closedFindings.includes(status.get(id))).sort()
  const lastRun = results?.get(`${test.file} › ${test.fullTitle}`) ?? null
  const reviewed = Boolean(row?.verdict)
  const recordedBody = note.match(/\bTraceability review: ([a-f0-9]{64})\b/)?.[1]
  const previousBody = recordedBody ?? (row && priv.reviewBody?.(row))
  const changedSinceReview = body && previousBody ? body !== previousBody : null
  const breakIt = [...note.matchAll(/(?:^|;\s*)Break-it: ([a-f0-9]{7,40} [^;]+? — [^;]+)(?=;|$)/g)].at(-1)?.[1]
  const breakBody = breakIt && priv.reviewBody ? priv.reviewBody({ ...row, commit: breakIt.split(' ')[0] }) : previousBody
  const breakItCurrent = breakIt && body && breakBody ? body === breakBody : null
  const hashes = new Map([...note.matchAll(/\bRequirement confirmed: (REQ-[\w.-]+) ([a-f0-9]{64})\b/g)].map((match) => match.slice(1, 3)))
  const requirementChanged = requirementTexts.some(([id, text]) => text && hashes.has(id) && hashes.get(id) !== contentHash(text))
  const needs = []
  if (/^(failed|flaky)/.test(lastRun ?? '')) needs.push('fix-run')
  if (!recordedBody || changedSinceReview || row?.verdict !== 'Conforms' || openFindings.length) needs.push('review')
  if (requirementChanged || requirementTexts.some(([id, text]) => text && !hashes.has(id))) needs.push('requirement-confirmation')
  if (breakItCurrent === false || changedSinceReview && !breakItCurrent) needs.push('break-it')
  return {
    review: reviewed ? `${row.verdict}${row.batch ? ` (batch ${row.batch})` : ''}` : 'none',
    round: recordedBody ? 'traceability' : reviewed ? 'earlier' : 'none',
    changedSinceReview,
    breakIt: breakIt ?? 'none',
    ...(breakIt ? { breakItCurrent } : {}),
    ...(priv.requirementText ? { requirementChanged } : {}),
    openFindings,
    lastRun,
    needs,
  }
}

function contextOf(resolution, index, readPlan, readRequirements, borrowedRequirements) {
  const cases = []
  for (const [id, plan] of resolution ?? []) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const line = readPlan(plan).split('\n').find((l) => new RegExp(`^\\|\\s*\\**\`?${escaped}\`?\\**\\s*\\|`).test(l))
    if (line) {
      const context = { id, plan: index.keyOf.get(plan) ?? planKey(plan), row: line.split('|').slice(1, -1).map((c) => c.trim()).join(' | ') }
      if (readRequirements) Object.assign(context, draftRequirements(id, readPlan(plan), readRequirements(plan), borrowedRequirements))
      cases.push(context)
    }
  }
  return { cases }
}

function fixturePathItems(file, source, readFixture, seen = new Set()) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const items = []
  for (const node of tree.statements) {
    if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue
    const name = node.moduleSpecifier.text
    if (!name.startsWith('.')) continue
    const module = path.posix.normalize(path.posix.join(path.posix.dirname(file), name))
    if (!module.startsWith('fixtures/')) continue
    const candidates = path.extname(module) ? [module] : [`${module}.ts`, `${module}.mjs`, `${module}/index.ts`]
    for (const dependency of candidates) {
      if (seen.has(dependency)) break
      const text = readFixture(dependency)
      if (text === undefined) continue
      seen.add(dependency)
      text.split('\n').forEach((line, index) => {
        const found = line.match(PRIVATE_DOCS)
        if (found) items.push(item('paths/private-docs', 'plan §4.2', at(dependency, index + 1), `fixture references ${found[0]}`, 'move synthetic input to e2e/fixtures or take the output path from the caller'))
      })
      items.push(...fixturePathItems(dependency, text, readFixture, seen))
      break
    }
  }
  return items
}

const stateOf = (fix, review, needs = []) => (fix.length ? 'fix' : review.length || needs.length ? 'review' : 'ok')

/**
 * Build the output records.
 * input: { tests (the whole list), selected, readSpec(file), lint: Map file → messages,
 *          types: Map file → errors | null (skipped), priv: null | { planIndex, readPlan,
 *          register }, results: Map | null, options: { context, verbose, all } }
 */
export function buildStatus({ tests, selected, readSpec, lint = new Map(), types = new Map(), priv = null, results = null, testIds = null, readFixture, options = {} }) {
  const index = priv?.planKeys
    ? { byKey: priv.planKeys, keyOf: new Map([...priv.planKeys].map(([key, file]) => [file, key])), collisions: [] }
    : planKeyIndex(priv?.planIndex ?? [])
  const chosen = [...new Map(selected.map((t) => [testKey(t), t])).values()].sort((a, b) => cmp(testKey(a), testKey(b)))
  const files = [...new Set(chosen.map((t) => t.file))].sort()

  // Private: the trace check over the whole list (coverage needs every test), then filtered.
  const traceFile = new Map()
  const traceTest = new Map()
  const resolutions = new Map()
  const uncovered = new Map()
  const uncoveredByFamily = new Map()
  const coverage = []
  if (priv) {
    const traceTests = tests.map((t) => ({ file: t.file, line: t.line, title: t.title, covers: t.covers ?? [], issue: t.annotations.some((a) => a.type === 'issue' && isIssueUrl(a.description)), ...(t.plan ? { plan: t.plan } : {}) }))
    const result = check(traceTests, { readSpec, planIndex: priv.planIndex, planKeys: index.byKey, readPlan: priv.readPlan })
    tests.forEach((t, i) => resolutions.set(testKey(t), traceTests[i].resolution))
    const push = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value) }
    const selectedFile = (f) => options.all || files.includes(f)
    for (const p of result.problems) {
      if (['no-plan', 'plan-missing', 'req-missing'].includes(p.kind)) {
        push(traceFile, p.where, item(`trace/${p.kind}`, 'standard §1', at(p.where, 1), p.message, p.kind === 'req-missing' ? 'cite only REQs the plan holds, or fix the plan' : 'name the Test Plan in the header (by key), or a NO-TRACE line'))
      } else if (['id-missing', 'id-ambiguous', 'plan-annotation'].includes(p.kind)) {
        push(traceTest, p.where, item(`trace/${p.kind}`, 'standard §2', `e2e/${p.where}`, p.message, p.kind === 'id-missing' ? "use a case ID from the header's plan, or add the case to the plan" : "name the test's plan with { type: 'plan', description: '<plan file>' }"))
      } else if (p.kind === 'case-duplicated') {
        const m = p.message.match(/^(\S+) is covered by \d+ tests: (.*)$/)
        if (!m) continue
        const hits = m[2].split(', ')
        for (const hit of hits) {
          const others = hits.filter((h) => h !== hit).map((h) => `e2e/${h}`).join(', ')
          push(traceTest, hit, item('trace/case-duplicated', 'standard §2', `e2e/${hit}`, `${m[1]} is also covered by ${others}`, 'keep one test per plan case: give the other its own case ID, or list the case in a covers annotation of one test only'))
        }
      } else if (p.kind === 'case-uncovered') {
        const m = p.message.match(/^(\S+) \((.+?)\)/)
        const plan = path.resolve(REPO_ROOT, p.where)
        if (m && selectedFile(m[2])) {
          const key = index.keyOf.get(plan) ?? planKey(plan)
          push(uncovered, key, m[1])
          push(uncoveredByFamily, familyOf(m[2]), `${key}:${m[1]}`)
        }
      }
    }
    for (const c of result.coverage) {
      const plan = path.resolve(REPO_ROOT, c.plan)
      coverage.push({ plan: index.keyOf.get(plan) ?? planKey(plan), cases: c.cases, covered: c.covered })
    }
  }

  const records = []
  const counts = { fix: 0, review: 0, ok: 0 }
  const families = new Map()
  let anyFix = false
  for (const file of files) {
    const source = readSpec(file)
    const lines = source.split('\n')
    const ranges = specCalls(source)
    const fileTests = tests.filter((t) => t.file === file)
    const mine = chosen.filter((t) => t.file === file)
    const fileFix = [...headerItems(file, source, index, priv), ...tierItems(file, fileTests), ...(traceFile.get(file) ?? [])]
    if (readFixture) fileFix.push(...fixturePathItems(file, source, readFixture))
    const planLineNos = new Set(planLines(source).flatMap(({ line, endLine }) =>
      Array.from({ length: endLine - line + 1 }, (_, i) => line + i),
    ))
    lines.forEach((text, i) => {
      if (!CONFIG.privateDocsAllow.includes(file) && !planLineNos.has(i + 1) && PRIVATE_DOCS.test(text)) {
        fileFix.push(item('paths/private-docs', 'plan §4.2', at(file, i + 1), `names a private docs path (${text.match(PRIVATE_DOCS)[0]})`, 'remove the path; cite a plan by its key in the header only'))
      }
      const home = text.match(HOME_PATH)
      if (home) fileFix.push(item('paths/home', 'plan §4.2', at(file, i + 1), `absolute home-folder path ${home[0]}`, 'use a temporary or fixture folder instead'))
    })
    for (const e of types?.get(file) ?? []) fileFix.push(item('types', 'standard §8', at(file, e.line), e.message, 'fix the type error (config/tsconfig.e2e.json)'))

    const testFix = new Map(mine.map((t) => [testKey(t), []]))
    const testReview = new Map(mine.map((t) => [testKey(t), []]))
    const fileReview = []
    for (const m of lint.get(file) ?? []) {
      const owners = fileTests.filter((t) => { const [a, b] = rangeOfTest(ranges, t); return a <= m.line && m.line <= b })
      if (m.ruleId === 'e2e/requirement') continue
      if (m.ruleId?.startsWith('e2e/') && !['e2e/purpose-header', 'e2e/case-id'].includes(m.ruleId)) {
        const review = item(`smell/${m.ruleId.slice(4)}`, 'alignment B3/B9', at(file, m.line), m.message, 'confirm the smell and fix it, or record the reason in a targeted disable comment')
        if (owners.length === 0) fileReview.push(review)
        for (const t of owners) testReview.get(testKey(t))?.push(review)
        continue
      }
      if (owners.length === 0) fileFix.push(lintItem(file, m))
      for (const t of owners) testFix.get(testKey(t))?.push(lintItem(file, m))
    }

    for (const missing of testIds?.missing ?? []) {
      if (missing.file !== `e2e/${file}`) continue
      const problem = item('test-id/missing', 'standard §4', at(file, missing.line), `No literal app declaration for "${missing.id}"`, 'confirm a dynamic definition or add the test ID to its app element')
      const owners = fileTests.filter((t) => { const [a, b] = rangeOfTest(ranges, t); return a <= missing.line && missing.line <= b })
      if (owners.length === 0) fileReview.push(problem)
      for (const t of owners) testReview.get(testKey(t))?.push(problem)
    }
    const testRecords = mine.map((t) => {
      const fix = testFix.get(testKey(t))
      const reqs = t.annotations.filter((a) => a.type === 'requirement')
      if (reqs.length === 0) fix.push(item('requirement/missing', 'plan §5', at(file, t.line), 'no requirement annotation', "add { type: 'requirement', description: 'REQ-<id>: When <trigger>, the <system> shall <response>.' }"))
      for (const r of reqs.filter((x) => !REQUIREMENT.test(x.description))) fix.push(item('requirement/template', 'plan §5', at(file, t.line), `"${r.description}" is not in the template form`, 'write one EARS statement with one “shall” per annotation'))
      fix.push(...(traceTest.get(`${file}:${t.line}`) ?? []))
      sortItems(fix)
      const review = sortItems(testReview.get(testKey(t)))
      const range = ranges.find((entry) => entry.line === t.line && entry.column === t.column) ?? ranges.find((entry) => entry.line === t.line)
      const resolved = [...new Set(resolutions.get(testKey(t))?.values() ?? [])]
      const requirementIds = new Set(reqs.map((annotation) => annotation.description?.split(':')[0]))
      // A case can prove a requirement borrowed from another plan without claiming that plan's case.
      const sources = new Map()
      for (const annotation of t.annotations.filter((a) => a.type === 'requirement-source')) {
        const [, id, key] = /^(REQ-[\w.-]+): ([a-z0-9][a-z0-9.-]*)$/.exec(annotation.description) ?? []
        const plan = index.byKey.get(key)
        if (!requirementIds.has(id) || sources.has(id) || !key || (priv && !plan)) {
          fix.push(item('requirement/source', 'plan §5', at(file, t.line), `Invalid or duplicate requirement source "${annotation.description}"`, 'name one known plan key for an annotated requirement, in the form REQ-<id>: <plan-key>'))
          sources.set(id, null)
        } else {
          sources.set(id, plan)
        }
      }
      const requirementTexts = new Map([...requirementIds].map((id) => {
        const plan = sources.get(id)
        const plans = sources.has(id) ? (plan ? [plan] : []) : resolved
        return [id, plans.length ? priv?.requirementText?.(id, plans) : null]
      }))
      if (priv?.requirementText && (resolved.length || sources.size)) {
        for (const annotation of reqs.filter((a) => REQUIREMENT.test(a.description))) {
          const id = annotation.description.split(':')[0]
          if (sources.has(id) && !sources.get(id)) continue
          if (!requirementTexts.get(id)) fix.push(item('requirement/unknown', 'plan §5', at(file, t.line), `${id} was not found in the selected Requirements document`, 'confirm the requirement ID and source that this test proves'))
        }
      }
      const borrowedRequirements = new Map([...requirementTexts].filter(([id]) => sources.has(id)))
      const context = priv && (options.context || fix.some((entry) => entry.check === 'requirement/missing'))
        ? contextOf(resolutions.get(testKey(t)), index, priv.readPlan, priv.readRequirements, borrowedRequirements) : null
      const drafts = context?.cases.flatMap((entry) => entry.drafts ?? []) ?? []
      const missing = fix.find((entry) => entry.check === 'requirement/missing')
      if (missing && drafts.length === 1) missing.draft = drafts[0].statement
      sortItems(fix)
      const judgment = priv ? judgmentOf(t, priv, results, range ? bodyHash(range.body) : null, [...requirementTexts]) : null
      const rec = { test: at(file, t.line), title: t.fullTitle, lane: laneOf(file), state: stateOf(fix, review, judgment?.needs), fix, review }
      if (options.verbose) {
        rec.pass = [
          ...(fix.some((i) => i.check.startsWith('requirement/')) ? [] : ['requirement']),
          ...(fix.some((i) => i.check.startsWith('lint/') || i.check.startsWith('title/')) ? [] : ['lint']),
          ...(priv && !fix.some((i) => i.check.startsWith('trace/')) ? ['trace'] : []),
        ]
      }
      if (judgment) rec.judgment = judgment
      if (context && options.context) rec.context = context
      return rec
    })

    sortItems(fileFix)
    sortItems(fileReview)
    const states = testRecords.map((r) => r.state)
    const state = fileFix.length || states.includes('fix') ? 'fix' : fileReview.length || states.includes('review') ? 'review' : 'ok'
    const rec = { file: `e2e/${file}`, state, fix: fileFix, review: fileReview }
    if (options.verbose) {
      // Each check that ran on the file, with the item prefixes that mean it failed.
      const ran = { header: ['header/missing', 'header/fields'], 'header/plan-key': ['header/plan-key'], 'paths/home': ['paths/home'], 'paths/private-docs': ['paths/private-docs'], 'tier/tag': ['tier/tag'], ...(types ? { types: ['types'] } : {}), lint: ['lint/'], ...(priv ? { trace: ['trace/'] } : {}) }
      rec.pass = Object.keys(ran).filter((c) => !fileFix.some((i) => ran[c].some((prefix) => i.check.startsWith(prefix))))
    }
    rec.tests = testRecords
    records.push(rec)
    if (state === 'fix') anyFix = true
    const family = familyOf(file)
    if (!families.has(family)) families.set(family, { family, files: 0, tests: 0, fix: 0, review: 0, ok: 0, uncovered: new Set(uncoveredByFamily.get(family)).size })
    const familyCounts = families.get(family)
    familyCounts.files++
    familyCounts.tests += states.length
    for (const s of states) {
      counts[s]++
      familyCounts[s]++
    }
  }

  const planRecords = [...uncovered].sort(([a], [b]) => cmp(a, b)).map(([plan, ids]) => ({ plan, uncovered: [...new Set(ids)].sort() }))
  if (options.all && testIds?.unused.length) records.push({ unusedTestIds: testIds.unused })
  const prefixCollisions = testIds?.prefixCollisions ?? []
  if (prefixCollisions.length) records.push({ testIdPrefixCollisions: prefixCollisions })
  records.push(...planRecords, ...[...families.values()].sort((a, b) => cmp(a.family, b.family)))
  const uncoveredCount = planRecords.reduce((n, r) => n + r.uncovered.length, 0)
  const exit = anyFix || prefixCollisions.length > 0 || (priv && uncoveredCount > 0) ? 1 : 0
  records.push({
    summary: true, files: files.length, tests: chosen.length, ...counts, uncovered: uncoveredCount,
    keyCollisions: index.collisions, private: Boolean(priv),
    ...(priv ? {} : { note: 'private checks skipped: ../docs/ not found' }),
    types: types !== null, exit,
  })
  // For the table only (people): coverage of the plans this selection touches.
  const touched = new Set(chosen.flatMap((t) => [...(resolutions.get(testKey(t))?.values() ?? [])]).map((p) => index.keyOf.get(p) ?? planKey(p)))
  Object.defineProperty(records, 'coverage', { value: coverage.filter((c) => options.all || touched.has(c.plan)).sort((a, b) => cmp(a.plan, b.plan)), enumerable: false })
  return records
}

export function selectedAutoEdits({ record, lint }) {
  const lines = new Set([...(record.fix ?? []), ...record.tests.flatMap((test) => test.fix)]
    .filter((item) => item.auto && item.check !== 'header/plan-key').map(lineOf))
  const ordered = lint.filter((message) => message.fix && lines.has(message.line))
    .map((message) => message.fix).sort((a, b) => a.range[0] - b.range[0] || a.range[1] - b.range[1])
  const nonoverlapping = []
  for (const edit of ordered) {
    if (edit.range[0] >= (nonoverlapping.at(-1)?.range[1] ?? 0)) nonoverlapping.push(edit)
  }
  return nonoverlapping
}

// ---- output ---------------------------------------------------------------------------------

export const formatJsonl = (records) => records.map((r) => JSON.stringify(r)).join('\n') + '\n'

export function formatTable(records) {
  const out = []
  const items = (list) => list.map((i) => `           ${i.check}: ${i.problem} (${i.at})`)
  for (const r of records) {
    if (r.file) {
      out.push(`${r.state.padEnd(6)} ${r.file}`, ...items([...r.fix, ...r.review]))
      for (const t of r.tests) {
        const why = t.judgment ? `  [${t.judgment.review}; needs ${t.judgment.needs.join(', ') || 'nothing'}]` : ''
        out.push(`  ${t.state.padEnd(6)} ${t.test}  ${t.title.length > 70 ? `${t.title.slice(0, 69)}…` : t.title}${why}`, ...items([...t.fix, ...t.review]))
        for (const c of t.context?.cases ?? []) out.push(`           context ${c.plan}: ${c.row}`)
      }
    } else if (r.plan) out.push(`plan   ${r.plan}: uncovered ${r.uncovered.join(', ')}`)
    else if (r.testIdPrefixCollisions) {
      for (const { file, line, id, prefix, owner } of r.testIdPrefixCollisions) {
        out.push(`fix    ${file}:${line}  ${id} uses the test ID prefix ${prefix} reserved by ${owner}`)
      }
    }
  }
  for (const c of records.coverage ?? []) out.push(`cover  ${c.plan}: ${c.covered}/${c.cases} (${c.cases ? Math.round((100 * c.covered) / c.cases) : 100}%)`)
  for (const r of records.filter((record) => record.family)) out.push(`${r.family}: ${r.tests} tests, ok ${r.ok}, review ${r.review}, fix ${r.fix}`)
  const s = records.at(-1)
  out.push(`${s.tests} tests in ${s.files} files: fix ${s.fix}, review ${s.review}, ok ${s.ok}; uncovered ${s.uncovered}; private ${s.private ? 'yes' : 'no'}; types ${s.types ? 'checked' : 'skipped'}; exit ${s.exit}`)
  return out.join('\n') + '\n'
}
