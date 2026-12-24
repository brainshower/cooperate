// =============================================================================
// Refreshes the license texts of the Rust crates compiled into agent-browser's
// programs, for the installed agent-browser version. Run it when
// licenses:check says agent-browser changed:
//
//   npm run licenses:agent-browser    # needs the network, takes a few minutes
//   npm run licenses:write
//
// It reads agent-browser's Cargo.lock from its source repository at the tag of
// the installed version (or --ref <tag or commit>), takes each crate's license
// from the crates.io API and its license, notice and copyright files from the
// published .crate archive at that version, and writes them to
// resources/licenses/agent-browser/ (crates.json, crates/<name>-<version>/, standard/).
// Where a crate offers a choice, the license taken follows cratePreference in
// scripts/third-party-notices.json. Nothing here runs during licenses:write.
// =============================================================================

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CRATE_LIST_FILE, chooseLicense, parseCargoLock, selectFiles } from './agentBrowserCrates.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(root, path.dirname(CRATE_LIST_FILE))
const HEADERS = { 'user-agent': 'cooperate-license-notices' }
// The SPDX license list release the standard texts come from.
const SPDX_TAG = 'v3.29.0'
const NOTICE_NAME = /^(licen[cs]es?|copying|unlicense|notices?|copyrights?|authors)([.\-_][^/]*)?$/i
const SOURCE_FILE = /\.(rs|toml|json|py|sh|c|h)$/i
const SKIPPED_FOLDER = /(^|\/)(tests?|examples|benches|fuzz)\//
/** A license, notice or copyright file: at the crate's top, or of a part bundled
 *  inside it (not in its tests, examples, benchmarks or fuzzing). */
const isNoticeFile = rel => /^[A-Za-z0-9._/-]+$/.test(rel) && NOTICE_NAME.test(path.basename(rel)) && !SOURCE_FILE.test(rel) && !SKIPPED_FOLDER.test(rel)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function get(url, as = 'text') {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, { headers: HEADERS })
    if (response.ok) return as === 'json' ? response.json() : as === 'bytes' ? Buffer.from(await response.arrayBuffer()) : response.text()
    if (response.status === 404 || attempt === 3) throw new Error(`${url}: HTTP ${response.status}`)
    await sleep(2000 * attempt)
  }
}

/** The commit a tag or commit names in the GitHub repository `repo` (owner/name). */
async function commitOf(repo, ref) {
  try {
    let object = (await get(`https://api.github.com/repos/${repo}/git/refs/tags/${ref}`, 'json')).object
    if (object.type === 'tag') object = (await get(object.url, 'json')).object
    return object.sha
  } catch {
    return (await get(`https://api.github.com/repos/${repo}/commits/${ref}`, 'json')).sha
  }
}

/** The license, notice and copyright files of a .crate archive (`top`: at its
 *  top; `nested`: of parts bundled inside it), and its Cargo.toml. */
function readArchive(bytes, name, version) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-browser-crate-'))
  try {
    const archive = path.join(dir, 'crate.tgz')
    writeFileSync(archive, bytes)
    const top = `${name}-${version}/`
    const wanted = execFileSync('tar', ['-tzf', archive], { maxBuffer: 64 * 1024 * 1024 }).toString().split('\n')
      .filter(entry => entry.startsWith(top) && !entry.endsWith('/'))
      .filter(entry => isNoticeFile(entry.slice(top.length)) || entry === `${top}Cargo.toml`)
    const out = path.join(dir, 'x')
    mkdirSync(out)
    execFileSync('tar', ['-xzf', archive, '-C', out, ...wanted])
    const read = rel => ({ name: rel, text: readFileSync(path.join(out, top, rel), 'utf8') })
    const found = wanted.map(entry => entry.slice(top.length)).filter(rel => rel !== 'Cargo.toml').sort()
    return {
      top: found.filter(rel => !rel.includes('/')).map(read),
      nested: found.filter(rel => rel.includes('/')).map(read),
      toml: readFileSync(path.join(out, top, 'Cargo.toml'), 'utf8'),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The names in a Cargo.toml's authors, without their email addresses. */
function authorsOf(toml) {
  const list = toml.match(/^authors\s*=\s*\[([\s\S]*?)\]/m)?.[1] ?? ''
  return [...list.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(match => match[1].replace(/\s*<[^>]*>/g, '').trim()).filter(Boolean)
}

async function main() {
  const at = process.argv.indexOf('--ref')
  const pkg = JSON.parse(readFileSync(path.join(root, 'node_modules/agent-browser/package.json'), 'utf8'))
  const repo = pkg.repository.url.match(/github\.com\/([^/]+\/[^/.]+)/)[1]
  const ref = at > 0 ? process.argv[at + 1] : `v${pkg.version}`
  const commit = await commitOf(repo, ref)
  const tree = await get(`https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`, 'json')
  const locks = tree.tree.filter(item => item.path.endsWith('Cargo.lock')).map(item => item.path)
  if (locks.length !== 1) throw new Error(`expected one Cargo.lock in ${repo} at ${ref}, found: ${locks.join(', ') || 'none'}`)
  const { crates, others } = parseCargoLock(await get(`https://raw.githubusercontent.com/${repo}/${commit}/${locks[0]}`))
  if (others.length) throw new Error(`crates not from crates.io, which this script can't fetch: ${others.map(c => `${c.name} ${c.version} (${c.source})`).join(', ')}`)

  const { cratePreference: preference, crateTexts = {} } = JSON.parse(readFileSync(path.join(root, 'scripts/third-party-notices.json'), 'utf8'))
  rmSync(path.join(OUT, 'crates'), { recursive: true, force: true })
  rmSync(path.join(OUT, 'standard'), { recursive: true, force: true })
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  const listed = []
  for (const [i, crate] of crates.entries()) {
    const started = Date.now()
    const api = await get(`https://crates.io/api/v1/crates/${crate.name}/${crate.version}`, 'json')
    const offered = api.version.license
    if (!offered) throw new Error(`${crate.name} ${crate.version} states no license on crates.io (license-file: ${api.version.license_file ?? 'none'}); it needs a person.`)
    const bytes = await get(`https://static.crates.io/crates/${crate.name}/${crate.name}-${crate.version}.crate`, 'bytes')
    const sum = createHash('sha256').update(bytes).digest('hex')
    if (sum !== crate.checksum) throw new Error(`${crate.name} ${crate.version}: the archive's checksum ${sum} isn't Cargo.lock's ${crate.checksum}`)
    const { top: files, nested, toml } = readArchive(bytes, crate.name, crate.version)
    const tomlLicense = toml.match(/^license\s*=\s*"([^"]*)"/m)?.[1]
    if (tomlLicense && tomlLicense !== offered) console.warn(`[licenses] ${crate.name} ${crate.version}: crates.io says ${offered}, its Cargo.toml says ${tomlLicense}; using crates.io's.`)
    const { license, standard } = chooseLicense(offered, files, preference)
    const kept = selectFiles(files, license)
    const record = { name: crate.name, version: crate.version, offered, license, files: [] }
    // The crate's own texts for the license taken, then every bundled part's texts.
    for (const file of [...files.filter(f => kept.includes(f.name)), ...nested]) {
      const rel = `${path.dirname(CRATE_LIST_FILE)}/crates/${crate.name}-${crate.version}/${file.name}`
      write(rel, file.text)
      record.files.push(rel)
    }
    // A text the crate doesn't ship: from where crateTexts says, else the SPDX list's.
    const missing = []
    for (const id of standard) {
      const from = crateTexts[crate.name]?.[id]
      if (from) {
        const rel = `${path.dirname(CRATE_LIST_FILE)}/crates/${crate.name}-${crate.version}/${from.file}`
        write(rel, await get(from.url))
        record.files.push(rel)
        record.textFrom = { ...record.textFrom, [id]: from.note }
        continue
      }
      missing.push(id)
      const rel = `${path.dirname(CRATE_LIST_FILE)}/standard/${id}.txt`
      if (!existsSync(path.join(root, rel))) write(rel, await get(`https://raw.githubusercontent.com/spdx/license-list-data/${SPDX_TAG}/text/${id}.txt`))
      record.files.push(rel)
    }
    if (missing.length) Object.assign(record, { standard: missing, authors: authorsOf(toml) })
    listed.push(record)
    console.log(`[licenses] ${i + 1}/${crates.length} ${crate.name} ${crate.version}: ${offered} -> ${license}${missing.length ? ` (standard ${missing.join(', ')} text)` : ''}`)
    await sleep(Math.max(0, 1000 - (Date.now() - started))) // crates.io asks for at most one request a second
  }
  listed.sort((a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en', { numeric: true }))
  const list = {
    $comment: 'Written by npm run licenses:agent-browser; don\'t edit by hand. The crates in agent-browser\'s Cargo.lock, for every target it lists (build-time and other-platform crates included: Cargo.lock doesn\'t tell them apart). offered: the license on crates.io; license: the one taken (scripts/third-party-notices.json cratePreference); standard: licenses the crate ships no text for, given as the SPDX list\'s text.',
    agentBrowser: pkg.version,
    repository: `https://github.com/${repo}`,
    ref,
    commit,
    lockFile: locks[0],
    standardTexts: `https://github.com/spdx/license-list-data/tree/${SPDX_TAG}/text`,
    crates: listed,
  }
  write(CRATE_LIST_FILE, `${JSON.stringify(list, null, 2)}\n`)
  console.log(`[licenses] ${CRATE_LIST_FILE}: ${listed.length} crates for agent-browser ${pkg.version} (${ref}, ${commit.slice(0, 9)}). Now run npm run licenses:write.`)
}

main().catch((error) => {
  console.error(`[licenses] ${error.message}`)
  process.exit(1)
})
