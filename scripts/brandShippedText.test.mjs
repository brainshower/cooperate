// Phase 20 (CoOperate Rename), REQ-001 AC4, REQ-009 AC3. Test Plan: cooperate-rename
// T-U-20.1.02: the text agents read (bundled skills, the agent profile, the
// add-ons' prompts, tool descriptions and manifests) names every renamed name
// (Requirements §7.1) only through `{{brand.pinned.*}}` tokens, or `${BRAND…}`
// in add-on code, so a rename reaches every agent. Uses the matcher the lint
// rule and the residue check share: internal method names such as
// `cate.browser.open` are not renamed names and are never reported.
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import { findRenamedName, readRenamedValues, renamedNamePatterns } from './brandNameMatcher.mjs'
import { applyBrandTokens } from './brand.mjs'

const REPO = path.resolve(import.meta.dirname, '..')
const ADDONS = 'src/agent/extensions'
const TEXT = new Set(['.md', '.json', '.yaml', '.yml', '.txt', '.html', '.js', '.jsx', '.ts'])

/**
 * Spelled-out names that are not renamed names in this text. Each says why.
 * `path` is a regex on the repo-relative path, `text` the exact text found.
 */
const NOT_RENAMED = [
  { path: /^resources\/skills\/[^/]+\/references\/panel\.md$/, text: '{ kind: "cate", … }', reason: 'A stored change-author kind (src/main/extensionData/types.ts), not the command.' },
  { path: /^src\/agent\/extensions\/[^/]+\/index\.ts$/, text: 'cate-ask-user:', reason: 'An internal dialog marker the renderer matches, not the add-on name.' },
]

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(full)
    else if (entry.isFile()) yield full
  }
}

/** The pieces of a file an agent reads: whole text files, and in add-on code the string literals only. */
function readablePieces(file) {
  const text = readFileSync(file, 'utf8')
  if (!/\.tsx?$/.test(file) || !file.includes(`${path.sep}agent${path.sep}extensions${path.sep}`)) return [text]
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const pieces = []
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) pieces.push(node.text)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return pieces
}

/** Shipped text files under `root` (a copy of the repo, or the repo itself). */
function shippedTextFiles(root) {
  const files = []
  for (const top of ['resources/skills', 'src/agent/profile', ADDONS]) {
    for (const file of walk(path.join(root, top))) {
      if (!TEXT.has(path.extname(file)) || /\.(test|itest|spec)\.[jt]sx?$/.test(file)) continue
      // Add-ons: the code agents run is not text they read, except its strings and the manifest.
      if (top === ADDONS && !/\.(ts|json)$/.test(file)) continue
      files.push(file)
    }
  }
  return files.sort()
}

/** Every spelled-out renamed name in the shipped text under `root`, minus NOT_RENAMED. */
function spelledOutNames(root, patterns = renamedNamePatterns()) {
  const found = []
  for (const file of shippedTextFiles(root)) {
    const relative = path.relative(root, file).split(path.sep).join('/')
    const allowed = NOT_RENAMED.filter((rule) => rule.path.test(relative))
    if (allowed.some((rule) => rule.text === null)) continue
    const allow = allowed.map((rule) => new RegExp(rule.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))
    for (const piece of readablePieces(file)) {
      for (const [index, line] of piece.split('\n').entries()) {
        const hit = findRenamedName(line, patterns, allow)
        if (hit) found.push({ file: relative, line: index + 1, name: hit.word, key: hit.key, text: line.trim().slice(0, 160) })
      }
    }
  }
  return found
}

describe('T-U-20.1.02 shipped text names renamed items only through tokens', () => {
  let copy
  afterEach(() => { if (copy) rmSync(copy, { recursive: true, force: true }); copy = undefined })

  it('T-U-20.1.02 skills, the agent profile and add-on prompts spell out no renamed name', () => {
    const files = shippedTextFiles(REPO)
    expect(files.some((file) => file.endsWith(path.join('profile', 'SYSTEM.md')))).toBe(true)
    expect(files.filter((file) => file.endsWith('SKILL.md')).length).toBeGreaterThanOrEqual(8)
    expect(files.filter((file) => file.endsWith('package.json')).length).toBeGreaterThanOrEqual(19)
    expect(spelledOutNames(REPO)).toStrictEqual([])
  })

  it('T-U-20.1.02 every renamed key that shipped text names is written as a token', () => {
    const tokens = new Set()
    for (const file of shippedTextFiles(REPO)) {
      for (const match of readFileSync(file, 'utf8').matchAll(/\{\{brand\.pinned\.(\w+)\}\}|\$\{BRAND\.pinned\.(\w+)\}/g)) tokens.add(match[1] ?? match[2])
    }
    const keys = Object.keys(readRenamedValues().old)
    expect([...tokens].filter((key) => !keys.includes(key))).toStrictEqual([])
    for (const key of ['cliCommand', 'skillPrefix', 'addonPrefix', 'homeDirName', 'projectDirName', 'agentDirName', 'envPrefix', 'extensionGlobal', 'themeFileSuffix']) expect(tokens, key).toContain(key)
  })

  it('T-U-20.1.02 every {{brand.…}} token in shipped text names a registry value, so none ships unfilled', () => {
    const unfilled = []
    for (const file of shippedTextFiles(REPO)) {
      const filled = applyBrandTokens(readFileSync(file, 'utf8'))
      for (const match of filled.matchAll(/\{\{brand\.[\w.]+\}\}/g)) unfilled.push(`${path.relative(REPO, file)}: ${match[0]}`)
    }
    expect(unfilled).toStrictEqual([])
  })

  it('T-U-20.1.02 shipped text links to no upstream address', () => {
    const upstream = []
    for (const file of shippedTextFiles(REPO)) {
      const filled = applyBrandTokens(readFileSync(file, 'utf8'))
      for (const match of filled.matchAll(/[^\s`'"()]*(0-AI-UG|cero-ai\.com)[^\s`'"()]*/gi)) upstream.push(`${path.relative(REPO, file)}: ${match[0]}`)
    }
    expect(upstream).toStrictEqual([])
  })

  it('T-U-20.1.02 a literal command planted in a copy of the shipped text is reported, with file and line', () => {
    copy = mkdtempSync(path.join(tmpdir(), 'shipped-text-'))
    for (const top of ['resources/skills', 'src/agent/profile', ADDONS]) cpSync(path.join(REPO, top), path.join(copy, top), { recursive: true })
    const system = path.join(copy, 'src/agent/profile/SYSTEM.md')
    writeFileSync(system, `${readFileSync(system, 'utf8')}\nRun cate panel list to see the panels.\n`)
    const plantedLine = readFileSync(system, 'utf8').split('\n').length - 1
    const addon = path.join(copy, ADDONS, readdirSync(path.join(copy, ADDONS)).find((name) => statSync(path.join(copy, ADDONS, name, 'index.ts'), { throwIfNoEntry: false })))
    writeFileSync(path.join(addon, 'index.ts'), `${readFileSync(path.join(addon, 'index.ts'), 'utf8')}\nexport const PLANTED = 'Read the ${readRenamedValues().old.skillPrefix}cli skill first.'\n`)
    const found = spelledOutNames(copy)
    expect(found).toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ file: 'src/agent/profile/SYSTEM.md', line: plantedLine, name: 'cate', key: 'cliCommand' }),
      expect.objectContaining({ file: path.relative(copy, path.join(addon, 'index.ts')).split(path.sep).join('/'), name: 'cate-cli' }),
    ]))
    expect(found).toHaveLength(2)
  })

  it('T-U-20.1.02 internal method names and code identifiers are not reported; a comment in add-on code is not text agents read', () => {
    copy = mkdtempSync(path.join(tmpdir(), 'shipped-text-'))
    for (const top of ['resources/skills', 'src/agent/profile', ADDONS]) cpSync(path.join(REPO, top), path.join(copy, top), { recursive: true })
    const system = path.join(copy, 'src/agent/profile/SYSTEM.md')
    writeFileSync(system, `${readFileSync(system, 'utf8')}\nThe host routes it to cate.browser.open.\n`)
    const addon = path.join(copy, ADDONS, 'planted')
    cpSync(path.join(REPO, ADDONS, readdirSync(path.join(REPO, ADDONS))[0]), addon, { recursive: true })
    writeFileSync(path.join(addon, 'index.ts'), "// Mirrors the cate CLI.\nconst CATE_TABLE = { method: 'cate.panel.list' }\nexport default CATE_TABLE\n")
    expect(spelledOutNames(copy)).toStrictEqual([])
  })
})
