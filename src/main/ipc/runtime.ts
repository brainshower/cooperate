// =============================================================================
// Runtime connection IPC — lets the renderer connect to / disconnect from a
// remote (SSH) or WSL runtime. Connecting mints a stable runtimeId, persists
// any SSH passphrase via safeStorage, builds the matching transport, and hands
// it to the RuntimeManager (bootstrap → launch → handshake → register). On
// success it returns the locator rootPath + connection record the renderer uses
// to create the workspace.
// =============================================================================

import { setSignInScript } from '../runtime/scriptedSignIn'
import { installDialogAnswers, setDialogAnswer } from '../e2eDialogAnswers'
import { setFolderListDelay } from '../e2eFolderListDelay'
import { openLocalNetworkSettings } from '../voice/micAccess'
import { routeConnectionCount } from '../browserRoute'
import { app, ipcMain, dialog, BrowserWindow, powerMonitor, net } from 'electron'
import { createHash } from 'crypto'
import { readFile } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import log from '../logger'
import {
  RUNTIME_CONNECT,
  RUNTIME_ENSURE,
  RUNTIME_INSTALL,
  RUNTIME_LIST,
  RUNTIME_WSL_DISTROS,
  RUNTIME_SSH_HOSTS,
  RUNTIME_STATUS,
  RUNTIME_LOCAL_STATUS,
  RUNTIME_RETRY_LOCAL,
  RUNTIME_PICK_SSH_KEY,
  RUNTIME_STATUS_SNAPSHOT,
  RUNTIME_REMOVE_FROM_SERVER,
  RUNTIME_UPDATE_SERVER,
  RUNTIME_SERVER_ACTIVITY,
  RUNTIME_CHECK_ADDRESS,
  RUNTIME_OPEN_LOCAL_NETWORK_SETTINGS,
  RUNTIME_UPDATE_JOINED_SERVER,
  RUNTIME_E2E_FAULT,
} from '../../shared/ipc-channels'
import { runtimes, RuntimeManager } from '../runtime/runtimeManager'
import type {
  RemoteConnectSpec,
  RemoteProjectEntry,
  RuntimeConnectResult,
  RuntimeConnection,
  RuntimeE2eFault,
  RuntimeServerActionResult,
  RuntimeServerActivity,
  RuntimeStatusEvent,
  ServerAddress,
  ServerAddressCheck,
  ServerUpdateResult,
  SshHostEntry,
} from '../../shared/types'
import { broadcastToAll } from '../windowRegistry'
import { assertAbsoluteRuntimePath, formatLocator } from '../../shared/runtimeLocator'
import {
  isRemoteRuntimeConnection,
  remoteConnectSpecFromConnection,
  runtimeConnectionFromSpec,
  runtimeConnectionPath,
  runtimeIdsOnServer,
  type RemoteRuntimeConnection,
} from '../../shared/runtimeConnection'
// settingsFile, not ../store: getSettingSync is a re-export of this getSetting,
// and store.ts's side-effect graph (analytics, menu, auto-updater) would bloat
// every bundle of the buildTransport graph (see buildTransport.interop.test.ts).
import { getSetting } from '../settingsFile'
import type { RuntimeTransport } from '../runtime/transports/transport'
import { SshTransport, sshControlDir } from '../runtime/transports/sshTransport'
import { LocalSubprocessTransport } from '../runtime/transports/localTransport'
import { WslTransport } from '../runtime/transports/wslTransport'
import { JoinTransport, type RemoteShell, type StartPolicy } from '../runtime/transports/joinTransport'
import { AddressesTransport } from '../runtime/transports/addressesTransport'
import { connectionAddresses } from '../../shared/workspaceEntry'
import { serveRootWord } from '../serve/startServer'
import { BRIDGE_LAUNCHER } from '../serve/joinServer'
import { askServerToUpdate, readJoinHello } from '../serve/joinClient'
import { openServerSession, ServerSessionError, type ServerSession } from '../serve/serverSession'
import { E2eLoopbackTransport, LoopbackShell, clearLoopbackFaults, seedLoopbackCopy, setLoopbackFault, setLoopbackProbeAs, setLoopbackLink, setLoopbackRelease, setLoopbackSlow } from '../runtime/transports/e2eLoopbackTransport'
import { attachServerRuntime, convertServerRecordsOnce, getSshSecret, recordServerIdentity, recordSignIn, serverRecordFor, type SshSecret } from '../runtime/sshSecretStore'
import { savedServerWorkspaces, targetOfConnection, type ServerRecord } from '../runtime/serverRecords'
import { addKnownHostLines, cooperateKnownHostsPath, hostPattern, parseSshConfigDump, type SshConfigDump } from '../runtime/knownHosts'
import { normalizeKeyPath, assertNotPuttyKey, PUTTY_KEY } from '../runtime/sshKey'
import { describeError } from '../runtime/runtimeErrors'
import { MessageError } from '../../shared/i18n/messageError'
import { t, type MessageRef, englishT } from '../../shared/i18n'
import { getShellEnv } from '../shellEnv'

const execFileP = promisify(execFile)

/** Installed WSL distro names (Windows only). `wsl.exe --list --quiet` prints
 *  one name per line in UTF-16LE; returns [] on any non-Windows host or when
 *  WSL isn't available so the renderer can fall back to a free-text input. */
export async function listWslDistros(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  try {
    const { stdout } = await execFileP('wsl.exe', ['--list', '--quiet'], { encoding: 'buffer' })
    return stdout
      .toString('utf16le')
      .split(/\r?\n/)
      .map((s) => s.replace(/\x00/g, '').trim())
      .filter(Boolean)
  } catch (err) {
    log.warn('[runtime:wsl-distros] failed to list: %s', err instanceof Error ? err.message : String(err))
    return []
  }
}

/** Pure parse of ~/.ssh/config text into connectable host aliases. Best-effort:
 *  a minimal parser (no Include/Match/token expansion), wildcard patterns are
 *  dropped. Keys are case-insensitive and accept `Key value` or `Key=value`; a
 *  leading `~` in IdentityFile is expanded to `home`. HostName defaults to the
 *  alias when unset. Settings apply to every alias on the preceding `Host` line. */
export function parseSshConfig(text: string, home: string): SshHostEntry[] {
  const entries: SshHostEntry[] = []
  // Aliases from the current `Host` line. Empty when the block is wildcard-only
  // (global defaults we don't surface as connectable targets).
  let current: { alias: string; host?: string; user?: string; port?: number; identityFile?: string }[] = []
  const flush = (): void => {
    for (const c of current) entries.push({ ...c, host: c.host ?? c.alias })
  }

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = line.match(/^(\S+?)[\s=]+(.+)$/)
    if (!m) continue
    const key = m[1].toLowerCase()
    const value = m[2].trim()

    if (key === 'host') {
      flush()
      current = value
        .split(/\s+/)
        .filter((a) => a && !a.includes('*') && !a.includes('?') && !a.startsWith('!'))
        .map((alias) => ({ alias }))
      continue
    }
    if (!current.length) continue
    for (const c of current) {
      if (key === 'hostname') c.host = value
      else if (key === 'user') c.user = value
      else if (key === 'port') {
        const n = Number(value)
        if (Number.isFinite(n)) c.port = n
      } else if (key === 'identityfile') {
        c.identityFile = value.replace(/^~(?=$|\/)/, home)
      }
    }
  }
  flush()
  return entries
}

/** Connectable host aliases from the user's ~/.ssh/config so the connect form
 *  can prefill from what ssh already knows. Read-only; any failure (missing
 *  file, unreadable) yields [] and the form falls back to manual entry. */
export async function listSshHosts(): Promise<SshHostEntry[]> {
  try {
    const text = await readFile(join(homedir(), '.ssh', 'config'), 'utf8')
    return parseSshConfig(text, homedir())
  } catch {
    return []
  }
}

/** Stable, deterministic id so reconnecting the same target reuses its slot.
 *  The path is part of the identity (like the server case): each daemon sandboxes
 *  to a single --root, so two workspaces at different paths in the same distro
 *  need distinct ids, otherwise the second reuses the first daemon and its path
 *  falls outside that daemon's allowed root. The (sanitized) distro name is kept
 *  as a readable prefix; the path hash makes it unique. */
export function mintRuntimeId(spec: RemoteConnectSpec): string {
  if (spec.kind === 'wsl') {
    const safe = spec.distro.replace(/[^a-zA-Z0-9_.-]/g, '-')
    const h = createHash('sha256').update(`${spec.distro}\0${spec.distroPath}`).digest('hex').slice(0, 10)
    return `wsl_${safe}_${h}`
  }
  const h = createHash('sha256')
    .update(`${spec.user}@${spec.host}:${spec.port ?? 22}${spec.remotePath}`)
    .digest('hex')
    .slice(0, 10)
  return `srv_${h}`
}

/** Merge edit-form auth with the stored secret. Blank key/passphrase fields are
 * intentionally "reuse", while the agent checkbox is always authoritative. */
export function mergedSshSecret(current: SshSecret | null, auth: NonNullable<Extract<RemoteConnectSpec, { kind: 'server' }>['auth']>): SshSecret {
  return {
    passphrase: auth.passphrase ?? current?.passphrase,
    keyPath: auth.keyPath ?? current?.keyPath,
    useAgent: auth.useAgent ?? current?.useAgent,
  }
}

/**
 * The first day of one record per server (Remote Works Like Local REQ-011 AC5):
 * every saved server workspace and its saved sign-in join their server's
 * record, once. Their runtime ids and locators stay as they were.
 */
/** The first day's server records from the saved server workspaces, read only while the
 *  records aren't made yet (Spec §7.5: `remote-workspaces.json` isn't read after that). */
export async function convertSavedServers(readSaved: () => readonly RemoteProjectEntry[]): Promise<void> {
  await convertServerRecordsOnce(() => savedServerWorkspaces(readSaved()))
}

/** The host name an e2e run connects to for a remote workspace on this machine. */
export const E2E_LOOPBACK_HOST = 'cate-e2e-loopback'
/** A joining test copy's names for this machine: one server, several addresses
 *  (Always-On Server T-E-23.2.05). */
export const E2E_JOIN_HOSTS: readonly string[] = [E2E_LOOPBACK_HOST, '127.0.0.1', 'localhost']

/** The variable that tells a test copy where the server copy's serve folder is
 *  (e2e server pair, app-driver's joining copy). */
const JOIN_SERVE_ROOT_VARIABLE = 'CATE_E2E_JOIN_SERVE_ROOT'
/** E2E: the start script a joining copy runs in place of the platform's (it
 *  starts the test build of the server copy, never an installed app). */
const SERVE_START_VARIABLE = 'CATE_E2E_SERVE_START_CMD'
/** The one other computer a joining test copy may reach by real SSH: app-driver's
 *  `start --join --server` (Always-On Server Fixes REQ-020 AC2), or an E2E spec's
 *  made-up host whose `ssh` on PATH is a stand-in that reaches only the server
 *  copy (e2e/fixtures/ssh-chooser.ts), so no test opens SSH to a real host. */
const JOIN_HOST_VARIABLE = 'CATE_E2E_JOIN_HOST'

type Env = Record<string, string | undefined>

function underTest(env: Env): boolean {
  return env.CATE_E2E === '1' || !!env.VITEST
}

/** Where a joining app looks for the server's serve folder (Always-On Server
 *  §7.2 "Where it lives"): the server's default, or under test the server copy's
 *  (a test never reaches the real one, INV-13). */
export function joinServeRoot(env: Env = process.env): string {
  // Read only under test: a real app never looks where an E2E switch points.
  const configured = underTest(env) ? env[JOIN_SERVE_ROOT_VARIABLE] : undefined
  if (configured) return serveRootWord(configured)
  if (underTest(env)) throw new MessageError({ key: 'workspace:runtime.errors.join.serveRootUnset', params: { variable: JOIN_SERVE_ROOT_VARIABLE } })
  return serveRootWord()
}

/** The start script in place of the platform's: the injected one under test, or
 *  none at all (null), so no test can start an installed app. */
export function joinStartOverride(env: Env = process.env): string | null | undefined {
  if (!underTest(env)) return undefined
  return env[SERVE_START_VARIABLE] || null
}

/** Build (but do not start) the transport for a connection spec. A server (SSH)
 *  workspace joins the server app there (JoinTransport; Always-On Server
 *  REQ-001): only the bridge launcher and, when `startPolicy` allows, the start
 *  command run over SSH. WSL still runs its own back end, as before. */
export async function buildTransport(runtimeId: string, spec: RemoteConnectSpec, opts: { startPolicy?: StartPolicy } = {}): Promise<RuntimeTransport> {
  assertAbsoluteRuntimePath(spec.kind === 'server' ? spec.remotePath : spec.distroPath)
  if (spec.kind === 'wsl') {
    // Guard before we hand off to the transport so the failure is a clear
    // message rather than a raw wsl.exe ENOENT / "no distribution" error.
    if (process.platform !== 'win32') throw new MessageError({ key: 'workspace:runtime.errors.wsl.windowsOnly' })
    const installed = await listWslDistros()
    if (installed.length === 0) throw new MessageError({ key: 'workspace:runtime.errors.wsl.noDistros' })
    if (!installed.includes(spec.distro)) {
      throw new MessageError({
        key: 'workspace:runtime.errors.wsl.distroMissing',
        params: { distro: spec.distro, installed: installed.join(', ') },
      })
    }
    return new WslTransport({
      distro: spec.distro,
      root: spec.distroPath,
      id: runtimeId,
      // Same launch config the local daemon gets (main/index.ts) so a WSL host
      // uses the same idle-suspend setting. Workspace exclusions are sent per root.
      idleSuspend: getSetting('autoSuspendIdleTerminals'),
    })
  }
  // E2E only: a "server" whose host is the loopback name is a second daemon on
  // this machine, under its own runtime id. Everything past the transport (the
  // connect pipeline, the RPC client, the daemon, the `cate-runtime://` locator
  // and every local/remote rule keyed on it) is what a real SSH host gets.
  const startPolicy = opts.startPolicy ?? 'unlessQuit'
  if (process.env.CATE_E2E === '1' && spec.host === E2E_LOOPBACK_HOST && !process.env[JOIN_SERVE_ROOT_VARIABLE]) {
    // Sub-phase 1's single-app specs: a back end of its own on this machine.
    const transport = LocalSubprocessTransport.forLocalHost({
      root: spec.remotePath, id: runtimeId, env: getShellEnv(), idleSuspend: getSetting('autoSuspendIdleTerminals'),
    })
    // eslint-disable-next-line messages/no-hardcoded-message -- this message is an internal assertion from the E2E loopback harness
    if (!transport) throw new Error('No runtime tarball for the e2e loopback host')
    // Finding, setting up and removing copies run the same commands an SSH
    // server gets, against a home of the test's own (e2eLoopbackTransport.ts).
    return new E2eLoopbackTransport(transport, { runtimeId, host: spec.host })
  }
  const shellFor = await serverShells(runtimeId, spec)
  // Resolved before anything runs: a test without the server copy's folder stops here.
  const serveRoot = joinServeRoot()
  // Every address of the workspace, the last that worked first (REQ-004 AC3);
  // the same sign-in for each (the same user, key and agent).
  return joinAddresses(spec, address => new JoinTransport({
    shell: shellFor(address),
    folder: spec.remotePath, runtimeId, serveRoot, startPolicy, startOverride: joinStartOverride(),
    ...(spec.serverId ? { serverId: spec.serverId } : {}), address,
  }))
}

/** How the joining app reaches each address of a server: the user's SSH with
 *  the workspace's sign-in (stored secret, key, agent), or, in an e2e run with a
 *  server copy, a local `sh` for any of this machine's names (T-E-23.2.05) and
 *  nothing else, so no test opens SSH to a real host. */
export async function serverShells(runtimeId: string, spec: Extract<RemoteConnectSpec, { kind: 'server' }>): Promise<(address: ServerAddress) => RemoteShell> {
  if (process.env.CATE_E2E === '1' && process.env[JOIN_SERVE_ROOT_VARIABLE]) {
    const ssh = process.env[JOIN_HOST_VARIABLE] ? await sshShells(runtimeId, spec) : null
    return address => {
      const kind = joinTestShell(address.host, process.env)
      if (kind === 'ssh' && ssh) return ssh(address)
      if (kind !== 'loopback') throw new MessageError({ key: 'workspace:runtime.errors.join.testHost', params: { host: address.host } })
      return new LoopbackShell({ runtimeId, host: address.host })
    }
  }
  return sshShells(runtimeId, spec)
}

/** How a joining test copy (CATE_E2E with a server copy's serve folder) reaches
 *  a host: this machine's names through the loopback shell; the one other
 *  computer app-driver named (`CATE_E2E_JOIN_HOST`) by real SSH; any other host
 *  is refused. */
export function joinTestShell(host: string, env: Env = process.env): 'loopback' | 'ssh' | 'refused' {
  if (E2E_JOIN_HOSTS.includes(host)) return 'loopback'
  const realHost = env[JOIN_HOST_VARIABLE]
  return realHost && host === realHost ? 'ssh' : 'refused'
}

async function sshShells(runtimeId: string, spec: Extract<RemoteConnectSpec, { kind: 'server' }>): Promise<(address: ServerAddress) => RemoteShell> {
  // server (SSH): resolve stored secret + optional identity path. The system
  // OpenSSH client reads the key itself so it can also discover an adjacent
  // `-cert.pub` certificate and apply the user's complete SSH configuration.
  // The workspace's server's one record: a new folder, address or identity of a
  // server already signed in to uses its sign-in, asking nothing (REQ-011 AC1).
  await attachServerRuntime(runtimeId, targetOfConnection(spec)).catch(err => log.warn('[runtime] could not keep the server\'s record: %O', err))
  const secret = await getSshSecret(runtimeId)
  const passphrase = spec.auth?.passphrase ?? secret?.passphrase
  const rawKeyPath = spec.auth?.keyPath ?? secret?.keyPath
  // Normalize before reading: strips surrounding quotes from a pasted path and
  // expands `~`, so a copy/pasted "C:\…\key.pem" doesn't ENOENT against the app
  // dir (#335). A read failure names the (cleaned) path instead of a raw errno.
  let keyPath: string | undefined
  if (rawKeyPath) {
    keyPath = normalizeKeyPath(rawKeyPath)
    try {
      const header = await readFile(keyPath)
      assertNotPuttyKey(header)
    } catch (err) {
      if ((err as { code?: unknown })?.code === PUTTY_KEY) throw err
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new MessageError({ key: 'workspace:runtime.errors.sshKey.missing', params: { path: keyPath } }, 'ssh-key-missing')
      }
      throw new MessageError({
        key: 'workspace:runtime.errors.sshKey.unreadable',
        params: { path: keyPath, detail: err instanceof Error ? err.message : String(err) },
      }, 'ssh-key-unreadable')
    }
  }
  const useAgent = spec.auth?.useAgent ?? secret?.useAgent
  const record = await serverRecordFor(runtimeId).catch(() => null)
  const knownHosts = await knownHostsFor(spec, record?.hostKeys ?? [])
  // This computer's key, unless the connect form named another: it alone may sign in (GAP-004).
  const computerKey = !spec.auth?.keyPath && secret?.computerKey === true
  return address => sshShell(runtimeId, spec.remotePath, address, { keyPath, passphrase, useAgent, ...(computerKey ? { computerKey } : {}) }, knownHosts)
}

/** What `ssh -G` says about each destination, asked once per run of the app. */
const sshConfigs = new Map<string, Promise<SshConfigDump>>()

/** The person's SSH config for a destination: its known-hosts files and the name it checks keys under. */
export function sshConfigOf(user: string, host: string, port: number | undefined): Promise<SshConfigDump> {
  const destination = user ? `${user}@${host}` : host
  const key = `${destination}:${port ?? ''}`
  let found = sshConfigs.get(key)
  // Under test no SSH config of the person's is read (INV-08), except by a copy
  // app-driver pointed at a real second computer (CATE_E2E_JOIN_HOST).
  if (!found && (process.env.VITEST || (process.env.CATE_E2E === '1' && !process.env[JOIN_HOST_VARIABLE]))) found = Promise.resolve(parseSshConfigDump(''))
  if (!found) {
    found = execFileP('ssh', ['-G', ...(port ? ['-p', String(port)] : []), destination], { env: getShellEnv(), timeout: 10_000 })
      .then(({ stdout }) => parseSshConfigDump(String(stdout)), () => parseSshConfigDump(''))
    sshConfigs.set(key, found)
  }
  return found
}

/**
 * The known-hosts files a server's connections check, strictly (REQ-013 AC6):
 * CoOperate's own, then the person's as their SSH config names them. A server
 * whose keys were confirmed when it was added has them written for each of its
 * addresses, so a second address of the same server asks nothing (REQ-011 AC3)
 * and a different machine there is an identity change (INV-02).
 */
async function knownHostsFor(spec: Extract<RemoteConnectSpec, { kind: 'server' }>, hostKeys: ReadonlyArray<{ type: string; blob: string }>): Promise<{ files: string[] }> {
  let ours: string | null = null
  try { ours = cooperateKnownHostsPath(app.getPath('userData')) } catch { /* no data folder (a unit test) */ }
  const config = await sshConfigOf(spec.user, spec.host, spec.port)
  if (!ours) return { files: config.userKnownHostsFiles }
  if (hostKeys.length) {
    const lines: Array<{ pattern: string; key: { type: string; blob: string } }> = []
    for (const address of specAddresses(spec)) {
      const at = await sshConfigOf(address.user, address.host, address.port)
      const pattern = hostPattern(at.hostKeyAlias ?? (at.hostname || address.host), address.port ?? at.port)
      for (const key of hostKeys) lines.push({ pattern, key })
    }
    await addKnownHostLines(ours, lines).catch(error => log.warn('[runtime] could not write the server\'s keys for its addresses: %O', error))
  }
  return { files: [ours, ...config.userKnownHostsFiles.filter(file => file !== ours)] }
}

/** The SSH shells to a saved server's addresses, signed in as its record says (Forget, REQ-018). Never prompts. */
export async function recordShells(record: ServerRecord): Promise<{ shells: RemoteShell[]; serveRoot: string }> {
  const signIn = await recordSignIn(record)
  const spec: Extract<RemoteConnectSpec, { kind: 'server' }> = {
    kind: 'server', user: record.user, host: record.addresses[0]!.host, remotePath: '/',
    ...(record.addresses[0]!.port !== undefined ? { port: record.addresses[0]!.port } : {}),
    addresses: record.addresses.map(address => ({ host: address.host, user: record.user, ...(address.port !== undefined ? { port: address.port } : {}) })),
  }
  const serveRoot = joinServeRoot()
  const runtimeId = record.runtimeIds[0] ?? record.id
  if (process.env.CATE_E2E === '1' && process.env[JOIN_SERVE_ROOT_VARIABLE]) {
    // As a joining test copy reaches a workspace (serverShells): this machine's names
    // through the loopback, the one host named for real SSH by SSH, nothing else.
    const knownHosts = process.env[JOIN_HOST_VARIABLE] ? await knownHostsFor(spec, record.hostKeys ?? []) : null
    const shells: RemoteShell[] = []
    for (const address of specAddresses(spec)) {
      const kind = joinTestShell(address.host)
      if (kind === 'loopback') shells.push(new LoopbackShell({ runtimeId, host: address.host }))
      else if (kind === 'ssh' && knownHosts) shells.push(sshShell(runtimeId, '/', address, signIn, knownHosts))
    }
    return { shells, serveRoot }
  }
  const knownHosts = await knownHostsFor(spec, record.hostKeys ?? [])
  return { shells: specAddresses(spec).map(address => sshShell(runtimeId, '/', address, signIn, knownHosts)), serveRoot }
}

/** The SSH shell to one address of a server. */
function sshShell(runtimeId: string, remotePath: string, address: ServerAddress, auth: { keyPath?: string; passphrase?: string; useAgent?: boolean; computerKey?: boolean }, knownHosts: { files: string[] }): SshTransport {
  return new SshTransport({
    host: address.host,
    user: address.user,
    port: address.port,
    root: remotePath,
    id: runtimeId,
    keyPath: auth.keyPath,
    passphrase: auth.passphrase,
    useAgent: auth.useAgent,
    ...(auth.computerKey ? { onlyThisKey: true } : {}),
    // GUI-launched Electron processes do not reliably inherit SSH_AUTH_SOCK or
    // the user's PATH. Cate resolves the login-shell environment at startup;
    // OpenSSH must receive that same authoritative environment.
    env: getShellEnv(),
    // Same launch config the local daemon gets (main/index.ts) so an SSH host
    // uses the same idle-suspend setting. Workspace exclusions are sent per root.
    idleSuspend: getSetting('autoSuspendIdleTerminals'),
    // Every folder of a server, its list and its folders over one SSH connection
    // (Remote Works Like Local §7.3), where OpenSSH can share one.
    ...sharedConnectionPath(),
    knownHosts,
  })
}

/** The control socket path for shared SSH connections, in this computer's data folder. */
function sharedConnectionPath(): { controlDir?: string } {
  try {
    const controlDir = sshControlDir(app.getPath('userData'))
    return controlDir ? { controlDir } : {}
  } catch {
    return {}
  }
}

/** One JoinTransport for a single address; tried in order for several. */
function joinAddresses(spec: Extract<RemoteConnectSpec, { kind: 'server' }>, build: (address: ServerAddress) => JoinTransport): RuntimeTransport {
  const addresses = specAddresses(spec)
  if (addresses.length === 1) return build(addresses[0]!)
  return new AddressesTransport(addresses.map(address => ({ address, transport: build(address) })))
}

/** A connect spec's addresses in the order to try (workspaceEntry.ts). */
export function specAddresses(spec: Extract<RemoteConnectSpec, { kind: 'server' }>): ServerAddress[] {
  return connectionAddresses({ kind: 'server', runtimeId: '', host: spec.host, user: spec.user, port: spec.port, remotePath: spec.remotePath, ...(spec.addresses ? { addresses: spec.addresses } : {}) })
}

/** The identity of the server at an address, from its hello alone (nothing is
 *  joined or opened); null when nothing serves there or it can't be reached. */
async function identityAt(shell: RemoteShell, serveRoot: string): Promise<string | null> {
  try {
    const channel = await shell.open(`sh ${serveRoot}/${BRIDGE_LAUNCHER}`)
    return (await readJoinHello(channel, 20_000)).serverId
  } catch {
    return null
  } finally {
    await shell.dispose().catch(() => {})
  }
}

/** Does `address` reach this workspace's server (REQ-004 AC3, AC4)? Compared
 *  with the identity the workspace recorded, or, before its first join, the
 *  identity its own addresses answer with. Exported for its test. */
export async function checkServerAddress(connection: RemoteRuntimeConnection, address: ServerAddress): Promise<ServerAddressCheck> {
  if (connection.kind !== 'server') return 'unreachable'
  const spec = remoteConnectSpecFromConnection(connection)
  if (spec.kind !== 'server') return 'unreachable'
  let shellFor: (address: ServerAddress) => RemoteShell
  let serveRoot: string
  try {
    shellFor = await serverShells(connection.runtimeId, spec)
    serveRoot = joinServeRoot()
  } catch {
    return 'unreachable'
  }
  const shellAt = (at: ServerAddress): RemoteShell | null => { try { return shellFor(at) } catch { return null } }
  const newShell = shellAt(address)
  const found = newShell ? await identityAt(newShell, serveRoot) : null
  if (!found) return 'unreachable'
  let expected = connection.serverId ?? null
  for (const known of expected ? [] : specAddresses(spec)) {
    const shell = shellAt(known)
    expected = shell ? await identityAt(shell, serveRoot) : null
    if (expected) break
  }
  if (!expected) return 'unreachable'
  return found === expected ? 'same' : 'different'
}

/** Ask a joined workspace's server app to update itself (REQ-005 AC2, AC3):
 *  its addresses are tried in order, the first to answer decides. `stopWork`
 *  false updates only if nothing runs there now. Never sent to another server
 *  than the workspace's (askServerToUpdate, serverUpdate.test.ts). */
export async function updateJoinedServer(connection: RemoteRuntimeConnection, stopWork: boolean): Promise<ServerUpdateResult> {
  if (connection.kind !== 'server') return 'unreachable'
  const spec = remoteConnectSpecFromConnection(connection)
  if (spec.kind !== 'server') return 'unreachable'
  let shellFor: (address: ServerAddress) => RemoteShell
  let serveRoot: string
  try {
    shellFor = await serverShells(connection.runtimeId, spec)
    serveRoot = joinServeRoot()
  } catch {
    return 'unreachable'
  }
  for (const address of specAddresses(spec)) {
    let shell: RemoteShell
    try { shell = shellFor(address) } catch { continue }
    try {
      const channel = await shell.open(`sh ${serveRoot}/${BRIDGE_LAUNCHER}`)
      return await askServerToUpdate(channel, { stopWork, ...(connection.serverId ? { serverId: connection.serverId } : {}) }, 20_000)
    } catch {
      // Not answering here, or another server: the next address.
    } finally {
      await shell.dispose().catch(() => {})
    }
  }
  return 'unreachable'
}

/**
 * A server session to a server workspace's server (Remote Works Like Local §7.3,
 * REQ-008, REQ-009, REQ-011 AC4): its list of workspaces and its folders, asked
 * with no folder joined, over the server's sign-in and shared connection. Its
 * addresses are tried in order; a server that isn't the workspace's is never
 * asked. Rejects with ServerSessionError when none answers.
 */
export async function openServerSessionFor(connection: RemoteRuntimeConnection): Promise<ServerSession> {
  if (connection.kind !== 'server') throw new ServerSessionError('closed')
  const spec = remoteConnectSpecFromConnection(connection)
  if (spec.kind !== 'server') throw new ServerSessionError('closed')
  const shellFor = await serverShells(connection.runtimeId, spec)
  const serveRoot = joinServeRoot()
  let last: unknown = new ServerSessionError('closed')
  for (const address of specAddresses(spec)) {
    let shell: RemoteShell
    try { shell = shellFor(address) } catch (error) { last = error; continue }
    try {
      const channel = await shell.open(`sh ${serveRoot}/${BRIDGE_LAUNCHER}`)
      const session = await openServerSession(channel, { timeoutMs: 20_000, ...(connection.serverId ? { serverId: connection.serverId } : {}) })
      session.onClose(() => { void shell.dispose().catch(() => {}) })
      return session
    } catch (error) {
      last = error
      await shell.dispose().catch(() => {})
    }
  }
  throw last
}

/** What the runtime IPC needs from the rest of main, injected by main/index.ts
 *  so this module's import graph stays small (see buildTransport.interop.test). */
export interface RuntimeWorkspaceHooks {
  /** The saved connection of every open remote workspace. */
  remoteConnections(): RemoteRuntimeConnection[]
  /** Running terminals and agent chats on these runtimes. */
  activity(runtimeIds: string[]): RuntimeServerActivity
}

let workspaceHooks: RuntimeWorkspaceHooks = { remoteConnections: () => [], activity: () => ({ terminals: 0, agentChats: 0 }) }

export function setRuntimeWorkspaceHooks(hooks: RuntimeWorkspaceHooks): void {
  workspaceHooks = hooks
}

/** The saved connection of the open workspace using `runtimeId`, if any. */
function savedConnection(runtimeId: string): RemoteRuntimeConnection | undefined {
  return workspaceHooks.remoteConnections().find((c) => c.runtimeId === runtimeId)
}

/** A transport from the SAVED connection (scheduled reconnects, Remove's and
 *  Update's follow-up connects): null when no open workspace has it. */
async function transportFromSaved(runtimeId: string, opts: { startPolicy?: StartPolicy } = {}): Promise<RuntimeTransport | null> {
  const connection = savedConnection(runtimeId)
  if (!connection) return null
  return buildTransport(runtimeId, remoteConnectSpecFromConnection(connection), opts)
}

/** While main retries on its own: an immediate attempt on wake from sleep, and
 *  when the network comes back (REQ-005 AC6). Acts only while retrying.
 *  Exported, with its sources injectable, for its test. */
export function watchForWake(
  power: Pick<typeof powerMonitor, 'on'> = powerMonitor,
  network: Pick<typeof net, 'isOnline'> = net,
  manager: Pick<typeof runtimes, 'wakeReconnects' | 'reconnectingIds'> = runtimes,
): () => void {
  power.on('resume', () => manager.wakeReconnects())
  let online = network.isOnline()
  const timer = setInterval(() => {
    const now = network.isOnline()
    if (now && !online && manager.reconnectingIds().length > 0) manager.wakeReconnects()
    online = now
  }, 2_000)
  if (timer.unref) timer.unref()
  return () => clearInterval(timer)
}

/** A join that connected names the server's identity (its hello): the workspace's
 *  server record keeps it, so a server added by a second address becomes one record
 *  with the one that knew it (REQ-011 AC3). The saved connection learns it from the
 *  same status in the window (remoteSlice `recordJoinedServer`). Exported for its test. */
export async function keepJoinedIdentity(event: RuntimeStatusEvent): Promise<void> {
  const serverId = event.phase === 'connected' && event.server?.joined ? event.server.serverId : undefined
  if (!serverId) return
  try {
    const id = await recordServerIdentity({ runtimeId: event.runtimeId }, serverId)
    if (id) log.info('[runtime] the record of %s\'s server now knows its identity: %s', event.runtimeId, id)
  } catch (err) {
    log.warn('[runtime] could not keep the server\'s identity in its record: %O', err)
  }
}

/** A refused runtime request: `error` is English (the renderer logs it);
 *  `errorRef` is set when it is a first-party message. */
function failed(error: string, errorRef?: MessageRef): { ok: false; error: string; errorRef?: MessageRef } {
  return { ok: false, error, ...(errorRef ? { errorRef } : {}) }
}

export function registerRuntimeHandlers(): void {
  // Forward connection-state changes (incl. async drops) to the renderer.
  runtimes.setStatusListener((runtimeId, phase, message, messageRef, event) => {
    const evt: RuntimeStatusEvent = event ?? { runtimeId, phase, message, ...(messageRef ? { messageRef } : {}) }
    broadcastToAll(RUNTIME_STATUS, evt)
    void keepJoinedIdentity(evt)
  })
  runtimes.setRemoteTransportFactory(transportFromSaved)
  watchForWake()

  // Registration only — NO network. Mints the stable id, persists SSH auth, and
  // returns the locator + connection record. The renderer stores the connection
  // and then probes (ensure); the actual reachable/installed/connected state is
  // determined there and streamed back as phases. Keeps state purely
  // probe-driven instead of inferred from this call.
  ipcMain.handle(RUNTIME_CONNECT, async (_event, spec: RemoteConnectSpec): Promise<RuntimeConnectResult> => {
    try {
      const remotePath = spec.kind === 'server' ? spec.remotePath : spec.distroPath
      assertAbsoluteRuntimePath(remotePath)
      const runtimeId = mintRuntimeId(spec)
      if (spec.kind === 'server' && spec.auth) {
        // Blank key/passphrase fields in Edit mean "reuse the stored value";
        // useAgent is an explicit boolean and must persist false as well as true.
        // Kept once for the server (REQ-011 AC2): every folder of it signs in so.
        const current = await getSshSecret(runtimeId)
        await attachServerRuntime(runtimeId, targetOfConnection(spec), mergedSshSecret(current, spec.auth))
      }
      const connection = runtimeConnectionFromSpec(runtimeId, spec)
      const rootPath = formatLocator({ runtimeId, path: remotePath })
      return { ok: true, runtimeId, rootPath, connection }
    } catch (err) {
      const { message, ref } = describeError(err)
      log.warn('[runtime:connect] failed: %s', message)
      return failed(message, ref)
    }
  })

  // Probe + connect from a stored connection (restore / reconnect / retry).
  // install=false: if the host is reachable but the daemon isn't installed the
  // probe stops at `missing` (emitted to the renderer); installing is explicit.
  ipcMain.handle(RUNTIME_ENSURE, async (_event, connection: RuntimeConnection, opts?: { origin?: 'form' | 'restore' }): Promise<RuntimeConnectResult> => {
    if (!isRemoteRuntimeConnection(connection)) return { ok: false, error: englishT('main:runtimeRequests.localConnection') }
    const { runtimeId } = connection
    if (opts?.origin === 'form') runtimes.markFormConnect(runtimeId)
    const remotePath = runtimeConnectionPath(connection)
    let rootPath: string
    try {
      rootPath = formatLocator({ runtimeId, path: remotePath })
    } catch (err) {
      const { message, ref } = describeError(err)
      runtimes.report(runtimeId, 'unreachable', message, ref)
      log.warn('[runtime:ensure] %s rejected: %s', runtimeId, message)
      return failed(message, ref)
    }
    // isConnected (not has): connect() now registers a DeferredRuntime
    // synchronously while connecting, so has() would be true mid-connect too. Only
    // short-circuit when FULLY connected; an in-flight connect falls through to
    // connect() below, which dedupes onto the live attempt.
    if (runtimes.isConnected(runtimeId)) {
      runtimes.reportConnected(runtimeId) // re-assert the phase for the renderer
      return { ok: true, runtimeId, rootPath, connection }
    }
    // A window restoring or showing a workspace main already has a state for
    // (not set up, can't reach, reconnecting…) shows that state, not a new
    // probe's "connecting" (REQ-002 AC3). Retry, Set up and the dot still probe.
    if (opts?.origin === 'restore') {
      const held = runtimes.reassertHeldStatus(runtimeId)
      if (held) return failed(held.message ?? held.phase, held.messageRef)
    }
    // Build the transport first (reads + validates the SSH key). A failure here
    // is BEFORE any connect, so doConnect never runs and emits no phase — emit
    // `unreachable` ourselves with the real reason (e.g. unsupported key format)
    // so the lock overlay shows it instead of a bare "failed to connect".
    // What the person asked for (Connect, Retry, Start it there, Reconnect now)
    // may start the server app; a restored workspace may not start one quit
    // there (Always-On Server REQ-002 AC1; run log Parked 4 A).
    let transport: RuntimeTransport
    try {
      // Every connection checks the server's identity strictly: a server is met for the first time only in Add a server (REQ-013 AC6).
      transport = await buildTransport(runtimeId, remoteConnectSpecFromConnection(connection), { startPolicy: opts?.origin === 'restore' ? 'unlessQuit' : 'always' })
    } catch (err) {
      const { message, ref } = describeError(err)
      runtimes.reportConnectFailure(runtimeId, err)
      log.warn('[runtime:ensure] %s setup failed: %s', runtimeId, message)
      return failed(message, ref)
    }
    // While main looks for a server quit there, this connect (Start it there,
    // Retry, Edit) runs in its place: a look already running ends first, and
    // looking starts again only if the card is still the quit one
    // (Always-On Server Fixes REQ-022).
    const endHold = await runtimes.holdLooking(runtimeId)
    try {
      // A look that just ended may have joined.
      if (runtimes.isConnected(runtimeId)) {
        await transport.dispose().catch(() => {})
        return { ok: true, runtimeId, rootPath, connection }
      }
      // While main retries on its own, this is Reconnect now (REQ-005 AC5, AC9),
      // or an Edit's connect, which wins and pauses the schedule until it ends.
      if (runtimes.isReconnecting(runtimeId)) {
        const ok = await runtimes.reconnectNow(runtimeId, transport)
        if (ok) return { ok: true, runtimeId, rootPath, connection }
        const last = runtimes.lastStatusOf(runtimeId)
        return failed(last?.message ?? 'not connected', last?.messageRef)
      }
      try {
        await runtimes.connect(runtimeId, transport)
        return { ok: true, runtimeId, rootPath, connection }
      } catch (err) {
        // "Not installed" is an expected probe outcome — the phase is already
        // 'missing'; report it quietly (not a host/network failure).
        if (err instanceof RuntimeManager.NotInstalled) {
          return { ok: false, error: englishT('main:runtimeRequests.runtimeMissing') }
        }
        const { message, ref } = describeError(err)
        log.warn('[runtime:ensure] %s failed: %s', runtimeId, message)
        return failed(message, ref)
      }
    } finally {
      endHold()
    }
  })

  // Explicit install: tear down any live connection (so the daemon stops and the
  // connect() dedupe doesn't short-circuit), then connect with install+force —
  // a clean wipe + re-pull/push of the bundle, then connect. The only path that
  // installs anything; everything else only probes.
  ipcMain.handle(RUNTIME_INSTALL, async (_event, connection: RuntimeConnection): Promise<RuntimeConnectResult> => {
    if (!isRemoteRuntimeConnection(connection)) return { ok: false, error: englishT('main:runtimeRequests.localInstall') }
    const { runtimeId } = connection
    const remotePath = runtimeConnectionPath(connection)
    let rootPath: string
    try {
      rootPath = formatLocator({ runtimeId, path: remotePath })
    } catch (err) {
      const { message, ref } = describeError(err)
      runtimes.report(runtimeId, 'unreachable', message, ref)
      log.warn('[runtime:install] %s rejected: %s', runtimeId, message)
      return failed(message, ref)
    }
    runtimes.cancelReconnect(runtimeId)
    await runtimes.disposeConnection(runtimeId)
    let transport: RuntimeTransport
    try {
      transport = await buildTransport(runtimeId, remoteConnectSpecFromConnection(connection))
    } catch (err) {
      const { message, ref } = describeError(err)
      runtimes.reportConnectFailure(runtimeId, err)
      log.warn('[runtime:install] %s setup failed: %s', runtimeId, message)
      return failed(message, ref)
    }
    try {
      await runtimes.connect(runtimeId, transport, { install: true, force: true })
      return { ok: true, runtimeId, rootPath, connection }
    } catch (err) {
      const { message, ref } = describeError(err)
      log.warn('[runtime:install] %s failed: %s', runtimeId, message)
      return failed(message, ref)
    }
  })

  ipcMain.handle(RUNTIME_LIST, async () => {
    return runtimes.connectedIds()
  })

  // The latest status of every remote runtime (REQ-002): a starting window
  // subscribes to RUNTIME_STATUS first, then reads this.
  ipcMain.handle(RUNTIME_STATUS_SNAPSHOT, async (): Promise<RuntimeStatusEvent[]> => {
    return runtimes.statusSnapshot()
  })

  // Remove {{appName}} from a server (REQ-007): the copies connecting computers
  // made, for every open workspace on the same user, host and port.
  ipcMain.handle(RUNTIME_REMOVE_FROM_SERVER, async (_event, connection: RuntimeConnection): Promise<RuntimeServerActionResult> => {
    if (!isRemoteRuntimeConnection(connection)) return { ok: false, reason: 'failed', error: 'local-workspace' }
    const ids = runtimeIdsOnServer(connection, workspaceHooks.remoteConnections())
    let transport: RuntimeTransport
    try {
      transport = await buildTransport(connection.runtimeId, remoteConnectSpecFromConnection(connection))
    } catch (err) {
      const { message, ref } = describeError(err)
      return { ok: false, reason: 'unreachable', error: message, ...(ref ? { errorRef: ref } : {}) }
    }
    const result = await runtimes.removeFromServer(ids, transport, (id) => (
      id === connection.runtimeId ? buildTransport(id, remoteConnectSpecFromConnection(connection)) : transportFromSaved(id)
    ))
    if (!result.ok) log.warn('[runtime:remove] %s: %s', connection.runtimeId, result.error)
    return result
  })

  // Update {{appName}} on a server (REQ-021): copy this computer's server
  // program there and connect every open workspace on it again.
  ipcMain.handle(RUNTIME_UPDATE_SERVER, async (_event, connection: RuntimeConnection): Promise<RuntimeServerActionResult> => {
    if (!isRemoteRuntimeConnection(connection)) return { ok: false, reason: 'failed', error: 'local-workspace' }
    const ids = runtimeIdsOnServer(connection, workspaceHooks.remoteConnections())
    try {
      const result = await runtimes.updateServer(ids, (id) => (
        id === connection.runtimeId ? buildTransport(id, remoteConnectSpecFromConnection(connection)) : transportFromSaved(id)
      ))
      if (!result.ok) log.warn('[runtime:update] %s: %s', connection.runtimeId, result.error)
      return result
    } catch (err) {
      const { message, ref } = describeError(err)
      return { ok: false, reason: 'unreachable', error: message, ...(ref ? { errorRef: ref } : {}) }
    }
  })

  // Running terminals and agent chats on a server's open workspaces (REQ-021 AC3).
  ipcMain.handle(RUNTIME_SERVER_ACTIVITY, async (_event, connection: RuntimeConnection): Promise<RuntimeServerActivity> => {
    if (!isRemoteRuntimeConnection(connection)) return { terminals: 0, agentChats: 0 }
    return workspaceHooks.activity(runtimeIdsOnServer(connection, workspaceHooks.remoteConnections()))
  })

  ipcMain.handle(RUNTIME_UPDATE_JOINED_SERVER, async (_event, connection: RuntimeConnection, stopWork: unknown): Promise<ServerUpdateResult> => {
    if (!isRemoteRuntimeConnection(connection)) return 'unreachable'
    return updateJoinedServer(connection, stopWork === true)
  })

  ipcMain.handle(RUNTIME_OPEN_LOCAL_NETWORK_SETTINGS, () => openLocalNetworkSettings())
  ipcMain.handle(RUNTIME_CHECK_ADDRESS, async (_event, connection: RuntimeConnection, address: ServerAddress): Promise<ServerAddressCheck> => {
    if (!isRemoteRuntimeConnection(connection) || !address || typeof address.host !== 'string' || !address.host) return 'unreachable'
    return checkServerAddress(connection, { host: address.host, user: typeof address.user === 'string' ? address.user : '', ...(typeof address.port === 'number' ? { port: address.port } : {}) })
  })

  // E2E only: the remote-connection specs' faults (Requirements §8.3).
  if (process.env.CATE_E2E === '1') {
    installDialogAnswers()
    ipcMain.handle(RUNTIME_E2E_FAULT, async (_event, fault: RuntimeE2eFault): Promise<{ ok: boolean; routeConnections?: number }> => {
      switch (fault.action) {
        case 'drop': return { ok: runtimes.dropForTest(fault.runtimeId) }
        case 'failNext': setLoopbackFault(fault.runtimeId, fault.as, fault.count, fault.delayMs, fault.as === 'noRoute' ? fault.address : undefined); return { ok: true }
        case 'clear': clearLoopbackFaults(fault.runtimeId); return { ok: true }
        case 'seedCopy': await seedLoopbackCopy(fault); return { ok: true }
        case 'probeAs': setLoopbackProbeAs(fault); return { ok: true }
        case 'fakeRelease': setLoopbackRelease(fault); return { ok: true }
        case 'slow': setLoopbackSlow(fault); return { ok: true }
        case 'link': setLoopbackLink(fault); return { ok: true }
        case 'routeStats': return { ok: true, routeConnections: routeConnectionCount(fault.runtimeId) }
        case 'signInScript': setSignInScript(fault.script); return { ok: true }
        case 'dialogAnswer': setDialogAnswer(fault); return { ok: true }
        case 'slowFolders': setFolderListDelay(fault.ms); return { ok: true }
        case 'newMainWindow': {
          // Loaded on use: this module doesn't import the window factory at start.
          const { createWindow } = await import('../windows/windowFactory')
          createWindow({ type: 'main' })
          return { ok: true }
        }
      }
    })
  }

  // Current phase of the built-in LOCAL runtime. The renderer seeds its startup
  // loading blocker from this, since the local connect can finish (or fail)
  // before a window subscribes to the RUNTIME_STATUS broadcast.
  ipcMain.handle(RUNTIME_LOCAL_STATUS, async () => {
    return runtimes.localStatus()
  })

  // Relaunch the built-in LOCAL daemon after a failed startup connect or crash —
  // the renderer's Retry path (terminal create failure / lock overlay). Without
  // this, a single failed local connect left the workspace dead until app
  // restart: nothing re-ran ensureLocalRuntime and RUNTIME_ENSURE rejects
  // local connections. Resolves once the connect settles; phases stream to the
  // renderer via RUNTIME_STATUS as usual.
  ipcMain.handle(RUNTIME_RETRY_LOCAL, async (): Promise<{ ok: boolean; error?: string }> => {
    const res = await runtimes.retryLocal()
    if (!res.ok) log.warn('[runtime:retry-local] %s', res.error ?? 'failed')
    return res
  })

  ipcMain.handle(RUNTIME_WSL_DISTROS, async () => {
    return listWslDistros()
  })

  ipcMain.handle(RUNTIME_SSH_HOSTS, async () => {
    return listSshHosts()
  })

  // Native file picker for the SSH private key (#334) — typing the path still
  // works; this just removes the typos. Defaults into ~/.ssh and shows dotfiles
  // (key files are hidden there). Returns the chosen path, or null if cancelled.
  ipcMain.handle(RUNTIME_PICK_SSH_KEY, async (event): Promise<string | null> => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const result = await dialog.showOpenDialog(win!, {
      title: t('workspace:runtime.sshKeyPicker.title'),
      defaultPath: join(homedir(), '.ssh'),
      properties: ['openFile', 'showHiddenFiles'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })
}
