import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { BRAND } from './brand.mjs'
import { checkBuiltApps } from './packaged-app-check.mjs'
import { archiveSourceMaps } from './sourceMapArchive.mjs'

const node = process.execPath
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// `--local` (npm run package:local): an app for this Mac only, built for the
// user's own use rather than published. It is ad-hoc signed (no Apple
// Developer account needed; macOS only asks for Apple's signature on apps
// downloaded from the internet), not notarized, built for this Mac's CPU only,
// and left unpacked as release/mac-<arch>/<name>.app. It never uses the
// release services — update feed, analytics, crash reports — and publishes
// nothing (src/shared/localBuild.ts turns them off in a local build).
const local = process.argv.includes('--local')
const args = local
  ? [
      '--mac', 'dir', `--${process.arch}`,
      '--publish', 'never',
      '-c.mac.identity=-',
      '-c.mac.notarize=false',
      '-c.mac.hardenedRuntime=false',
    ]
  : process.argv.slice(2)

if (local) {
  if (process.platform !== 'darwin') throw new Error('[package] --local builds the macOS app; run it on a Mac.')
  process.env.LOCAL_BUILD = '1'
  // Never fall back to the release crash-report address below.
  delete process.env.SENTRY_DSN
  // Don't look for a Developer ID in the keychain; the ad-hoc identity is used.
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
} else if (!process.env.SENTRY_DSN && BRAND.services.defaultSentryDsn) {
  // Only an address of this fork's own; the registry names none today.
  process.env.SENTRY_DSN = BRAND.services.defaultSentryDsn
}

function run(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      stdio: 'inherit',
      env: process.env,
      ...options,
    })

    child.on('error', reject)
    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolve()
        return
      }

      reject(
        new Error(
          signal
            ? `${command} exited from signal ${signal}`
            : `${command} exited with code ${code}`,
        ),
      )
    })
  })
}

// Ship the host-target runtime tarball into the installer under the fixed name
// shippedRuntimeTarball() resolves at runtime: runtime-host-<arch>.tgz on macOS
// (the daemon is arch-specific and one .app runs on either CPU), runtime-host.tgz
// elsewhere. electron-builder can't compute the per-target name
// (cate-runtime-<version>-<target>.tgz), and its extraResources glob
// (runtime-host*.tgz) copies whatever is staged — so clear stale staged names
// first to avoid shipping an outdated tarball.
function plat(p) {
  return p === 'win32' ? 'win32' : p // darwin | linux pass through
}
function stageHostRuntimeTarball() {
  const version = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf-8')).version
  const target = `${plat(process.platform)}-${process.arch}`
  const distRuntime = path.join(repoRoot, 'dist-runtime')
  const src = path.join(distRuntime, `cooperate-runtime-${version}-${target}.tgz`)
  const destName =
    process.platform === 'darwin' ? `runtime-host-${process.arch}.tgz` : 'runtime-host.tgz'
  const dest = path.join(distRuntime, destName)
  if (!existsSync(src)) {
    throw new Error(
      `[package] host runtime tarball missing: ${src}\n` +
        'Packaging a local-daemon app requires it — run `npm run runtime:tarball` first.',
    )
  }
  for (const stale of readdirSync(distRuntime)) {
    if (stale.startsWith('runtime-host') && stale.endsWith('.tgz')) {
      rmSync(path.join(distRuntime, stale))
    }
  }
  copyFileSync(src, dest)
  console.log(`[package] staged ${path.relative(repoRoot, src)} → ${path.relative(repoRoot, dest)}`)
}

// A local build leaves earlier builds' files in dist/ (see below). Copy the files
// this build wrote, and only those, into dist-package/ for electron-builder to
// pack (electron-builder.cjs reads CATE_PACKAGE_DIST). Every build step rewrites
// all of its output, copies included, so a file older than the build's start is
// left over from an earlier build. dist/native/ is built by its own step, not on
// every build, and is packed straight from dist/ (its files must be unpacked
// from app.asar, which electron-builder decides by the path they come from).
function gitText(...gitArgs) {
  try { return execFileSync('git', gitArgs, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }
  catch { return '' }
}
function keepSourceMaps(buildStartedMs) {
  const build = {
    version: JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version,
    commit: gitText('rev-parse', '--short', 'HEAD') || 'unknown',
    dirty: Boolean(gitText('status', '--porcelain', '--untracked-files=normal', '--', '.')),
    platform: process.argv.includes('--linux') ? 'linux' : process.argv.includes('--win') ? 'win32' : process.platform,
    arch: process.arch,
    timestamp: new Date().toISOString(),
  }
  const set = archiveSourceMaps({ distDir: path.join(repoRoot, 'dist'), sinceMs: buildStartedMs, outRoot: path.join(repoRoot, 'release', 'source-maps'), build })
  console.log(`[package] kept ${set.files} source maps outside the app in ${path.relative(repoRoot, set.dir)}`)
}

const packageDist = path.join(repoRoot, 'dist-package')
function stageThisBuildsDist(buildStartedMs) {
  // Some disks keep file times to the second only.
  const writtenSince = Math.floor(buildStartedMs / 1000) * 1000 - 1000
  const dist = path.join(repoRoot, 'dist')
  rmSync(packageDist, { recursive: true, force: true })
  let kept = 0
  let left = 0
  const copyFrom = (rel) => {
    const from = path.join(dist, rel)
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const child = path.join(rel, entry.name)
      if (entry.isDirectory()) {
        copyFrom(child)
      } else if (statSync(path.join(dist, child)).mtimeMs >= writtenSince) {
        mkdirSync(path.join(packageDist, rel), { recursive: true })
        copyFileSync(path.join(dist, child), path.join(packageDist, child))
        kept += 1
      } else {
        left += 1
      }
    }
  }
  for (const entry of readdirSync(dist, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== 'native') copyFrom(entry.name)
  }
  // The app can't start without its entry files, or the files the screen's page
  // loads: stop here rather than install an app that won't open.
  const rendererHtml = path.join(packageDist, 'renderer', 'index.html')
  const missing = ['main/index.js', 'preload/index.js', 'renderer/index.html'].filter(
    (rel) => !existsSync(path.join(packageDist, rel)),
  )
  if (existsSync(rendererHtml)) {
    for (const [, ref] of readFileSync(rendererHtml, 'utf-8').matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)) {
      if (!existsSync(path.join(packageDist, 'renderer', ref))) missing.push(`renderer/${ref}`)
    }
  }
  if (missing.length > 0) {
    throw new Error(`[package] this build's files are missing from dist-package/: ${missing.join(', ')}`)
  }
  console.log(`[package] staged ${kept} files of this build in dist-package/ (${left} from earlier builds left out)`)
}

await run(node, ['scripts/generate-icons.js'])
// A local build always ships the runtime daemon built from the current source.
if (local) await run(node, ['scripts/build-runtime-tarball.mjs'])
// A clean build: the app ships only this build's files, none kept from earlier dev builds.
// A local build skips the clean: the user's dev app may be running from dist/ and
// still needs the earlier builds' files. It packs from dist-package/ instead.
const electronVite = 'node_modules/electron-vite/bin/electron-vite.js'
const buildStartedMs = Date.now()
// Every packaged build writes the main process's maps too (CATE_PROFILE_SOURCEMAPS) and keeps all
// its maps outside the app in release/source-maps/, for the journal reader (24c REQ-072 AC5a).
await run(node, [electronVite, 'build'], { env: { ...process.env, CATE_PROFILE_SOURCEMAPS: '1', ...(local ? {} : { CATE_CLEAN_BUILD: '1' }) } })
keepSourceMaps(buildStartedMs)
stageHostRuntimeTarball()
if (local) stageThisBuildsDist(buildStartedMs)
try {
  await run(node, ['node_modules/electron-builder/out/cli/cli.js', ...args], {
    env: { ...process.env, ...(local ? { CATE_PACKAGE_DIST: 'dist-package' } : {}) },
  })
} finally {
  if (local) rmSync(packageDist, { recursive: true, force: true })
}
// Every build, any platform and CPU: the app must carry only its built code.
checkBuiltApps(path.join(repoRoot, 'release'), { sinceMs: buildStartedMs })

if (local) {
  // Put dist/ back to a normal dev build, so the dev app's next reload doesn't
  // pick up the local build's settings.
  const { LOCAL_BUILD: _omit, ...devEnv } = process.env
  await run(node, [electronVite, 'build'], { env: devEnv })
  const appDir = path.join(repoRoot, 'release', process.arch === 'arm64' ? 'mac-arm64' : 'mac')
  console.log(`[package] local app: ${path.join(appDir, `${BRAND.name}.app`)}`)
  console.log('[package] drag it into /Applications (replace the old copy when updating).')
}
