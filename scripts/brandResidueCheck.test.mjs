// Phase 20 (CoOperate Rename), REQ-029. Test Plan: cooperate-rename
// T-U-20.1.54: the residue check finds planted names with file and line,
// honours the allow list, and leaves the working tree's registry and dist alone.
// NO-TRACE: Temporary checkout dependency paths are covered by Leftover Trim Brief §4.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, test } from 'vitest'
import { nonsensePinned, runResidueCheck, scanForResidue } from './brand-residue-check.mjs'
import { readRenamedValues } from './brandNameMatcher.mjs'

const CHECK = path.join(import.meta.dirname, 'brand-residue-check.mjs')
let repo

/** A tiny repo: a registry, a dist folder, and a build step that writes the
 *  given source into dist/ the way a bundler would (names read from the registry). */
function fixtureRepo() {
  const root = mkdtempSync(path.join(tmpdir(), 'residue-fixture-'))
  mkdirSync(path.join(root, 'resources', 'brand'), { recursive: true })
  writeFileSync(path.join(root, 'resources', 'brand', 'brand.json'), JSON.stringify({ name: 'X', pinned: readRenamedValues().old }, null, 2))
  mkdirSync(path.join(root, 'dist'))
  writeFileSync(path.join(root, 'dist', 'existing.js'), 'export const before = 1\n')
  mkdirSync(path.join(root, 'resources', 'skills', 'demo'), { recursive: true })
  writeFileSync(path.join(root, 'resources', 'skills', 'demo', 'SKILL.md'), 'Run `{{brand.pinned.cliCommand}} --help`.\n')
  return root
}

const buildWriting = (source) => (copyRoot) => {
  const pinned = JSON.parse(readFileSync(path.join(copyRoot, 'resources', 'brand', 'brand.json'), 'utf8')).pinned
  mkdirSync(path.join(copyRoot, 'dist'), { recursive: true })
  writeFileSync(path.join(copyRoot, 'dist', 'main.js'), source(pinned))
}

const quiet = () => {}
const noAllow = []

beforeEach(() => { repo = fixtureRepo() })
afterEach(() => { rmSync(repo, { recursive: true, force: true }) })

test('T-U-20.1.54 a name read from the registry passes; a planted old value is reported with file and line', () => {
  const clean = runResidueCheck({ repoRoot: repo, allow: noAllow, log: quiet, build: buildWriting((p) => `const dir = ${JSON.stringify(p.projectDirName)}\n`) })
  expect(clean.findings).toStrictEqual([])

  const planted = runResidueCheck({
    repoRoot: repo, allow: noAllow, log: quiet,
    build: buildWriting((p) => `const dir = ${JSON.stringify(p.projectDirName)}\nconst bad = path.join(home, '.cate', 'x')\n`),
  })
  // '.cate' is both the home and the project folder name; either key names it.
  expect(planted.findings).toStrictEqual([expect.objectContaining({ file: 'dist/main.js', line: 2, name: '.cate', key: expect.stringMatching(/^(homeDirName|projectDirName)$/) })])
})

test('T-U-20.1.54 new values count as residue too, and comments do not', () => {
  const { findings } = runResidueCheck({
    repoRoot: repo, allow: noAllow, log: quiet,
    build: buildWriting(() => `// lives in ~/.cate/runtime\nconst run = 'cooperate --help'\n`),
  })
  expect(findings.map((f) => [f.line, f.name])).toStrictEqual([[2, 'cooperate']])
})

test('T-U-20.1.54 shipped text with a literal name is reported; tokens are not', () => {
  writeFileSync(path.join(repo, 'resources', 'skills', 'demo', 'SKILL.md'), 'Run `{{brand.pinned.cliCommand}} --help`.\nThen run `cate panel list`.\n')
  const { findings } = runResidueCheck({ repoRoot: repo, allow: noAllow, log: quiet, build: buildWriting(() => '') })
  expect(findings).toStrictEqual([expect.objectContaining({ file: 'resources/skills/demo/SKILL.md', line: 2, name: 'cate' })])
})

test('T-U-20.1.54 an allow-listed line is not reported; the same name elsewhere still is', () => {
  // Allow entries match the string that spells the name (code is searched string by string).
  const allow = [{ reason: 'stored id', path: '^dist/', word: '.cate', textPattern: /^\.cate \(stored\)$/g, pathPattern: /^dist\// }]
  const { findings } = runResidueCheck({
    repoRoot: repo, allow, log: quiet,
    build: buildWriting(() => `const a = '.cate (stored)'\nconst b = '.cate'\n`),
  })
  expect(findings.map((f) => f.line)).toStrictEqual([2])
})

test('T-U-20.1.54 the working tree registry and dist are unchanged afterwards', () => {
  const registry = readFileSync(path.join(repo, 'resources', 'brand', 'brand.json'), 'utf8')
  let built
  runResidueCheck({ repoRoot: repo, allow: noAllow, log: quiet, build: (copyRoot) => { built = copyRoot; buildWriting(() => "const x = 'cate'\n")(copyRoot) } })
  expect(built).not.toBe(repo)
  expect(readFileSync(path.join(repo, 'resources', 'brand', 'brand.json'), 'utf8')).toBe(registry)
  expect(execFileSync('ls', [path.join(repo, 'dist')]).toString().trim()).toBe('existing.js')
})

test('T-U-20.1.54 the build sees nonsense names only', () => {
  let seen
  runResidueCheck({ repoRoot: repo, allow: noAllow, log: quiet, build: (copyRoot) => { seen = JSON.parse(readFileSync(path.join(copyRoot, 'resources', 'brand', 'brand.json'), 'utf8')).pinned } })
  const real = new Set([...Object.values(readRenamedValues().old), ...Object.values(readRenamedValues().new)])
  for (const value of Object.values(seen)) expect(real.has(value), value).toBe(false)
  expect(Object.keys(seen)).toStrictEqual(Object.keys(nonsensePinned(readRenamedValues().old)))
})

test('T-U-20.1.54 the command line exits non-zero and lists file:line on residue, zero when clean', () => {
  mkdirSync(path.join(repo, 'scan'))
  writeFileSync(path.join(repo, 'scan', 'a.js'), "const ok = 1\nconst bad = 'X-Cate-Actor-Token'\n")
  let status = 0
  let out = ''
  try { execFileSync('node', [CHECK, '--scan', 'scan'], { cwd: repo }) } catch (error) { status = error.status; out = error.stdout.toString() }
  expect(status).toBe(1)
  expect(out).toContain('scan/a.js:2: "X-Cate-Actor-Token"')
  writeFileSync(path.join(repo, 'scan', 'a.js'), 'const ok = 1\n')
  expect(execFileSync('node', [CHECK, '--scan', 'scan'], { cwd: repo }).toString()).toContain('Clean.')
})

test('T-U-20.1.54 an allow-list entry without a reason is rejected', async () => {
  const { loadAllowList } = await import('./brand-residue-check.mjs')
  const file = path.join(repo, 'allow.json')
  writeFileSync(file, JSON.stringify({ entries: [{ word: '.cate' }] }))
  expect(() => loadAllowList(file)).toThrow(/without a reason/)
})

test('T-U-20.1.54 scanning skips binaries and source maps', () => {
  mkdirSync(path.join(repo, 'bin'))
  writeFileSync(path.join(repo, 'bin', 'node'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(" '.cate' ")]))
  writeFileSync(path.join(repo, 'bin', 'x.js.map'), "{\"sources\":[\"'.cate'\"]}")
  expect(scanForResidue({ roots: [path.join(repo, 'bin')], base: repo, allow: noAllow })).toStrictEqual([])
})

test('T-U-20.1.54 identifiers are internal names and are not searched; the same name in a string is', () => {
  const { findings } = runResidueCheck({
    repoRoot: repo, allow: noAllow, log: quiet,
    build: buildWriting(() => "const CATE_DIR = 1\nconst cate = window.x\nconst s = `CATE_TOKEN`\n"),
  })
  expect(findings.map((f) => [f.line, f.name])).toStrictEqual([[3, 'CATE_*']])
})

test('T-U-20.1.54 the product name and former names are not renamed items', () => {
  const { findings } = runResidueCheck({ repoRoot: repo, allow: noAllow, log: quiet, build: buildWriting(() => "const a = 'Cate'\nconst b = 'CoOperate'\n") })
  expect(findings).toStrictEqual([])
})

// Phase 20 (CoOperate Rename), REQ-028 criterion 1.
// T-U-20.2.05: after the switch, the old-value search builds the registry as it
// is (no nonsense swap) and reports an old value left in the build, but not the
// new values the build is now expected to hold.
describe('T-U-20.2.05 old values gone from the build', () => {
  const NEW = readRenamedValues().new
  const withNewRegistry = () => writeFileSync(path.join(repo, 'resources', 'brand', 'brand.json'), JSON.stringify({ name: 'X', pinned: NEW }, null, 2))

  it('T-U-20.2.05 a build that reads the new values from the registry has no old value', () => {
    withNewRegistry()
    let built
    const { findings } = runResidueCheck({
      repoRoot: repo, allow: noAllow, log: quiet, oldValuesOnly: true,
      build: (copyRoot) => { buildWriting((p) => { built = p; return `const dir = ${JSON.stringify(p.projectDirName)}\nconst cli = '${p.cliCommand}'\n` })(copyRoot) },
    })
    // The registry was not swapped: the build saw the real new values.
    expect(built).toStrictEqual(NEW)
    expect(findings).toStrictEqual([])
  })

  it('T-U-20.2.05 an old value left in the build is reported with file and line; an allow-listed one is not', () => {
    withNewRegistry()
    const build = buildWriting(() => `const cli = '${NEW.cliCommand}'\nconst tabs = '${OLD_START}newtab'\nconst dir = 'cate-agent/sessions'\n`)
    const plain = runResidueCheck({ repoRoot: repo, allow: noAllow, log: quiet, oldValuesOnly: true, build })
    expect(plain.findings.map((f) => [f.file, f.line, f.name])).toStrictEqual([['dist/main.js', 2, 'cate'], ['dist/main.js', 3, 'cate-agent']])
    const allowed = runResidueCheck({ repoRoot: repo, allow: [{ text: 'cate-agent/sessions', textPattern: /cate-agent\/sessions/g, reason: 'a folder kept on purpose' }], log: quiet, oldValuesOnly: true, build })
    expect(allowed.findings.map((f) => f.line)).toStrictEqual([2])
  })
})

const OLD_START = `${readRenamedValues().old.startPageScheme}://`

test('builds with a dependency path inside the neutral temporary checkout', () => {
  mkdirSync(path.join(repo, 'node_modules', 'example'), { recursive: true })
  writeFileSync(path.join(repo, 'node_modules', 'example', 'index.js'), 'export default 1\n')
  let dependencyPath

  const { findings } = runResidueCheck({
    repoRoot: repo,
    allow: noAllow,
    log: quiet,
    build: (copyRoot) => {
      const installed = path.join(copyRoot, 'node_modules', 'example', 'index.js')
      dependencyPath = path.relative(realpathSync(copyRoot), realpathSync(installed))
    },
  })

  expect(dependencyPath).toBe(path.join('node_modules', 'example', 'index.js'))
  expect(findings).toStrictEqual([])
})

test('recognizes the journal launcher aliases and still detects an unrelated branded variable', () => {
  const launchers = path.join(repo, 'dist', 'main', 'index.js')
  mkdirSync(path.dirname(launchers), { recursive: true })
  const example = '#!/bin/sh\n: "${COOPERATE_APP:-}"\n'
  writeFileSync(launchers, `const launcher = ${JSON.stringify(example)};\n`)
  const clean = scanForResidue({ roots: [launchers], base: repo })

  writeFileSync(launchers, `const launcher = ${JSON.stringify(example + ': "$COOPERATE_HOME"\n')};\n`)
  const contaminated = scanForResidue({ roots: [launchers], base: repo })

  expect(clean).toStrictEqual([])
  expect(contaminated).toContainEqual(expect.objectContaining({ key: 'envPrefix', line: 1 }))
})

test('accepts documented journal commands beside an internal schema key', () => {
  const bundle = path.join(repo, 'dist', 'main', 'index.js')
  mkdirSync(path.dirname(bundle), { recursive: true })
  const example = '#!/usr/bin/env node\n// schema x-cooperate\n// cooperate dev journal --help\n'
  writeFileSync(bundle, `const tool = ${JSON.stringify(example)};\n`)

  expect(scanForResidue({ roots: [bundle], base: repo })).toStrictEqual([])
})
