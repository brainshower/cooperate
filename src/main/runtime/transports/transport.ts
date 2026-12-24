// =============================================================================
// RuntimeTransport — how a daemon is launched and reached. All transports
// resolve to a duplex line pipe (RuntimeChannel) that the RuntimeRpcClient
// sits on; only bootstrap/launch differ between local subprocess, SSH, and WSL.
// =============================================================================

export interface RuntimeChannel {
  /** Write one already-serialized frame line to the daemon's stdin. */
  write(line: string): void
  /** Register the stdout data handler. Called once, synchronously after launch. */
  onData(cb: (chunk: string | Buffer) => void): void
  /** Register a stderr handler — surfaced in connect errors so a daemon that
   *  fails to start (node missing, node-pty missing, …) gives a real reason. */
  onStderr?(cb: (chunk: string | Buffer) => void): void
  /** Register the close handler (process exit / connection drop). */
  onClose(cb: (info: { code: number | null }) => void): void
  /** Forcibly terminate the daemon / close the connection. */
  kill(): void
}

// -----------------------------------------------------------------------------
// Shared remote-install helpers — SSH and WSL provision the SAME self-contained
// tarball into the SAME `~/.cooperate/runtime/<ver>/<target>` layout with identical
// markers, pull commands, and dev hot-swap flow; only the push mechanism (scp
// vs /mnt copy) and the exec primitive differ. These keep that logic in one
// place. localTransport keeps its own fs-based marker()/install (it never shells).
// -----------------------------------------------------------------------------

import log from '../../logger'
import { canSupplyServerProgram, shippedRuntimeTarget, localRuntimeBundlePath, localTarballIfPresent, isRuntimeDevMode, releaseUrl, tarballHash, RUNTIME_TARGETS, type RuntimeTarget } from '../runtimeArtifacts'
import { MessageError } from '../../../shared/i18n/messageError'
import {
  buildListCopiesCommand,
  buildRemoveOtherVersionsCommand as buildRemoveOtherVersions,
  buildRemoveSetUpCopiesCommand,
  buildWriteManifestCommand,
  decideServerProgram,
  ownManifest,
  parseCopyListing,
  type ServerProgramProbe,
  REMOVED_TAG,
} from './serverProgramSetup'

/** Minimal POSIX shell-quote for argv interpolated into a remote command string. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** Result of running a shell command on a remote host (never throws form). */
export interface RemoteExecResult {
  code: number
  stdout: string
  stderr: string
}

/** Compute the `.ok` freshness marker. When a local tarball is present (dev build
 *  / cache) it embeds the tarball's content hash so a changed daemon at the same
 *  version re-installs automatically; otherwise (production pull) it is just the
 *  version. */
export async function computeMarker(version: string, localTar: string | null): Promise<string> {
  return localTar ? `${version}:${await tarballHash(localTar)}` : version
}

/** Whether a host's stored `.ok` marker means the correct bundle is installed.
 *  Exact match on the hash-aware marker, or (no local tarball) a version prefix
 *  match so a production pull whose marker is just the version still counts. */
export function markersMatch(ok: string, marker: string, localTar: string | null, version: string): boolean {
  return ok === marker || (!localTar && ok.startsWith(version))
}

/** sh test that the current-version bundle is installed: node runtime + cjs
 *  present and the `.ok` marker readable (its bytes are matched by markersMatch).
 *  `quotedInstallDir` must be shell-quoted (as provisionedProbe expects). */
export function buildInstallCheckCommand(quotedInstallDir: string): string {
  return `test -x ${quotedInstallDir}/runtime/bin/node && test -f ${quotedInstallDir}/runtime.cjs && cat ${quotedInstallDir}/.ok 2>/dev/null`
}

/** sh tail run from inside the install dir after the tarball is in place as
 *  `pkg.tgz`: extract -> verify runtime + cjs -> write the `contract.json`
 *  manifest for `processor` (phase 23 §7.2 item 7) -> write the `.ok` marker ->
 *  echo the success token. `quotedMarker` must already be shell-quoted;
 *  `okToken` is the sentinel the caller greps for (CATE_EXTRACT_OK / CATE_PULL_OK). */
export function buildExtractCommand(quotedMarker: string, okToken: string, processor: string): string {
  return (
    `tar -xzf pkg.tgz && rm -f pkg.tgz && ` +
    `test -x runtime/bin/node && test -f runtime.cjs && ` +
    `${buildWriteManifestCommand(ownManifest(processor))} && ` +
    `printf %s ${quotedMarker} > .ok && echo ${okToken}`
  )
}

/** Compound sh command: download (curl|wget) -> extract -> verify -> mark `.ok`.
 *  Echoes CATE_PULL_OK on success; CATE_NO_FETCHER + exit 3 when neither tool. */
export function buildRemotePullCommand(installDir: string, url: string, version: string, processor: string): string {
  const D = shellQuote(installDir)
  const U = shellQuote(url)
  const V = shellQuote(version)
  return (
    `mkdir -p ${D} && cd ${D} && rm -f pkg.tgz && ` +
    `if command -v curl >/dev/null 2>&1; then curl -fSL ${U} -o pkg.tgz; ` +
    `elif command -v wget >/dev/null 2>&1; then wget -qO pkg.tgz ${U}; ` +
    `else echo CATE_NO_FETCHER >&2; exit 3; fi && ` +
    buildExtractCommand(V, 'CATE_PULL_OK', processor)
  )
}

/** sh test that the heavy parts are provisioned (runtime + rg + pi + cjs +
 *  node_modules). Echoes CATE_PROVISIONED when all present. `D` must be shell-quoted. */
export function provisionedProbe(quotedInstallDir: string): string {
  return `test -x ${quotedInstallDir}/runtime/bin/node && test -x ${quotedInstallDir}/runtime/bin/rg && test -f ${quotedInstallDir}/pi/dist/cli.js && test -f ${quotedInstallDir}/runtime.cjs && test -d ${quotedInstallDir}/node_modules && echo CATE_PROVISIONED`
}

/** Transport-specific bits the shared dev provisioner needs. */
export interface BootstrapDevDeps {
  /** Log tag, e.g. 'ssh' / 'wsl'. */
  tag: 'ssh' | 'wsl'
  /** The server's processor: the manifest names it. */
  processor: string
  /** Run a shell command on the host (must not throw; returns code+output). */
  exec(cmd: string): Promise<RemoteExecResult>
  /** Full-tarball provision into the install dir, writing the given `.ok` marker. */
  pushTarball(version: string, marker: string): Promise<void>
  /** Overlay just the freshest local runtime.cjs onto an already-provisioned
   *  host and write `.cjs.ok = hash` (scp / wslpath cp). `D` is shell-quoted. */
  pushBundle(bundle: string, hash: string, quotedInstallDir: string): Promise<void>
}

/**
 * Dev provisioning shared by SSH and WSL. Installs the heavy parts (runtime +
 * node_modules + node-pty) from the local tarball once, then overlays the
 * freshest local runtime.cjs keyed by its content hash in `.cjs.ok`. Subsequent
 * connects with an unchanged bundle are a single hash check; a changed bundle is a
 * ~262KB push. Never remote-pulls — the host runs whatever `build:runtime` last
 * produced. `D` is the shell-quoted install dir.
 */
export async function bootstrapDevShared(version: string, D: string, deps: BootstrapDevDeps): Promise<void> {
  const provisioned = (await deps.exec(provisionedProbe(D))).stdout.includes('CATE_PROVISIONED')

  // First connect on this host/version: lay down runtime + node_modules from the
  // local tarball (marker is just the version; the cjs overlay below is the real
  // freshness key in dev). No remote-pull.
  if (!provisioned) await deps.pushTarball(version, version)

  const bundle = localRuntimeBundlePath()
  if (!bundle) {
    if (!provisioned) return // just installed from the tarball; nothing newer to push
    log.warn('[runtime:%s] dev mode but dist-runtime/runtime.cjs missing; run `npm run build:runtime`', deps.tag)
    return
  }

  const h = await tarballHash(bundle)
  const ok = (await deps.exec(`cat ${D}/.cjs.ok 2>/dev/null`)).stdout.trim()
  if (provisioned && ok === h) return // host already runs this exact bundle

  await deps.pushBundle(bundle, h, D)
  // A dev copy provisioned before manifests existed gets one now.
  await deps.exec(`cd ${D} && ${buildWriteManifestCommand(ownManifest(deps.processor))}`)
  log.info('[runtime:%s] dev fast-push runtime.cjs (%s)', deps.tag, h)
}

/** Remove the set-up copies of every other release under a remote runtime root
 *  (phase 20 REQ-025), never a server's own `<processor>-<hash>` copies (phase
 *  23 REQ-008 AC5, INV-08). `installDir` is the UNQUOTED
 *  `<root>/<version>/<target>` path. Always exits 0: a failed removal must not
 *  fail the install. */
export function buildRemoveOtherVersionsCommand(installDir: string, version: string): string {
  return buildRemoveOtherVersions(installDir, version, RUNTIME_TARGETS)
}

/** Look at every server program copy on the server in one command and decide
 *  what connecting does (phase 23 §7.2). `exec` runs a command on the server; a
 *  failure to reach it throws (the manager maps that to can't reach / reconnecting). */
export async function findServerProgramShared(
  version: string,
  processor: RuntimeTarget,
  exec: (cmd: string) => Promise<RemoteExecResult>,
  /** E2E only (the loopback server): what this computer can copy, as if it were another. */
  supply: { canSupply: boolean; localProcessor: string | null } = { canSupply: canSupplyServerProgram(version, processor), localProcessor: shippedRuntimeTarget() },
): Promise<ServerProgramProbe & { home: string }> {
  const result = await exec(buildListCopiesCommand())
  const listing = parseCopyListing(result.stdout, RUNTIME_TARGETS)
  if (!listing.home) {
    throw new MessageError({ key: 'workspace:runtime.errors.listFailed', params: { detail: (result.stderr || result.stdout).trim() || String(result.code) } }, 'runtime-list-failed')
  }
  const probe = decideServerProgram({
    copies: listing.copies,
    processor,
    ...supply,
    localRelease: version,
  })
  return { ...probe, home: listing.home }
}

/** Remove (phase 23 REQ-007): delete only the copies connecting computers made.
 *  Throws when the server can't be reached (`exec` throws: nothing changed) or
 *  when it was reached and the command didn't finish (`runtime-remove-failed`:
 *  part of it may be gone), so nothing is reported removed that wasn't. */
export async function removeSetUpCopiesShared(exec: (cmd: string) => Promise<RemoteExecResult>): Promise<void> {
  const result = await exec(buildRemoveSetUpCopiesCommand(RUNTIME_TARGETS))
  if (!result.stdout.includes(REMOVED_TAG)) {
    throw new MessageError({ key: 'workspace:runtime.errors.removeFailed', params: { detail: (result.stderr || result.stdout).trim() || String(result.code) } }, REMOVE_FAILED_CODE)
  }
}

/** A Remove that reached the server and stopped part-way (not "couldn't reach"). */
export const REMOVE_FAILED_CODE = 'runtime-remove-failed'

/** Run the removal after a successful install; any failure is only logged. */
export async function removeOtherRemoteVersions(
  tag: 'ssh' | 'wsl', installDir: string, version: string, exec: (cmd: string) => Promise<RemoteExecResult>,
): Promise<void> {
  try {
    const result = await exec(buildRemoveOtherVersionsCommand(installDir, version))
    if (result.code !== 0) log.warn('[runtime:%s] could not remove old runtime versions: %s', tag, result.stderr.trim() || `code ${result.code}`)
  } catch (error) {
    log.warn('[runtime:%s] could not remove old runtime versions: %s', tag, String(error))
  }
}

export interface BootstrapProdDeps {
  /** Log tag, e.g. 'ssh' / 'wsl'. */
  tag: 'ssh' | 'wsl'
  /** The resolved runtime target (used for tarball lookup + success log). */
  target: RuntimeTarget
  /** UNQUOTED install dir; the prod pull quotes internally via shellQuote. */
  installDir: string
  /** Run a shell command on the host (must not throw; returns code+output). */
  exec(cmd: string): Promise<RemoteExecResult>
  /** Full-tarball provision into the install dir, writing the given `.ok` marker
   *  (scp / /mnt copy). */
  pushTarball(version: string, marker: string): Promise<void>
  /** Fallback log line when the host can't fetch its own tarball — wording
   *  differs per transport (scp vs /mnt copy), so it's passed in full. The
   *  `%s` placeholder is filled with the pull failure reason. */
  pullFallbackLabel: string
}

/** Reachable + correct-version bundle present? Does NOT install. Shared by SSH
 *  and WSL isInstalled(): in dev the freshness key is the provisioned core (the
 *  cjs hot-swap is part of install, not the probe); in prod it's the `.ok`
 *  marker. `D` is the shell-quoted install dir. */
export async function isInstalledShared(
  version: string,
  D: string,
  target: RuntimeTarget,
  exec: (cmd: string) => Promise<RemoteExecResult>,
): Promise<boolean> {
  if (isRuntimeDevMode()) {
    return (await exec(provisionedProbe(D))).stdout.includes('CATE_PROVISIONED')
  }
  const localTar = localTarballIfPresent(version, target)
  const marker = await computeMarker(version, localTar)
  const ok = (await exec(buildInstallCheckCommand(D))).stdout.trim()
  return markersMatch(ok, marker, localTar, version)
}

/**
 * Production provisioning shared by SSH and WSL. Marker stored in `.ok`: when a
 * local tarball is present (dev build / cache) it embeds its content hash so a
 * changed daemon at the same version re-installs, otherwise it's just the version.
 * Returns early if already installed and current. First tries a host-side
 * remote/in-distro pull from the release; if the host can't fetch, falls back to
 * a client-side push (scp / /mnt). `D` is the shell-quoted install dir.
 */
export async function bootstrapProdShared(version: string, D: string, deps: BootstrapProdDeps): Promise<void> {
  const localTar = localTarballIfPresent(version, deps.target)
  const marker = await computeMarker(version, localTar)

  // Already installed and current?
  const installed = await deps.exec(buildInstallCheckCommand(D))
  const ok = installed.stdout.trim()
  if (markersMatch(ok, marker, localTar, version)) return

  // 1. This computer's own copy for that processor, a dev build or the cache
  //    (phase 23 REQ-009: no download needed, a failed one can't block it).
  if (localTar) {
    await deps.pushTarball(version, marker)
    return
  }

  // 2. Remote / in-distro pull — let the host fetch its own tarball from the release.
  const url = releaseUrl(version, deps.target)
  if (url) {
    const pull = await deps.exec(buildRemotePullCommand(deps.installDir, url, version, deps.target))
    if (pull.stdout.includes('CATE_PULL_OK')) {
      log.info('[runtime:%s] %s pulled tarball from release', deps.tag, deps.target)
      return
    }
    log.info(deps.pullFallbackLabel, pull.stderr.trim() || `code ${pull.code}`)
  }

  // 3. Client-side fallback — download the tarball and push it.
  await deps.pushTarball(version, marker)
}

export interface RuntimeTransport {
  readonly kind: 'local' | 'server' | 'wsl'
  /**
   * Probe whether the correct-version daemon bundle is already installed on the
   * host, WITHOUT installing anything. Connecting the transport happens here, so
   * a failure to reach the host surfaces (the manager maps it to `unreachable`);
   * resolving `false` means the host is reachable but the daemon needs to be
   * installed (the manager maps that to `missing`). Optional — a transport that
   * omits it is treated as always-installed (local subprocess / in-proc fakes).
   */
  isInstalled?(expectedVersion: string): Promise<boolean>
  /** Ensure the correct-version runtime bundle is present on the host. When
   *  `force` is set, wipe any existing install first so a corrupt or partial
   *  bundle is replaced by a clean download/push+extract (the reinstall path). */
  bootstrap(expectedVersion: string, force?: boolean): Promise<void>
  /** Look at the server's copies and decide what connecting does (phase 23
   *  §7.2): which copy to start, or which card shows. Selects the copy `launch`
   *  starts. Optional — a transport without it falls back to `isInstalled`. */
  findServerProgram?(): Promise<ServerProgramProbe>
  /** Remove (phase 23 REQ-007): delete the server program copies connecting
   *  computers made (`<release>/<processor>/`), never the server's own
   *  `<processor>-<hash>` copies (INV-08). Throws when the server can't be
   *  reached. Optional — omitted by transports with nothing host-side to remove. */
  uninstall?(): Promise<void>
  /** Launch the daemon and return its stdio channel. */
  launch(): Promise<RuntimeChannel>
  /** After `launch`: what the transport learnt of the server itself (a joined
   *  server app's release; Always-On Server). Optional. */
  serverInfo?(): import('../../../shared/types').RuntimeServerInfo | null
  /** After the channel closed: the error the far end gave as its reason, when
   *  it gave one (a joined server's switch turned off, Always-On Server REQ-029
   *  AC6). The manager shows it instead of reconnecting. */
  closeError?(): Error | null
  /** Release transport-level resources (SSH connection, etc.). */
  dispose(): Promise<void>
}
