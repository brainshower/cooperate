// =============================================================================
// Third-party notices: what the app ships, the license each part is used
// under, and THIRD_PARTY_NOTICES.txt, generated from both (License Notices
// Brief, public repository project 4). The pure parts live here; reading the
// build and the runtime archive is in third-party-notices.mjs.
//
// What ships, by source:
//   - the app's node_modules: the production closure of package.json in the
//     lock file, less the window-only packages electron-builder.cjs leaves out;
//   - code bundled into dist/ (main, preload, renderer: bundled-packages.json
//     beside each build; the artifact frame, the extension kit, runtime.cjs and
//     the CLI: their esbuild metafiles);
//   - the runtime archive's node_modules and the Pi agent inside it;
//   - what doesn't come from npm, kept by hand in third-party-notices.json.
// A package with builds per platform is listed with all of them, so the file
// is the same whichever computer generates it.
// =============================================================================

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

/** Licenses that ask only for their notice to go with the copies. */
export const PERMISSIVE = new Set([
  'MIT', 'MIT-0', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Unlicense', 'BlueOak-1.0.0',
  'Python-2.0', 'Zlib', 'CC0-1.0', 'BSD-3-Clause-Clear',
  // Notice-only licenses first met in agent-browser's Rust crates.
  'Unicode-3.0', 'CDLA-Permissive-2.0', 'NCSA', 'BSL-1.0',
])

const LICENSE_FILE = /^(licen[cs]e|copying|unlicense)([.-][^/]*)?$/i
const NOTICE_FILE = /^notice([.-][^/]*)?$/i

// --- What ships --------------------------------------------------------------

/** Where Node finds `name` from the package at lock key `from` (`''` is the app). */
function resolveKey(lock, from, name) {
  let base = from
  for (;;) {
    const key = `${base ? `${base}/` : ''}node_modules/${name}`
    if (lock.packages[key]) return key
    if (!base) return null
    const at = base.lastIndexOf('node_modules/')
    base = at <= 0 ? '' : base.slice(0, at - 1)
  }
}

/** Lock keys of the packages electron-builder packs into the app: production
 *  and optional dependencies, followed from package.json, less `leftOut`
 *  (window-only packages; their own dependencies still ship). */
export function appPackageKeys(lock, { leftOut }) {
  const found = new Set()
  const queue = ['']
  while (queue.length) {
    const from = queue.shift()
    const record = lock.packages[from] ?? {}
    const names = { ...record.dependencies, ...record.optionalDependencies }
    for (const name of Object.keys(names)) {
      const key = resolveKey(lock, from, name)
      if (!key || found.has(key) || lock.packages[key].dev) continue
      found.add(key)
      queue.push(key)
    }
  }
  const dropped = leftOut.map(name => `node_modules/${name}`)
  return new Set([...found].filter(key => !dropped.some(top => key === top || key.startsWith(`${top}/`))))
}

/** Adds the other platform builds of each platform-specific package in `keys`:
 *  the packages its parent lists beside it as optional, for another os or cpu. */
export function withPlatformBuilds(keys, lock) {
  const out = new Set(keys)
  const isPlatformBuild = key => Boolean(lock.packages[key]?.os || lock.packages[key]?.cpu)
  for (const [parent, record] of Object.entries(lock.packages)) {
    const optional = Object.keys(record.optionalDependencies ?? {})
    const builds = optional.map(name => resolveKey(lock, parent, name)).filter(key => key && isPlatformBuild(key))
    if (builds.some(key => keys.has(key))) for (const key of builds) out.add(key)
  }
  return out
}

/** The lock key of the package a bundled file came from, or null for the app's own code. */
export function lockKeyOf(file) {
  const normal = file.replace(/^\0/, '').split('?')[0].split(path.sep).join('/')
  const at = normal.indexOf('node_modules/')
  if (at < 0) return null
  const parts = normal.slice(at).split('/')
  const key = []
  for (let i = 0; i < parts.length;) {
    if (parts[i] !== 'node_modules') break
    const name = parts[i + 1]?.startsWith('@') ? `${parts[i + 1]}/${parts[i + 2]}` : parts[i + 1]
    if (!name) break
    key.push('node_modules', name)
    i += name.includes('/') ? 3 : 2
  }
  return key.length ? key.join('/') : null
}

// --- Licenses ----------------------------------------------------------------

function licenseTerms(expression) {
  return String(expression).replace(/[()]/g, ' ').split(/\s+(?:AND|OR)\s+|\s+/).filter(Boolean)
}

/** Why a package's license needs a decision before it can ship, or null.
 *  `decision` is its record in third-party-notices.json, if any. */
export function licenseProblem(license, decision) {
  if (license && /\sOR\s/.test(license)) {
    if (!decision.license || !decision.chosen) return `is offered as ${license}: choose one side and record it`
    if (!licenseTerms(license).includes(decision.license)) return `takes ${decision.license}, which is not one of ${license}`
    return licenseProblem(decision.license, { approved: decision.approved })
  }
  const taken = decision.license ?? license
  if (!taken) return 'states no license: record its license and text'
  if (licenseTerms(taken).every(term => PERMISSIVE.has(term))) return null
  return decision.approved ? null : `is under ${taken}, which needs a decision before it ships`
}

/** The decision recorded for one package version: `name@version` first, then `name`. */
function decisionFor(overrides, name, version) {
  return overrides[`${name}@${version}`] ?? overrides[name] ?? {}
}

function readFiles(dir, names) {
  return names.map(name => ({ name, text: readFileSync(path.join(dir, name), 'utf8') }))
}

/** The license and notice files at a package's top. */
export function licenseFilesIn(dir) {
  if (!dir || !existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && (LICENSE_FILE.test(entry.name) || NOTICE_FILE.test(entry.name)))
    .map(entry => entry.name)
    .sort((a, b) => Number(NOTICE_FILE.test(a)) - Number(NOTICE_FILE.test(b)) || a.localeCompare(b))
}

/**
 * One entry per package version: the license it ships under and its texts.
 * `packages`: `{ name, version, license, dir, fallbackDir?, sources }`. A
 * decision's `files` are read from the package (`dir`) or, with a `resources/licenses/`
 * prefix, from the app root; `extraFiles` add to the package's own files.
 */
export function resolveEntries(packages, { overrides, appRoot }) {
  const entries = []
  const problems = []
  for (const pkg of packages) {
    const decision = decisionFor(overrides, pkg.name, pkg.version)
    const problem = licenseProblem(pkg.license, decision)
    if (problem) {
      problems.push(`${pkg.name} ${pkg.version} ${problem}.`)
      continue
    }
    const fromApp = name => name.startsWith('resources/licenses/') || !pkg.dir
    const read = names => names.map(name => {
      const dir = fromApp(name) ? appRoot : pkg.dir
      return { name: path.basename(name), text: readFileSync(path.join(dir, name), 'utf8') }
    })
    let files = decision.files ? read(decision.files) : readFiles(pkg.dir, licenseFilesIn(pkg.dir))
    if (!files.length && pkg.fallbackDir) files = readFiles(pkg.fallbackDir, licenseFilesIn(pkg.fallbackDir))
    files = [...files, ...read(decision.extraFiles ?? [])]
    if (!files.some(file => LICENSE_FILE.test(file.name) || file.name.endsWith('.txt') || file.name.endsWith('.md'))) {
      problems.push(`${pkg.name} ${pkg.version} has no license text: add one to resources/licenses/ and name it in scripts/third-party-notices.json.`)
      continue
    }
    const taken = decision.license ?? pkg.license
    entries.push({
      name: pkg.name,
      version: pkg.version,
      license: taken,
      ...(taken !== pkg.license && pkg.license ? (/\sOR\s/.test(pkg.license) ? { offered: pkg.license } : { stated: pkg.license }) : {}),
      ...(decision.chosen ? { note: decision.chosen } : {}),
      ...(decision.approved ? { note: decision.approved } : {}),
      ...(decision.source ? { source: decision.source } : {}),
      sources: [...pkg.sources].sort(),
      files,
    })
  }
  return { entries, problems }
}

// --- The notices file ----------------------------------------------------------

// A notice line: "Copyright …" (not license wording that wraps onto a line
// starting with the word), "(c) <year>…" or "© …".
const COPYRIGHT_LINE = /^[\s*#/;%-]*(?:Copyright\b(?!\s+(?:notices?|license|licenses|owners?|holders?|statement|and|law|rights?)\b)|\([cC]\)\s*\d|©)/
const TEMPLATE = /\[yyyy\]|\{yyyy\}|<year>|\[name of copyright owner\]/i

/** A license text's copyright lines (for the package's own listing) and the rest (the terms). */
export function splitCopyright(text) {
  const copyright = []
  const kept = []
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (COPYRIGHT_LINE.test(line)) {
      const clean = line.replace(/^[\s*#/;%-]*/, '').trim()
      if (!TEMPLATE.test(clean)) copyright.push(clean)
    } else {
      kept.push(line)
    }
  }
  const body = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { copyright, body }
}

const RULE = '='.repeat(78)
const LINE = '-'.repeat(78)
const byName = (a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en', { numeric: true })

/** One npm package's line, in the form the check reads back. */
const packageLine = (entry, text) => `  * ${entry.name} ${entry.version} (${entry.license}${entry.offered ? `, offered as ${entry.offered}` : ''}${entry.stated ? `, stated as ${entry.stated}` : ''})${text ? ` [text ${text}]` : ''}`

/** One Rust crate's line: a dash, so the check never reads it as an npm package. */
const crateLine = (entry, text) => `  - ${entry.name} ${entry.version} (${entry.license}${entry.offered ? `, offered as ${entry.offered}` : ''}) [text ${text}]`

const heading = title => [RULE, title, RULE, '']

const indent = text => text.trim().split('\n').map(line => (line ? `    ${line}` : '')).join('\n')

/** A full entry, texts included: the upstream projects and what doesn't come from npm. */
function fullEntry(entry, packages = []) {
  const lines = [LINE, entry.name, LINE, '']
  lines.push(`Version: ${entry.version}`, `License: ${entry.license}`)
  if (entry.source) lines.push(`Source: ${entry.source}`)
  if (entry.ships) lines.push(`Ships in: ${entry.ships}`)
  if (entry.note) lines.push(entry.note)
  if (packages.length) lines.push('Packages:', ...packages.map(p => packageLine(p)))
  lines.push('')
  for (const file of entry.files ?? []) {
    if (entry.files.length > 1) lines.push(`${file.name}:`, '')
    lines.push(indent(file.text), '')
  }
  return lines.join('\n')
}

/**
 * THIRD_PARTY_NOTICES.txt, plain text. `upstream`: the projects CoOperate is
 * built from, first (one may claim npm packages by `packagePrefix`); `others`:
 * what doesn't come from npm; `entries`: npm packages; `crates`, if given: the
 * Rust crates in agent-browser's programs (`{ package, version, ref, commit,
 * entries }`). Packages whose terms are identical share one text, which lists
 * each package with its copyright lines.
 */
export function renderNotices({ upstream, others, entries, crates }) {
  const all = [...entries].sort(byName)
  const claimed = entry => upstream.some(project => project.packagePrefix && entry.name.startsWith(project.packagePrefix))
  const sorted = all.filter(entry => !claimed(entry))
  const crateEntries = [...(crates?.entries ?? [])].sort(byName)
  const groups = new Map()
  for (const entry of [...sorted, ...crateEntries]) {
    const parts = entry.files.map(file => ({ name: file.name, ...splitCopyright(file.text) }))
    const key = `${entry.license}\n${parts.map(part => part.body).join('\n\u0000\n')}`
    if (!groups.has(key)) groups.set(key, { license: entry.license, bodies: parts, members: [] })
    groups.get(key).members.push({ entry, copyright: [...new Set(parts.flatMap(part => part.copyright))] })
  }
  const numbered = [...groups.values()].map((group, i) => ({ ...group, id: i + 1 }))
  const textOf = new Map(numbered.flatMap(group => group.members.map(member => [member.entry, group.id])))

  const out = [
    'THIRD-PARTY NOTICES',
    '',
    'CoOperate includes the third-party software listed here. Each part is used',
    'under its own license, given below in full.',
    '',
    'This file is generated from what the app ships (npm run licenses:write), and',
    'npm run licenses:check fails when it is out of date. Don\'t edit it by hand.',
    '',
    ...heading('UPSTREAM PROJECTS'),
    ...upstream.map(project => fullEntry(project, project.packagePrefix ? all.filter(entry => entry.name.startsWith(project.packagePrefix)) : [])),
    ...heading('SOFTWARE NOT FROM NPM'),
    ...[...others].sort(byName).map(entry => fullEntry(entry)),
    ...heading('NPM PACKAGES'),
    `${sorted.length} package versions. Packages whose license terms are the same`,
    'share one text under LICENSE TEXTS, which lists each package with its',
    'copyright lines.',
    '',
    ...sorted.map(entry => packageLine(entry, textOf.get(entry))),
    '',
    ...(crates ? [
      ...heading('RUST CRATES IN AGENT-BROWSER'),
      `The npm package ${crates.package} ${crates.version} ships programs built from Rust.`,
      `These are the ${crateEntries.length} crates in its Cargo.lock at ${crates.ref} (commit ${crates.commit}),`,
      'for every platform it is built for. Where a crate offers a choice of',
      'licenses, the one with the fewest obligations is taken. Their texts are',
      'under LICENSE TEXTS.',
      '',
      ...crateEntries.map(entry => crateLine(entry, textOf.get(entry))),
      '',
    ] : []),
    ...heading('LICENSE TEXTS'),
  ]
  for (const group of numbered) {
    out.push(LINE, `Text ${group.id}: ${group.license}`, LINE, '', 'Applies to:')
    for (const { entry, copyright } of group.members) {
      const notes = [entry.note, entry.source && `source: ${entry.source}`].filter(Boolean).join('; ')
      out.push(`  - ${entry.name} ${entry.version}${notes ? ` (${notes})` : ''}`)
      for (const line of copyright) out.push(`      ${line}`)
    }
    out.push('')
    for (const body of group.bodies) {
      if (group.bodies.length > 1) out.push(`${body.name}:`, '')
      out.push(indent(body.body), '')
    }
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`
}

// --- The check -----------------------------------------------------------------

function listedPackages(text) {
  const rows = new Map()
  for (const match of text.matchAll(/^ {2}\* (\S+) (\S+) \(/gm)) {
    rows.set(match[1], [...(rows.get(match[1]) ?? []), match[2]])
  }
  return rows
}

/** What differs between the file that would be generated (`expected`) and the
 *  one on disk (`actual`), as sentences; empty when they match. */
export function compareNotices(expected, actual) {
  if (expected === actual) return []
  const want = listedPackages(expected)
  const have = listedPackages(actual)
  const missing = []
  const gone = []
  const changed = []
  for (const name of new Set([...want.keys(), ...have.keys()])) {
    const shipping = want.get(name) ?? []
    const listed = have.get(name) ?? []
    const add = shipping.filter(version => !listed.includes(version))
    const drop = listed.filter(version => !shipping.includes(version))
    if (add.length === 1 && drop.length === 1) {
      changed.push(`${name} ships as ${add[0]}, but the entry says ${drop[0]}.`)
      continue
    }
    for (const version of add) missing.push(`${name} ${version} ships but has no entry in THIRD_PARTY_NOTICES.txt.`)
    for (const version of drop) gone.push(`${name} ${version} has an entry but no longer ships.`)
  }
  const all = [...missing, ...gone, ...changed]
  return all.length ? all : ['THIRD_PARTY_NOTICES.txt is out of date: a license text or entry changed. Run npm run licenses:write.']
}
