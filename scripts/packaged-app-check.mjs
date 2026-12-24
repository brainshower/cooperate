// =============================================================================
// Packaged app check: after packaging, make sure the app carries only its built
// code. Until 2026-12-10 electron-builder packed nearly all of cate/ into
// app.asar (old runtime tarballs, test temp folders, logs, sources), which made
// the Mac app 3.8 GB. What goes in is set by `files` in electron-builder.cjs;
// this check stops a build whose app.asar has anything else at its top, or whose
// code (app.asar and app.asar.unpacked) has grown far past its usual size
// (about 620 MB on 2026-12-10).
//
// The same on every platform and CPU: scripts/package.mjs runs it on each
// app.asar its build wrote under release/ (mac-arm64/, mac/, linux-unpacked/,
// win-unpacked/, …). By hand: node scripts/packaged-app-check.mjs <app.asar | App.app | release folder>
// =============================================================================

import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

/** The only entries app.asar may hold at its top. */
export const ALLOWED_TOP = ['dist', 'node_modules', 'package.json']

/** Packages left out of the app because only the window uses them (electron-builder.cjs). */
export const WINDOW_ONLY_PACKAGES = JSON.parse(readFileSync(new URL('./window-only-packages.json', import.meta.url), 'utf8')).packages

/** The window's own builds, which hold those packages' code. */
const WINDOW_BUILDS = /^dist\/(renderer|artifact-frame|extension-kit)\//

/** Each left-out package that code outside the window's builds loads, as `file: package`. */
export function windowOnlyLoads(files, packages = WINDOW_ONLY_PACKAGES) {
  const found = []
  for (const { file, text } of files) {
    if (WINDOW_BUILDS.test(file) || !/\.(c|m)?js$/.test(file)) continue
    for (const name of packages) {
      const quoted = name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
      if (new RegExp(`(require\\(|import\\(|from)\\s*["'\`]${quoted}(["'\`/])`).test(text)) found.push(`${file}: ${name}`)
    }
  }
  return found
}

/** Well above the usual size, so normal growth passes and a packing mistake doesn't. */
export const MAX_CODE_BYTES = 1024 ** 3

function bytesOf(target) {
  if (!existsSync(target)) return 0
  const stat = lstatSync(target)
  if (!stat.isDirectory()) return stat.size
  let total = 0
  for (const entry of readdirSync(target)) total += bytesOf(path.join(target, entry))
  return total
}

/** Every app.asar under `folder` (an app bundle or electron-builder's output
 *  folder), optionally only those written at or after `sinceMs`. */
export function findAppArchives(folder, { sinceMs = 0 } = {}) {
  const found = []
  const walk = (dir, depth) => {
    if (depth > 6) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.name === 'app.asar' && entry.isFile()) {
        if (lstatSync(full).mtimeMs >= sinceMs) found.push(full)
      } else if (entry.isDirectory() && entry.name !== 'app.asar.unpacked') {
        walk(full, depth + 1)
      }
    }
  }
  walk(folder, 0)
  return found.sort()
}

/** What is wrong with one packaged app.asar; empty when all is well. */
export function appArchiveProblems(asarFile, { maxBytes = MAX_CODE_BYTES } = {}) {
  const { listPackage } = require('@electron/asar')
  const top = new Set(listPackage(asarFile, { isPack: false }).map((entry) => entry.split(/[\\/]/)[1]).filter(Boolean))
  const problems = []
  const extra = [...top].filter((name) => !ALLOWED_TOP.includes(name)).sort()
  if (extra.length > 0) {
    problems.push(`${asarFile} holds more than ${ALLOWED_TOP.join(', ')}: ${extra.join(', ')}. Check \`files\` in electron-builder.cjs.`)
  }
  const { extractFile } = require('@electron/asar')
  const code = listPackage(asarFile, { isPack: false }).map((entry) => entry.replace(/^[\\/]/, '').split(path.sep).join('/'))
    .filter((file) => file.startsWith('dist/') && /\.(c|m)?js$/.test(file))
    .map((file) => { try { return { file, text: extractFile(asarFile, file).toString('utf8') } } catch { return { file, text: '' } } })
  const loads = windowOnlyLoads(code)
  if (loads.length > 0) {
    problems.push(`${asarFile} has code outside the window that loads a package left out of the app: ${loads.join(', ')}. Take it off scripts/window-only-packages.json.`)
  }
  const bytes = bytesOf(asarFile) + bytesOf(`${asarFile}.unpacked`)
  if (bytes > maxBytes) {
    const mb = (n) => Math.round(n / 1024 ** 2)
    problems.push(`${asarFile} and its unpacked files are ${mb(bytes)} MB, more than ${mb(maxBytes)} MB. Look at what they hold before installing the app.`)
  }
  return problems
}

/** Check every app.asar the build wrote under `releaseDir` since `sinceMs`. Throws on a
 *  problem, or when the build wrote none (the check would otherwise pass unseen). */
export function checkBuiltApps(releaseDir, { sinceMs = 0, log = console.log } = {}) {
  const archives = existsSync(releaseDir) ? findAppArchives(releaseDir, { sinceMs }) : []
  if (archives.length === 0) throw new Error(`[package] no app.asar written under ${releaseDir}; nothing to check`)
  const problems = archives.flatMap((file) => appArchiveProblems(file))
  if (problems.length > 0) throw new Error(problems.map((problem) => `[package] ${problem}`).join('\n'))
  for (const file of archives) {
    const shown = path.relative(process.cwd(), file)
    log(`[package] checked ${shown.startsWith('..') ? file : shown}: only its built code`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2]
  if (!target) {
    console.error('usage: node scripts/packaged-app-check.mjs <app.asar | App.app | release folder>')
    process.exit(2)
  }
  try {
    if (target.endsWith('.asar')) {
      const problems = appArchiveProblems(target)
      if (problems.length > 0) throw new Error(problems.map((problem) => `[package] ${problem}`).join('\n'))
      console.log(`[package] checked ${target}: only its built code`)
    } else {
      checkBuiltApps(target)
    }
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
