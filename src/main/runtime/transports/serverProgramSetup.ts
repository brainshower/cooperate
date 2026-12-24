// =============================================================================
// Finding a server program on a server, and deciding what happens when there is
// none (phase 23 REQ-008 to REQ-010, Remote Connection Requirements §7.2).
//
// Every copy under `~/<home>/runtime/<release>/` is one of two kinds:
//   - an OWN copy, `<processor>-<hash>/`, extracted by the server's own app
//     (localTransport.ts, scripts/installLocalRuntime.mjs). Never modified or
//     deleted from another computer (INV-08);
//   - a SET-UP copy, `<processor>/`, copied there by a connecting computer.
// Each carries `contract.json` (release, contract version, features, processor),
// written before its `.ok` completion marker. A copy without one is not
// compatible. One shell command lists them all; the decision below is pure.
//
// Pure: no electron, no fs. The shell commands run through each transport's
// own exec (ssh, wsl.exe, or the E2E loopback's local sh).
// =============================================================================

import { HOME_DIR } from '../../../shared/brandFolders'
import { BRAND } from '../../../shared/brand'
import { compareSemver } from '../../semver'
import { RUNTIME_FEATURES, RUNTIME_PROTOCOL_VERSION } from '../../../runtime/protocol'
import { RUNTIME_VERSION } from '../../../runtime/version'
import { contractFit, RUNTIME_CONTRACT_RANGE, type ContractRange } from '../runtimeContract'
import type { RuntimeIncompatibleInfo, RuntimeServerInfo, RuntimeUpdateNeededInfo } from '../../../shared/types'

/** The manifest file beside each copy. */
export const CONTRACT_MANIFEST = 'contract.json'

export interface ContractManifest {
  release: string
  contract: number
  features: string[]
  processor: string
}

/** The manifest of this app's own server program for `processor`. */
export function ownManifest(processor: string): ContractManifest {
  return { release: RUNTIME_VERSION, contract: RUNTIME_PROTOCOL_VERSION, features: [...RUNTIME_FEATURES], processor }
}

/** A manifest read back, or null when it is missing or malformed. */
export function parseManifest(text: string): ContractManifest | null {
  if (!text.trim()) return null
  try {
    const value = JSON.parse(text) as Partial<ContractManifest>
    if (typeof value.release !== 'string' || typeof value.contract !== 'number' || typeof value.processor !== 'string') return null
    return {
      release: value.release,
      contract: value.contract,
      features: Array.isArray(value.features) ? value.features.filter((f): f is string => typeof f === 'string') : [],
      processor: value.processor,
    }
  } catch {
    return null
  }
}

/** POSIX shell-quote. */
function q(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** Run `script` under /bin/sh whatever the remote login shell is. */
export function underSh(script: string): string {
  return `sh -c ${q(script)}`
}

/** sh that writes `manifest` as contract.json in the current directory. */
export function buildWriteManifestCommand(manifest: ContractManifest): string {
  return `printf %s ${q(JSON.stringify(manifest))} > ${CONTRACT_MANIFEST}`
}

// Line tags in the listing and removal output (the brand's env prefix keeps them
// apart from anything a login script prints).
const COPY_TAG = `${BRAND.pinned.envPrefix}COPY`
const HOME_TAG = `${BRAND.pinned.envPrefix}HOME`
/** Printed last by the removal command: it ran to the end. */
export const REMOVED_TAG = `${BRAND.pinned.envPrefix}REMOVED`
/** The runtime folder in the server's home, as sh words (the home folder name
 *  may hold a space). */
const RUNTIME_ROOT = `"$HOME"/${q(HOME_DIR)}/runtime`

/**
 * One command that lists every copy under `~/<home>/runtime/<release>/<folder>`:
 * the home, then one tab-separated line per folder with its completeness, its
 * `.ok` and its manifest. Never modifies anything.
 */
export function buildListCopiesCommand(): string {
  return underSh(
    `printf '${HOME_TAG}\\t%s\\n' "$HOME"; R=${RUNTIME_ROOT}; [ -d "$R" ] || exit 0; ` +
      `for d in "$R"/*/*/; do [ -d "$d" ] || continue; d=\${d%/}; rel=\${d#"$R"/}; c=partial; ` +
      `if [ -x "$d/runtime/bin/node" ] && [ -f "$d/runtime.cjs" ] && [ -f "$d/.ok" ]; then c=complete; fi; ` +
      `ok=$(head -c 200 "$d/.ok" 2>/dev/null | tr -d '\\n\\t\\r'); ` +
      `m=$(head -c 4000 "$d/${CONTRACT_MANIFEST}" 2>/dev/null | tr -d '\\n\\t\\r'); ` +
      `printf '${COPY_TAG}\\t%s\\t%s\\t%s\\t%s\\n' "$rel" "$c" "$ok" "$m"; done`,
  )
}

export interface ServerCopy {
  /** `<release>` folder name. */
  release: string
  /** `<processor>` or `<processor>-<hash>` folder name. */
  folder: string
  processor: string
  kind: 'own' | 'setUp'
  /** node, runtime.cjs and `.ok` present, and `.ok` names this release. */
  complete: boolean
  manifest: ContractManifest | null
  /** Absolute path on the server. */
  dir: string
}

export interface CopyListing {
  home: string
  copies: ServerCopy[]
}

/** Which kind a folder name is, or null for anything else (staging, retired…). */
export function classifyCopyFolder(folder: string, targets: readonly string[]): { processor: string; kind: ServerCopy['kind'] } | null {
  if (targets.includes(folder)) return { processor: folder, kind: 'setUp' }
  const own = /^(.+)-([0-9a-f]{8,64})$/.exec(folder)
  if (own && targets.includes(own[1])) return { processor: own[1], kind: 'own' }
  return null
}

/** Parse buildListCopiesCommand's output. */
export function parseCopyListing(stdout: string, targets: readonly string[]): CopyListing {
  let home = ''
  const copies: ServerCopy[] = []
  for (const line of stdout.split('\n')) {
    const parts = line.replace(/\r$/, '').split('\t')
    if (parts[0] === HOME_TAG) { home = parts[1] ?? ''; continue }
    if (parts[0] !== COPY_TAG) continue
    const [, rel = '', state = '', ok = '', manifestText = ''] = parts
    const slash = rel.indexOf('/')
    if (slash <= 0) continue
    const release = rel.slice(0, slash)
    const folder = rel.slice(slash + 1)
    const kind = classifyCopyFolder(folder, targets)
    if (!kind) continue
    copies.push({
      release,
      folder,
      ...kind,
      // `.ok` is the last thing an install writes; it names the release it holds.
      complete: state === 'complete' && ok.startsWith(release),
      manifest: parseManifest(manifestText),
      dir: `${home}/${HOME_DIR}/runtime/${rel}`,
    })
  }
  return { home, copies }
}

/** What connecting does with the server's copies. */
export type SetupDecision =
  /** Start this copy: nothing is copied (REQ-008). */
  | { kind: 'use'; dir: string; release: string; copy: 'own' | 'setUp' }
  /** No {{appName}} on the server; Set up can copy this computer's (REQ-009). */
  | { kind: 'missing' }
  /** {{appName}} on the server but nothing compatible; Set up can copy (REQ-009 AC5). */
  | { kind: 'incompatible'; info: RuntimeIncompatibleInfo }
  /** Nothing compatible and nothing this computer can copy (REQ-010). */
  | { kind: 'updateNeeded'; info: RuntimeUpdateNeededInfo }

export interface ServerProgramProbe {
  decision: SetupDecision
  /** What the Server section shows (minus the label); see RuntimeServerInfo. */
  server: RuntimeServerInfo
}

export interface DecideInput {
  copies: ServerCopy[]
  /** The server's processor, as probed (uname), e.g. `linux-x64`. */
  processor: string
  /** This computer can supply a copy for `processor` (its shipped one, a dev
   *  build, the cache, or a release download). */
  canSupply: boolean
  /** The processor this computer's own server program is built for (what Set up
   *  and Update copy first), or null when it has none. */
  localProcessor: string | null
  localRelease?: string
  range?: ContractRange
}

function newestFirst(a: ServerCopy, b: ServerCopy): number {
  const byRelease = compareSemver(b.release, a.release)
  if (byRelease !== 0) return byRelease
  // Same release: a set-up copy first (likely this computer's own bytes).
  return a.kind === b.kind ? 0 : a.kind === 'setUp' ? -1 : 1
}

/** A copy that can be started: complete, for this processor, and with a manifest
 *  whose contract is in the range. */
export function isCompatibleCopy(copy: ServerCopy, processor: string, range: ContractRange = RUNTIME_CONTRACT_RANGE): boolean {
  return copy.complete
    && copy.processor === processor
    && copy.manifest !== null
    && copy.manifest.processor === processor
    && contractFit(copy.manifest.contract, range) === 'compatible'
}

/**
 * The §7.2 table. Uses the newest compatible copy, own or set-up, whatever its
 * release; otherwise says which card shows. Copies nothing.
 */
export function decideServerProgram(input: DecideInput): ServerProgramProbe {
  const localRelease = input.localRelease ?? RUNTIME_VERSION
  const range = input.range ?? RUNTIME_CONTRACT_RANGE
  const setUpCopy = input.copies.some((c) => c.kind === 'setUp')
  const ownCopies = input.copies.filter((c) => c.kind === 'own' && c.complete).sort(newestFirst)
  const newestOwn = ownCopies[0]
  const server = (serverRelease: string | undefined): RuntimeServerInfo => ({
    setUpCopy,
    ...(serverRelease ? { serverRelease } : {}),
    localRelease,
    processorsMatch: input.localProcessor !== null && input.processor === input.localProcessor,
    canSupply: input.canSupply,
  })

  const usable = input.copies.filter((c) => isCompatibleCopy(c, input.processor, range)).sort(newestFirst)
  if (usable[0]) {
    const copy = usable[0]
    return { decision: { kind: 'use', dir: copy.dir, release: copy.release, copy: copy.kind }, server: server(copy.release) }
  }

  if (!newestOwn) {
    return input.canSupply
      ? { decision: { kind: 'missing' }, server: server(undefined) }
      : { decision: { kind: 'updateNeeded', info: { side: 'server', localRelease } }, server: server(undefined) }
  }

  // The server has {{appName}}, none of it compatible. Its contract decides which
  // side is behind; a program from before manifests is older by definition.
  const fit = newestOwn.manifest ? contractFit(newestOwn.manifest.contract, range) : 'older'
  const serverNewer = fit === 'newer' || (fit === 'compatible' && compareSemver(newestOwn.release, localRelease) > 0)
  const serverRelease = newestOwn.release
  if (input.canSupply) {
    return {
      decision: { kind: 'incompatible', info: { serverRelease, localRelease, newer: serverNewer ? 'server' : 'computer' } },
      server: server(serverRelease),
    }
  }
  return {
    decision: { kind: 'updateNeeded', info: { side: serverNewer ? 'computer' : 'server', serverRelease, localRelease } },
    server: server(serverRelease),
  }
}

/** `-name a -o -name b …` for the exact set-up folder names. */
function setUpNameTest(targets: readonly string[]): string {
  return targets.map((t) => `-name ${q(t)}`).join(' -o ')
}

/**
 * Remove (REQ-007): delete every set-up copy (`<release>/<processor>/`, an exact
 * processor name) under the runtime folder, then any release folder left empty.
 * Never touches `<processor>-<hash>` own copies, project folders or `.cooperate/`
 * (INV-08). Prints CATE_REMOVED when done.
 */
export function buildRemoveSetUpCopiesCommand(targets: readonly string[]): string {
  return underSh(
    `R=${RUNTIME_ROOT}; if [ -d "$R" ]; then ` +
      `find "$R" -mindepth 2 -maxdepth 2 -type d \\( ${setUpNameTest(targets)} \\) -exec rm -rf {} + ; ` +
      `find "$R" -mindepth 1 -maxdepth 1 -type d -exec rmdir {} \\; 2>/dev/null; fi; echo ${REMOVED_TAG}`,
  )
}

/**
 * The clean-up after a Set up: remove the set-up copies of every OTHER release,
 * then release folders left empty. Own copies (`<processor>-<hash>`) are never
 * deleted (REQ-008 AC5). `installDir` is the UNQUOTED
 * `<root>/<version>/<processor>` path. Always exits 0.
 */
export function buildRemoveOtherVersionsCommand(installDir: string, version: string, targets: readonly string[]): string {
  const parts = installDir.split('/')
  const root = parts.slice(0, -2).join('/')
  const R = q(root)
  return (
    `find ${R} -mindepth 2 -maxdepth 2 -type d \\( ${setUpNameTest(targets)} \\) ! -path ${q(`${root}/${version}/*`)} -exec rm -rf {} + 2>/dev/null; ` +
    `find ${R} -mindepth 1 -maxdepth 1 -type d ! -name ${q(version)} -exec rmdir {} \\; 2>/dev/null; true`
  )
}
