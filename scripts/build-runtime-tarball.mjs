// =============================================================================
// Build ONE self-contained cate-runtime tarball for a single target:
//
//   dist-runtime/cate-runtime-<version>-<target>.tgz
//     runtime.cjs                       (esbuild bundle, runtime-agnostic)
//     node_modules/node-pty/...           (with prebuilds/<target>/pty.node
//                                          + spawn-helper)
//     node_modules/@parcel/watcher/...     (+ @parcel/watcher-<target>/watcher.node
//                                          — workspace-tree file watching)
//     runtime/bin/node[.exe]              (bundled Node runtime for the target)
//     runtime/bin/rg[.exe]                 (bundled ripgrep for content search)
//     pi/dist/cli.js                       (bundled pi coding agent, cross-platform)
//     <cli>/dist/cli.cjs                   (bundled in-terminal CLI; <cli> is the
//     <cli>/bin/<cli>[.cmd]                 registry's pinned.cliCommand; launcher
//                                           shims → bundled node, see runtimeCliStage.mjs)
//
// UNIFIED layout: every target keeps node + rg under runtime/bin/, just with a
// `.exe` suffix on win32 (runtime/bin/node.exe, runtime/bin/rg.exe). The install
// dir depth is identical everywhere (process.execPath = runtime/bin/node[.exe]),
// so the daemon's resolvers only branch on the FILENAME, never the directory.
//
// node-pty resolves its native binary from prebuilds/<platform>-<arch>/ (see
// node-pty/lib/utils.js), and the npm package ships NO linux prebuild — so we
// stage the binary there ourselves, compiled for the target. On win32 node-pty's
// conpty backend needs several native files (pty.node + conpty*.node + winpty.dll
// + the conpty/ helper dir); we stage those from the host's installed node-pty.
//
// Network: the node and ripgrep archives are downloaded once and kept in
// ~/.cache/cate-runtime (CATE_RUNTIME_CACHE), so rebuilds are offline. If a
// download fails (or CATE_RUNTIME_OFFLINE=1) and the cache is empty, a
// host-target build falls back to a node/ripgrep already installed on this
// machine, with a warning.
//
// Usage:
//   node scripts/build-runtime-tarball.mjs                 # host target
//   node scripts/build-runtime-tarball.mjs --target linux-x64
//   node scripts/build-runtime-tarball.mjs --target linux-x64 --docker
//
// On CI, run this NATIVELY on the matching runner (ubuntu for linux-*, macos
// for darwin-*) so node-pty's binary is the runner's own compiled output. The
// --docker flag cross-builds the linux node-pty binary on a non-linux host
// (e.g. a Mac) for local end-to-end testing before CI exists.
// =============================================================================

import { existsSync, mkdirSync, cpSync, rmSync, chmodSync, readFileSync, renameSync, readdirSync, openSync, readSync, closeSync, realpathSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { runtimeBuildOptions, syncRuntimeVersion } from '../src/runtime/build/esbuild.config.mjs'
import { cliStageLayout, stageCateCli } from './runtimeCliStage.mjs'
import { BRAND } from './brand.mjs'

// Bundled runtime version. MUST satisfy pi's `engines.node` (currently
// >=22.19.0 — its undici build calls webidl APIs absent on Node 20, which
// crashes pi on launch under an older runtime). Keep on a 22.x LTS line.
const NODE_VERSION = '22.19.0'
const NODE_PTY_VERSION = '1.1.0' // must match package.json
// ripgrep for the daemon's content search. Prebuilt static binaries from the
// upstream GitHub release (no CI build needed) — fetched like the node runtime.
const RIPGREP_VERSION = '14.1.1'
// target → ripgrep release triple. linux-x64 uses the static musl build (runs on
// any glibc/musl host); the others match the node runtime's libc/abi.
const RIPGREP_TRIPLES = {
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  // Windows ripgrep ships as a .zip containing rg.exe (handled in stageRipgrep).
  'win32-x64': 'x86_64-pc-windows-msvc',
}
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(repoRoot, 'dist-runtime')
// Downloaded node/ripgrep archives are kept here and reused by later builds, so
// the tarball rebuilds with no network once each archive has been fetched once
// (GAP-037: an E2E gate must not depend on nodejs.org/github.com being
// reachable from this host at build time). Override with CATE_RUNTIME_CACHE.
/** Build staging, `<temp>/cooperate/build/`, created if missing. */
function buildTemp() {
  const folder = path.join(os.tmpdir(), BRAND.pinned.homeDirName.replace(/^\./, ''), 'build')
  mkdirSync(folder, { recursive: true })
  return folder
}

const cacheDir = process.env.CATE_RUNTIME_CACHE || path.join(os.homedir(), '.cache', 'cooperate-runtime')
const hostTarget = `${plat(process.platform)}-${process.arch}`

// tar invocations must avoid Windows drive letters and backslashes: a `D:`-prefixed
// path reads as a remote `host:path` spec on BOTH the Windows runner's System32
// bsdtar (default-shell steps) and Git's msys2 GNU tar (shell: bash steps), and
// msys2 tar also can't chdir into a backslashed path. So we run tar with `cwd` set
// and pass the archive as a basename + the -C dir as a forward-slash relative path.
const fwd = (from, to) => path.relative(from, to).split(path.sep).join('/') || '.'

const args = process.argv.slice(2)
const useDocker = args.includes('--docker')
const targetArg = valueOf('--target') ?? `${plat(process.platform)}-${process.arch}`
const SUPPORTED = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64']
if (!SUPPORTED.includes(targetArg)) {
  console.error(`[runtime] unsupported target "${targetArg}". One of: ${SUPPORTED.join(', ')}`)
  process.exit(1)
}
const [targetPlatform, targetArch] = targetArg.split('-')

const version = await buildBundle()
const stageDir = path.join(dist, 'stage', targetArg)
rmSync(stageDir, { recursive: true, force: true })
mkdirSync(stageDir, { recursive: true })

// Delete the previous tarball UP FRONT (before staging), not just before the
// tar below. A staging step that throws partway (e.g. a ripgrep download
// failure) used to exit here leaving the OLD .tgz in place — a misleading
// "valid but incomplete" artifact (it shipped with no rg/pi, so the dev
// isInstalled probe failed forever → reinstall on every connect). Now an
// aborted build leaves no tarball at all.
const exe = targetPlatform === 'win32' ? '.exe' : ''
const outTar = path.join(dist, `cooperate-runtime-${version}-${targetArg}.tgz`)
rmSync(outTar, { force: true })

// Unified runtime/bin/ layout; only the filename gains a `.exe` on win32 so the
// install-dir depth (and thus the resolvers) stay identical across platforms.
cpSync(path.join(dist, 'runtime.cjs'), path.join(stageDir, 'runtime.cjs'))
await stageNodePty(stageDir)
await stageParcelWatcher(stageDir)
stageExtractionModules(stageDir)
await stageNodeRuntime(targetPlatform, targetArch, path.join(stageDir, 'runtime', 'bin', `node${exe}`))
await stageRipgrep(targetArg, path.join(stageDir, 'runtime', 'bin', `rg${exe}`))
stagePi(path.join(stageDir, 'pi'))
await stageCateCli({ stageDir, repoRoot, nodeTarget: `node${NODE_VERSION.split('.')[0]}` })
console.log('[runtime] staged the CLI')
signMacNatives(stageDir)

// Fail loudly if anything the daemon's install-probe requires is missing, rather
// than shipping a tarball that extracts but never satisfies isInstalled (every
// connect would then re-push it). These are the exact paths sshTransport's
// dev-mode isInstalled checks.
const required = [
  `runtime.cjs`,
  path.join('runtime', 'bin', `node${exe}`),
  path.join('runtime', 'bin', `rg${exe}`),
  path.join('pi', 'dist', 'cli.js'),
  cliStageLayout().cli,
  cliStageLayout().launcher,
  cliStageLayout().windowsLauncher,
]
const missing = required.filter((rel) => !existsSync(path.join(stageDir, rel)))
if (missing.length) throw new Error(`[runtime] incomplete stage for ${targetArg}; missing: ${missing.join(', ')}`)

// --no-xattrs: don't archive extended attributes (macOS keeps re-stamping a
// com.apple.provenance xattr that otherwise makes GNU tar warn on extraction
// on the Ubuntu server). Supported by both bsdtar and GNU tar. Basename + relative
// -C (cwd = dist) keep Windows drive letters out of tar's path args — see `fwd`.
//
// Write to a temp file then atomically rename into place. The app extracts this
// exact tarball (dist-runtime/) for the LOCAL runtime, so a rebuild while
// Cate is running must never expose a half-written archive — a reader that
// caught `tar -czf` mid-stream would hit "truncated gzip input" and cache a
// corrupt install. rename(2) within the same dir is atomic.
const tmpTar = `${path.basename(outTar)}.partial`
execFileSync('tar', ['--no-xattrs', '-czf', tmpTar, '-C', fwd(dist, stageDir), '.'], { stdio: 'inherit', cwd: dist })
renameSync(path.join(dist, tmpTar), outTar)
console.log(`[runtime] wrote ${path.relative(repoRoot, outTar)}`)

// --------------------------------------------------------------------------

async function buildBundle() {
  const v = syncRuntimeVersion()
  await build(runtimeBuildOptions)
  if (!existsSync(path.join(dist, 'runtime.cjs'))) throw new Error('esbuild did not produce runtime.cjs')
  return v
}

/** Stage node-pty with only the target's native binary under prebuilds/<target>/. */
// ESM loaders and PDF worker assets must retain their package layout. Pure JS
// dependencies are copied recursively at their installed locations (including
// nested versions), preserving Node's normal dependency resolution.
function stageExtractionModules(outRoot) {
  const copied = new Set()
  function stage(name, from) {
    const requireFrom = createRequire(path.join(from, 'package.json'))
    const logicalDirectory = (requireFrom.resolve.paths(name) ?? []).map(root => path.join(root, name)).find(directory => existsSync(path.join(directory, 'package.json')))
    if (!logicalDirectory) throw new Error(`Extraction dependency missing: ${name}`)
    const directory = realpathSync(logicalDirectory)
    const relative = path.relative(realpathSync(path.join(repoRoot, 'node_modules')), directory)
    if (relative.startsWith('..')) throw new Error(`Extraction dependency outside node_modules: ${name}`)
    if (copied.has(directory)) return
    copied.add(directory)
    const destination = path.join(outRoot, 'node_modules', relative)
    mkdirSync(path.dirname(destination), { recursive: true })
    cpSync(directory, destination, { recursive: true, dereference: true })
    const pkg = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'))
    for (const dependency of Object.keys(pkg.dependencies ?? {})) stage(dependency, directory)
  }
  stage('pdfjs-dist', path.join(repoRoot, 'node_modules', 'officeparser'))
  stage('file-type', path.join(repoRoot, 'node_modules', 'officeparser'))
}

async function stageNodePty(outRoot) {
  const src = path.join(repoRoot, 'node_modules', 'node-pty')
  if (!existsSync(src)) throw new Error('node-pty not found in node_modules — run `npm install` first')
  const dest = path.join(outRoot, 'node_modules', 'node-pty')
  // Copy only the runtime essentials (no C++ sources, build dir, or other-arch
  // prebuilds); the target's native binary is written under prebuilds/ below.
  mkdirSync(dest, { recursive: true })
  cpSync(path.join(src, 'lib'), path.join(dest, 'lib'), { recursive: true, dereference: true })
  cpSync(path.join(src, 'package.json'), path.join(dest, 'package.json'))

  const pbDir = path.join(dest, 'prebuilds', targetArg)
  mkdirSync(pbDir, { recursive: true })

  if (targetPlatform === 'win32') {
    // Windows: node-pty's conpty backend needs several native files, not just
    // pty.node. loadNativeModule() pulls pty.node + conpty.node +
    // conpty_console_list.node from prebuilds/win32-x64/, and the conpty/winpty
    // agents need their .dll/.exe siblings (winpty.dll, winpty-agent.exe, and the
    // conpty/ helper dir with OpenConsole.exe + conpty.dll). We copy the whole
    // prebuild dir (minus .pdb debug symbols) from the host's installed node-pty.
    const winPrebuild = await resolveWinNodePtyPrebuild()
    cpSync(winPrebuild, pbDir, {
      recursive: true,
      dereference: true,
      filter: (s) => !s.endsWith('.pdb'),
    })
    assertWinConptyStaged(pbDir, winPrebuild)
    console.log(`[runtime] staged node-pty win32 conpty native for ${targetArg}`)
    return
  }

  const { ptyNode, spawnHelper } = await resolveNativeBinaries()
  cpSync(ptyNode, path.join(pbDir, 'pty.node'))
  chmodSync(path.join(pbDir, 'pty.node'), 0o755)
  if (spawnHelper) {
    cpSync(spawnHelper, path.join(pbDir, 'spawn-helper'))
    chmodSync(path.join(pbDir, 'spawn-helper'), 0o755)
  }
  console.log(`[runtime] staged node-pty native for ${targetArg}`)
}

/** The @parcel/watcher platform-binary package dir name for a target. parcel
 *  resolves `@parcel/watcher-<platform>-<arch>` at runtime (plus a `-glibc`
 *  suffix on linux — the daemon's bundled node is an official glibc build). */
function parcelBinaryDir(platform, arch) {
  return `watcher-${platform}-${arch}${platform === 'linux' ? '-glibc' : ''}`
}

/**
 * Stage @parcel/watcher (workspace-tree watching) into the daemon's node_modules:
 * its runtime JS + dependency closure, plus the TARGET's prebuilt native package.
 *
 * @parcel/watcher is N-API (one prebuilt per platform/arch runs under any node
 * ABI, so no electron-rebuild / from-source compile — unlike node-pty). At
 * runtime its index.js does `require('@parcel/watcher-<platform>-<arch>[-glibc]')`
 * and wrapper.js pulls picomatch/is-glob; index.js pulls detect-libc on linux. We
 * stage exactly that closure. For a cross-target build (e.g. linux-arm64 on an
 * x64 host) the host's npm install only has the host's binary package, so we
 * `npm pack` the target's prebuilt package from the registry.
 */
async function stageParcelWatcher(outRoot) {
  const src = path.join(repoRoot, 'node_modules', '@parcel', 'watcher')
  if (!existsSync(src)) throw new Error('@parcel/watcher not found in node_modules — run `npm install` first')
  const version = JSON.parse(readFileSync(path.join(src, 'package.json'), 'utf-8')).version

  const nm = path.join(outRoot, 'node_modules')
  const dest = path.join(nm, '@parcel', 'watcher')
  mkdirSync(dest, { recursive: true })
  // Runtime JS only (skip src/, binding.gyp, scripts/ — build-from-source inputs).
  for (const f of ['index.js', 'wrapper.js', 'index.js.flow', 'index.d.ts', 'package.json']) {
    if (existsSync(path.join(src, f))) cpSync(path.join(src, f), path.join(dest, f))
  }
  // Stage @parcel/watcher's JS dependency closure. wrapper.js requires
  // picomatch + is-glob (→ is-extglob); index.js requires detect-libc on linux.
  // Resolve EACH from @parcel/watcher's own resolution root so we copy the exact
  // installed version, but always stage it at the tarball's top-level
  // node_modules. `require()` from @parcel/watcher resolves that location.
  //
  // Do not derive a destination with path.relative(repoRoot, pkgDir): in a git
  // worktree node_modules is commonly a symlink to the primary checkout, and
  // createRequire resolves the REAL path. Relativizing that path contains `..`
  // segments and silently copies outside stageDir, producing a tarball that
  // crashes with `Cannot find module 'picomatch'`.
  const requireFrom = createRequire(path.join(src, 'package.json'))
  for (const dep of ['picomatch', 'is-glob', 'is-extglob', 'detect-libc']) {
    let pkgDir
    try {
      pkgDir = path.dirname(requireFrom.resolve(`${dep}/package.json`))
    } catch {
      // detect-libc is only require'd on linux; on darwin/win it may be absent.
      if (dep === 'detect-libc') continue
      throw new Error(`@parcel/watcher dependency "${dep}" not resolvable from ${src} — run \`npm install\` first`)
    }
    cpSync(pkgDir, path.join(nm, dep), { recursive: true, dereference: true })
  }
  // Fail loudly if the staged tree can't resolve wrapper.js's requires — the exact
  // crash that shipped before. Mirrors the watcher.node assert below.
  const stagedRequire = createRequire(path.join(dest, 'wrapper.js'))
  for (const dep of ['picomatch', 'is-glob']) {
    try {
      const resolved = stagedRequire.resolve(dep)
      const stagedModules = path.resolve(nm) + path.sep
      if (!path.resolve(resolved).startsWith(stagedModules)) {
        throw new Error(`resolved outside stage: ${resolved}`)
      }
    } catch {
      throw new Error(
        `staged @parcel/watcher cannot resolve "${dep}" from ${path.join(dest, 'wrapper.js')}. ` +
          'The daemon would crash at startup (MODULE_NOT_FOUND) — aborting the build.',
      )
    }
  }

  // The target's prebuilt native package.
  const binDir = parcelBinaryDir(targetPlatform, targetArch)
  const pkgName = `@parcel/${binDir}`
  const outBinPkg = path.join(nm, '@parcel', binDir)
  const hostTarget = `${plat(process.platform)}-${process.arch}`
  const hostBin = path.join(repoRoot, 'node_modules', '@parcel', binDir)

  if (targetArg === hostTarget && existsSync(hostBin)) {
    cpSync(hostBin, outBinPkg, { recursive: true, dereference: true })
  } else {
    // Cross-target (e.g. linux-arm64 built on x64): the host install lacks this
    // package, so pull the prebuilt from the registry. N-API → no compile needed.
    await npmPackInto(`${pkgName}@${version}`, outBinPkg)
  }

  const watcherNode = path.join(outBinPkg, 'watcher.node')
  if (!existsSync(watcherNode)) {
    throw new Error(
      `staged @parcel/watcher is missing ${pkgName}/watcher.node for ${targetArg} ` +
        `(expected at ${watcherNode}). The daemon cannot watch files without it.`,
    )
  }
  chmodSync(watcherNode, 0o755)
  console.log(`[runtime] staged @parcel/watcher ${version} (${pkgName}) for ${targetArg}`)
}

/** `npm pack <spec>` into a temp dir and extract the package's contents into
 *  `destDir` (npm tarballs nest everything under `package/`). */
async function npmPackInto(spec, destDir) {
  const tmp = path.join(buildTemp(), `npmpack-${spec.replace(/[@/]/g, '_')}`)
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  console.log(`[runtime] npm pack ${spec} (cross-target prebuilt)…`)
  const out = execFileSync('npm', ['pack', spec, '--silent'], { cwd: tmp, encoding: 'utf-8' })
  const tgz = out.trim().split('\n').pop().trim()
  execFileSync('tar', ['-xzf', tgz, '-C', tmp], { stdio: 'ignore', cwd: tmp })
  mkdirSync(destDir, { recursive: true })
  cpSync(path.join(tmp, 'package'), destDir, { recursive: true, dereference: true })
  rmSync(tmp, { recursive: true, force: true })
}

/**
 * Fail loudly if the staged win32 prebuild dir is missing a file node-pty's win
 * loader actually pulls in — otherwise we'd ship a daemon that can't spawn a PTY
 * (a runtime "Failed to load native module" crash instead of a build-time error).
 *
 * Required (require()'d by node-pty/lib on win32):
 *   - pty.node                 (winpty fallback module; windowsPtyAgent.js)
 *   - conpty.node              (primary conpty backend;  windowsPtyAgent.js)
 *   - conpty_console_list.node (process list agent;      conpty_console_list_agent.js)
 *   - conpty/                  (helper dir: OpenConsole.exe + conpty.dll, loaded
 *                               at runtime by the conpty backend)
 * Optional (winpty fallback, only used on pre-1809 Windows where conpty is
 * unavailable) — warn but don't fail, since conpty is primary on modern Windows:
 *   - winpty.dll, winpty-agent.exe
 */
function assertWinConptyStaged(pbDir, fromDir) {
  const required = ['pty.node', 'conpty.node', 'conpty_console_list.node', 'conpty']
  const missing = required.filter((f) => !existsSync(path.join(pbDir, f)))
  if (missing.length) {
    throw new Error(
      `staged win32 node-pty is missing required conpty file(s): ${missing.join(', ')} ` +
        `(staged into ${pbDir} from ${fromDir}). node-pty cannot spawn a PTY without these.`,
    )
  }
  const optional = ['winpty.dll', 'winpty-agent.exe']
  const missingOpt = optional.filter((f) => !existsSync(path.join(pbDir, f)))
  if (missingOpt.length) {
    console.warn(
      `[runtime] WARNING: staged win32 node-pty missing winpty fallback file(s): ` +
        `${missingOpt.join(', ')}. conpty is primary on modern Windows, but pre-1809 ` +
        `Windows would have no PTY backend.`,
    )
  }
}

/** Locate the host's win32-x64 node-pty prebuild directory (pty.node + conpty*
 *  + winpty.dll + conpty/). A win32-x64 tarball is only producible on a win32
 *  host — there is no docker cross-build for Windows. The npm node-pty package
 *  ships a ready-made prebuilds/win32-x64/ dir; a from-source build instead
 *  populates build/Release. Prefer build/Release (the host's own compiled
 *  output) and fall back to the shipped prebuild. */
async function resolveWinNodePtyPrebuild() {
  const hostTarget = `${plat(process.platform)}-${process.arch}`
  if (targetArg !== hostTarget) {
    throw new Error(
      `Cannot produce a ${targetArg} node-pty binary on a ${hostTarget} host. ` +
        'Build win32-x64 on a Windows (win32-x64) runner — there is no docker cross-build for Windows.',
    )
  }
  const ptyRoot = path.join(repoRoot, 'node_modules', 'node-pty')
  const release = path.join(ptyRoot, 'build', 'Release')
  if (existsSync(path.join(release, 'pty.node')) && existsSync(path.join(release, 'conpty.node'))) {
    return release
  }
  const shipped = path.join(ptyRoot, 'prebuilds', 'win32-x64')
  if (existsSync(path.join(shipped, 'pty.node'))) return shipped
  throw new Error(
    `win32 node-pty native not found (checked ${release} and ${shipped}). ` +
      'Run `npm install` on the Windows runner so node-pty is present.',
  )
}

/** Locate pty.node (+ spawn-helper on unix) for the target. */
async function resolveNativeBinaries() {
  const hostTarget = `${plat(process.platform)}-${process.arch}`

  // Native build: use the installed node-pty's host binary. Prefer the host's
  // own compiled output (build/Release, e.g. a from-source `node-gyp rebuild`)
  // and fall back to the prebuild node-pty ships for this platform. Both are
  // N-API, so the prebuild runs fine under the daemon's bundled Node — and a
  // prebuild-only install (e.g. `bun install`, which skips the from-source
  // path) has no build/Release. Mirrors resolveWinNodePtyPrebuild's fallback.
  if (targetArg === hostTarget) {
    const ptyRoot = path.join(repoRoot, 'node_modules', 'node-pty')
    for (const dir of [
      path.join(ptyRoot, 'build', 'Release'),
      path.join(ptyRoot, 'prebuilds', `${process.platform}-${process.arch}`),
    ]) {
      const ptyNode = path.join(dir, 'pty.node')
      if (!existsSync(ptyNode)) continue
      const spawnHelper = path.join(dir, 'spawn-helper')
      return { ptyNode, spawnHelper: existsSync(spawnHelper) ? spawnHelper : null }
    }
    throw new Error(
      `node-pty pty.node missing for ${hostTarget} (checked build/Release and ` +
        `prebuilds/${process.platform}-${process.arch}). Run \`bun install\` / \`npm install\` first.`,
    )
  }

  // Cross build of the linux binary via a linux container (QEMU for arm64).
  if (useDocker && targetPlatform === 'linux') {
    return dockerBuildLinuxPty()
  }

  throw new Error(
    `Cannot produce a ${targetArg} node-pty binary on a ${hostTarget} host. ` +
      (targetPlatform === 'linux'
        ? 'Pass --docker to cross-build it, or run this on a matching CI runner.'
        : 'Run this on a matching runner (e.g. macos-13 for darwin-x64).'),
  )
}

/** Compile node-pty inside `node:20` for the target arch and extract its binaries. */
async function dockerBuildLinuxPty() {
  const outDir = path.join(buildTemp(), `pty-${targetArg}-${NODE_PTY_VERSION}`)
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  // node-pty builds spawn-helper on darwin only; on linux pty.node forks itself.
  const script =
    `set -e; mkdir -p /b && cd /b && npm init -y >/dev/null 2>&1 && ` +
    `npm i node-pty@${NODE_PTY_VERSION} --build-from-source >/dev/null 2>&1 && ` +
    `cp node_modules/node-pty/build/Release/pty.node /out/ && ` +
    `(cp node_modules/node-pty/build/Release/spawn-helper /out/ 2>/dev/null || true)`
  console.log(`[runtime] docker cross-building node-pty for ${targetArg} (QEMU; may be slow)…`)
  execFileSync(
    'docker',
    ['run', '--rm', '--platform', `linux/${targetArch === 'x64' ? 'amd64' : 'arm64'}`, '-v', `${outDir}:/out`, 'node:22', 'bash', '-lc', script],
    { stdio: 'inherit' },
  )
  const helper = path.join(outDir, 'spawn-helper')
  return { ptyNode: path.join(outDir, 'pty.node'), spawnHelper: existsSync(helper) ? helper : null }
}

/** Download just the `node` binary for the target into `outBin`. On win32 the
 *  runtime ships as node-v<ver>-win-x64.zip with node.exe at the archive root's
 *  node-v<ver>-win-x64/node.exe; elsewhere it's a .tar.gz with bin/node. */
async function stageNodeRuntime(platform, arch, outBin) {
  if (platform === 'win32') {
    const name = `node-v${NODE_VERSION}-win-${arch}`
    const url = `https://nodejs.org/dist/v${NODE_VERSION}/${name}.zip`
    const tmp = path.join(buildTemp(), `node-${platform}-${arch}-${NODE_VERSION}`)
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp, { recursive: true })
    const zipPath = path.join(tmp, 'node.zip')
    const archive = await fetchArchive(url, `${name}.zip`)
    if (!archive) {
      const local = hostNodeFallback(platform, arch)
      if (!local) throw new Error(`node runtime download failed and no local node ${NODE_VERSION} is available: ${url}`)
      mkdirSync(path.dirname(outBin), { recursive: true })
      cpSync(local, outBin)
      console.log(`[runtime] staged node runtime for win32-${arch} from the host (${local})`)
      return
    }
    cpSync(archive, zipPath)
    unzipInto(zipPath, tmp)
    mkdirSync(path.dirname(outBin), { recursive: true })
    cpSync(path.join(tmp, name, 'node.exe'), outBin)
    rmSync(tmp, { recursive: true, force: true })
    console.log(`[runtime] staged node ${NODE_VERSION} runtime for win32-${arch}`)
    return
  }

  const name = `node-v${NODE_VERSION}-${platform}-${arch}`
  const url = `https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.gz`
  const archive = await fetchArchive(url, `${name}.tar.gz`)
  if (!archive) {
    const local = hostNodeFallback(platform, arch)
    if (!local) throw new Error(`node runtime download failed and no local node ${NODE_VERSION} is available: ${url}`)
    mkdirSync(path.dirname(outBin), { recursive: true })
    cpSync(local, outBin)
    chmodSync(outBin, 0o755)
    console.log(`[runtime] staged node runtime for ${platform}-${arch} from the host (${local})`)
    return
  }
  const tmp = path.join(buildTemp(), `node-${platform}-${arch}-${NODE_VERSION}`)
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  execFileSync('tar', ['-xzf', archive, '-C', tmp, `${name}/bin/node`], { stdio: 'ignore' })
  mkdirSync(path.dirname(outBin), { recursive: true })
  cpSync(path.join(tmp, name, 'bin', 'node'), outBin)
  chmodSync(outBin, 0o755)
  rmSync(tmp, { recursive: true, force: true })
  console.log(`[runtime] staged node ${NODE_VERSION} runtime for ${platform}-${arch}`)
}

/** Download just the `rg` binary for the target into `outBin`. The Windows asset
 *  is a .zip (ripgrep-<ver>-x86_64-pc-windows-msvc.zip) with rg.exe at the
 *  archive root's ${name}/rg.exe; the others are .tar.gz with ${name}/rg. */
async function stageRipgrep(target, outBin) {
  const triple = RIPGREP_TRIPLES[target]
  if (!triple) throw new Error(`no ripgrep triple for target "${target}"`)
  const name = `ripgrep-${RIPGREP_VERSION}-${triple}`
  const isWin = target.startsWith('win32-')
  const ext = isWin ? 'zip' : 'tar.gz'
  const url = `https://github.com/BurntSushi/ripgrep/releases/download/${RIPGREP_VERSION}/${name}.${ext}`
  const tmp = path.join(buildTemp(), `rg-${target}-${RIPGREP_VERSION}`)
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  mkdirSync(path.dirname(outBin), { recursive: true })
  const archive = await fetchArchive(url, `${name}.${ext}`)
  if (!archive) {
    const local = hostRipgrepFallback(target)
    if (!local) throw new Error(`ripgrep download failed and no local ripgrep ${RIPGREP_VERSION} is available: ${url}`)
    cpSync(local, outBin)
    if (!isWin) chmodSync(outBin, 0o755)
    console.log(`[runtime] staged ripgrep for ${target} from the host (${local})`)
    return
  }

  if (isWin) {
    const zipPath = path.join(tmp, 'rg.zip')
    cpSync(archive, zipPath)
    unzipInto(zipPath, tmp)
    // The archive's top dir is `${name}/`; pull out only rg.exe.
    cpSync(path.join(tmp, name, 'rg.exe'), outBin)
    rmSync(tmp, { recursive: true, force: true })
    console.log(`[runtime] staged ripgrep ${RIPGREP_VERSION} for ${target}`)
    return
  }

  // The archive's top dir is `${name}/`; pull out only the rg binary.
  execFileSync('tar', ['-xzf', archive, '-C', tmp, `${name}/rg`], { stdio: 'ignore' })
  cpSync(path.join(tmp, name, 'rg'), outBin)
  chmodSync(outBin, 0o755)
  rmSync(tmp, { recursive: true, force: true })
  console.log(`[runtime] staged ripgrep ${RIPGREP_VERSION} for ${target}`)
}

/** Stage the cross-platform pi coding agent into <outRoot> (pi/dist/cli.js …).
 *  pi rides in the runtime tarball so node + node-pty + rg + pi all ship as
 *  ONE per-target artifact — the daemon resolves pi from here, no on-demand
 *  download or air-gapped push. Builds the pi tarball first if it's absent. */
function stagePi(outRoot) {
  const piVersion = JSON.parse(
    readFileSync(path.join(repoRoot, 'node_modules', '@earendil-works', 'pi-coding-agent', 'package.json'), 'utf-8'),
  ).version
  const tar = path.join(dist, `cooperate-pi-${piVersion}.tgz`)
  // The owned launcher can change without a Pi version change. Always rebuild
  // so a cached upstream-version tarball cannot ship an obsolete auth path.
  execFileSync('node', [path.join(repoRoot, 'scripts', 'build-pi-tarball.mjs')], { stdio: 'inherit' })
  if (!existsSync(tar)) throw new Error(`pi tarball not found at ${tar}`)
  rmSync(outRoot, { recursive: true, force: true })
  mkdirSync(outRoot, { recursive: true })
  // Basename archive + relative -C (cwd = the tarball's dir) — see `fwd`. The msys2
  // GNU tar in the release job's bash step can't chdir into a backslashed `D:\` -C.
  execFileSync('tar', ['-xzf', path.basename(tar), '-C', fwd(path.dirname(tar), outRoot)], { stdio: 'ignore', cwd: path.dirname(tar) })
  for (const entry of ['cooperate-launcher.mjs', 'cooperate-credentials.mjs']) {
    if (!existsSync(path.join(outRoot, 'dist', entry))) throw new Error(`staged pi missing dist/${entry}`)
  }
  console.log(`[runtime] staged pi ${piVersion}`)
}

/**
 * Codesign the bundled darwin Mach-O binaries with a Developer ID + hardened
 * runtime BEFORE they are tarred. Apple's notarytool recurses into the bundled
 * runtime-host.tgz and rejects unsigned binaries, so node, rg, node-pty's
 * pty.node/spawn-helper and @parcel/watcher's watcher.node must be signed like
 * the app. node also gets the runtime entitlements (JIT + disable-library-
 * validation) so it still runs and can load the native addons once hardened.
 * The bundled pi tree (staged cross-platform, so it carries BOTH darwin arches)
 * also ships native addons — e.g. @earendil-works/pi-tui's darwin-modifiers.node
 * — so we discover every Mach-O .node under it and sign those too; a hard-coded
 * list silently missed them and broke notarization when pi added the addon.
 * No-op unless we're building a darwin tarball on a darwin host with
 * CATE_MAC_SIGN_IDENTITY set (see ci-mac-signing-keychain.sh); when absent the
 * binaries stay unsigned and notarization fails loudly.
 */
function signMacNatives(stageDir) {
  const identity = process.env.CATE_MAC_SIGN_IDENTITY
  if (process.platform !== 'darwin' || targetPlatform !== 'darwin' || !identity) return
  const entitlements = path.join(repoRoot, 'build', 'entitlements.runtime.plist')
  const pbDir = path.join('node_modules', 'node-pty', 'prebuilds', targetArg)
  const binaries = [
    path.join('runtime', 'bin', 'node'),
    path.join('runtime', 'bin', 'rg'),
    path.join(pbDir, 'pty.node'),
    path.join(pbDir, 'spawn-helper'),
    path.join('node_modules', '@parcel', parcelBinaryDir(targetPlatform, targetArch), 'watcher.node'),
    // pi's own native addons (both darwin arches ride in the cross-platform pi
    // tarball). win32/linux prebuilds under the same tree are skipped: the
    // finder keeps only Mach-O files, so codesign never sees a PE/ELF .node.
    ...findMachONodes(path.join(stageDir, 'pi')).map((abs) => path.relative(stageDir, abs)),
  ]
  // The identity is found via the keychain search list (ci-mac-signing-keychain.sh
  // adds the signing keychain to it); codesign --keychain alone is unreliable.
  for (const rel of binaries) {
    const file = path.join(stageDir, rel)
    if (!existsSync(file)) continue
    execFileSync(
      'codesign',
      ['--force', '--timestamp', '--options', 'runtime', '--entitlements', entitlements, '--sign', identity, file],
      { stdio: 'inherit' },
    )
    // Verify the seal now so a bad signature fails here, not later in notarytool.
    execFileSync('codesign', ['--verify', '--strict', file], { stdio: 'inherit' })
  }
  console.log(`[runtime] signed darwin natives for ${targetArg} (Developer ID ${identity})`)
}

/** Recursively collect absolute paths of Mach-O `.node` addons under `root`.
 *  Reads each candidate's 4-byte magic so win32 PE / linux ELF prebuilds that
 *  share the tree (e.g. pi-tui's win32-console-mode.node) are skipped — only
 *  darwin binaries that notarytool would flag get returned. Missing root → []. */
function findMachONodes(root) {
  const out = []
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return // dir absent (e.g. no pi staged) — nothing to sign
    }
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile() && e.name.endsWith('.node') && isMachO(p)) out.push(p)
    }
  }
  walk(root)
  return out
}

/** True if `file` starts with a Mach-O magic (thin 32/64-bit or fat/universal,
 *  either byte order). Non-Mach-O binaries (PE `MZ…`, ELF `\x7fELF`) return false. */
function isMachO(file) {
  const MACH_O_MAGICS = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca])
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(4)
    if (readSync(fd, buf, 0, 4, 0) < 4) return false
    return MACH_O_MAGICS.has(buf.readUInt32BE(0))
  } finally {
    closeSync(fd)
  }
}

/** Resolve an upstream archive to a local file: the cache copy if present,
 *  else download it (fetch, then curl — undici's 10s connect timeout has been
 *  seen to fail on hosts where curl reaches the same URL) and cache it. Returns
 *  null when the archive is neither cached nor downloadable, so the caller can
 *  try a host-installed binary before giving up. */
async function fetchArchive(url, cacheName) {
  const cached = path.join(cacheDir, cacheName)
  if (existsSync(cached)) {
    console.log(`[runtime] using cached ${cacheName} (${path.relative(os.homedir(), cacheDir) || cacheDir})`)
    return cached
  }
  if (process.env.CATE_RUNTIME_OFFLINE === '1') {
    console.warn(`[runtime] offline: ${cacheName} is not cached and downloads are disabled`)
    return null
  }
  mkdirSync(cacheDir, { recursive: true })
  const partial = `${cached}.partial`
  rmSync(partial, { force: true })
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
    await writeFile(partial, Buffer.from(await res.arrayBuffer()))
  } catch (error) {
    console.warn(`[runtime] fetch failed for ${url}: ${error?.cause?.message ?? error?.message ?? error}; trying curl`)
    try {
      execFileSync('curl', ['-fsSL', '--retry', '2', '--connect-timeout', '30', '-o', partial, url], { stdio: ['ignore', 'ignore', 'inherit'] })
    } catch (curlError) {
      rmSync(partial, { force: true })
      console.warn(`[runtime] curl failed for ${url}: ${curlError?.message ?? curlError}`)
      return null
    }
  }
  renameSync(partial, cached)
  console.log(`[runtime] downloaded and cached ${cacheName}`)
  return cached
}

/** Same-major-or-newer node on this host, for a host-target build only: the
 *  exact NODE_VERSION under nvm/volta/fnm if installed, else the node running
 *  this script when it satisfies pi's engines range (>= NODE_VERSION, same
 *  major). Cross-target builds have no host binary to borrow and return null. */
function hostNodeFallback(platform, arch) {
  if (`${platform}-${arch}` !== hostTarget) return null
  const exe = platform === 'win32' ? 'node.exe' : 'node'
  const home = os.homedir()
  const exact = [
    path.join(home, '.nvm', 'versions', 'node', `v${NODE_VERSION}`, 'bin', exe),
    path.join(home, '.volta', 'tools', 'image', 'node', NODE_VERSION, 'bin', exe),
    path.join(home, '.fnm', 'node-versions', `v${NODE_VERSION}`, 'installation', 'bin', exe),
    path.join(home, '.local', 'share', 'fnm', 'node-versions', `v${NODE_VERSION}`, 'installation', 'bin', exe),
  ].find(existsSync)
  if (exact) return exact
  const [major, minor, patch] = process.versions.node.split('.').map(Number)
  const [wantMajor, wantMinor, wantPatch] = NODE_VERSION.split('.').map(Number)
  const ok = major === wantMajor && (minor > wantMinor || (minor === wantMinor && patch >= wantPatch))
  if (!ok) return null
  console.warn(`[runtime] WARNING: bundling the host's node ${process.versions.node} instead of the pinned ${NODE_VERSION}`)
  return realpathSync(process.execPath)
}

/** A ripgrep binary already on this host's PATH, for a host-target build only.
 *  Shell functions and wrappers are skipped: only a real executable file whose
 *  `--version` reports ripgrep is accepted. */
function hostRipgrepFallback(target) {
  if (target !== hostTarget) return null
  const exe = target.startsWith('win32-') ? 'rg.exe' : 'rg'
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const candidate = path.join(dir, exe)
    if (!dir || !existsSync(candidate)) continue
    try {
      const version = execFileSync(candidate, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      if (!/^ripgrep\s+(\S+)/.test(version)) continue
      const found = version.match(/^ripgrep\s+(\S+)/)[1]
      if (found !== RIPGREP_VERSION) console.warn(`[runtime] WARNING: bundling the host's ripgrep ${found} instead of the pinned ${RIPGREP_VERSION}`)
      return realpathSync(candidate)
    } catch {
      continue
    }
  }
  return null
}

function plat(p) {
  return p === 'win32' ? 'win32' : p // darwin | linux pass through
}
/** Extract a .zip into `destDir`, portably. Tries `unzip -o` first (Linux/macOS
 *  runners), then falls back to bsdtar's `tar -xf`, which transparently handles
 *  zips on macOS and on Windows (where tar IS bsdtar). The win tarball is built on
 *  a Windows runner, so the tar fallback covers it; CI Linux/macOS hosts have unzip. */
function unzipInto(zipPath, destDir) {
  try {
    execFileSync('unzip', ['-o', zipPath, '-d', destDir], { stdio: 'ignore' })
    return
  } catch {
    // unzip absent (e.g. Windows runner) — fall through to bsdtar.
  }
  // Basename archive + relative -C (cwd = the zip's dir) — see `fwd`.
  execFileSync('tar', ['-xf', path.basename(zipPath), '-C', fwd(path.dirname(zipPath), destDir)], { stdio: 'ignore', cwd: path.dirname(zipPath) })
}
function valueOf(flag) {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? args[i + 1] : null
}
