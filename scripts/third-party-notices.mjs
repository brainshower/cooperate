// =============================================================================
// THIRD_PARTY_NOTICES.txt: writes it from what the app ships, or checks that
// the file on disk is still what would be written (License Notices Brief,
// public repository project 4).
//
//   npm run licenses:write    # after npm run build and npm run runtime:tarball
//   npm run licenses:check    # the same inputs; exit 1 when out of date
//
// What ships comes from: the lock file (the app's node_modules), the build's
// bundled-packages.json records (main, preload, renderer), esbuild metafiles
// (the artifact frame, the extension kit, the runtime daemon, the CLI), the
// host's runtime archive in dist-runtime/ (its node_modules and the Pi agent),
// resources/licenses/agent-browser/crates.json for the Rust crates in agent-browser's
// programs (refreshed by npm run licenses:agent-browser), and
// scripts/third-party-notices.json for what doesn't come from npm. The same
// file also records each license decision (see thirdPartyNotices.mjs).
// =============================================================================

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { CRATE_LIST_FILE, crateEntries, crateListProblem } from './agentBrowserCrates.mjs'
import { frameBuildOptions, tailwindRuntime } from './buildArtifactFrame.mjs'
import { kitBuildOptions } from './buildExtensionKit.mjs'
import { BUNDLED_PACKAGES_FILE, metafilePackages } from './bundledPackages.mjs'
import { cliBuildOptions } from './runtimeCliStage.mjs'
import { appPackageKeys, compareNotices, licenseFilesIn, lockKeyOf, renderNotices, resolveEntries, withPlatformBuilds } from './thirdPartyNotices.mjs'
import { runtimeBuildOptions } from '../src/runtime/build/esbuild.config.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const NOTICES_FILE = 'THIRD_PARTY_NOTICES.txt'
const readJson = file => JSON.parse(readFileSync(path.join(root, file), 'utf8'))

/** The lock key of the package that lists `key` as an optional dependency (a platform build's parent). */
function parentOf(lock, key) {
  const name = lock.packages[key].name ?? key.split('node_modules/').pop()
  const base = key.slice(0, key.lastIndexOf(`node_modules/${name}`)).replace(/\/$/, '')
  for (const [parent, record] of Object.entries(lock.packages)) {
    if (record.optionalDependencies?.[name] && (parent === base || parent.startsWith(base))) return parent
  }
  return null
}

function bundledByVite() {
  const keys = []
  for (const target of ['main', 'preload', 'renderer']) {
    const file = path.join(root, 'dist', target, BUNDLED_PACKAGES_FILE)
    if (!existsSync(file)) throw new Error(`${path.relative(root, file)} is missing: run npm run build first.`)
    keys.push(...JSON.parse(readFileSync(file, 'utf8')).packages.map(key => [key, `bundled in dist/${target}`]))
  }
  return keys
}

async function bundledByEsbuild() {
  const out = path.join(os.tmpdir(), 'third-party-notices-build')
  const version = readJson('package.json').version
  const builds = [
    ['the artifact frame', frameBuildOptions({ outDir: out, minify: false })],
    ['the extension kit', await kitBuildOptions({ outDir: out, minify: false })],
    ['the runtime daemon', runtimeBuildOptions],
    ['the command-line tool', cliBuildOptions({ stageDir: out, repoRoot: root, nodeTarget: 'node22' })],
  ]
  const keys = []
  for (const [label, options] of builds) {
    const { metafile } = await build({ ...options, write: false, metafile: true, logLevel: 'silent' })
    keys.push(...metafilePackages(metafile).map(key => [key, `bundled in ${label}`]))
  }
  // The frame and the kit ship a copy of the Tailwind browser runtime as tailwind.js.
  const tailwind = lockKeyOf(path.relative(root, tailwindRuntime))
  keys.push([tailwind, 'bundled in the artifact frame'], [tailwind, 'bundled in the extension kit'])
  return { keys, version }
}

/** Every package.json of a package in an unpacked archive folder. */
function archivePackages(dir) {
  const found = []
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const full = path.join(folder, entry.name)
      if (entry.name === 'node_modules') {
        for (const name of readdirSync(full)) {
          const dirs = name.startsWith('@') ? readdirSync(path.join(full, name)).map(child => path.join(full, name, child)) : [path.join(full, name)]
          for (const pkgDir of dirs) {
            if (existsSync(path.join(pkgDir, 'package.json'))) found.push(pkgDir)
            walk(pkgDir)
          }
        }
      } else if (!full.includes(`${path.sep}node_modules${path.sep}`)) {
        walk(full)
      }
    }
  }
  walk(dir)
  return found
}

function runtimeArchive(version) {
  const target = `${process.platform}-${process.arch}`
  const archive = path.join(root, 'dist-runtime', `cooperate-runtime-${version}-${target}.tgz`)
  if (!existsSync(archive)) throw new Error(`${path.relative(root, archive)} is missing: run npm run runtime:tarball first.`)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'third-party-notices-runtime-'))
  execFileSync('tar', ['-xzf', archive, '-C', dir])
  const packages = archivePackages(dir).map(pkgDir => [pkgDir, pkgDir.includes(`${path.sep}pi${path.sep}`) ? 'the agent (Pi) in the runtime archive' : 'the runtime archive'])
  packages.push([path.join(dir, 'pi'), 'the agent (Pi) in the runtime archive'])
  return { dir, packages }
}

function packageRecord(lock, key) {
  const record = lock.packages[key]
  const dir = path.join(root, key)
  const installed = existsSync(path.join(dir, 'package.json')) ? JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) : {}
  const parent = (record.os || record.cpu) ? parentOf(lock, key) : null
  return {
    name: record.name ?? installed.name ?? key.split('node_modules/').pop(),
    version: record.version,
    license: record.license ?? installed.license,
    dir: existsSync(dir) ? dir : null,
    fallbackDir: parent ? path.join(root, parent) : null,
  }
}

/** Every package version that ships, with where it ships. */
async function shippedPackages(lock, config) {
  const byKey = new Map()
  const add = (key, source) => {
    if (!key || !lock.packages[key]) throw new Error(`${key} ships but isn't in package-lock.json.`)
    if (!byKey.has(key)) byKey.set(key, new Set())
    byKey.get(key).add(source)
  }
  const leftOut = readJson('scripts/window-only-packages.json').packages
  for (const key of appPackageKeys(lock, { leftOut })) add(key, 'the app\'s node_modules')
  for (const [key, source] of bundledByVite()) add(key, source)
  const { keys, version } = await bundledByEsbuild()
  for (const [key, source] of keys) add(key, source)

  // The runtime archive: a package the lock has at the same version reads its texts
  // from node_modules (the archive drops some files); others from the archive.
  const lockIndex = new Map()
  for (const [key, record] of Object.entries(lock.packages)) {
    if (key) lockIndex.set(`${record.name ?? key.split('node_modules/').pop()}@${record.version}`, key)
  }
  const archive = runtimeArchive(version)
  const loose = new Map()
  try {
    for (const [pkgDir, source] of archive.packages) {
      const pkg = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
      const key = lockIndex.get(`${pkg.name}@${pkg.version}`)
      if (key) { add(key, source); continue }
      const id = `${pkg.name}@${pkg.version}`
      if (!loose.has(id)) loose.set(id, { name: pkg.name, version: pkg.version, license: pkg.license, dir: pkgDir, sources: new Set(), files: licenseFilesIn(pkgDir) })
      loose.get(id).sources.add(source)
    }
    const keysWithBuilds = withPlatformBuilds(new Set(byKey.keys()), lock)
    for (const key of keysWithBuilds) if (!byKey.has(key)) byKey.set(key, new Set([...(byKey.get(parentOf(lock, key)) ?? ['the app\'s node_modules'])]))

    const merged = new Map()
    for (const [key, sources] of byKey) {
      const record = packageRecord(lock, key)
      const id = `${record.name}@${record.version}`
      const seen = merged.get(id)
      if (seen) {
        for (const source of sources) seen.sources.add(source)
        if (!licenseFilesIn(seen.dir).length && licenseFilesIn(record.dir).length) seen.dir = record.dir
      } else {
        merged.set(id, { ...record, sources: new Set(sources) })
      }
    }
    for (const [id, pkg] of loose) {
      if (merged.has(id)) { for (const source of pkg.sources) merged.get(id).sources.add(source); continue }
      merged.set(id, { ...pkg })
    }
    const { entries, problems } = resolveEntries([...merged.values()], { overrides: config.packages, appRoot: root })
    return { entries, problems }
  } finally {
    rmSync(archive.dir, { recursive: true, force: true })
  }
}

/** The software that doesn't come from npm, with its texts; and a problem for
 *  each whose recorded version no longer matches what the build uses. */
function handKept(list) {
  const problems = []
  const entries = list.map(item => {
    const pin = item.versionFrom
    if (pin) {
      let found
      if (pin.package) found = JSON.parse(readFileSync(path.join(root, 'node_modules', pin.package, 'package.json'), 'utf8')).version
      else found = readFileSync(path.join(root, pin.file), 'utf8').match(new RegExp(pin.pattern))?.[1]
      if (found !== pin.version) problems.push(`${item.name} is recorded for ${pin.package ?? pin.file} ${pin.version}, but the build now uses ${found}: check its license text and update scripts/third-party-notices.json.`)
    }
    for (const file of item.files ?? []) if (!existsSync(path.join(root, file))) problems.push(`${item.name}: ${file} is missing.`)
    return { ...item, files: (item.files ?? []).filter(file => existsSync(path.join(root, file))).map(file => ({ name: path.basename(file), text: readFileSync(path.join(root, file), 'utf8') })) }
  })
  return { entries, problems }
}

/** The Rust crates in agent-browser's programs, from CRATE_LIST_FILE, while
 *  agent-browser ships; a problem when the list was made for another version. */
function agentBrowserCrates(npmEntries, config) {
  const file = path.join(root, CRATE_LIST_FILE)
  const list = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
  if (!npmEntries.some(entry => entry.name === 'agent-browser')) {
    return { problems: list ? [`agent-browser no longer ships, but ${CRATE_LIST_FILE} lists its crates: remove resources/licenses/agent-browser/ and the crates decisions in scripts/third-party-notices.json.`] : [] }
  }
  const installed = readJson('node_modules/agent-browser/package.json').version
  const drift = crateListProblem(list, installed)
  if (drift) return { problems: [drift] }
  const { entries, problems } = crateEntries(list, { decisions: config.crates ?? {}, read: name => readFileSync(path.join(root, name), 'utf8') })
  return { problems, section: { package: 'agent-browser', version: list.agentBrowser, ref: list.ref, commit: list.commit.slice(0, 9), entries } }
}

export async function generateNotices() {
  const lock = readJson('package-lock.json')
  const config = readJson('scripts/third-party-notices.json')
  const npm = await shippedPackages(lock, config)
  const upstream = handKept(config.upstream)
  const others = handKept(config.others)
  const crates = agentBrowserCrates(npm.entries, config)
  const unused = Object.keys(config.packages).filter(name => !npm.entries.some(entry => name === entry.name || name === `${entry.name}@${entry.version}`))
  const problems = [
    ...npm.problems, ...upstream.problems, ...others.problems, ...crates.problems,
    ...unused.map(name => `scripts/third-party-notices.json has a decision for ${name}, which no longer ships.`),
  ]
  return {
    text: renderNotices({ upstream: upstream.entries, others: others.entries, entries: npm.entries, crates: crates.section }),
    problems,
    count: npm.entries.length,
    crateCount: crates.section?.entries.length ?? 0,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2]
  if (mode !== '--write' && mode !== '--check') {
    console.error('usage: node scripts/third-party-notices.mjs --write | --check')
    process.exit(2)
  }
  try {
    const { text, problems, count, crateCount } = await generateNotices()
    const file = path.join(root, NOTICES_FILE)
    const found = mode === '--check' && existsSync(file) ? compareNotices(text, readFileSync(file, 'utf8')) : []
    if (mode === '--check' && !existsSync(file)) found.push(`${NOTICES_FILE} is missing. Run npm run licenses:write.`)
    if (mode === '--write' && !problems.length) writeFileSync(file, text)
    const all = [...problems, ...found]
    for (const problem of all) console.error(`[licenses] ${problem}`)
    if (all.length) process.exit(1)
    console.log(`[licenses] ${NOTICES_FILE} ${mode === '--write' ? 'written' : 'is current'}: ${count} npm package versions, ${crateCount} Rust crates in agent-browser.`)
  } catch (error) {
    console.error(`[licenses] ${error.message}`)
    process.exit(1)
  }
}
