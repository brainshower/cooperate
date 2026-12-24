// Every packaged build keeps its source maps outside the app (24c REQ-072 AC5a): the main
// process's and preload's maps are never packed into it, but a journal's CPU profile names their
// bundle positions (`dist/main/index.js:4410:17`). The journal reader turns those into source files
// and lines through the set whose version, commit and platform match the run's `run.start`.
//
// A set is `<outRoot>/<version>-<commit>-<platform>-<arch>/`: every map this build wrote under
// dist/, in the same relative folders, plus `build.json`. `outRoot` is `release/source-maps/`,
// which isn't in Git.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
// The reader finds a run's set by the same name (it stays one file with Node built-ins only).
import { findSourceMapSet, sourceMapSetName } from './harness-journal.mjs'

export { findSourceMapSet, sourceMapSetName }

/** How many builds' sets are kept; the oldest go first. */
export const SOURCE_MAP_SETS_KEPT = 20

/** Copies the maps written under `distDir` since `sinceMs` into the build's set, replacing any
 *  earlier set of the same name, then keeps only the newest sets. */
export function archiveSourceMaps({ distDir, sinceMs, outRoot, build }) {
  // Some disks keep file times to the second only.
  const writtenSince = Math.floor(sinceMs / 1000) * 1000 - 1000
  const dir = path.join(outRoot, sourceMapSetName(build))
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  let files = 0
  const copyFrom = (rel) => {
    for (const entry of readdirSync(path.join(distDir, rel), { withFileTypes: true })) {
      const child = path.join(rel, entry.name)
      if (entry.isDirectory()) { copyFrom(child); continue }
      if (!entry.name.endsWith('.map')) continue
      if (statSync(path.join(distDir, child)).mtimeMs < writtenSince) continue
      mkdirSync(path.join(dir, rel), { recursive: true })
      copyFileSync(path.join(distDir, child), path.join(dir, child))
      files += 1
    }
  }
  if (existsSync(distDir)) copyFrom('')
  writeFileSync(path.join(dir, 'build.json'), `${JSON.stringify(build, null, 2)}\n`)
  pruneSets(outRoot)
  return { dir, files }
}

function setTime(dir) {
  try { return Date.parse(JSON.parse(readFileSync(path.join(dir, 'build.json'), 'utf8')).timestamp) || statSync(dir).mtimeMs }
  catch { return 0 }
}

function pruneSets(outRoot) {
  const sets = readdirSync(outRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => ({ dir: path.join(outRoot, entry.name), at: setTime(path.join(outRoot, entry.name)) }))
    .sort((a, b) => b.at - a.at)
  for (const old of sets.slice(SOURCE_MAP_SETS_KEPT)) rmSync(old.dir, { recursive: true, force: true })
}
