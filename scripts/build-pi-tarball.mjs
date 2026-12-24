// =============================================================================
// Build the cate-pi tarball — the pi coding agent (@earendil-works/pi-coding-agent)
// shipped to a host on demand and run by the runtime (local or remote) in
// `--mode rpc`. pi is NOT bundled in the desktop app anymore; it's pulled per
// version like the runtime daemon.
//
//   dist-runtime/cooperate-pi-<piVersion>.tgz
//     dist/            (pi's built CLI — node dist/cli.js --mode rpc)
//     node_modules/    (pruned: provider SDKs kept; native + TUI-only deps cut)
//     package.json
//
// CROSS-PLATFORM: in --mode rpc pi never loads its native deps (koffi/clipboard
// are TUI-only + guarded) — verified — so we drop them and ship ONE artifact for
// every target. Photon (@silvia-odwyer/photon-node) stays: it is WebAssembly, so
// portable, and rpc mode loads it for every image a user sends (Pi resizes each
// one, and drops an image it cannot resize). pi runs under the
// runtime's bundled Node, so no runtime is included here.
//
// Usage: node scripts/build-pi-tarball.mjs
// =============================================================================

import { closeSync, existsSync, mkdirSync, cpSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { applyBrandTokens } from './brand.mjs'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// Forward-slash relative path for tar's -C: keeps Windows drive letters/backslashes
// out of tar args (both bsdtar and msys2 GNU tar choke on `D:\…`). See the runtime
// build script's `fwd` note.
const fwd = (from, to) => path.relative(from, to).split(path.sep).join('/') || '.'

// Native + TUI-only deps that --mode rpc never loads (keeps the artifact pure JS
// and cross-platform). koffi is FFI (only via clipboard); @mariozechner =
// clipboard native.
export const PRUNE_DEPS = ['koffi', '@mariozechner', 'esbuild', '@esbuild']
export const NATIVE_ALLOWLIST = new Set([
  // Photon's WebAssembly: portable, and needed to send a user's images (Video Support REQ-028).
  'node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm',
  // Pi 0.87.1 platform helpers: loaded lazily for the matching host only.
  'node_modules/@earendil-works/pi-tui/native/darwin/prebuilds/darwin-arm64/darwin-platform.node',
  'node_modules/@earendil-works/pi-tui/native/darwin/prebuilds/darwin-x64/darwin-platform.node',
  'node_modules/@earendil-works/pi-tui/native/linux/prebuilds/linux-arm64/linux-platform-x11.node',
  'node_modules/@earendil-works/pi-tui/native/linux/prebuilds/linux-x64/linux-platform-x11.node',
  'node_modules/@earendil-works/pi-tui/native/win32/prebuilds/win32-arm64/win32-platform.node',
  'node_modules/@earendil-works/pi-tui/native/win32/prebuilds/win32-x64/win32-platform.node',
  'node_modules/@earendil-works/pi-tui/native/darwin/prebuilds/darwin-arm64/darwin-modifiers.node',
  'node_modules/@earendil-works/pi-tui/native/darwin/prebuilds/darwin-x64/darwin-modifiers.node',
  'node_modules/@earendil-works/pi-tui/native/win32/prebuilds/win32-arm64/win32-console-mode.node',
  'node_modules/@earendil-works/pi-tui/native/win32/prebuilds/win32-x64/win32-console-mode.node',
])

export function buildPiTarball(root = repoRoot) {
  const dist = path.join(root, 'dist-runtime')
  const piSrc = path.join(root, 'node_modules', '@earendil-works', 'pi-coding-agent')
  if (!existsSync(piSrc)) throw new Error('@earendil-works/pi-coding-agent not found — run `npm install` first')

  const piVersion = JSON.parse(readFileSync(path.join(piSrc, 'package.json'), 'utf-8')).version
  const generatedVersionFile = path.join(root, 'src/runtime/piVersion.ts')
  syncPiVersion(piVersion, generatedVersionFile)

  const stage = path.join(dist, 'stage', 'pi')
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { recursive: true })

  // Copy pi, minus the obvious bulk (docs/examples), then prune deps + maps.
  cpSync(piSrc, stage, {
    recursive: true,
    dereference: true,
    filter: (src) => {
      const rel = path.relative(piSrc, src)
      return rel !== 'docs' && rel !== 'examples'
    },
  })
  // The launcher names its env variables from the registry prefix (a brand token).
  writeFileSync(path.join(stage, 'dist/cooperate-launcher.mjs'), applyBrandTokens(readFileSync(path.join(root, 'src/runtime/piLauncher.mjs'), 'utf-8')))
  cpSync(path.join(root, 'src/runtime/piCredentialBridge.mjs'), path.join(stage, 'dist/cooperate-credentials.mjs'))
  // Stage pi's runtime dependency closure. pi's own node_modules only holds deps
  // the installer chose to nest; a hoisting package manager lifts the rest to
  // the root node_modules. Resolve every dependency from its consumer.
  stageDepClosure(piSrc, stage)
  pruneStageDependencies(stage)
  let mapCount = 0
  ;(function dropMaps(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) dropMaps(p)
      else if (e.name.endsWith('.js.map') || e.name.endsWith('.d.ts.map')) { unlinkSync(p); mapCount++ }
    }
  })(stage)
  console.log(`[pi] pruned ${PRUNE_DEPS.join(', ')} + ${mapCount} source maps`)

  assertPortableStage(stage)
  if (!existsSync(path.join(stage, 'dist', 'cli.js'))) throw new Error('staged pi is missing dist/cli.js')
  assertPiVersionAgreement(path.join(stage, 'package.json'), path.join(root, 'package.json'), generatedVersionFile)

  const stagedSize = dirSizeMb(stage)
  const outTar = path.join(dist, `cooperate-pi-${piVersion}.tgz`)
  rmSync(outTar, { force: true })
  // --no-xattrs: macOS provenance xattrs would make GNU tar warn on extraction.
  execFileSync('tar', ['--no-xattrs', '-czf', path.basename(outTar), '-C', fwd(dist, stage), '.'], { stdio: 'inherit', cwd: dist })
  console.log(`[pi] wrote ${path.relative(root, outTar)} (staged ${stagedSize} MB)`)
}

// --------------------------------------------------------------------------

/** Remove excluded packages from every node_modules directory in a staged tree. */
export function pruneStageDependencies(stageRoot, pruned = PRUNE_DEPS) {
  const names = new Set(pruned)
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const target = path.join(dir, entry.name)
      // cpSync dereferences npm's .bin links. Removing the package alone can
      // leave a second native esbuild executable (or Windows shim) behind.
      if (path.basename(dir) === 'node_modules' && entry.name === '.bin' && names.has('esbuild')) {
        for (const bin of ['esbuild', 'esbuild.cmd', 'esbuild.ps1']) {
          rmSync(path.join(target, bin), { force: true })
        }
      }
      if (path.basename(dir) === 'node_modules' && names.has(entry.name)) {
        rmSync(target, { recursive: true, force: true })
      } else {
        walk(target)
      }
    }
  }
  walk(stageRoot)
}

function executableMagic(file) {
  const fd = openSync(file, 'r')
  try {
    const bytes = Buffer.alloc(4)
    const count = readSync(fd, bytes, 0, bytes.length, 0)
    if (count >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) return 'PE'
    if (count < 4) return null
    const magic = bytes.toString('hex')
    if (magic === '7f454c46') return 'ELF'
    if (['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'].includes(magic)) return 'Mach-O'
    return null
  } finally {
    closeSync(fd)
  }
}

/** Fail when the staged tree contains an unapproved native or executable file. */
export function assertPortableStage(stageRoot, allowlist = NATIVE_ALLOWLIST) {
  const failures = []
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(target)
        continue
      }
      if (!entry.isFile()) continue
      const relative = path.relative(stageRoot, target).split(path.sep).join('/')
      const kind = entry.name.endsWith('.node') ? '.node'
        : entry.name.endsWith('.wasm') ? '.wasm'
          : executableMagic(target)
      if (kind && !allowlist.has(relative)) failures.push(`${relative} (${kind})`)
    }
  }
  walk(stageRoot)
  if (failures.length) {
    throw new Error(`staged Pi contains disallowed native/executable files:\n${failures.join('\n')}`)
  }
}

/** Verify the staged package, project pin and generated runtime constant agree. */
export function assertPiVersionAgreement(stagedPackageFile, projectPackageFile, generatedVersionFile) {
  const staged = JSON.parse(readFileSync(stagedPackageFile, 'utf8')).version
  const project = JSON.parse(readFileSync(projectPackageFile, 'utf8'))
  const pin = project.dependencies?.['@earendil-works/pi-coding-agent']
    ?? project.devDependencies?.['@earendil-works/pi-coding-agent']
  const generated = readFileSync(generatedVersionFile, 'utf8').match(/PI_VERSION\s*=\s*['"]([^'"]+)['"]/)?.[1]
  if (staged !== pin || staged !== generated) {
    throw new Error(`Pi version mismatch: staged ${staged}, pin ${pin ?? 'missing'}, generated ${generated ?? 'missing'}`)
  }
}

/** Resolve a package's directory the way Node would for `require(name)` from
 *  `fromDir`: check fromDir/node_modules/name, then walk up the tree. Returns
 *  null if not installed anywhere above fromDir. */
function resolvePkgDir(name, fromDir) {
  let dir = fromDir
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name)
    if (existsSync(path.join(candidate, 'package.json'))) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** Copy the runtime dependency closure of the package at `pkgRoot` into
 *  `stageRoot/node_modules`, flattened. Resolution walks up from each consumer
 *  so it works whether deps are nested (npm-with-conflict) or hoisted to the
 *  root (bun). Deduped by package name — fine for a hoisted single-version tree.
 *  Native/TUI-only packages in PRUNE_DEPS are skipped along with their subtrees. */
export function stageDepClosure(pkgRoot, stageRoot) {
  const isPruned = (name) => PRUNE_DEPS.some((p) => name === p || name.startsWith(`${p}/`))
  const seen = new Set()
  const missing = []
  // Seed with the root package's direct dependencies.
  const queue = Object.keys(readDeps(pkgRoot)).map((name) => ({ name, fromDir: pkgRoot }))
  while (queue.length) {
    const { name, fromDir } = queue.shift()
    if (seen.has(name) || isPruned(name)) continue
    seen.add(name)
    const src = resolvePkgDir(name, fromDir)
    if (!src) { missing.push(name); continue }
    const dest = path.join(stageRoot, 'node_modules', name)
    if (!existsSync(dest)) {
      mkdirSync(path.dirname(dest), { recursive: true })
      cpSync(src, dest, { recursive: true, dereference: true })
    }
    for (const dep of Object.keys(readDeps(src))) queue.push({ name: dep, fromDir: src })
  }
  console.log(`[pi] staged dependency closure (${seen.size - missing.length} packages)`)
  if (missing.length) {
    // Optional/peer deps absent from the install are expected (e.g. the pruned
    // natives' optional peers); warn but don't fail — rpc mode doesn't load them.
    console.warn(`[pi] ${missing.length} declared dep(s) not installed, skipped: ${missing.slice(0, 12).join(', ')}`)
  }
}

/** A package's runtime `dependencies` map (empty object when none). */
function readDeps(pkgDir) {
  try {
    return JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')).dependencies ?? {}
  } catch {
    return {}
  }
}

/** Generate src/runtime/piVersion.ts so client + daemon agree on which
 *  cate-pi tarball to pull (mirrors version.ts for the runtime). */
export function syncPiVersion(version, file = path.join(repoRoot, 'src/runtime/piVersion.ts')) {
  const next =
    '// =============================================================================\n' +
    '// pi version — GENERATED from the installed @earendil-works/pi-coding-agent by\n' +
    '// `npm run pi:tarball`. The runtime ships pi per this version; the host pulls\n' +
    '// cooperate-pi-<PI_VERSION>.tgz from the release. Do not edit by hand.\n' +
    '// =============================================================================\n\n' +
    `export const PI_VERSION = '${version}'\n`
  if (!existsSync(file) || readFileSync(file, 'utf-8') !== next) {
    writeFileSync(file, next)
    console.log(`[pi] piVersion.ts -> ${version}`)
  }
}

function dirSizeMb(dir) {
  let bytes = 0
  ;(function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else bytes += statSync(p).size
    }
  })(dir)
  return Math.round(bytes / 1e6)
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : null
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    buildPiTarball()
  } catch (error) {
    console.error(`[pi] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
