import { SERVE_CAPTURE_FEATURE } from '../runtime/runtimeContract'
// =============================================================================
// The join server (Always-On Server REQ-001, REQ-005, REQ-016, INV-01, INV-02,
// INV-06; Spec §7.2): the server app's end of the join channel.
//
// It listens on a Unix-domain socket (`serveSocketPath(serverId)`), mode 0600
// in a folder only the user can open, and nothing else: no TCP (INV-06). Beside
// it, in the serve folder:
//   - `serve.json`: socket path, pid, server id, release, join contract;
//   - `bridge`: a launcher a joining app runs over SSH, exec'ing this server's
//     own node and back end program in bridge mode on the socket
//     (src/runtime/joinBridge.ts).
// All three are removed when the server stops (only if `serve.json` is still
// this process's).
//
// Per connection (joinHello.ts has the frames):
//   1. send `join-hello`;
//   2. read `join`: check the contract and the folder, make sure the workspace
//      is open here (with no window if there is none: REQ-001 AC2);
//   3. send `join-ok` with a fresh screen id;
//   4. from then on the back end's own protocol runs on the channel: an
//      `RpcServer` (the back end's own dispatcher) around this app's one back
//      end (INV-01), seen through the screen's adapter (screenRuntime.ts), sends
//      the back end's hello, then answers `req` frames. The join's own frames
//      (`join-ping` / `join-pong`) are taken out of the stream before it.
// Instead of `join`, a screen may ask `join-work` (what runs here) or
// `join-update` (update yourself), whatever its contract (REQ-005): the server
// answers once and closes the connection.
//
// A screen is gone when its connection closes, or when it misses three pings in
// a row (liveness.ts). Then its RpcServer is disposed (its watches, searches and
// hook streams released), its adapter releases what it set up, and its socket
// is closed, which ends its bridge. No terminal, agent process or server
// process is stopped (INV-02); their output to that screen is dropped.
//
// Plain node: the back end, paths, clock and app hooks are injected; electron
// only at the wiring edge (joinServerWiring.ts).
// =============================================================================

import { randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { FrameDecoder } from '../../runtime/jsonl'
import { RUNTIME_FEATURES, type AnyFrame, type HelloFrame } from '../../runtime/protocol'
import { PTY_ATTACH_FEATURE, SERVE_LAYOUT_FEATURE, SERVE_SECTIONS_FEATURE, SERVE_SERVICES_FEATURE, SERVE_SETTINGS_FEATURE, SERVE_TRUST_FEATURE, SERVE_SAVED_LAYOUTS_FEATURE, SERVE_IDENTITY_FEATURE, SERVE_LISTS_FEATURE, SERVE_OVERVIEW_FEATURE, SERVE_KEYS_FEATURE, SERVE_SPAWN_FEATURE, SERVE_EXTENSIONS_FEATURE, SERVE_EXTENSION_APPROVALS_FEATURE, SERVE_BOARDS_FEATURE, SERVE_MAPS_FEATURE, SERVE_ARTIFACTS_FEATURE, SERVE_SEARCH_FEATURE, SERVE_VOICE_LOG_FEATURE, SERVE_OVERVIEW_SKILLS_FEATURE, SERVE_WALLPAPERS_FEATURE, SERVE_BROWSER_SIGN_INS_FEATURE, SERVE_GRANTS_FEATURE } from '../runtime/runtimeContract'
import type { TerminalHub } from '../workspaceModel/terminals'
import { RpcServer } from '../../runtime/rpcServer'
import { englishT } from '../../shared/i18n'
import type { ServerWorkItem } from '../../shared/types'
import type { Runtime, ServeHost } from '../runtime/types'
import { COMPUTER_KEYS_FEATURE, FOLDERS_FEATURE, JOIN_CONTRACT_RANGE, JOIN_FEATURES, WORKSPACE_LIST_FEATURE, screenContractFits, type JoinContractRange } from './joinContract'
import { createAuthorizedComputers, type AuthorizedComputers } from './authorizedComputers'
import {
  joinHello,
  parseJoin,
  parseJoinAsk,
  WORKSPACE_LIST_ASKS,
  COMPUTER_KEY_ASKS,
  type JoinAnswerReason,
  type JoinAskFrame,
  type JoinFrame,
  type JoinOkFrame,
  type JoinRefusedFrame, type JoinEndedFrame,
  type JoinRefusedReason,
  type JoinUpdateAnswer,
  type JoinUpdateResultFrame,
  type JoinWorkFrame,
  type ScreenKind,
  WORK_ITEMS_MAX,
} from './joinHello'
import { pongFor, startLiveness, type LivenessClock } from './liveness'
import type { UpdateBlockedGate } from './serveState'
import { screenRuntime, type ScreenRuntime, type ScreenRuntimeOptions } from './screenRuntime'
import * as realFolders from './serverFolders'
import type { ServerWorkspaceEntry } from './serverWorkspaces'

export const SERVE_INFO_FILE = 'serve.json'
export const BRIDGE_LAUNCHER = 'bridge'

/** What `serve.json` holds. */
export interface ServeInfo {
  socket: string
  pid: number
  serverId: string
  release: string
  contract: JoinContractRange
}

/** The sleep offer, as far as the join sees it (REQ-011): a screen joined. The
 *  offer shows only at this app's own window, never on the joining screen
 *  (AC5, Matt, 2026-12-08): nothing about it crosses the channel. */
export interface JoinSleepOffer {
  screenJoined(serverWindowOpen: boolean): void
}

/** How the server app updates itself when a joining screen asks. */
export interface JoinSelfUpdate {
  /** Starts the update: the app stops its work, installs, and starts again. */
  start(): Promise<void> | void
}

/** The server app's own services for one joined screen (chatsServed.ts). */
export interface ScreenServices extends ServeHost {
  capture?: boolean
  /** The services hold the workspace's layout live (`layout` service, REQ-019). */
  layout?: boolean
  /** The services serve the server's app settings (`settings` service, REQ-026). */
  settings?: boolean
  /** The services answer whether the screen's folder is trusted here (`trust` service, REQ-026 AC5). */
  trust?: boolean
  /** The services serve the server's saved layouts (`savedLayouts` service, REQ-022 AC1). */
  savedLayouts?: boolean
  /** The services serve the person's name and colour (`identity` service, Q-23). */
  identity?: boolean
  /** The services serve the Extensions and External tools lists, read only (`lists` service, Parked 30 B). */
  lists?: boolean
  /** The services serve the agent overview of the screen's workspace (`overview` service, GAP-055). */
  overview?: boolean
  /** The services serve the web search keys, status only back (`keys` service, Q-3). */
  keys?: boolean
  /** The services start a screen's Spawn workers request here (`spawn` service, REQ-026 AC5). */
  spawn?: boolean
  /** The services serve the server's own extensions (`extensions` service, REQ-030). */
  extensions?: boolean
  /** They also serve its install requests and take a screen's answer (Always-On Server Fixes REQ-003). */
  extensionApprovals?: boolean
  /** The services serve the workspace's boards (`boards` service, Remote Works Like Local REQ-001). */
  boards?: boolean
  /** … its maps (`maps`, REQ-002), its artifacts (`artifacts`, REQ-003), what its search needs
   *  (`search`, REQ-004) and its voice log (`voiceLog`, REQ-005). */
  maps?: boolean
  artifacts?: boolean
  search?: boolean
  voiceLog?: boolean
  /** Remote Works Like Local §7.1, 4B: the overview's skills (REQ-039), the wallpapers (REQ-037),
   *  the saved website sign-ins (REQ-038) and the agent's file access (REQ-040). */
  overviewSkills?: boolean
  wallpapers?: boolean
  browserSignIns?: boolean
  grants?: boolean
  /** This screen is in control of its workspace (REQ-020): its typing reaches terminals. */
  mayChange?(): boolean
  /** The screen wrote its folder's chat list through the back end (REQ-001 AC6). */
  chatListWritten?(): void
  /** The screen left: stop sending to it; never stops any work (INV-02). */
  release(): void
}

/** The workspace-data features a screen's services offer (Remote Works Like Local §7.1). */
function servedItemFeatures(services: ScreenServices): string[] {
  return [
    ...(services.boards ? [SERVE_BOARDS_FEATURE] : []),
    ...(services.maps ? [SERVE_MAPS_FEATURE] : []),
    ...(services.artifacts ? [SERVE_ARTIFACTS_FEATURE] : []),
    ...(services.search ? [SERVE_SEARCH_FEATURE] : []),
    ...(services.voiceLog ? [SERVE_VOICE_LOG_FEATURE] : []),
    ...(services.overviewSkills ? [SERVE_OVERVIEW_SKILLS_FEATURE] : []),
    ...(services.wallpapers ? [SERVE_WALLPAPERS_FEATURE] : []),
    ...(services.browserSignIns ? [SERVE_BROWSER_SIGN_INS_FEATURE] : []),
    ...(services.grants ? [SERVE_GRANTS_FEATURE] : []),
  ]
}

/** The server's list of its workspaces, as a screen asks before joining (REQ-008). */
export interface JoinWorkspaceList {
  list(): ServerWorkspaceEntry[]
  remove(folder: string): boolean
  /** A workspace was made in `folder` by a screen's ask (REQ-010 AC4: it is in the list at once). */
  made(folder: string): void
}

/** The server's folders, as a screen asks before joining (REQ-009; serverFolders.ts). */
export type JoinFolders = Pick<typeof realFolders, 'homeFolder' | 'listFolders' | 'checkFolder' | 'makeFolder' | 'makeWorkspaceFolder'>

export interface JoinLog {
  info(message: string, ...args: unknown[]): void
  warn(message: string, ...args: unknown[]): void
}

export interface JoinServerOptions {
  /** The serve folder (serveRoot.ts). */
  root: string
  serverId: string
  release: string
  socketPath: string
  /** This app's one back end, looked up on every use. */
  backEnd: () => Runtime
  /** The back end's own scope (its `--id`). */
  backEndScope: string
  /** The back end's own hello, passed on so screens see its release and contract. */
  backEndHello?: () => HelloFrame | null
  /** The node and program the launcher runs in bridge mode. */
  bridgeProgram: { node: string; program: string }
  /** Open the workspace for `folder` here if it isn't open (no window when there
   *  is none). Rejects when it can't. */
  ensureWorkspace(folder: string): Promise<void>
  /** A v1 screen cannot display section ownership or roll back rejected edits. */
  admitLegacyScreen?(folder: string): Promise<(() => void) | null>
  /** The folder as the server sees it (symlinks followed), or null when it isn't
   *  a folder here. Default: realpath and a directory check. */
  resolveFolder?(folder: string): Promise<string | null>
  /** The workspace's terminals (default: this app's, workspaceModel/terminals.ts). */
  terminals?: TerminalHub
  /** This app's CLI for a terminal a screen starts, and its capability check
   *  for ending one (REQ-026 AC5; screenRuntime.ts). None: no CLI. */
  terminalCli?: ScreenRuntimeOptions['terminalCli']
  mayEndTerminal?: ScreenRuntimeOptions['mayEndTerminal']
  /** The server app's own services for a screen that joined (chats, questions,
   *  sign-ins, model servers: REQ-006, REQ-012, REQ-013). None: the screen has
   *  no chats there (its app runs none on a joined server, INV-04). A screen
   *  whose services fail to start is refused. */
  services?(screen: JoinedScreen): ScreenServices
  /** Whether "Let other computers connect" is on (serveSwitch.ts), read on every
   *  new connection's first frame. Off: refused with `serving-off` before
   *  anything else is looked at (REQ-029 AC4). Default: on. */
  servingOn?: () => boolean
  /** A connection was refused because the switch is off (a copy started while
   *  off quits after it, REQ-029 AC5). */
  onServingOffRefused?(): void
  /** Told whenever the number of joined screens changes. */
  onScreenCount?(count: number): void
  sleepOffer?: () => JoinSleepOffer | null
  serverWindowOpen?: () => boolean
  /** The chats and terminals running here now (REQ-005 AC2). Default: none known. */
  runningWork?: () => ServerWorkItem[]
  /** This app's own updater, or null when it has none (no update feed in this
   *  build): `join-update` is then answered `unavailable` (REQ-005 AC3). */
  selfUpdate?: () => JoinSelfUpdate | null
  /** The quit gate that stopped the last update's restart here, or null
   *  (REQ-005 AC7): sent with the work list. */
  updateBlocked?: () => UpdateBlockedGate | null
  liveness?: { intervalMs?: number; missLimit?: number; clock?: LivenessClock }
  /** A connection that hasn't sent `join` by then is closed. */
  joinTimeoutMs?: number
  contract?: JoinContractRange
  features?: readonly string[]
  /** This computer's name, sent in `join-ok` (Matt, 2026-12-08). */
  serverName?: () => string
  /** The server's list of its workspaces (REQ-008). None: no `workspace-list` feature. */
  workspaceList?: () => JoinWorkspaceList | null
  /** A workspace a signed-in computer just made here (New workspace, REQ-027): trusted, as one
   *  made on this computer's own New workspace step is; it holds nothing to run yet. */
  trustMade?: (folder: string) => void
  /** The server's folders (REQ-009). Default: this computer's (serverFolders.ts);
   *  null: no `folders` feature. */
  folders?: JoinFolders | null
  /** This account's computers (Forget's key removal, REQ-018 AC1). Default: its
   *  own `~/.ssh/authorized_keys`, except in a test or E2E copy, which never edits
   *  the real one (INV-08) and passes its own; null: no `computer-keys` feature. */
  computers?: AuthorizedComputers | null
  /** The platform the hello reports (default: this process's). */
  platform?: 'darwin' | 'linux'
  pid?: number
  log?: JoinLog
}

export interface JoinedScreen {
  screenId: string
  slot: number
  name: string
  kind: ScreenKind
  folder: string
  /** The folder as the screen named it (before symlinks were followed). */
  requestedFolder?: string
}

export interface JoinServer {
  readonly socketPath: string
  readonly infoPath: string
  readonly launcherPath: string
  start(): Promise<void>
  /** Close every channel and remove the socket, info file and launcher (at
   *  once, before the returned promise settles). No work stops. */
  stop(): Promise<void>
  /** The back end's program moved (it was started again): rewrite the launcher. */
  setBridgeProgram(program: { node: string; program: string }): void
  screens(): JoinedScreen[]
  /** The switch was turned off (REQ-029 AC6): every joined screen is told why
   *  (`join-ended`), then its channel closes as any disconnect does. The work
   *  it started here carries on. Listening goes on, refusing new joins. */
  endJoinsServingOff(): void
}

const quiet: JoinLog = { info: () => {}, warn: () => {} }

async function defaultResolveFolder(folder: string): Promise<string | null> {
  if (!path.isAbsolute(folder)) return null
  try {
    const { realpath, stat } = await import('node:fs/promises')
    const real = await realpath(folder)
    return (await stat(real)).isDirectory() ? real : null
  } catch {
    return null
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** The launcher's text: exec the server's node and program in bridge mode. */
export function bridgeLauncherScript(node: string, program: string, socketPath: string): string {
  // --no-warnings: node's own notices would come before the bridge's marker on stderr.
  return `#!/bin/sh\nexec ${shellQuote(node)} --no-warnings ${shellQuote(program)} --bridge ${shellQuote(socketPath)}\n`
}

/** A folder only this user can open: made if missing, refused if it is a link
 *  or someone else's, set to 0700. */
function privateFolder(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  const uid = process.getuid?.()
  if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid)) {
    throw new Error(englishT('main:serve.alreadyServing'))
  }
  chmodSync(dir, 0o700)
}

function writePrivate(file: string, text: string, mode: number): void {
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, text, { mode })
  chmodSync(temp, mode)
  renameSync(temp, file)
}

/** True when something answers on the socket. */
function socketAnswers(socketPath: string): Promise<boolean> {
  return new Promise(resolve => {
    const probe = net.createConnection(socketPath)
    probe.once('connect', () => { probe.destroy(); resolve(true) })
    probe.once('error', () => resolve(false))
  })
}

export function createJoinServer(opts: JoinServerOptions): JoinServer {
  const log = opts.log ?? quiet
  const pid = opts.pid ?? process.pid
  const contract = opts.contract ?? JOIN_CONTRACT_RANGE
  const folders: JoinFolders | null = opts.folders === undefined ? realFolders : opts.folders
  const testCopy = process.env.CATE_E2E === '1' || !!process.env.VITEST
  const computers: AuthorizedComputers | null = opts.computers === undefined ? (testCopy ? null : createAuthorizedComputers()) : opts.computers
  // A pre-join feature is offered only when its answers are wired here.
  const features = opts.features ?? JOIN_FEATURES.filter(feature =>
    (feature !== WORKSPACE_LIST_FEATURE || !!opts.workspaceList) && (feature !== FOLDERS_FEATURE || !!folders)
    && (feature !== COMPUTER_KEYS_FEATURE || !!computers))
  const resolveFolder = opts.resolveFolder ?? defaultResolveFolder
  const infoPath = path.join(opts.root, SERVE_INFO_FILE)
  const launcherPath = path.join(opts.root, BRIDGE_LAUNCHER)
  const socketPath = opts.socketPath
  const connections = new Set<(why: string) => void>()
  /** Joined screens' channels, ended with a reason before closing. */
  const enders = new Set<() => void>()
  const joined = new Map<string, JoinedScreen>()
  let server: net.Server | null = null
  let slots = 0
  let bridgeProgram = opts.bridgeProgram
  const servingOn = () => {
    try { return opts.servingOn?.() ?? true } catch { return true }
  }

  const screenCountChanged = () => {
    try { opts.onScreenCount?.(joined.size) } catch (error) { log.warn('[join] screen count hook failed: %O', error) }
  }

  function handle(socket: net.Socket): void {
    let closed = false
    let screen: JoinedScreen | null = null
    let adapter: ScreenRuntime | null = null
    let rpc: RpcServer | null = null
    let liveness: ReturnType<typeof startLiveness> | null = null
    let services: ScreenServices | null = null
    let joining = false
    /** This connection asked before joining: it is a server session (REQ-008, REQ-009). */
    let asking = false
    const waiting: AnyFrame[] = []

    const write = (line: string) => {
      if (closed || socket.destroyed) return
      socket.write(line)
    }
    const send = (frame: object) => write(`${JSON.stringify(frame)}\n`)

    let releaseLegacy: (() => void) | null = null
    const gone = (why: string) => {
      if (closed) return
      closed = true
      connections.delete(gone)
      enders.delete(endServingOff)
      clearTimeout(joinTimer)
      releaseLegacy?.()
      liveness?.stop()
      rpc?.dispose()
      socket.destroy()
      try { services?.release() } catch (error) { log.warn('[join] releasing a screen\'s services failed: %O', error) }
      if (screen) {
        joined.delete(screen.screenId)
        log.info('[join] screen %s (%s) left: %s', screen.screenId, screen.name, why)
        screenCountChanged()
      }
      void adapter?.release()
    }
    connections.add(gone)

    /** The switch went off while this screen was joined: say why, let the frame
     *  go out (`end`, not `destroy`), then release the screen as a disconnect. */
    function endServingOff(): void {
      if (closed) return
      const frame: JoinEndedFrame = { t: 'join-ended', reason: 'serving-off' }
      send(frame)
      socket.end()
      gone('serving off')
    }

    const refuse = (reason: JoinRefusedReason) => {
      releaseLegacy?.()
      const frame: JoinRefusedFrame = { t: 'join-refused', reason }
      log.info('[join] refused a screen: %s', reason)
      send(frame)
      socket.end()
      closed = true
      connections.delete(gone)
      clearTimeout(joinTimer)
    }

    /** Answer a `join-work` / `join-update` request, then close (REQ-005). */
    const answerAndClose = (frame: object) => {
      send(frame)
      socket.end()
      closed = true
      connections.delete(gone)
      clearTimeout(joinTimer)
    }

    const workNow = (): ServerWorkItem[] => {
      try { return (opts.runningWork?.() ?? []).slice(0, WORK_ITEMS_MAX) } catch (error) {
        log.warn('[join] could not list running work: %O', error)
        return []
      }
    }

    function answerWork(): void {
      // Whether this app's updater has an update downloaded (REQ-005 AC6):
      // without one the joining card offers no update from there.
      let ready = false
      try { ready = !!opts.selfUpdate?.() } catch { ready = false }
      let blocked: UpdateBlockedGate | null = null
      try { blocked = opts.updateBlocked?.() ?? null } catch { blocked = null }
      const frame: JoinWorkFrame = {
        t: 'join-work',
        work: workNow(),
        ...(ready ? { updateReady: true } : {}),
        ...(blocked ? { updateBlocked: blocked } : {}),
      }
      answerAndClose(frame)
    }

    function answerUpdate(stopWork: boolean): void {
      let result: JoinUpdateAnswer
      let updater: JoinSelfUpdate | null = null
      try { updater = opts.selfUpdate?.() ?? null } catch { updater = null }
      if (!updater) result = 'unavailable'
      else if (!stopWork && workNow().length > 0) result = 'busy'
      else result = 'updating'
      const frame: JoinUpdateResultFrame = { t: 'join-update-result', result }
      log.info('[join] a screen asked for an update (stop work: %s): %s', stopWork, result)
      answerAndClose(frame)
      if (result === 'updating' && updater) {
        const start = updater
        setImmediate(() => {
          Promise.resolve().then(() => start.start()).catch(error => log.warn('[join] update failed to start: %O', error))
        })
      }
    }

    /** Answer one pre-join ask (REQ-008, REQ-009, REQ-010 AC5); the session stays open. */
    async function answerAsk(ask: JoinAskFrame): Promise<void> {
      const reply = (answer: { ok: true; value: unknown } | { ok: false; reason: JoinAnswerReason }) => { if (!closed) send({ t: 'join-answer', id: ask.id, ...answer }) }
      const listAsk = (WORKSPACE_LIST_ASKS as readonly string[]).includes(ask.ask)
      const keyAsk = (COMPUTER_KEY_ASKS as readonly string[]).includes(ask.ask)
      if (!features.includes(listAsk ? WORKSPACE_LIST_FEATURE : keyAsk ? COMPUTER_KEYS_FEATURE : FOLDERS_FEATURE)) { reply({ ok: false, reason: 'malformed' }); return }
      try {
        if (keyAsk) {
          // Only the marked line of the key the computer sent goes (INV-03).
          if (!computers) { reply({ ok: false, reason: 'unavailable' }); return }
          if (!ask.key) { reply({ ok: false, reason: 'malformed' }); return }
          const removed = await computers.removeKey(ask.key)
          log.info('[join] a computer took its key off this account (%s)', removed ? 'removed' : 'not there')
          reply({ ok: true, value: removed })
          return
        }
        if (listAsk) {
          const list = opts.workspaceList?.() ?? null
          if (!list) { reply({ ok: false, reason: 'unavailable' }); return }
          if (ask.ask === 'workspaces') { reply({ ok: true, value: list.list() }); return }
          if (!ask.folder) { reply({ ok: false, reason: 'malformed' }); return }
          const removed = list.remove(ask.folder)
          log.info('[join] a computer took a workspace off the server\'s list (%s)', removed ? 'removed' : 'already gone')
          reply({ ok: true, value: removed })
          return
        }
        if (!folders) { reply({ ok: false, reason: 'unavailable' }); return }
        if (ask.ask === 'home') { reply({ ok: true, value: folders.homeFolder() }); return }
        if (!ask.folder) { reply({ ok: false, reason: 'malformed' }); return }
        const answer = ask.ask === 'folders' ? await folders.listFolders(ask.folder)
          : ask.ask === 'check-folder' ? await folders.checkFolder(ask.folder, { forOpening: true })
          : ask.ask === 'make-folder' ? await folders.makeFolder(ask.folder, ask.name)
          : await folders.makeWorkspaceFolder(ask.folder)
        if (!answer.ok) { reply({ ok: false, reason: answer.reason }); return }
        const value: Record<string, unknown> = { ...answer }
        delete value.ok
        if (ask.ask === 'make-workspace') {
          // Made, or already one: it is in the server's list now (REQ-010 AC4).
          try { opts.workspaceList?.()?.made(ask.folder) } catch (error) { log.warn('[join] could not list a new workspace: %O', error) }
          if (value.made === true) {
            try { opts.trustMade?.(ask.folder) } catch (error) { log.warn('[join] could not trust a new workspace: %O', error) }
          }
          log.info('[join] a computer made a workspace here (%s)', value.made ? 'new' : 'already one')
        }
        reply({ ok: true, value })
      } catch (error) {
        log.warn('[join] could not answer a %s ask: %O', ask.ask, error)
        reply({ ok: false, reason: 'unavailable' })
      }
    }

    const joinTimer = setTimeout(() => { if (!screen && !asking) gone('no join') }, opts.joinTimeoutMs ?? 30_000)
    joinTimer.unref?.()

    async function accept(join: JoinFrame): Promise<void> {
      if (!screenContractFits(join.contract, contract)) return refuse('contract')
      const folder = await resolveFolder(join.folder)
      if (closed) return
      if (!folder) return refuse('folder')
      try {
        await opts.ensureWorkspace(folder)
      } catch (error) {
        // Another copy there holds the folder (REQ-001 AC2): the screen's card says so.
        if ((error as { code?: unknown } | null)?.code === 'folder-locked') return refuse('folder-locked')
        log.warn('[join] could not open the workspace for a screen: %O', error)
        return refuse('unavailable')
      }
      if (closed) return
      if (join.contract.newest < 2 && opts.admitLegacyScreen) {
        try {
          releaseLegacy = await opts.admitLegacyScreen(folder)
        } catch { return refuse('unavailable') }
        if (closed) { releaseLegacy?.(); return }
        if (!releaseLegacy) return refuse('contract')
      }
      const slot = ++slots
      const screenId = randomUUID()
      const joining: JoinedScreen = { screenId, slot, name: join.screen.name, kind: join.screen.kind, folder, requestedFolder: join.folder }
      try { services = opts.services?.(joining) ?? null } catch (error) {
        // Never a join without them: the screen would run the chats itself,
        // with its own sign-ins (INV-04). Its card says the server is unavailable.
        log.warn('[join] the server\'s services for a screen failed to start: %O', error)
        return refuse('unavailable')
      }
      adapter = screenRuntime(opts.backEnd, { slot, joiningRuntimeId: join.runtimeId, backEndScope: opts.backEndScope, folder, terminals: opts.terminals, ...(opts.terminalCli ? { terminalCli: opts.terminalCli } : {}), ...(opts.mayEndTerminal ? { mayEndTerminal: opts.mayEndTerminal } : {}), ...(services ? { services } : {}), ...(services?.mayChange ? { mayType: services.mayChange } : {}), ...(services?.chatListWritten ? { chatListWritten: () => services?.chatListWritten?.() } : {}) })
      const hello = opts.backEndHello?.() ?? null
      // What the screen's channel offers beyond the back end itself: terminals
      // shown again with their recent output (REQ-008), and the server app's own
      // services (chats, sign-ins, model servers: REQ-006, REQ-012, REQ-013).
      const channelFeatures = services ? [PTY_ATTACH_FEATURE, SERVE_SERVICES_FEATURE, ...(services.layout ? [SERVE_LAYOUT_FEATURE, SERVE_SECTIONS_FEATURE] : []), ...(services.settings ? [SERVE_SETTINGS_FEATURE] : []), ...(services.capture ? [SERVE_CAPTURE_FEATURE] : []), ...(services.trust ? [SERVE_TRUST_FEATURE] : []), ...(services.savedLayouts ? [SERVE_SAVED_LAYOUTS_FEATURE] : []), ...(services.identity ? [SERVE_IDENTITY_FEATURE] : []), ...(services.lists ? [SERVE_LISTS_FEATURE] : []), ...(services.overview ? [SERVE_OVERVIEW_FEATURE] : []), ...(services.keys ? [SERVE_KEYS_FEATURE] : []), ...(services.spawn ? [SERVE_SPAWN_FEATURE] : []), ...(services.extensions ? [SERVE_EXTENSIONS_FEATURE] : []), ...(services.extensionApprovals ? [SERVE_EXTENSION_APPROVALS_FEATURE] : []), ...servedItemFeatures(services)] : [PTY_ATTACH_FEATURE]
      const writeBytes = (bytes: Buffer) => { if (!closed && !socket.destroyed) socket.write(bytes) }
      rpc = new RpcServer(adapter.runtime, write, hello ? {
        writeBytes,
        hello: { runtimeVersion: hello.runtimeVersion, protocolVersion: hello.protocolVersion, features: [...(hello.features ?? []), ...channelFeatures], node: hello.node, os: hello.os },
      } : { writeBytes, hello: { features: [...RUNTIME_FEATURES, ...channelFeatures] } })
      screen = joining
      joined.set(screenId, screen)
      enders.add(endServingOff)
      let serverName = ''
      try { serverName = opts.serverName?.() ?? '' } catch { serverName = '' }
      const ok: JoinOkFrame = { t: 'join-ok', screenId, folder, ...(serverName ? { serverName } : {}) }
      send(ok)
      rpc.start()
      liveness = startLiveness({
        sendPing: frame => send(frame),
        onGone: () => gone('missed pings'),
        ...opts.liveness,
      })
      log.info('[join] screen %s (%s, %s) joined %s', screenId, screen.name, screen.kind, folder)
      screenCountChanged()
      for (const frame of waiting.splice(0)) route(frame)
      offerSleep()
    }

    function offerSleep(): void {
      try {
        opts.sleepOffer?.()?.screenJoined(opts.serverWindowOpen?.() ?? false)
      } catch (error) {
        log.warn('[join] sleep offer failed: %O', error)
      }
    }

    function route(frame: AnyFrame): void {
      const control = frame as { t?: unknown; n?: unknown; answer?: unknown }
      const pong = pongFor(control)
      if (pong) { send(pong); return }
      if (control.t === 'join-pong') return
      if (!screen || !rpc) {
        if (joining) { waiting.push(frame); return }
        // The switch first, before the contract, the folder or any request (REQ-029 AC4).
        if (!servingOn()) {
          refuse('serving-off')
          try { opts.onServingOffRefused?.() } catch (error) { log.warn('[join] serving-off hook failed: %O', error) }
          return
        }
        if (control.t === 'join-work' && features.includes('work-list')) { answerWork(); return }
        if (control.t === 'join-update' && features.includes('update')) {
          answerUpdate((frame as { stopWork?: unknown }).stopWork === true)
          return
        }
        if (control.t === 'join-ask') {
          const ask = parseJoinAsk(frame)
          if (!ask) { refuse('malformed'); return }
          asking = true
          clearTimeout(joinTimer)
          void answerAsk(ask)
          return
        }
        // A session asks only: it never joins (open a join channel per folder instead).
        if (asking) { refuse('malformed'); return }
        joining = true
        const join = parseJoin(frame)
        if (!join) { refuse('malformed'); return }
        void accept(join).catch(error => {
          log.warn('[join] join failed: %O', error)
          if (!screen) refuse('unavailable')
        })
        return
      }
      rpc.handleFrame(frame)
    }

    const decoder = new FrameDecoder(frame => { if (!closed) route(frame) })
    socket.on('data', chunk => {
      liveness?.heard()
      decoder.push(chunk)
    })
    socket.on('error', () => gone('connection error'))
    socket.on('close', () => gone('connection closed'))
    send(joinHello({
      serverId: opts.serverId, release: opts.release, contract, features: [...features],
      platform: opts.platform ?? (process.platform === 'darwin' ? 'darwin' : 'linux'),
    }))
  }

  function removeOwnFiles(): void {
    let info: Partial<ServeInfo> | null = null
    try { info = JSON.parse(readFileSync(infoPath, 'utf8')) as Partial<ServeInfo> } catch { info = null }
    if (info && info.pid !== pid) return
    for (const file of [socketPath, infoPath, launcherPath]) {
      try { rmSync(file, { force: true }) } catch (error) { log.warn('[join] could not remove %s: %O', file, error) }
    }
    // The short socket folder outside the serve folder (serveRoot.ts) goes too, once empty.
    if (path.dirname(socketPath) !== path.resolve(opts.root)) {
      try { rmdirSync(path.dirname(socketPath)) } catch { /* not empty, or already gone */ }
    }
  }

  return {
    socketPath,
    infoPath,
    launcherPath,
    async start() {
      if (server) return
      privateFolder(opts.root)
      privateFolder(path.dirname(socketPath))
      // A socket left by a copy that died: remove it. A live one: another copy serves here.
      try {
        lstatSync(socketPath)
        if (await socketAnswers(socketPath)) throw new Error(englishT('main:serve.alreadyServing'))
        rmSync(socketPath, { force: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      const listening = net.createServer({ allowHalfOpen: false }, handle)
      await new Promise<void>((resolve, reject) => {
        listening.once('error', reject)
        listening.listen(socketPath, () => { listening.off('error', reject); resolve() })
      })
      chmodSync(socketPath, 0o600)
      listening.on('error', error => log.warn('[join] socket error: %O', error))
      server = listening
      const info: ServeInfo = { socket: socketPath, pid, serverId: opts.serverId, release: opts.release, contract }
      writePrivate(infoPath, `${JSON.stringify(info, null, 2)}\n`, 0o600)
      writePrivate(launcherPath, bridgeLauncherScript(bridgeProgram.node, bridgeProgram.program, socketPath), 0o700)
      log.info('[join] listening for joining screens')
    },
    async stop() {
      const listening = server
      server = null
      for (const end of [...connections]) end('server stopped')
      const closing = listening ? new Promise<void>(resolve => listening.close(() => resolve())) : Promise.resolve()
      // Synchronously, so a quit that doesn't wait still leaves nothing behind.
      removeOwnFiles()
      await closing
    },
    setBridgeProgram(program) {
      bridgeProgram = program
      if (!server) return
      try {
        writePrivate(launcherPath, bridgeLauncherScript(program.node, program.program, socketPath), 0o700)
      } catch (error) {
        log.warn('[join] could not rewrite the bridge launcher: %O', error)
      }
    },
    screens: () => [...joined.values()],
    endJoinsServingOff() {
      const ending = [...enders]
      if (ending.length) log.info('[join] the switch is off: ending %d joined screen(s)', ending.length)
      for (const end of ending) end()
    },
  }
}
