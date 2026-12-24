// =============================================================================
// unitStatus — the checks and record shapes behind `npm run test:unit:status`
// (scripts/unit-status.mjs). Pure functions: the command reads files, runs ESLint and the
// type check, and passes what it found in here.
//
// Design: Unit Test Review Plan §6.2,
// §6.4. A file's state is `fix` (a scripted check failed), `review` (a reviewer must decide
// something) or `ok`.
// =============================================================================

import path from 'node:path'
import ts from 'typescript'
import { CASE_ID, CASE_ID_TOKEN, COVERS_LINE, PLAN_LINE_SHAPE } from './eslint-rules/unit-test-calls.mjs'
import { requirementStatement } from './eslint-rules/unit-requirement.mjs'
import { contentHash } from './e2eStatus.mjs'

export const USAGE = `usage: node scripts/unit-status.mjs <test file>… | --all [options]
  --table            a view for people instead of JSON Lines
  --results <file>   a Vitest JSON report (npx vitest run … --reporter=json --outputFile=<file>)
  --baseline <file>  also print what changed against a baseline JSON Lines file
  --no-types         skip the type check (faster; types are not checked)
  --sync-register    add a register row for every test file (private checkout only)
  --write-baseline <file.jsonl>  with --all: write the baseline and its summary (<file>.md)`

// ---------------------------------------------------------------------------
// Arguments

const FLAGS = { '--all': 'all', '--table': 'table', '--sync-register': 'syncRegister' }
const VALUES = { '--results': 'results', '--baseline': 'baseline', '--write-baseline': 'writeBaseline' }

export function parseArgs(argv) {
  const args = { ok: true, files: [], all: false, table: false, types: true, results: null, baseline: null, syncRegister: false, writeBaseline: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (FLAGS[arg]) args[FLAGS[arg]] = true
    else if (arg === '--no-types') args.types = false
    else if (VALUES[arg]) {
      const value = argv[++i]
      if (!value || value.startsWith('--')) return { ok: false, error: `${arg} needs a file` }
      args[VALUES[arg]] = value
    } else if (arg.startsWith('--')) return { ok: false, error: `unknown option ${arg}` }
    else args.files.push(arg)
  }
  if (!args.all && args.files.length === 0 && !args.syncRegister) return { ok: false, error: 'name one or more test files, or --all' }
  return args
}

// ---------------------------------------------------------------------------
// Parsing a test file

const scriptKind = (file) => file.endsWith('.tsx') ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS
const parse = (source, file) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file))

function leaves(sourceFile) {
  const out = []
  const visit = (node) => {
    if (ts.isJSDoc(node)) return
    const children = node.getChildren(sourceFile)
    if (children.length > 0) children.forEach(visit)
    else if (node.kind !== ts.SyntaxKind.SyntaxList) out.push(node)
  }
  visit(sourceFile)
  return out
}

/** Every comment in the file, once, in order: { pos, text }. */
function comments(sourceFile) {
  const text = sourceFile.text
  const seen = new Map()
  for (const leaf of leaves(sourceFile)) {
    const ranges = [...(ts.getLeadingCommentRanges(text, leaf.getFullStart()) ?? []), ...(ts.getTrailingCommentRanges(text, leaf.end) ?? [])]
    for (const range of ranges) if (!seen.has(range.pos)) seen.set(range.pos, { pos: range.pos, text: text.slice(range.pos, range.end) })
  }
  return [...seen.values()].sort((a, b) => a.pos - b.pos)
}

const DIRECTIVE = /^\/[/*]\s*(?:eslint-|@vitest-environment\b)/

/** The requirement statements (wrapped lines joined) and `Covers:` lines, from each block of `//` lines. */
function traceComments(sourceFile) {
  const blocks = []
  let last = -2
  for (const comment of comments(sourceFile)) {
    if (!comment.text.startsWith('//')) { last = -2; continue }
    const line = sourceFile.getLineAndCharacterOfPosition(comment.pos).line
    if (line !== last + 1) blocks.push([])
    blocks.at(-1).push(comment.text.slice(2).trim())
    last = line
  }
  return blocks.flatMap((lines) => [...lines.filter((line) => COVERS_LINE.test(line)), requirementStatement(lines)].filter(Boolean))
}

/**
 * The first 12 hex characters of a hash of what a review confirms: the file's tokens without
 * layout or comments, except tool directives (an `eslint-disable` added since a review changes
 * it), requirement statements and `Covers:` lines.
 */
export function bodyHash(source, file) {
  const sourceFile = parse(source, file)
  const tokens = leaves(sourceFile).map((leaf) => leaf.getText(sourceFile))
  const directives = comments(sourceFile).filter((comment) => DIRECTIVE.test(comment.text)).map((comment) => comment.text.trim())
  return contentHash(JSON.stringify([tokens, directives, traceComments(sourceFile)])).slice(0, 12)
}

const calleeName = (expression) => ts.isIdentifier(expression) ? expression.text
  : ts.isPropertyAccessExpression(expression) ? expression.name.text : null

function walk(node, visit) {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}

const TEST_NAMES = new Set(['it', 'test'])
const SUITE_NAMES = new Set(['describe', 'suite'])

/** The base of a Vitest call: `it`, `test.skip`, `it.each(rows)` → it. */
function vitestBase(expression) {
  let node = expression
  while (node) {
    if (ts.isIdentifier(node)) return node.text
    if (ts.isPropertyAccessExpression(node)) node = node.expression
    else if (ts.isCallExpression(node)) node = node.expression
    else return null
  }
  return null
}

function literalTitle(node) {
  if (!node) return null
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) return node.head.text + '…'
  return null
}

const TRACED = new RegExp(`^(${CASE_ID})\\s+\\S`)

/** The Vitest tests and suites in a file whose titles start with a valid case ID. */
function tracedCalls(sourceFile) {
  const calls = []
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node) || node.arguments.length < 2) return
    const base = vitestBase(node.expression)
    if (!TEST_NAMES.has(base) && !SUITE_NAMES.has(base)) return
    const id = TRACED.exec(literalTitle(node.arguments[0]) ?? '')?.[1]
    if (id) calls.push({ id, line: sourceFile.getLineAndCharacterOfPosition(node.arguments[0].getStart(sourceFile)).line + 1 })
  })
  return calls
}

/** The `//` lines directly above a node's statement, without the `//`: contiguous, no blank line between. */
function commentBlockAbove(sourceFile, node) {
  const statement = ts.isExpressionStatement(node.parent) ? node.parent : node
  const text = sourceFile.text
  const lineOf = (pos) => sourceFile.getLineAndCharacterOfPosition(pos).line
  const lines = []
  let next = lineOf(statement.getStart(sourceFile))
  for (const range of (ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? []).reverse()) {
    if (range.kind !== ts.SyntaxKind.SingleLineCommentTrivia || lineOf(range.pos) !== next - 1) break
    lines.unshift(text.slice(range.pos + 2, range.end).trim())
    next = lineOf(range.pos)
  }
  return lines
}

/**
 * The tests and suites that trace to a plan case, by a case ID in the title or a `Covers:`
 * line above: { line, title, id, covers, statement } (the requirement statement, or null).
 */
export function testCarriers(source, file) {
  const sourceFile = parse(source, file)
  const out = []
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node) || node.arguments.length < 2) return
    const base = vitestBase(node.expression)
    if (!TEST_NAMES.has(base) && !SUITE_NAMES.has(base)) return
    const title = literalTitle(node.arguments[0])
    const id = TRACED.exec(title ?? '')?.[1] ?? null
    const block = commentBlockAbove(sourceFile, node)
    const covers = block.filter((line) => COVERS_LINE.test(line)).flatMap((line) => line.match(new RegExp(CASE_ID_TOKEN, 'g')) ?? [])
    if (!id && covers.length === 0) return
    out.push({ line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1, title, id, covers, statement: requirementStatement(block) })
  })
  return out
}

/** The `//` lines before the code, without the `//`. */
function headerLines(source) {
  const lines = []
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*\/\//.test(line)) lines.push(line.replace(/^\s*\/\/\s?/, '').trim())
    // A one-line block directive (`/* eslint-disable … */`) may come before the header.
    else if (line.trim() !== '' && !/^\s*\/\*.*\*\/\s*$/.test(line)) break
  }
  return lines
}

/** The plan keys a file's header names, in order, each once; none when the line isn't in the standard's shape (lint reports it). */
export function headerPlanKeys(source) {
  const line = headerLines(source).find((text) => PLAN_LINE_SHAPE.test(text))
  return line ? [...new Set([...line.matchAll(/([a-z0-9][a-z0-9-]*) §/g)].map((match) => match[1]))] : []
}

// ---------------------------------------------------------------------------
// Review flags (smells)

/** Project modules a test may mock: the boundary list (.agents/skills/common/unit-tests.project.md). */
export const BOUNDARY_MODULES = new Set(['src/main/logger', 'src/renderer/lib/logger'])
const ALIASES = { '@main/': 'src/main/', '@shared/': 'src/shared/', '@renderer/': 'src/renderer/' }

/** The project module a mock specifier names, or null for a package. */
function projectModule(specifier, file) {
  const alias = Object.keys(ALIASES).find((prefix) => specifier.startsWith(prefix))
  let resolved
  if (alias) resolved = ALIASES[alias] + specifier.slice(alias.length)
  else if (specifier.startsWith('.')) resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier))
  else return null
  return resolved.replace(/\.(?:[cm]?[jt]sx?)$/, '').replace(/\/index$/, '')
}

const CALL_ASSERTION = /^(?:toHaveBeenCalled\w*|toBeCalled\w*|toHaveBeenNthCalledWith|toHaveBeenLastCalledWith|toHaveReturned\w*)$/
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/
const SLEEP_NAMES = new Set(['sleep', 'delay', 'wait'])

function insideNewPromise(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isNewExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === 'Promise') return true
  }
  return false
}

function stringsIn(node) {
  const out = []
  walk(node, (child) => { if (ts.isStringLiteral(child) || ts.isNoSubstitutionTemplateLiteral(child)) out.push(child.text) })
  return out
}

/** What a reviewer should look at: counts of patterns the standard flags (standard §11). */
export function smells(source, file) {
  const sourceFile = parse(source, file)
  const found = { projectMocks: [], sourceTextReads: 0, callAssertions: 0, sleeps: 0, homePaths: 0, disables: 0, draftRequirements: 0 }
  walk(sourceFile, (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.endsWith('?raw')) found.sourceTextReads++
    if (ts.isStringLiteral(node) && node.text.startsWith('~/')) found.homePaths++
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'HOME' && node.expression.getText(sourceFile) === 'process.env') found.homePaths++
    if (ts.isPropertyAccessExpression(node) && CALL_ASSERTION.test(node.name.text) && ts.isCallExpression(node.parent)) found.callAssertions++
    if (!ts.isCallExpression(node)) return
    const name = calleeName(node.expression)
    const callee = node.expression.getText(sourceFile)
    if (callee === 'vi.mock' || callee === 'vi.doMock') {
      const [target] = node.arguments
      const specifier = target && ts.isStringLiteral(target) ? target.text
        : target && ts.isCallExpression(target) && target.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(target.arguments[0]) ? target.arguments[0].text : null
      const module = specifier && projectModule(specifier, file)
      if (module && !BOUNDARY_MODULES.has(module)) found.projectMocks.push(module)
    } else if ((name === 'readFileSync' || name === 'readFile') && node.arguments[0] && stringsIn(node.arguments[0]).some((text) => SOURCE_FILE.test(text))) {
      found.sourceTextReads++
    } else if (name === 'setTimeout' && insideNewPromise(node)) {
      found.sleeps++
    } else if (SLEEP_NAMES.has(name) && node.arguments.length === 1 && ts.isNumericLiteral(node.arguments[0])) {
      found.sleeps++
    } else if (name === 'homedir') {
      found.homePaths++
    }
  })
  for (const comment of comments(sourceFile)) {
    if (/eslint-disable/.test(comment.text)) found.disables++
    if (/^\/\/\s*Requirement \(draft\):/.test(comment.text)) found.draftRequirements++
  }
  return found
}

// ---------------------------------------------------------------------------
// Areas (.agents/skills/common/unit-tests.project.md, Areas), in review order

const AREAS = [
  ['Server and joining', ['src/main/serve/', 'src/main/runtime/', 'src/runtime/']],
  ['IPC', ['src/main/ipc/']],
  ['Extensions', ['src/main/extensions/', 'src/main/extensionData/']],
  ['Sources and actions', ['src/main/sources/', 'src/main/actions/']],
  ['Workspace model', ['src/main/workspaceModel/', /^src\/main\/workspace[^/]*$/]],
  ['Rest of src/main', ['src/main/']],
  ['Agent main', ['src/agent/main/']],
  ['Agent renderer and extensions', ['src/agent/']],
  ['Renderer stores', ['src/renderer/stores/']],
  ['Renderer lib', ['src/renderer/lib/']],
  ['Renderer panels, canvas and shells', ['src/renderer/panels/', 'src/renderer/canvas/', 'src/renderer/shells/']],
  ['Rest of src/renderer', ['src/renderer/']],
  ['Shared, preload, CLI and other src', ['src/']],
  ['Scripts and fixtures', ['scripts/', 'e2e/', 'scripts/mutation/']],
]
export const AREA_ORDER = [...AREAS.map(([name]) => name), 'Engine suites']

export function areaOf(file, lane) {
  if (lane === 'engines') return 'Engine suites'
  for (const [name, matchers] of AREAS) {
    if (matchers.some((matcher) => typeof matcher === 'string' ? file.startsWith(matcher) : matcher.test(file))) return name
  }
  return 'Shared, preload, CLI and other src'
}

// ---------------------------------------------------------------------------
// Vitest results

/** A Vitest JSON report → Map of file (relative to the app) → { passed, failed, skipped, error }. */
export function parseResults(text, root) {
  const results = new Map()
  for (const suite of JSON.parse(text).testResults ?? []) {
    const file = path.relative(root, suite.name).split(path.sep).join('/')
    const count = (statuses) => (suite.assertionResults ?? []).filter((test) => statuses.includes(test.status)).length
    const failed = count(['failed'])
    results.set(file, {
      passed: count(['passed']), failed, skipped: count(['skipped', 'pending', 'todo']),
      error: suite.status === 'failed' && failed === 0 ? (suite.message || 'failed') : null,
    })
  }
  return results
}

// ---------------------------------------------------------------------------
// The type check

/** `tsc --listFiles --pretty false` output → { errors: Map file → ["line: TSnnnn message"], files: Set } (files relative to root). */
export function parseTsc(output, root) {
  const errors = new Map()
  const files = new Set()
  for (const line of output.split(/\r?\n/)) {
    const error = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/.exec(line)
    if (error) {
      const file = path.isAbsolute(error[1]) ? path.relative(root, error[1]) : error[1]
      if (!errors.has(file)) errors.set(file, [])
      errors.get(file).push(`${error[2]}: ${error[3]} ${error[4]}`)
    } else if (path.isAbsolute(line.trim()) && !line.includes('/node_modules/')) {
      files.add(path.relative(root, line.trim()).split(path.sep).join('/'))
    }
  }
  return { errors, files }
}

// ---------------------------------------------------------------------------
// The register (.agents/skills/unit-tests/references/register-template.md)

export const REGISTER_HEADER = '| File | Tests | Verdict | Review | Proof | Change made / findings |\n|---|---|---|---|---|---|'
const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim())

function filesSection(text) {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => /^## 5\. Files\b/.test(line))
  if (start < 0) throw new Error('the register has no "## 5. Files" section')
  const after = lines.findIndex((line, index) => index > start && /^## /.test(line))
  return { lines, start, end: after < 0 ? lines.length : after }
}

/** The register's file rows: Map of file → { tests, verdict, review, breakIts, mutations, requirements, findings }. */
export function parseRegister(text) {
  const { lines, start, end } = filesSection(text)
  const rows = new Map()
  for (const line of lines.slice(start, end)) {
    if (!line.startsWith('| `')) continue
    const [file, tests, verdict] = cells(line)
    const review = /Review: (\S+) ([0-9a-f]{7,40}) ([0-9a-f]{12})/.exec(line)
    rows.set(file.replace(/`/g, ''), {
      tests, verdict,
      review: review ? { batch: review[1], commit: review[2], hash: review[3] } : null,
      breakIts: (line.match(/Break-it:/g) ?? []).length,
      mutations: [...line.matchAll(/Mutation: ([^`;|]+)/g)].map((match) => match[1].trim()),
      requirements: [...line.matchAll(/Requirement: \S+?:(\d+) ((?:REQ|INV|DGAP)-[\w.-]+) ([0-9a-f]{12})/g)].map((match) => ({ line: Number(match[1]), id: match[2], hash: match[3] })),
      findings: [...new Set(line.match(/UNIT-\d{3,}/g) ?? [])],
    })
  }
  return rows
}

/** The findings that are still Open or Decided. */
export function openFindings(text) {
  const open = new Set()
  for (const entry of text.split(/^### (?=UNIT-\d)/m).slice(1)) {
    const id = /^UNIT-\d+/.exec(entry)[0]
    const status = /^\|\s*Status\s*\|\s*([^|]+?)\s*\|/m.exec(entry)?.[1]
    if (status === 'Open' || status === 'Decided') open.add(id)
  }
  return open
}

/**
 * Give every test file a row in §5, under its area: new files get an empty row, existing rows
 * are kept as written, and a file no longer in the suite keeps its row marked Removed.
 * Text before the first area heading is kept. Running it twice changes nothing.
 */
export function syncRegister(text, files) {
  const { lines, start, end } = filesSection(text)
  const section = lines.slice(start + 1, end)
  const firstArea = section.findIndex((line) => line.startsWith('### '))
  const intro = (firstArea < 0 ? section : section.slice(0, firstArea)).join('\n').trim()
  const existing = new Map()
  let area = null
  for (const line of section) {
    if (line.startsWith('### ')) area = line.slice(4).trim()
    else if (line.startsWith('| `')) existing.set(cells(line)[0].replace(/`/g, ''), { line, area })
  }
  const byArea = new Map(AREA_ORDER.map((name) => [name, []]))
  const place = (name, file, line) => {
    if (!byArea.has(name)) byArea.set(name, [])
    byArea.get(name).push({ file, line })
  }
  const current = new Set(files.map((entry) => entry.file))
  for (const { file, area: name } of files) {
    place(name, file, existing.get(file)?.line ?? `| \`${file}\` | — | — | — | — | |`)
  }
  for (const [file, { line, area: name }] of existing) {
    if (current.has(file)) continue
    const parts = line.split(/(?<!\\)\|/)
    if (parts[3].trim() !== 'Removed') parts[3] = ' Removed '
    place(name ?? AREA_ORDER.at(-1), file, parts.join('|'))
  }
  const blocks = [...byArea].filter(([, rows]) => rows.length > 0).map(([name, rows]) =>
    [`### ${name}`, '', REGISTER_HEADER, ...rows.sort((a, b) => a.file.localeCompare(b.file)).map((row) => row.line)].join('\n'))
  const body = [lines[start], '', ...(intro ? [intro, ''] : []), blocks.join('\n\n'), '']
  return [...lines.slice(0, start), ...body, ...lines.slice(end)].join('\n')
}

// ---------------------------------------------------------------------------
// Traceability (private half: needs the plans)

const SHORT_ID = /^T-[UI]-\d{2,3}$/
const idPattern = (id) => new RegExp(`(?<![\\w.-])${id.replace(/[.]/g, '\\.')}(?![\\w.])`)

/** Problems with a file's plan line and case IDs, given the plan-key lookup and a plan reader. */
export function planProblems(source, { plans, readPlan }) {
  const keys = headerPlanKeys(source)
  if (keys.length === 0) return []
  const unknown = keys.filter((key) => !plans.has(key))
  if (unknown.length > 0) return unknown.map((key) => `plan key "${key}" is not in plan-keys.json`)
  const texts = keys.map((key) => readPlan(plans.get(key)))
  const sourceFile = parse(source, 'file.ts')
  const covers = comments(sourceFile).flatMap((comment) => /^\/\/\s*Covers:/.test(comment.text) ? comment.text.match(new RegExp(CASE_ID_TOKEN, 'g')) ?? [] : [])
  const ids = [...new Set([...tracedCalls(sourceFile).map((call) => call.id), ...covers])]
  return ids.filter((id) => !texts.some((text) => idPattern(id).test(text))).map((id) => `${id} is not in the plan(s) the header names`)
}

/**
 * Every traced test and suite in the suite, keyed so that two entries under one key are the
 * same case: a phase-qualified ID is unique project-wide; a short ID within its file's plan
 * keys (or, with no plan line, within its file).
 */
export function caseIdIndex(files) {
  const index = new Map()
  for (const { file, source } of files) {
    const keys = headerPlanKeys(source)
    for (const { id, line } of tracedCalls(parse(source, file))) {
      // A short ID is filed once under each plan the header names, so files sharing any plan meet.
      const scopes = SHORT_ID.test(id) ? (keys.length > 0 ? keys : [file]).map((scope) => `${scope}|${id}`) : [id]
      for (const key of scopes) {
        if (!index.has(key)) index.set(key, [])
        index.get(key).push({ file, line, id })
      }
    }
  }
  return index
}

/** For each case ID in a file, where else the suite uses it. */
export function duplicateIds(file, index) {
  const out = []
  for (const entries of index.values()) {
    if (entries.length < 2) continue
    for (const own of entries.filter((entry) => entry.file === file).sort((a, b) => a.line - b.line)) {
      for (const other of entries) {
        if (other === own) continue
        out.push(`${own.id} is also used at ${other.file}:${other.line}`)
      }
    }
  }
  return [...new Set(out)]
}

// ---------------------------------------------------------------------------
// Records

/**
 * One file's status record.
 * lint: ESLint messages; typeChecked: false when the type check doesn't include the file
 * (null when not applicable or not run); results: null (not given), 'absent' or the parsed
 * outcome; row: the register row; requirementHashes: `<line>|<id>` of each record → hash of its current text.
 */
export function buildRecord({ file, lane, source, lint = [], typeChecked = null, typeErrors = [], results = null, row, planProblems: trace = [],
  duplicates = [], requirementHashes = new Map(), openFindings: open = new Set() }) {
  const hash = bodyHash(source, file)
  const found = smells(source, file)
  const lintCounts = {}
  for (const message of lint) lintCounts[message.ruleId ?? 'parse'] = (lintCounts[message.ruleId ?? 'parse'] ?? 0) + 1
  const fix = [
    ...Object.keys(lintCounts).sort().map((rule) => `lint: ${rule} ×${lintCounts[rule]}`),
    ...typeErrors.map((error) => `types: ${error}`),
    ...(typeChecked === false ? ['types: not in the type-checked program'] : []),
    ...trace.map((problem) => `trace: ${problem}`),
    ...duplicates.map((problem) => `duplicate ID: ${problem}`),
  ]
  if (results === 'absent') fix.push('tests: not in the results file')
  else if (results?.error) fix.push(`tests: file failed: ${results.error}`)
  else if (results?.failed > 0) fix.push(`tests: ${results.failed} failed`)

  const reviewCurrent = Boolean(row?.review) && row.review.hash === hash
  const review = []
  if (!row?.review) review.push('not reviewed')
  else if (!reviewCurrent) review.push(`reviewed code changed since review ${row.review.batch}`)
  if (!reviewCurrent) {
    if (found.projectMocks.length > 0) review.push(`project mocks: ${found.projectMocks.join(', ')}`)
    if (found.sourceTextReads > 0) review.push(`source-text reads: ${found.sourceTextReads}`)
    if (found.sleeps > 0) review.push(`sleeps: ${found.sleeps}`)
    if (found.homePaths > 0) review.push(`home-folder paths: ${found.homePaths}`)
    if (found.disables > 0) review.push(`lint disables: ${found.disables}`)
  }
  if (found.draftRequirements > 0) review.push(`requirement statements still draft: ${found.draftRequirements}`)
  for (const id of row?.findings ?? []) if (open.has(id)) review.push(`open finding ${id}`)
  for (const requirement of row?.requirements ?? []) {
    const current = requirementHashes.get(`${requirement.line}|${requirement.id}`)
    if (current && current !== requirement.hash) review.push(`${requirement.id} text changed since line ${requirement.line} was confirmed`)
  }

  return {
    file, lane, area: areaOf(file, lane), state: fix.length > 0 ? 'fix' : review.length > 0 ? 'review' : 'ok', hash,
    fix, review, lint: lintCounts, smells: found,
    judgment: {
      verdict: row?.verdict ?? null, reviewCurrent, breakIts: row?.breakIts ?? 0, mutations: row?.mutations ?? [],
      findings: (row?.findings ?? []).filter((id) => open.has(id)),
    },
  }
}

// ---------------------------------------------------------------------------
// Baseline (Unit Test Review Plan §6.2): per-file counts, no timestamps or paths

export function baselineRecords(records) {
  const sorted = (object) => Object.fromEntries(Object.keys(object).sort().map((key) => [key, object[key]]))
  return [...records].sort((a, b) => a.file.localeCompare(b.file)).map((record) => ({
    file: record.file, area: record.area, state: record.state, lint: sorted(record.lint),
    smells: sorted(Object.fromEntries(Object.entries(record.smells).map(([name, value]) => [name, Array.isArray(value) ? value.length : value]))),
  }))
}

export function baselineMarkdown(baseline, { commit, date }) {
  const sum = (values) => values.reduce((a, b) => a + b, 0)
  const warnings = (record) => sum(Object.values(record.lint))
  const lines = ['# Unit test review baseline', '',
    `Generated ${date} at commit \`${commit}\` by \`npm run test:unit:status -- --all --write-baseline baseline.jsonl\`. The per-file counts are in \`baseline.jsonl\` beside this file; each batch report diffs its files against it (\`--baseline\`).`, '',
    '## By area', '', '| Area | Files | fix | review | ok | Lint warnings |', '|---|---|---|---|---|---|']
  const row = (name, records) => `| ${name} | ${records.length} | ${['fix', 'review', 'ok'].map((state) => records.filter((r) => r.state === state).length).join(' | ')} | ${sum(records.map(warnings))} |`
  for (const area of AREA_ORDER) {
    const records = baseline.filter((record) => record.area === area)
    if (records.length > 0) lines.push(row(area, records))
  }
  lines.push(row('**Total**', baseline), '', '## Lint warnings by rule', '', '| Rule | Warnings |', '|---|---|')
  const rules = new Map()
  for (const record of baseline) for (const [rule, count] of Object.entries(record.lint)) rules.set(rule, (rules.get(rule) ?? 0) + count)
  for (const [rule, count] of [...rules].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) lines.push(`| ${rule} | ${count} |`)
  lines.push('', '## Review flags', '', '| Flag | Files | Count |', '|---|---|---|')
  const flags = [...new Set(baseline.flatMap((record) => Object.keys(record.smells)))].sort()
  for (const flag of flags) {
    const counts = baseline.map((record) => record.smells[flag] ?? 0)
    lines.push(`| ${flag} | ${counts.filter((count) => count > 0).length} | ${sum(counts)} |`)
  }
  return lines.join('\n') + '\n'
}

// ---------------------------------------------------------------------------
// Output

export const formatJsonl = (records) => records.map((record) => JSON.stringify(record)).join('\n') + '\n'

export function formatTable(records) {
  const width = Math.max(4, ...records.map((record) => record.file.length)) + 2
  const lines = [`${'STATE'.padEnd(8)}${'FILE'.padEnd(width)}NEEDS`]
  for (const record of records) lines.push(`${record.state.padEnd(8)}${record.file.padEnd(width)}${[...record.fix, ...record.review].join('; ')}`.trimEnd())
  return lines.join('\n') + '\n'
}

/** What changed for each file against a baseline: its state and each lint rule whose count moved. */
export function diffBaseline(records, baseline) {
  const before = new Map(baseline.map((record) => [record.file, record]))
  const out = []
  for (const record of records) {
    const old = before.get(record.file)
    const oldLint = old?.lint ?? {}
    const lint = {}
    for (const rule of [...new Set([...Object.keys(oldLint), ...Object.keys(record.lint)])].sort()) {
      const [a, b] = [oldLint[rule] ?? 0, record.lint[rule] ?? 0]
      if (a !== b) lint[rule] = `${a} → ${b}`
    }
    const state = `${old?.state ?? 'new'} → ${record.state}`
    if (Object.keys(lint).length > 0 || old?.state !== record.state) out.push({ file: record.file, state, lint })
  }
  return out
}
