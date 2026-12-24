#!/usr/bin/env node
// =============================================================================
// Brand residue check (Requirements REQ-029).
//
// Proves no renamed name (Requirements §7.1) is spelled out anywhere the app
// ships. It copies the repo to a temporary folder, replaces every `pinned`
// value in the copy's resources/brand/brand.json with a nonsense name, builds the app and
// the runtime tarball there, and searches the output, plus the shipped skills,
// agent profile and add-ons, for every real old and new value
// (scripts/brand-renamed-values.json). A value found there was typed as a
// literal instead of read from the registry.
//
// Code comments are not searched: JS/TS is stripped of comments (esbuild)
// before the search, and each match is mapped back to its source line.
// Matches listed in scripts/brand-residue-allow.json (each with a reason) are
// ignored. The working tree's registry and dist/ are never touched.
//
//   node scripts/brand-residue-check.mjs            full check (builds; minutes)
//   node scripts/brand-residue-check.mjs --keep     keep the temporary copy
//   node scripts/brand-residue-check.mjs --scan <dir>…   search folders only
//   node scripts/brand-residue-check.mjs --old-values   build a copy with the
//        registry as it is (no swap) and search it for the old values only
//        (REQ-028: nothing old is left after the switch)
// Exit code: 0 clean, 1 residue found, 2 the check itself failed.
// =============================================================================

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as babelParse } from '@babel/parser'
import { renamedNamePatterns, readRenamedValues } from './brandNameMatcher.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(HERE, '..')

/** Nonsense values, one per pinned key, that can't occur by accident. */
export function nonsensePinned(pinned) {
  return Object.fromEntries(Object.keys(pinned).map((key, index) => {
    const tag = `qx${index}`
    const value = {
      envPrefix: `QXENV${index}_`,
      skillPrefix: `qxskill${index}-`,
      addonPrefix: `qxaddon${index}-`,
      appId: `qx.residue.app${index}`,
      actorHeader: `X-Qx${index}-Actor`,
      extensionGlobal: `qxglobal${index}`,
      extensionParamPrefix: `qxparam${index}`,
      userDataDirName: `QxUserData${index}`,
    }[key] ?? (pinned[key].startsWith('.') ? `.${tag}folder` : `${tag}name`)
    return [key, value]
  }))
}

// --- Allow list ---------------------------------------------------------------

export function loadAllowList(file = path.join(HERE, 'brand-residue-allow.json')) {
  const entries = JSON.parse(readFileSync(file, 'utf8')).entries ?? []
  for (const entry of entries) {
    if (!entry.reason?.trim()) throw new Error(`allow-list entry without a reason: ${JSON.stringify(entry)}`)
  }
  return entries.map((entry) => ({
    ...entry,
    textPattern: entry.text ? new RegExp(entry.text, 'g') : null,
    pathPattern: entry.path ? new RegExp(entry.path) : null,
  }))
}

// --- Search -------------------------------------------------------------------

const SKIP_DIRS = new Set(['node_modules', '.git'])
const TEXT_EXTENSIONS = new Set(['.js', '.cjs', '.mjs', '.ts', '.tsx', '.json', '.md', '.html', '.css', '.txt', '.yaml', '.yml', '.sh', '.cmd', ''])
const CODE_EXTENSIONS = new Set(['.js', '.cjs', '.mjs', '.ts', '.tsx'])

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(full)
    // Tests ship nowhere (the installers copy only the add-on's own files).
    else if (entry.isFile() && !/\.(test|itest)\.|test-support/.test(entry.name)) yield full
  }
}

function isText(file) {
  if (file.endsWith('.map')) return false
  if (!TEXT_EXTENSIONS.has(path.extname(file))) return false
  if (statSync(file).size > 64 * 1024 * 1024) return false
  const head = readFileSync(file).subarray(0, 4096)
  return !head.includes(0)
}

/**
 * The text of a file that can spell a name, as `{ line, text }` segments. In
 * code (JS/TS/JSX) that is only string literals, template text and JSX text:
 * comments and identifiers are internal (Requirements §3.2), as in the lint
 * rule. Other text files are searched line by line. A file that doesn't parse
 * is searched line by line too, so nothing is skipped.
 */
export function searchableSegments(file, text) {
  const lines = () => text.split('\n').map((line, index) => ({ line: index + 1, text: line }))
  if (!CODE_EXTENSIONS.has(path.extname(file))) return lines()
  const ts = /\.tsx?$/.test(file)
  let tokens
  try {
    tokens = babelParse(text, {
      sourceType: 'unambiguous', tokens: true, errorRecovery: true, allowReturnOutsideFunction: true,
      allowImportExportEverywhere: true, allowAwaitOutsideFunction: true, allowUndeclaredExports: true,
      plugins: ts ? ['typescript', ...(file.endsWith('.tsx') ? ['jsx'] : [])] : ['jsx'],
    }).tokens
  } catch {
    return lines()
  }
  const segments = []
  for (const token of tokens ?? []) {
    const label = token.type?.label ?? token.type
    if (label !== 'string' && label !== 'template' && label !== 'jsxText') continue
    const value = typeof token.value === 'string' ? token.value : text.slice(token.start, token.end)
    if (value.trim()) segments.push({ line: token.loc.start.line, text: value })
  }
  return segments
}

function allowed(entry, relative, line, { word, pattern }) {
  if (entry.pathPattern && !entry.pathPattern.test(relative)) return false
  if (entry.word && entry.word !== word) return false
  if (!entry.textPattern) return true
  entry.textPattern.lastIndex = 0
  const without = line.replace(entry.textPattern, ' ')
  return !new RegExp(pattern).test(without)
}

/**
 * Search `roots` for spelled-out renamed names. Returns one finding per
 * (file, line, name) not covered by the allow list.
 */
export function scanForResidue({ roots, base = REPO_ROOT, patterns = renamedNamePatterns(realValueSets(), productNames()), allow = loadAllowList() }) {
  const findings = []
  // Longest names first, so '.cate' is reported once, not also as 'cate'.
  const ordered = [...patterns].sort((a, b) => b.word.length - a.word.length)
  for (const root of roots) {
    if (!existsSync(root)) continue
    const files = statSync(root).isFile() ? [root] : walk(root)
    for (const file of files) {
      if (!isText(file)) continue
      const text = readFileSync(file, 'utf8')
      const present = ordered.filter((entry) => { entry.pattern.lastIndex = 0; return entry.pattern.test(text) })
      if (!present.length) continue
      const relative = path.relative(base, file).split(path.sep).join('/')
      for (const segment of searchableSegments(file, text)) {
        const spans = []
        for (const entry of present) {
          entry.pattern.lastIndex = 0
          for (const match of segment.text.matchAll(entry.pattern)) {
            const span = [match.index, match.index + match[0].length]
            if (spans.some(([from, to]) => span[0] >= from && span[1] <= to)) continue
            spans.push(span)
            if (allow.some((rule) => allowed(rule, relative, segment.text, entry))) continue
            findings.push({ file: relative, line: segment.line, name: entry.word, key: entry.key, text: segment.text.trim().slice(0, 200) })
          }
        }
      }
    }
  }
  return findings
}

/** The product's name and former names: the name rule's business, and shipped on purpose. */
export function productNames() {
  const brand = JSON.parse(readFileSync(path.join(REPO_ROOT, 'resources', 'brand', 'brand.json'), 'utf8'))
  return [brand.name, ...(brand.formerNames ?? [])]
}

/** The real old and new values (never the registry under test). */
export function realValueSets() {
  const renamed = readRenamedValues()
  return [renamed.old, renamed.new]
}

// --- Full check -----------------------------------------------------------------

const COPY_SKIP = new Set(['dist', 'dist-runtime', 'release', 'test-results', 'playwright-report', '.git', 'out', 'coverage'])

/** Copy the repo and dependencies without build output. The build must resolve
 * dependency module paths inside the neutral checkout name. */
export function copyRepo(repoRoot, into) {
  for (const entry of readdirSync(repoRoot, { withFileTypes: true })) {
    if (COPY_SKIP.has(entry.name)) continue
    cpSync(path.join(repoRoot, entry.name), path.join(into, entry.name), { recursive: true, verbatimSymlinks: true, mode: 1 /* COPYFILE_FICLONE */ })
  }
}

export function swapRegistry(copyRoot) {
  const file = path.join(copyRoot, 'resources', 'brand', 'brand.json')
  const brand = JSON.parse(readFileSync(file, 'utf8'))
  brand.pinned = nonsensePinned(brand.pinned)
  writeFileSync(file, `${JSON.stringify(brand, null, 2)}\n`)
  return brand.pinned
}

function defaultBuild(copyRoot) {
  const run = (cmd, args) => execFileSync(cmd, args, { cwd: copyRoot, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' } })
  run('npx', ['electron-vite', 'build'])
  run('node', ['scripts/build-runtime-tarball.mjs'])
}

/** What the check searches inside the built copy. */
export function shippedRoots(copyRoot) {
  const stage = path.join(copyRoot, 'dist-runtime', 'stage')
  const staged = existsSync(stage) ? readdirSync(stage).map((target) => path.join(stage, target)) : []
  return [
    path.join(copyRoot, 'dist'),
    ...staged,
    path.join(copyRoot, 'resources', 'skills'),
    path.join(copyRoot, 'src', 'agent', 'profile'),
    path.join(copyRoot, 'src', 'agent', 'extensions'),
    path.join(copyRoot, 'registry'),
  ]
}

/** REQ-028: the patterns for the old values only (after the switch the new values are expected in the build). */
export function oldValuePatterns() {
  return renamedNamePatterns([readRenamedValues().old], productNames())
}

export function runResidueCheck({ repoRoot = REPO_ROOT, build = defaultBuild, keep = false, allow = loadAllowList(), log = console.log, oldValuesOnly = false } = {}) {
  const copyRoot = mkdtempSync(path.join(tmpdir(), 'brand-residue-'))
  try {
    copyRepo(repoRoot, copyRoot)
    if (!oldValuesOnly) swapRegistry(copyRoot)
    build(copyRoot)
    const findings = scanForResidue({ roots: shippedRoots(copyRoot), base: copyRoot, allow, ...(oldValuesOnly ? { patterns: oldValuePatterns() } : {}) })
    for (const f of findings) log(`${f.file}:${f.line}: "${f.name}" (${f.key})  ${f.text}`)
    const what = oldValuesOnly ? 'old value' : 'spelled-out renamed name'
    log(findings.length ? `\n${findings.length} ${what}(s) found.` : oldValuesOnly ? 'No old value is left in the build.' : 'No renamed name is spelled out in the build.')
    return { findings, copyRoot: keep ? copyRoot : null }
  } finally {
    if (!keep) rmSync(copyRoot, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  try {
    if (args[0] === '--scan') {
      const findings = scanForResidue({ roots: args.slice(1).map((dir) => path.resolve(dir)), base: process.cwd() })
      for (const f of findings) console.log(`${f.file}:${f.line}: "${f.name}" (${f.key})  ${f.text}`)
      console.log(findings.length ? `\n${findings.length} found.` : 'Clean.')
      process.exit(findings.length ? 1 : 0)
    }
    const { findings, copyRoot } = runResidueCheck({ keep: args.includes('--keep'), oldValuesOnly: args.includes('--old-values') })
    if (copyRoot) console.log(`Kept the build copy at ${copyRoot}`)
    process.exit(findings.length ? 1 : 0)
  } catch (error) {
    console.error(`brand residue check failed: ${error.stack ?? error}`)
    process.exit(2)
  }
}
