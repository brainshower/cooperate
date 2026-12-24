#!/usr/bin/env node
// =============================================================================
// Workspace data goes through the workspace's server (AGENTS.md, "Two rules for
// anything new"; Remote Works Like Local REQ-007). Counts, in the app's main-process
// code (src/main, tests left out), the two ways new code can leave a remote or joined
// workspace behind:
//
//   - a local-only branch: `isLocalLocator(`, or `localFolderOf(` (workspaceFolder.ts, which
//     wraps it) — a feature that checks "is this folder on this computer?" and refuses, or
//     reads the disk, when it isn't. Each file that has one is listed in
//     scripts/eslint-rules/workspace-data-exceptions.json `localBranches` with its count and why it
//     is right there (local by nature, or a branch with the remote way beside it). The data
//     paths of boards, maps, artifacts, search and the voice log (`dataPaths`) may have no
//     `isLocalLocator(` and may not be listed there; their `localFolderOf(` calls are listed
//     in `dataPathLocalFolders`, each file with its count and why the server is asked first.
//   - node `fs` imported (`fs`, `fs/promises`, `node:fs`, `node:fs/promises`): a file
//     that reads this computer's disk. `fsImports` holds a ceiling per file; a file not
//     listed has a ceiling of 0, so a new file reads workspace data through the runtime.
//
//   node scripts/workspace-data-guard.mjs            check: fail on a count above its listing
//   node scripts/workspace-data-guard.mjs --update   record the current fs-import counts as
//                                                    ceilings (only ever lower them)
//
// The server's own code (src/runtime) is not counted: it is the server.
// =============================================================================

import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LOCAL_BRANCH = /\b(?:isLocalLocator|localFolderOf)\(/g
const LOCAL_FOLDER = /\blocalFolderOf\(/g
/** A definition is not a branch: `function localFolderOf(`. */
const DEFINITION = /\bfunction\s+(?:isLocalLocator|localFolderOf)\(/g
const FS_IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)['"](?:node:)?fs(?:\/promises)?['"]/g

/** Main-process source files under `dir`, tests and declarations left out (relative, `/`-separated). */
export function sourceFiles(root, dir = 'src/main') {
  const found = []
  const walk = relative => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const next = `${relative}/${entry.name}`
      if (entry.isDirectory()) { if (entry.name !== '__fixtures__') walk(next) }
      else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && !/\.(test|itest)\.|\.d\.ts$/.test(entry.name)) found.push(next)
    }
  }
  walk(dir)
  return found.sort()
}

const count = (text, pattern) => (text.match(pattern) ?? []).length

/** The counts of `files` (path → text). */
export function measure(files) {
  const localBranches = {}
  const localFolders = {}
  const fsImports = {}
  for (const [file, text] of files) {
    const defined = text.match(DEFINITION) ?? []
    const branches = count(text, LOCAL_BRANCH) - defined.length
    const folders = count(text, LOCAL_FOLDER) - defined.filter(found => found.includes('localFolderOf')).length
    const imports = count(text, FS_IMPORT)
    if (branches) localBranches[file] = branches
    if (folders) localFolders[file] = folders
    if (imports) fsImports[file] = imports
  }
  return { localBranches, localFolders, fsImports }
}

/** What is wrong with `counts` against the listing: one line per problem. */
export function problems(counts, listing) {
  const found = []
  const dataPaths = new Set(listing.dataPaths ?? [])
  for (const file of dataPaths) {
    if (listing.localBranches?.[file]) found.push(`${file} is a workspace data path: it can't be listed as an exception`)
  }
  for (const file of Object.keys(listing.dataPathLocalFolders ?? {})) {
    if (!dataPaths.has(file)) found.push(`${file} is not a workspace data path: list its local-only branches in localBranches`)
  }
  for (const [file, n] of Object.entries(counts.localBranches)) {
    if (dataPaths.has(file)) {
      // A data path: no isLocalLocator at all; localFolderOf only as listed, with why the server is asked first.
      const folders = counts.localFolders?.[file] ?? 0
      if (n > folders) { found.push(`${file}: ${n - folders} local-only branch(es) in a workspace data path; ask the server instead`); continue }
      const allowed = listing.dataPathLocalFolders?.[file]
      if (!allowed) found.push(`${file}: ${folders} localFolderOf call(s) in a workspace data path, none listed; ask the server first, then list it with why`)
      else if (folders > allowed.count) found.push(`${file}: ${folders} localFolderOf calls in a workspace data path, ${allowed.count} listed; ask the server instead`)
      else if (!allowed.reason?.trim()) found.push(`${file}: listed with no reason`)
      continue
    }
    const allowed = listing.localBranches?.[file]
    if (!allowed) found.push(`${file}: ${n} new local-only branch(es) (isLocalLocator, localFolderOf); go through the workspace's server, or list it with why it is local by nature`)
    else if (n > allowed.count) found.push(`${file}: ${n} local-only branches, ${allowed.count} listed; go through the workspace's server`)
    else if (!allowed.reason?.trim()) found.push(`${file}: listed with no reason`)
  }
  for (const [file, n] of Object.entries(counts.fsImports)) {
    const ceiling = listing.fsImports?.[file] ?? 0
    if (n > ceiling) found.push(`${file}: ${n} node fs import(s), ceiling ${ceiling}; read workspace data through the runtime`)
  }
  return found
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const listingFile = path.join(root, 'scripts', 'eslint-rules', 'workspace-data-exceptions.json')
  const listing = JSON.parse(readFileSync(listingFile, 'utf8'))
  const counts = measure(sourceFiles(root).map(file => [file, readFileSync(path.join(root, file), 'utf8')]))
  if (process.argv.includes('--update')) {
    const raised = Object.entries(counts.fsImports).filter(([file, n]) => n > (listing.fsImports?.[file] ?? 0))
    if (raised.length) {
      console.error(`Ceilings only go down. Above their ceiling:\n${raised.map(([file, n]) => `  ${file}: ${n}`).join('\n')}`)
      process.exit(1)
    }
    listing.fsImports = Object.fromEntries(Object.entries(counts.fsImports).sort(([a], [b]) => a.localeCompare(b)))
    writeFileSync(listingFile, `${JSON.stringify(listing, null, 2)}\n`)
    console.log(`Recorded ${Object.keys(listing.fsImports).length} fs-import ceilings.`)
    return
  }
  const found = problems(counts, listing)
  if (found.length) {
    console.error(`Workspace data check (AGENTS.md, "Two rules for anything new"):\n${found.map(line => `  ${line}`).join('\n')}`)
    process.exit(1)
  }
  console.log(`Workspace data check: ${Object.keys(counts.localBranches).length} listed local-only files, ${Object.keys(counts.fsImports).length} files within their fs ceilings.`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
