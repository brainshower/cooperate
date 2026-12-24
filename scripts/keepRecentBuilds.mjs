// A running dev app loads some code only when first used (a map, a board, the
// document viewer). If a rebuild deletes those files, a window opened before
// the rebuild fails with "Failed to fetch dynamically imported module".
//
// This plugin stops Vite from wiping the output folder and instead keeps the
// files of the last few builds. File names carry a content hash, so an open
// window keeps loading the code it started with, and a reload gets the new
// build. Files from older builds are deleted.
//
// CATE_CLEAN_BUILD=1 turns it off (a normal wipe-and-build), so packaged apps
// never ship leftovers.

import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const MANIFEST_NAME = '.recent-builds.json'
export const BUILDS_TO_KEEP = 5

export function cleanBuildRequested(env = process.env) {
  return env.CATE_CLEAN_BUILD === '1'
}

/** Every file under `dir`, as forward-slash paths relative to it. */
export function listFiles(dir) {
  if (!existsSync(dir)) return []
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue
    const full = path.join(entry.parentPath ?? entry.path, entry.name)
    const rel = path.relative(dir, full).split(path.sep).join('/')
    if (rel !== MANIFEST_NAME) files.push(rel)
  }
  return files.sort()
}

function readManifest(outDir) {
  try {
    const parsed = JSON.parse(readFileSync(path.join(outDir, MANIFEST_NAME), 'utf8'))
    if (Array.isArray(parsed.builds) && parsed.builds.every((b) => Array.isArray(b))) return parsed.builds
  } catch { /* Missing or unreadable: start a new record. */ }
  return null
}

/**
 * Record a finished build and delete files only older builds used.
 * `filesBefore` is what the folder held before this build started; on the
 * first run (no record yet) it counts as one earlier build, so the window
 * running right now keeps its files. Files no build ever listed are left alone.
 * Returns the deleted paths.
 */
export function recordBuild({ outDir, filesBefore, newFiles, keep = BUILDS_TO_KEEP }) {
  const current = [...new Set(newFiles.flatMap((file) => {
    const map = `${file}.map`
    return existsSync(path.join(outDir, map)) ? [file, map] : [file]
  }))].sort()

  const previous = readManifest(outDir) ?? (filesBefore.length ? [filesBefore] : [])
  const builds = [...previous, current]
  const kept = builds.slice(-keep)
  const dropped = builds.slice(0, -keep)

  const keepSet = new Set(kept.flat())
  const deleted = []
  for (const file of new Set(dropped.flat())) {
    if (keepSet.has(file)) continue
    const full = path.resolve(outDir, file)
    if (!full.startsWith(path.resolve(outDir) + path.sep)) continue
    rmSync(full, { force: true })
    deleted.push(file)
  }

  writeFileSync(path.join(outDir, MANIFEST_NAME), `${JSON.stringify({ builds: kept })}\n`)
  return deleted.sort()
}

/** Vite plugin. Pair it with `build.emptyOutDir: !cleanBuildRequested()`. */
export function keepRecentBuilds({ keep = BUILDS_TO_KEEP } = {}) {
  let filesBefore = []
  let outDir = ''
  return {
    name: 'keep-recent-builds',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    buildStart() {
      filesBefore = cleanBuildRequested() ? [] : listFiles(outDir)
    },
    writeBundle(_options, bundle) {
      if (cleanBuildRequested()) {
        rmSync(path.join(outDir, MANIFEST_NAME), { force: true })
        return
      }
      recordBuild({ outDir, filesBefore, newFiles: Object.keys(bundle), keep })
    },
  }
}
