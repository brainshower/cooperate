// The join pair (Always-On Server Test Plan §2.2): a server app's main-process
// join server and its REAL back end (a bundled `runtime.cjs` child, as
// daemon-subprocess.test.ts builds it), joined by clients over a REAL Unix
// socket through the REAL bridge (the launcher the server writes, exec'ing
// `runtime.cjs --bridge`), all in this test process.
//
// Phase 23 sub-phase 2 (Always-On Server), REQ-001 AC1–AC5, REQ-016 AC1–AC3,
// INV-01, INV-02, INV-06, INV-13. Test Plan §4.1.1 (T-I-23.2.01, 02, 03) and
// §4.4.2 (T-I-23.2.19):
// always-on-server
//
// The agent process is a stub of pi (`pi/dist/cooperate-launcher.mjs` in a test install
// layout): it echoes each line and logs it, so the test sees it start and stay
// alive without real models or sign-ins.
import { spawn, type ChildProcess } from 'node:child_process'
import { constants, existsSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi, it } from 'vitest'
import { build } from 'esbuild'
import { RuntimeManager } from '../runtime/runtimeManager'
import { LocalSubprocessTransport } from '../runtime/transports/localTransport'
import { RuntimeRpcClient } from '../runtime/rpcClient'
import { RemoteRuntime } from '../runtime/RemoteRuntime'
import type { RuntimeChannel } from '../runtime/transports/transport'
import type { Runtime } from '../runtime/types'
import { serveSocketPath } from './serveRoot'
import { ensureServerId } from './serverIdentity'
import { bridgeLauncherScript, createJoinServer, SERVE_INFO_FILE, type JoinedScreen, type JoinServer, type JoinServerOptions, type ScreenServices, type ServeInfo } from './joinServer'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { JoinFailure, joinOverChannel, type JoinedChannel } from './joinClient'
import { BRIDGE_EXIT, BRIDGE_NOT_RUNNING } from '../../runtime/joinBridge'
import { SCREEN_WINDOW_SPAN } from './screenRuntime'
import { createScreenServices, type ServeAnswer, type ServedCodingAgents } from './chatsServed'
import { CODING_AGENT_RUN_CHANGED, LIVE_LAYOUT_CHANGED } from '../../shared/ipc-channels'
import { diffLayouts, REPAIR_ORIGIN, type LayoutIntent } from '../../shared/layoutIntents'
import { createLayoutModel } from '../workspaceModel/model'
import { SERVE_LAYOUT_FEATURE, SERVE_SPAWN_FEATURE } from '../runtime/runtimeContract'
import { createWorkspaceControl } from '../workspaceModel/control'
import type { CodingAgentRun } from '../../shared/codingAgentRuns'
import type { ServeEvent } from '../runtime/types'
import { terminalHub } from '../workspaceModel/terminals'
import { PROJECT_DIR } from '../../shared/brandFolders'
import type { CanvasNodeState, ProjectWorkspaceFile } from '../../shared/types'
import { createServerWorkspaces, EMPTY_SERVER_WORKSPACES, type ServerWorkspacesFile } from './serverWorkspaces'
import { openServerSession, ServerSessionError, type ServerSession } from './serverSession'

vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

// Unix-domain sockets, ptys and `sh`: the join channel is macOS and Linux only (INV-06, INV-12).
const posixOnly = process.platform === 'win32'

/** How often the server pings in this file, and how many it lets go unanswered. */
const PING_MS = 200
const MISSES = 3

interface Pair {
  base: string
  home: string
  folderA: string
  folderB: string
  /** Held by "another copy": ensureWorkspace refuses it. */
  lockedFolder: string
  outside: string
  serveRoot: string
  bundle: string
  manager: RuntimeManager
  transport: LocalSubprocessTransport
  launches: () => number
  backEndPid: () => number
  activeWatches: () => number
  server: JoinServer
  screenCounts: number[]
  openedHere: string[]
  /** Folders a computer made into workspaces here, trusted as they were made. */
  trustedMade: string[]
  stubPiLog: string
  buildDir: string
}

let pair: Pair
/** The app's sleep offer, as far as the join channel sees it (sleepOffer.ts). */
const sleepOffer = {
  /** Each join told to the app: whether its own window was open then. */
  joins: [] as boolean[],
  screenJoined(serverWindowOpen: boolean) { this.joins.push(serverWindowOpen) },
}
/** "Let other computers connect" at the server (serveSwitch.ts; REQ-029). */
let switchOn = true
/** Joins refused because the switch is off. */
let servingOffRefusals = 0
/** The server app's own CLI for a screen's terminal (REQ-026 AC5): none unless a test sets it. */
let terminalCliFor: JoinServerOptions['terminalCli']
/** The server app's capability check for ending a terminal; allowed unless a test sets it. */
let mayEndTerminal: (id: string) => boolean = () => true
/** The server app's services for each screen; undefined (none) unless a test sets it. */
let servicesFor: ((screen: JoinedScreen) => ScreenServices) | undefined
const clients: Joined[] = []
/** The server's list of its workspaces (REQ-008), in memory, as the app keeps it in its file. */
let serverListFile: ServerWorkspacesFile = structuredClone(EMPTY_SERVER_WORKSPACES)
let serverClock = 1_000
const serverList = createServerWorkspaces({
  store: { get: () => serverListFile, set: next => { serverListFile = structuredClone(next) } },
  openFolders: () => [],
  recentFolders: () => [],
  describe: async () => null,
  now: () => (serverClock += 1),
})
/** Made before anything can fail, so afterAll removes them whatever happened. */
const made: { buildDir?: string; base?: string; manager?: RuntimeManager; server?: JoinServer } = {}
let serveRoot: string | undefined

async function rmTemp(dir: string): Promise<void> {
  for (let i = 0; i < 6; i++) {
    try { await fs.rm(dir, { recursive: true, force: true }); return } catch { await new Promise(r => setTimeout(r, 150)) }
  }
}

/** The back end runs from `<inst>/runtime/bin/node`, so pi is found at
 *  `<inst>/pi/dist/cooperate-launcher.mjs` (src/runtime/ensurePi.ts). A hard link (or a
 *  copy) of this node, not a symlink: node reports a symlink's target as its path. */
async function installLayout(inst: string, stubLog: string): Promise<string> {
  const node = path.join(inst, 'runtime', 'bin', 'node')
  await fs.mkdir(path.dirname(node), { recursive: true })
  try { await fs.link(process.execPath, node) } catch { await fs.copyFile(process.execPath, node, constants.COPYFILE_FICLONE) }
  await fs.chmod(node, 0o755)
  // A node built against a shared libnode (Homebrew) finds it at ../lib.
  const libDir = path.join(path.dirname(await fs.realpath(process.execPath)), '..', 'lib')
  for (const entry of await fs.readdir(libDir).catch(() => [] as string[])) {
    if (!entry.startsWith('libnode')) continue
    const target = path.join(inst, 'runtime', 'lib', entry)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.symlink(path.join(libDir, entry), target)
  }
  const pi = path.join(inst, 'pi', 'dist', 'cooperate-launcher.mjs')
  await fs.mkdir(path.dirname(pi), { recursive: true })
  await fs.writeFile(pi, [
    "import fs from 'node:fs'",
    "import readline from 'node:readline'",
    `const log = ${JSON.stringify(stubLog)}`,
    "process.stdout.write(JSON.stringify({ type: 'ready', pid: process.pid }) + '\\n')",
    "readline.createInterface({ input: process.stdin }).on('line', line => {",
    "  fs.appendFileSync(log, line + '\\n')",
    "  process.stdout.write(JSON.stringify({ type: 'echo', line }) + '\\n')",
    '})',
    '',
  ].join('\n'))
  return node
}

/** A runtime-wide count of live file watches: what a screen holds open. */
function countingWatches(getRuntime: () => Runtime): { backEnd: () => Runtime; active: () => number } {
  let active = 0
  const wrap = (runtime: Runtime): Runtime => new Proxy(runtime, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown
      if (key === 'file') {
        const file = value as Runtime['file']
        return new Proxy(file, {
          get(fileTarget, fileKey) {
            const member = Reflect.get(fileTarget, fileKey) as unknown
            if (fileKey !== 'watch') return typeof member === 'function' ? (member as (...a: unknown[]) => unknown).bind(fileTarget) : member
            return (...args: Parameters<Runtime['file']['watch']>) => {
              const unsub = fileTarget.watch(...args)
              active += 1
              let done = false
              return () => { if (!done) { done = true; active -= 1 } unsub() }
            }
          },
        })
      }
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
    },
  })
  return { backEnd: () => wrap(getRuntime()), active: () => active }
}

interface Joined extends JoinedChannel {
  runtime: Runtime
  bridge: ChildProcess
  bridgeExit: Promise<number | null>
  /** What the server said it offers on this channel (its hello's features). */
  features: string[]
  /** Stop answering pings and stop sending, without closing anything. */
  freeze(): void
  close(): Promise<void>
}

/** Run the launcher as a joining app runs it over SSH, and join through it. */
function bridgeChannel(launcher: string): { channel: RuntimeChannel; child: ChildProcess; exit: Promise<number | null>; stderr: () => string; freeze(): void } {
  const child = spawn('sh', [launcher], { stdio: ['pipe', 'pipe', 'pipe'] })
  let frozen = false
  let stderr = ''
  child.stderr!.on('data', d => { stderr += String(d) })
  child.stdin!.on('error', () => {})
  const exit = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  const channel: RuntimeChannel = {
    write: line => { if (!frozen && child.stdin!.writable) child.stdin!.write(line) },
    onData: cb => { child.stdout!.on('data', chunk => { if (!frozen) cb(chunk) }) },
    onStderr: cb => { child.stderr!.on('data', cb) },
    onClose: cb => { child.once('close', code => cb({ code })) },
    kill: () => { child.stdin!.end(); child.kill('SIGTERM') },
  }
  return { channel, child, exit, stderr: () => stderr, freeze: () => { frozen = true } }
}

async function join(folder: string, name = 'the laptop', runtimeId = 'srv_joined'): Promise<Joined> {
  const bridge = bridgeChannel(path.join(pair.serveRoot, 'bridge'))
  const joined = await joinOverChannel(bridge.channel, { folder, screen: { name, kind: 'computer' }, runtimeId }, { timeoutMs: 10_000 })
  const rpc = new RuntimeRpcClient(line => joined.channel.write(line))
  joined.channel.onData(chunk => rpc.handleChunk(chunk))
  joined.channel.onClose(() => rpc.dispose())
  const hello = await rpc.ready
  const client: Joined = {
    ...joined,
    features: hello.features ?? [],
    runtime: new RemoteRuntime(runtimeId, rpc),
    bridge: bridge.child,
    bridgeExit: bridge.exit,
    freeze: bridge.freeze,
    async close() {
      rpc.dispose()
      joined.channel.kill()
      await bridge.exit
    },
  }
  clients.push(client)
  return client
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const until = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > until) throw new Error('timed out waiting')
    await new Promise(r => setTimeout(r, 25))
  }
}

async function fileHas(file: string, text: string): Promise<boolean> {
  try { return (await fs.readFile(file, 'utf8')).includes(text) } catch { return false }
}

beforeAll(async () => {
  if (posixOnly) return
  // The bundle lives UNDER the repo so the back end resolves node-pty and
  // @parcel/watcher from its node_modules, as daemon-subprocess.test.ts does.
  const buildDir = await fs.mkdtemp(path.join(process.cwd(), 'join-build-'))
  made.buildDir = buildDir
  const bundle = path.join(buildDir, 'runtime.cjs')
  await build({
    entryPoints: [path.resolve(__dirname, '../../runtime/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: bundle,
    external: ['fsevents', 'node-pty', '@parcel/watcher', 'electron', 'pdfjs-dist', 'file-type', 'tesseract.js'],
    logLevel: 'silent',
  })
  // Not under the system temp folder: the back end always allows that, and the
  // checks below need paths it allows only through a scope or a grant.
  const base = await fs.realpath(await fs.mkdtemp(path.join(process.cwd(), 'join-')))
  made.base = base
  const home = path.join(base, 'home')
  const folderA = path.join(home, 'project-a')
  const folderB = path.join(home, 'project-b')
  const outside = path.join(base, 'elsewhere')
  const lockedFolder = path.join(home, 'project-locked')
  for (const dir of [folderA, folderB, outside, lockedFolder]) await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(folderA, 'hello.ts'), 'export const x = 1\n')
  await fs.writeFile(path.join(folderB, 'notes.md'), '# b\n')
  await fs.writeFile(path.join(outside, 'granted.txt'), 'granted\n')
  const stubPiLog = path.join(base, 'stub-pi.log')
  const node = await installLayout(path.join(base, 'inst'), stubPiLog)

  // INV-13: the serve folder is a temporary one, set the way the app reads it.
  serveRoot = path.join(base, 'serve')
  vi.stubEnv('CATE_SERVE_ROOT', serveRoot)

  const manager = new RuntimeManager()
  made.manager = manager
  const transport = new LocalSubprocessTransport({ nodePath: node, bundlePath: bundle, root: home, id: 'local' })
  let launches = 0
  const launch = transport.launch.bind(transport)
  transport.launch = async () => { launches += 1; return launch() }
  await manager.connect('local', transport)
  const watches = countingWatches(() => manager.resolve('local'))

  const serverId = ensureServerId(serveRoot)
  const openedHere: string[] = []
  const trustedMade: string[] = []
  const screenCounts: number[] = []
  const server = createJoinServer({
    root: serveRoot,
    serverId,
    release: '9.9.9-test',
    socketPath: serveSocketPath(serverId),
    backEnd: watches.backEnd,
    backEndScope: 'local',
    backEndHello: () => manager.backEndHello('local'),
    bridgeProgram: { node: process.execPath, program: bundle },
    // The server app's part, as workspaceManager does it: the folder is allowed
    // in the back end under the server's own workspace scope; no window opens.
    async ensureWorkspace(folder) {
      if (openedHere.includes(folder)) return
      // As workspaceManager's refuseFolderHeldElsewhere does for a folder
      // another copy of the app holds.
      if (folder === lockedFolder) throw Object.assign(new Error('held by another copy'), { code: 'folder-locked' })
      await manager.resolve('local').addAllowedRoot(folder, `server-ws:${folder}`)
      openedHere.push(folder)
      // As workspaceManager tells the server's list of every workspace it opens (REQ-008 AC1).
      serverList.opened({ folder, name: path.basename(folder) })
    },
    onScreenCount: count => screenCounts.push(count),
    terminalCli: request => terminalCliFor ? terminalCliFor(request) : Promise.resolve(null),
    mayEndTerminal: id => mayEndTerminal(id),
    services: (screen: JoinedScreen) => servicesFor ? servicesFor(screen) : null as unknown as ScreenServices,
    sleepOffer: () => sleepOffer,
    serverWindowOpen: () => false,
    servingOn: () => switchOn,
    onServingOffRefused: () => { servingOffRefusals += 1 },
    liveness: { intervalMs: PING_MS, missLimit: MISSES },
    workspaceList: () => ({
      list: () => serverList.list(),
      remove: folder => serverList.remove(folder),
      made: folder => serverList.opened({ folder, name: path.basename(folder) }),
    }),
    trustMade: folder => { trustedMade.push(folder) },
  })
  made.server = server
  await server.start()

  pair = {
    base, home, folderA, folderB, outside, lockedFolder: await fs.realpath(lockedFolder), serveRoot, bundle, manager, transport, server, screenCounts, openedHere, trustedMade, stubPiLog, buildDir,
    launches: () => launches,
    backEndPid: () => (transport as unknown as { child: ChildProcess }).child.pid!,
    activeWatches: watches.active,
  }
  // Folder A is open on the server before anyone joins.
  openedHere.push(folderA)
  await manager.resolve('local').addAllowedRoot(folderA, `server-ws:${folderA}`)
}, 120_000)

// Vitest undoes environment stubs before each test (unstubEnvs), so the temporary serve
// folder set in beforeAll is set again for every test.
beforeEach(() => { if (serveRoot) vi.stubEnv('CATE_SERVE_ROOT', serveRoot) })

afterAll(async () => {
  for (const client of clients) await client.close().catch(() => {})
  await made.server?.stop()
  await made.manager?.disposeAll()
  vi.unstubAllEnvs()
  if (made.base) await rmTemp(made.base)
  if (made.buildDir) await rmTemp(made.buildDir)
}, 30_000)

describe.skipIf(posixOnly)('the join pair', () => {
  it('the socket is private and the serve folder says where it is (INV-06, INV-13)', async () => {
    const info = JSON.parse(await fs.readFile(path.join(pair.serveRoot, SERVE_INFO_FILE), 'utf8')) as ServeInfo
    expect(info).toMatchObject({ pid: process.pid, release: '9.9.9-test', contract: { oldest: 1, newest: 2 } })
    expect(statSync(info.socket).isSocket()).toBe(true)
    expect(statSync(info.socket).mode & 0o777).toBe(0o600)
    expect(statSync(path.dirname(info.socket)).mode & 0o777).toBe(0o700)
    expect(statSync(path.join(pair.serveRoot, 'bridge')).mode & 0o777).toBe(0o700)
    expect(info.socket.startsWith(pair.serveRoot) || info.socket.includes('-serve-')).toBe(true)
  })

  it('T-I-23.2.01 a client joins, lists files, opens a terminal and an agent process on the server\'s one back end; a second client shares it', async () => {
    const laptop = await join(pair.folderA)
    expect(laptop.fit).toStrictEqual({ kind: 'join' })
    expect(laptop.hello.serverId).toMatch(/^[0-9a-f]{20}$/)
    expect(laptop.folder).toBe(pair.folderA)

    // Lists files, in the back end's own scope (the joining app's runtime id).
    const listed = await laptop.runtime.file.readDir(pair.folderA)
    expect(listed.map(n => n.name)).toStrictEqual(['hello.ts'])

    // A terminal: its shell's parent is the server's back end.
    let output = ''
    const pty = await laptop.runtime.process.create(
      { cols: 80, rows: 24, cwd: pair.folderA, shell: '/bin/sh', scopeId: 'srv_joined' },
      (_id, data) => { output += data },
      () => {},
    )
    laptop.runtime.process.write(pty.id, 'echo PARENT=$PPID\n')
    await waitFor(() => output.includes(`PARENT=${pair.backEndPid()}`))

    // A chat's agent process runs on the same back end, started by the server
    // app's own chat driver (with the server's sign-ins, INV-04); the screen
    // can neither start one nor write to one.
    const lines: string[] = []
    const serverSide = pair.manager.resolve('local')
    await serverSide.agent.start({ id: 'agent-1', cwd: pair.folderA }, (_id, line) => lines.push(line), () => {})
    await waitFor(() => lines.some(line => line.includes('"ready"')))
    serverSide.agent.writeLine('agent-1', 'first turn')
    await waitFor(() => fileHas(pair.stubPiLog, 'first turn'))
    await expect(laptop.runtime.agent.start({ id: 'agent-from-screen', cwd: pair.folderA }, () => {}, () => {})).rejects.toThrow(/server's/)
    expect(() => laptop.runtime.agent.writeLine('agent-1', 'from the screen')).not.toThrow()
    await new Promise(r => setTimeout(r, 200))
    await expect(fileHas(pair.stubPiLog, 'agent-from-screen')).resolves.toBe(false)
    await expect(fileHas(pair.stubPiLog, 'from the screen')).resolves.toBe(false)

    // One back end for the folder (AC1, INV-01): launched once, the bridge isn't one.
    expect(pair.launches()).toBe(1)
    expect(laptop.bridge.pid).not.toBe(pair.backEndPid())

    // A second client (AC3) uses the same back end: it sees the first one's terminal.
    const second = await join(pair.folderA, 'the phone')
    expect(second.screenId).not.toBe(laptop.screenId)
    await expect(second.runtime.process.getCwd(pty.id)).resolves.toBe(pair.folderA)
    second.runtime.process.write(pty.id, 'echo FROM-SECOND\n')
    await waitFor(() => output.includes('FROM-SECOND'))
    expect(pair.launches()).toBe(1)
    expect(pair.server.screens().map(s => s.name).sort()).toStrictEqual(['the laptop', 'the phone'])

    await second.close()
    await laptop.close()
    await waitFor(() => pair.server.screens().length === 0)
  }, 60_000)

  it('T-I-23.2.01 screens are kept apart: window grants and workspace scopes of one screen don\'t reach another', async () => {
    const one = await join(pair.folderA, 'one')
    const two = await join(pair.folderA, 'two')
    const granted = path.join(pair.outside, 'granted.txt')
    await one.runtime.grantFileAccess(granted, 3)
    await expect(one.runtime.file.readFile(granted, { ownerWindowId: 3 })).resolves.toBe('granted\n')
    // The same window number on the other screen holds no grant.
    await expect(two.runtime.file.readFile(granted, { ownerWindowId: 3 })).rejects.toThrow()
    // A workspace scope named the same on both screens is two scopes.
    await one.runtime.addAllowedRoot(pair.outside, 'ws-same-name')
    expect((await one.runtime.file.readDir(pair.outside, { scopeId: 'ws-same-name' })).map(n => n.name)).toStrictEqual(['granted.txt'])
    await expect(two.runtime.file.readDir(pair.outside, { scopeId: 'ws-same-name' })).rejects.toThrow()
    // A window id the adapter can't place is refused.
    await expect(one.runtime.file.readFile(granted, { ownerWindowId: SCREEN_WINDOW_SPAN })).rejects.toThrow()

    // The screen leaves: its grant and its root go with it.
    await one.close()
    const again = await join(pair.folderA, 'one again')
    await expect(again.runtime.file.readFile(granted, { ownerWindowId: 3 })).rejects.toThrow()
    await expect(again.runtime.file.readDir(pair.outside, { scopeId: 'ws-same-name' })).rejects.toThrow()
    await again.close()
    await two.close()
  }, 60_000)

  it('T-I-23.2.02 a folder not open on the server: the join opens it there, with no window', async () => {
    expect(pair.openedHere).not.toContain(pair.folderB)
    const laptop = await join(pair.folderB)
    // Opened through the server app's own windowless open (ensureWorkspace;
    // workspaceManager.joinedFolder.test.ts shows it opens no window).
    expect(pair.openedHere).toContain(pair.folderB)
    expect((await laptop.runtime.file.readDir(pair.folderB)).map(n => n.name)).toStrictEqual(['notes.md'])
    expect(pair.launches()).toBe(1)
    await laptop.close()
  }, 30_000)

  it('T-I-23.2.03 drop and rejoin: the same back end, nothing restarted, the terminal and agent still alive', async () => {
    const first = await join(pair.folderA)
    const pidBefore = pair.backEndPid()
    const pty = await first.runtime.process.create({ cols: 80, rows: 24, cwd: pair.folderA, shell: '/bin/sh', scopeId: 'srv_joined' }, () => {}, () => {})
    // The chat's agent process, as the server app's chat driver starts it.
    await pair.manager.resolve('local').agent.start({ id: 'agent-rejoin', cwd: pair.folderA }, () => {}, () => {})
    const joinedBefore = pair.server.screens().length

    // The channel drops (the bridge dies, as when SSH goes).
    first.bridge.kill('SIGKILL')
    await waitFor(() => pair.server.screens().every(s => s.screenId !== first.screenId))
    // The app is told the screen left.
    expect(pair.screenCounts.at(-1)).toBe(joinedBefore - 1)

    const back = await join(pair.folderA)
    expect(back.screenId).not.toBe(first.screenId)
    expect(back.hello.serverId).toBe(first.hello.serverId)
    expect(pair.backEndPid()).toBe(pidBefore)
    expect(pair.launches()).toBe(1)

    // The terminal kept running: it still takes input and acts on it.
    const marker = path.join(pair.base, 'terminal-alive.txt')
    back.runtime.process.write(pty.id, `echo alive > '${marker}'\n`)
    await waitFor(() => fileHas(marker, 'alive'))
    // The agent process too.
    pair.manager.resolve('local').agent.writeLine('agent-rejoin', 'after the drop')
    await waitFor(() => fileHas(pair.stubPiLog, 'after the drop'))
    await back.close()
  }, 60_000)

  it('T-I-23.2.10 a terminal a joined screen started, after the screen left: the server\'s own typing (as the windowless agent commands do) reaches its shell, and stopping it ends it (GAP-017)', async () => {
    const laptop = await join(pair.folderA)
    const pty = await laptop.runtime.process.create(
      { cols: 80, rows: 24, cwd: pair.folderA, shell: '/bin/sh', scopeId: 'srv_joined', panelId: 'term-from-laptop' },
      () => {}, () => {},
    )
    await laptop.close()
    await waitFor(() => pair.server.screens().length === 0)
    // What the windowless model finds for the panel, and how it types into it: the real shell, no stub.
    const held = terminalHub.find({ folder: pair.folderA, panelId: 'term-from-laptop' })
    expect(held?.id).toBe(pty.id)
    const marker = path.join(pair.base, 'typed-windowless.txt')
    expect(terminalHub.write(pty.id, `echo typed > '${marker}'\n`)).toBe(true)
    await waitFor(() => fileHas(marker, 'typed'))
    await waitFor(() => held!.output.buffer.text().includes('typed'))
    // Stopped by the agent's close: the shell ends and the terminal is gone from the workspace.
    expect(terminalHub.kill(pty.id)).toBe(true)
    expect(terminalHub.find({ folder: pair.folderA, panelId: 'term-from-laptop' })).toBeNull()
    expect(terminalHub.write(pty.id, 'echo again\n')).toBe(false)
    // A terminal nobody gave a way in (none placed): nothing reaches it, and it says so.
    expect(terminalHub.write('no-such-terminal', 'x')).toBe(false)
  }, 60_000)

  // Always-On Server T-I-23.2.25 (REQ-026 AC5, GAP-032): a terminal a screen starts gets
  // the CLI the SERVER app issues (its endpoint, token, session and credential; here a
  // stand-in for ipc/terminal.ts `screenTerminalCli`, tested in terminal.test.ts), never
  // the screen's; with the server's terminal agents off it gets none, whatever the screen
  // sends. Read in the real shell on the server's back end.
  describe('a screen\'s terminal and the server\'s CLI', () => {
    const FORGED = { [ENV_NAMES.API]: 'http://127.0.0.1:4100', [ENV_NAMES.TOKEN]: 'laptop-token', [ENV_NAMES.ACTOR_TOKEN]: 'laptop-agent', [ENV_NAMES.CLI_SESSION_ID]: 'laptop-session' }
    const SHOW = "printf 'CLI[%s|%s|%s|%s]\\n' " + [ENV_NAMES.API, ENV_NAMES.TOKEN, ENV_NAMES.CLI_SESSION_ID, ENV_NAMES.ACTOR_TOKEN].map(name => `"$${name}"`).join(' ') + '\n'
    afterEach(() => { terminalCliFor = undefined; mayEndTerminal = () => true })

    async function shell(laptop: Joined, panelId: string, extra: Record<string, unknown> = {}) {
      let output = ''
      const pty = await laptop.runtime.process.create(
        { cols: 200, rows: 24, cwd: pair.folderA, shell: '/bin/sh', scopeId: 'srv_joined', panelId, env: { ...FORGED, EDITOR: 'vim' }, ...extra } as never,
        (_id, data) => { output += data },
        () => {},
      )
      return { pty, output: () => output }
    }

    it('T-I-23.2.25 the server allows terminal agents: the shell has the server\'s endpoint, token, session and credential, not the screen\'s; the server\'s capabilities may keep it from being ended; its session ends with the shell', async () => {
      const requests: unknown[] = []
      const started: string[] = []
      const ended: string[] = []
      terminalCliFor = async request => {
        requests.push(request)
        return {
          env: { [ENV_NAMES.API]: 'http://127.0.0.1:7777', [ENV_NAMES.TOKEN]: 'server-token', [ENV_NAMES.CLI_SESSION_ID]: 'server-session', [ENV_NAMES.ACTOR_TOKEN]: 'server-credential' },
          started: id => { started.push(id) },
          ended: id => { ended.push(id ?? '') },
        }
      }
      const laptop = await join(pair.folderA)
      const { pty, output } = await shell(laptop, 'term-cli', { codingAgentId: 'codex' })
      expect(requests).toStrictEqual([{ folder: pair.folderA, panelId: 'term-cli', codingAgentId: 'codex' }])
      expect(started).toStrictEqual([pty.id])
      laptop.runtime.process.write(pty.id, SHOW)
      await waitFor(() => output().includes('CLI[http')).catch(error => { throw new Error(`${JSON.stringify(output())} ${error}`) })
      expect(output()).toContain('CLI[http://127.0.0.1:7777|server-token|server-session|server-credential]')
      expect(output()).not.toContain('laptop-')

      // The server's capabilities refuse: the screen's close ends nothing.
      mayEndTerminal = () => false
      laptop.runtime.process.kill(pty.id)
      // (The screen stops following a terminal it closes, so the shell is asked on the server.)
      const marker = path.join(pair.base, 'still-here.txt')
      expect(terminalHub.write(pty.id, `echo still > '${marker}'\n`)).toBe(true)
      await waitFor(() => fileHas(marker, 'still'))
      expect(ended).toStrictEqual([])
      // Allowed: the shell ends, and with it the server's session for it.
      mayEndTerminal = () => true
      laptop.runtime.process.kill(pty.id)
      await waitFor(() => ended.length === 1)
      expect(ended).toStrictEqual([pty.id])
      await laptop.close()
      await waitFor(() => pair.server.screens().length === 0)
    }, 60_000)

    it('T-I-23.2.25 the attack case: the server\'s terminal agents are off (it issues nothing) and the screen sends its own CLI: the shell has none of it', async () => {
      terminalCliFor = async () => null
      const laptop = await join(pair.folderA)
      const { pty, output } = await shell(laptop, 'term-no-cli')
      laptop.runtime.process.write(pty.id, SHOW)
      await waitFor(() => output().includes('CLI[|')).catch(error => { throw new Error(`${JSON.stringify(output())} ${error}`) })
      expect(output()).toContain('CLI[|||]')
      expect(output()).not.toContain('laptop-')
      laptop.runtime.process.kill(pty.id)
      await laptop.close()
      await waitFor(() => pair.server.screens().length === 0)
    }, 60_000)
  })

  it('T-U-23.2.08 a joined screen never writes the layout or session file through the back end; its other files are written as sent', async () => {
    const laptop = await join(pair.folderA)
    const dir = path.join(pair.folderA, PROJECT_DIR)
    await laptop.runtime.file.mkdir(dir)
    await expect(laptop.runtime.file.writeFile(path.join(dir, 'workspace.json'), '{"version":1,"name":"x","color":""}')).rejects.toThrow()
    await expect(laptop.runtime.file.writeFile(path.join(dir, 'session.json'), '{}')).rejects.toThrow()
    expect(existsSync(path.join(dir, 'workspace.json'))).toBe(false)
    expect(existsSync(path.join(dir, 'session.json'))).toBe(false)
    await laptop.runtime.file.writeFile(path.join(dir, 'notes.json'), '{}')
    await expect(fs.readFile(path.join(dir, 'notes.json'), 'utf8')).resolves.toBe('{}')
    await laptop.close()
    await fs.rm(dir, { recursive: true, force: true })
  }, 30_000)

  it('T-I-23.2.19 a frozen client is marked gone within three missed pings; its watches are released, its bridge ends, work goes on; a rejoin is fresh', async () => {
    const frozen = await join(pair.folderA, 'frozen laptop')
    const pty = await frozen.runtime.process.create({ cols: 80, rows: 24, cwd: pair.folderA, shell: '/bin/sh', scopeId: 'srv_joined' }, () => {}, () => {})
    const events: string[] = []
    const watchesBefore = pair.activeWatches()
    const stopWatch = frozen.runtime.file.watch(pair.folderA, changed => events.push(changed))
    await waitFor(() => pair.activeWatches() === watchesBefore + 1)

    const frozeAt = Date.now()
    frozen.freeze()
    await waitFor(() => pair.server.screens().every(s => s.screenId !== frozen.screenId), 60_000)
    const tookMs = Date.now() - frozeAt
    // Within (MISSES + 1) intervals, as 60 s is for 15 s pings; generous for a busy machine.
    expect(tookMs).toBeLessThan((MISSES + 1) * PING_MS + 2_000)

    // Its subscriptions are released; its bridge has ended.
    await waitFor(() => pair.activeWatches() === watchesBefore)
    await expect(frozen.bridgeExit).resolves.toBe(BRIDGE_EXIT.ended)
    stopWatch()

    // Work continues: the terminal it opened is still there.
    const back = await join(pair.folderA, 'frozen laptop')
    expect(back.screenId).not.toBe(frozen.screenId)
    const marker = path.join(pair.base, 'frozen-terminal.txt')
    back.runtime.process.write(pty.id, `echo still > '${marker}'\n`)
    await waitFor(() => fileHas(marker, 'still'))
    expect(pair.launches()).toBe(1)
    await back.close()
  }, 60_000)

  // Always-On Server Fixes (sub-phase 3) REQ-012 with S2 REQ-020 AC2, GAP-028. Test Plan:
  // always-on-server-fixes §4.6.2
  it('T-I-23.3.26 a joined screen\'s watch of the folder hears a file written, saved over and removed on the server\'s disk, by its path there', async () => {
    const laptop = await join(pair.folderA, 'watching laptop')
    const events: Array<{ changed: string; type: string }> = []
    const watchesBefore = pair.activeWatches()
    const stopWatch = laptop.runtime.file.watch(pair.folderA, (changed, type) => events.push({ changed, type }))
    await waitFor(() => pair.activeWatches() === watchesBefore + 1)
    const file = path.join(pair.folderA, 'made up notes.md')
    const heard = (type: string) => events.some(event => event.changed === file && event.type === type)

    // Written on the server (the watcher can miss a change made while it starts: write until heard).
    await waitFor(async () => { await fs.writeFile(file, '# made up\n'); return heard('create') || heard('update') })
    events.length = 0
    await fs.writeFile(file, '# made up\n\nsaved again on the server\n')
    await waitFor(() => heard('update'))
    await fs.rm(file)
    await waitFor(() => heard('delete'))
    expect(events.every(event => event.changed.startsWith(pair.folderA + path.sep))).toBe(true)

    stopWatch()
    await waitFor(() => pair.activeWatches() === watchesBefore)
    await laptop.close()
  }, 30_000)

  it('T-U-23.2.13 a join tells the server app (its window shut here); nothing about the sleep offer crosses to the joining screen (REQ-011 AC5)', async () => {
    sleepOffer.joins = []
    const bridge = bridgeChannel(path.join(pair.serveRoot, 'bridge'))
    let raw = ''
    bridge.channel.onData(chunk => { raw += String(chunk) })
    const joined = await joinOverChannel(bridge.channel, { folder: pair.folderA, screen: { name: 'the laptop', kind: 'computer' } }, { timeoutMs: 10_000 })
    await waitFor(() => sleepOffer.joins.length === 1)
    expect(sleepOffer.joins).toStrictEqual([false])
    await new Promise(r => setTimeout(r, 300))
    expect(raw).toContain('join-ok')
    expect(raw).not.toMatch(/sleep/i)
    expect(joined.hello.features).not.toContain('sleep-offer')
    joined.channel.kill()
    await bridge.exit
  }, 30_000)

  it('T-I-23.2.30 a folder another copy holds on the server: the join is refused as folder-locked and nothing is opened or started (REQ-001 AC2)', async () => {
    const before = [...pair.openedHere]
    const launches = pair.launches()
    const locked = bridgeChannel(path.join(pair.serveRoot, 'bridge'))
    const refused = await joinOverChannel(locked.channel, { folder: pair.lockedFolder, screen: { name: 'x', kind: 'computer' } }).catch(e => e)
    expect(refused).toBeInstanceOf(JoinFailure)
    expect((refused as JoinFailure).reason).toBe('folder-locked')
    await locked.exit
    expect(pair.openedHere).toStrictEqual(before)
    expect(pair.server.screens()).toStrictEqual([])
    expect(pair.launches()).toBe(launches)
  }, 30_000)

  it('T-I-23.2.14 the server\'s services fail to start for a screen: the join is refused as unavailable, nothing joins, and the next join works (INV-04)', async () => {
    const launches = pair.launches()
    servicesFor = () => { throw new Error('services broke') }
    try {
      const broken = bridgeChannel(path.join(pair.serveRoot, 'bridge'))
      const refused = await joinOverChannel(broken.channel, { folder: pair.folderA, screen: { name: 'x', kind: 'computer' } }, { timeoutMs: 10_000 }).catch(e => e)
      expect(refused).toBeInstanceOf(JoinFailure)
      expect((refused as JoinFailure).reason).toBe('unavailable')
      await broken.exit
      expect(pair.server.screens()).toStrictEqual([])
      expect(pair.launches()).toBe(launches)
    } finally { servicesFor = undefined }
    const fine = await join(pair.folderA)
    expect(fine.fit).toStrictEqual({ kind: 'join' })
    await fine.close()
  }, 30_000)

  it('REQ-007 AC3 a joined screen gets a copy of each coding-agent run of its workspace (the ones there when it joins, then each change), and its run card\'s choice reaches the server\'s main', async () => {
    const run = (id: string, more: Partial<CodingAgentRun> = {}): CodingAgentRun =>
      ({ id, agentId: 'claude-code', panelId: `panel-${id}`, ownerPanelId: 'owner', prompt: 'Write the report', createdAt: 1, background: true, ...more })
    const listeners = new Set<Parameters<ServedCodingAgents['subscribe']>[0]>()
    const calls: unknown[][] = []
    const agents: ServedCodingAgents = {
      runs: async workspaceId => workspaceId === 'server-ws' ? [{ run: run('r1'), status: 'working' }] : [],
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
      call: async (...args) => { calls.push(args); return { ok: true, result: null } },
    }
    const changed = (workspaceId: string, changedRun: CodingAgentRun) => { for (const listener of listeners) listener(workspaceId, changedRun, 'ready') }
    servicesFor = screen => createScreenServices(screen, { chats: {} as Parameters<typeof createScreenServices>[1]['chats'],
      workspaceFor: async () => ({ id: 'server-ws', rootPath: screen.folder }), codingAgents: agents })
    let laptop: Joined | undefined
    try {
      laptop = await join(pair.folderA)
      const events: ServeEvent[] = []
      const stop = await laptop.runtime.serve!.subscribe(event => { if (event.channel === CODING_AGENT_RUN_CHANGED) events.push(event) })
      // The run already there when the screen joined.
      await waitFor(() => events.length === 1)
      expect(events[0].args).toStrictEqual([run('r1'), 'working'])
      // A change of it; another workspace's run is not this screen's.
      changed('other-ws', run('r9'))
      changed('server-ws', run('r1', { endedAt: 5, exitCode: 0 }))
      await waitFor(() => events.length === 2)
      expect(events[1].args).toStrictEqual([run('r1', { endedAt: 5, exitCode: 0 }), 'ready'])
      // Keep, on the run's card at the screen: answered by the server's main, in its own workspace id.
      await expect(laptop.runtime.serve!.call('codingAgent', 'call', ['panel-r1', 'kept', {}])).resolves.toStrictEqual({ ok: true, value: { ok: true, result: null } })
      expect(calls).toStrictEqual([['server-ws', 'panel-r1', 'kept', {}]])
      // A call with no run card's panel named is refused before main.
      expect(((await laptop.runtime.serve!.call('codingAgent', 'call', [undefined, 'kept'])) as ServeAnswer).ok).toBe(false)
      expect(calls).toHaveLength(1)
      stop()
      await laptop.close()
      laptop = undefined
      // The screen is gone: it no longer follows the runs.
      await waitFor(() => listeners.size === 0)
      expect(events.filter(event => (event.args[0] as CodingAgentRun).id === 'r9')).toStrictEqual([])
    } finally {
      servicesFor = undefined
      await laptop?.close()
    }
  }, 30_000)

  it('T-I-23.2.22 two screens: open, move, resize and close on one shows on the other, numbered; the layout file is the server\'s write; a screen that dropped catches up from the snapshot', async () => {
    const dir = path.join(pair.folderA, PROJECT_DIR)
    const file = path.join(dir, 'workspace.json')
    await fs.mkdir(dir, { recursive: true })
    const start: ProjectWorkspaceFile = { version: 1, name: 'project-a', color: '', panels: { canvas: { type: 'canvas', title: 'Canvas' } },
      canvases: { canvas: { id: 'canvas', zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, canvasNodes: {} } } }
    await fs.writeFile(file, JSON.stringify(start))
    // The server app's model, its store the folder's layout file (projectWorkspaceStore's queue in the app).
    let queue: Promise<unknown> = Promise.resolve()
    let serverWrites = 0
    const model = createLayoutModel({ update: (folder, change) => (queue = queue.then(async () => {
      const current = JSON.parse(await fs.readFile(path.join(folder, PROJECT_DIR, 'workspace.json'), 'utf8')) as ProjectWorkspaceFile
      const next = change(current)
      if (next) { serverWrites += 1; await fs.writeFile(path.join(folder, PROJECT_DIR, 'workspace.json'), JSON.stringify(next)) }
    })) })
    const held: string[] = []
    servicesFor = screen => createScreenServices(screen, { chats: {} as Parameters<typeof createScreenServices>[1]['chats'],
      workspaceFor: async () => ({ id: 'server-ws', rootPath: screen.folder }), layout: model, holdLayoutLive: root => { held.push(root) } })
    const layoutEvents = (client: Joined) => {
      const seen: Array<{ seq: number; intents: LayoutIntent[]; origin: string }> = []
      const stop = client.runtime.serve!.subscribe(event => { if (event.channel === LIVE_LAYOUT_CHANGED) seen.push(event.args[0] as never) })
      return { seen, stop }
    }
    const opened: CanvasNodeState = { id: 'n1', origin: { x: 40, y: 40 }, size: { width: 400, height: 300 }, zOrder: 0, creationIndex: 0, dockLayout: { type: 'tabs', id: 't', panelIds: ['ed'], activeIndex: 0 } }
    const onDisk = async () => JSON.parse(await fs.readFile(file, 'utf8')) as ProjectWorkspaceFile
    let laptop: Joined | undefined
    let desk: Joined | undefined
    try {
      laptop = await join(pair.folderA, 'the laptop')
      desk = await join(pair.folderA, 'the desk')
      expect(laptop.features).toContain(SERVE_LAYOUT_FEATURE)
      const onLaptop = layoutEvents(laptop)
      const onDesk = layoutEvents(desk)
      await onLaptop.stop
      await onDesk.stop
      // Open, on the laptop.
      const apply = (client: Joined, intents: LayoutIntent[]) => client.runtime.serve!.call('layout', 'apply', [intents, 'view-1'])
      await expect(apply(laptop, [{ op: 'panel.put', panelId: 'ed', ref: { type: 'editor', title: 'notes.md', filePath: 'notes.md' } }, { op: 'node.put', canvasId: 'canvas', node: opened }])).resolves
        .toStrictEqual({ ok: true, value: 1 })
      await waitFor(() => onDesk.seen.length === 1)
      expect(onDesk.seen[0]).toMatchObject({ seq: 1, origin: expect.stringMatching(/^screen:.*:view-1$/) })
      expect(onDesk.seen[0].intents.map(intent => intent.op)).toStrictEqual(['panel.put', 'node.put'])
      // Move and resize, on the desk; the laptop sees it.
      await apply(desk, [{ op: 'node.put', canvasId: 'canvas', node: { ...opened, origin: { x: 500, y: 60 }, size: { width: 640, height: 480 } } }])
      await waitFor(() => onLaptop.seen.length === 2)
      expect(onLaptop.seen[1].intents).toStrictEqual([{ op: 'node.put', canvasId: 'canvas', node: { ...opened, origin: { x: 500, y: 60 }, size: { width: 640, height: 480 } } }])
      expect((await onDisk()).canvases!.canvas.canvasNodes.n1.size).toStrictEqual({ width: 640, height: 480 })
      // A malformed intent is refused and nothing is written.
      const writes = serverWrites
      expect(((await laptop.runtime.serve!.call('layout', 'apply', [[{ op: 'node.put', canvasId: 'canvas' }], 'view-1'])) as ServeAnswer).ok).toBe(false)
      expect(serverWrites).toBe(writes)
      // The desk drops; meanwhile the laptop closes the panel.
      await desk.close()
      desk = undefined
      await apply(laptop, [{ op: 'node.remove', canvasId: 'canvas', nodeId: 'n1' }, { op: 'panel.remove', panelId: 'ed' }])
      // Back: the snapshot has the close, numbered after what it saw; the next change follows it.
      desk = await join(pair.folderA, 'the desk')
      const snap = await desk.runtime.serve!.call('layout', 'snapshot', []) as ServeAnswer & { value: { layout: ProjectWorkspaceFile; seq: number } }
      expect(snap.value.seq).toBe(3)
      expect(snap.value.layout.panels).not.toHaveProperty('ed')
      expect(snap.value.layout.canvases!.canvas.canvasNodes).toStrictEqual({})
      const again = layoutEvents(desk)
      await again.stop
      await apply(laptop, [{ op: 'meta.set', name: 'renamed', color: '' }])
      await waitFor(() => again.seen.length === 1)
      expect(again.seen[0].seq).toBe(4)
      // Every write was the server's model's; the screens wrote no file; the folder is held live.
      expect(serverWrites).toBe(4)
      expect((await onDisk()).name).toBe('renamed')
      expect(existsSync(path.join(dir, 'session.json'))).toBe(false)
      expect(held).toContain(pair.folderA)
    } finally {
      servicesFor = undefined
      await laptop?.close()
      await desk?.close()
      await fs.rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('T-I-23.2.22 a folder nothing is saved for and no server window shows: the screen is told to give its layout, which is saved once; with a server window showing it, the screen waits', async () => {
    const dir = path.join(pair.folderA, PROJECT_DIR)
    const file = path.join(dir, 'workspace.json')
    await fs.rm(dir, { recursive: true, force: true })
    let queue: Promise<unknown> = Promise.resolve()
    const model = createLayoutModel({ update: (folder, change) => (queue = queue.then(async () => {
      const at = path.join(folder, PROJECT_DIR, 'workspace.json')
      const current = existsSync(at) ? JSON.parse(await fs.readFile(at, 'utf8')) as ProjectWorkspaceFile : null
      const next = change(current)
      if (next) { await fs.mkdir(path.dirname(at), { recursive: true }); await fs.writeFile(at, JSON.stringify(next)) }
    })) })
    let windowShows = false
    servicesFor = screen => createScreenServices(screen, { chats: {} as Parameters<typeof createScreenServices>[1]['chats'],
      workspaceFor: async () => ({ id: 'server-ws', rootPath: screen.folder }), layout: model, holdLayoutLive: () => {}, windowShowsFolder: () => windowShows })
    const mine: ProjectWorkspaceFile = { version: 1, name: 'project-a', color: '', panels: { canvas: { type: 'canvas', title: 'Canvas' }, ed: { type: 'editor', title: 'notes.md', filePath: 'notes.md' } },
      canvases: { canvas: { id: 'canvas', zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, canvasNodes: {} } } }
    let laptop: Joined | undefined
    let desk: Joined | undefined
    try {
      laptop = await join(pair.folderA, 'the laptop')
      desk = await join(pair.folderA, 'the desk')
      const snapshot = async (client: Joined) => (await client.runtime.serve!.call('layout', 'snapshot', []) as ServeAnswer & { value: { layout: unknown; seq: number; seedHere?: boolean } }).value
      // A server window shows the folder: it gives the layout; the screen waits.
      windowShows = true
      await expect(snapshot(laptop)).resolves.toStrictEqual({ layout: null, seq: 0 })
      // None does (a server with no window, or its window on another folder): the screen gives it.
      windowShows = false
      await expect(snapshot(laptop)).resolves.toStrictEqual({ layout: null, seq: 0, seedHere: true })
      const give = (client: Joined, layout: ProjectWorkspaceFile) => client.runtime.serve!.call('layout', 'apply', [diffLayouts(null, layout), 'view-1', true])
      await expect(give(laptop, mine)).resolves.toStrictEqual({ ok: true, value: 1 })
      // A second screen giving its own at the same time is refused: one layout, never two merged.
      await expect(give(desk, { ...mine, panels: { other: { type: 'canvas', title: 'Other' } } })).resolves.toStrictEqual({ ok: true, value: null })
      const saved = JSON.parse(await fs.readFile(file, 'utf8')) as ProjectWorkspaceFile
      expect(Object.keys(saved.panels!).sort()).toStrictEqual(['canvas', 'ed'])
      await expect(snapshot(desk)).resolves.toMatchObject({ seq: 1, layout: { panels: { ed: { title: 'notes.md' } } } })
      expect((await snapshot(desk)).seedHere).toBeUndefined()
    } finally {
      servicesFor = undefined
      await laptop?.close()
      await desk?.close()
      await fs.rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('T-U-007 a repair the server makes reaches the screen that caused it, whether it asked first or listened first (REQ-016)', async () => {
    const dir = path.join(pair.folderA, PROJECT_DIR)
    await fs.mkdir(dir, { recursive: true })
    const at = (id: string): CanvasNodeState => ({ id, origin: { x: 40, y: 40 }, size: { width: 400, height: 300 }, zOrder: 0, creationIndex: 0, dockLayout: { type: 'tabs', id: `t-${id}`, panelIds: [id], activeIndex: 0 } })
    // Two windows saved on top of each other: the model repairs them when it first takes the layout.
    const start: ProjectWorkspaceFile = { version: 1, name: 'project-a', color: '',
      panels: { canvas: { type: 'canvas', title: 'Canvas' }, a: { type: 'editor', title: 'a.md' }, b: { type: 'editor', title: 'b.md' } },
      canvases: { canvas: { id: 'canvas', zoomLevel: 1, viewportOffset: { x: 0, y: 0 }, canvasNodes: { a: at('a'), b: at('b') } } } }
    /** A fresh server: its model and a hold that behaves like the app's (the first hold takes the layout). */
    const serve = async () => {
      await fs.writeFile(path.join(dir, 'workspace.json'), JSON.stringify(start))
      let queue: Promise<unknown> = Promise.resolve()
      const model = createLayoutModel({ update: (folder, change) => (queue = queue.then(async () => {
        const file = path.join(folder, PROJECT_DIR, 'workspace.json')
        const next = change(JSON.parse(await fs.readFile(file, 'utf8')) as ProjectWorkspaceFile)
        if (next) await fs.writeFile(file, JSON.stringify(next))
      })) })
      const held = new Set<string>()
      servicesFor = screen => createScreenServices(screen, { chats: {} as Parameters<typeof createScreenServices>[1]['chats'],
        workspaceFor: async () => ({ id: 'server-ws', rootPath: screen.folder }), layout: model,
        holdLayoutLive: root => { if (held.has(root)) return undefined; held.add(root); return model.snapshot(root) } })
    }
    type Asked = ServeAnswer & { value: { layout: ProjectWorkspaceFile; seq: number; repaired?: boolean } }
    const listen = (client: Joined) => {
      const seen: Array<{ seq: number; origin: string }> = []
      const stop = client.runtime.serve!.subscribe(event => { if (event.channel === LIVE_LAYOUT_CHANGED) seen.push(event.args[0] as never) })
      return { seen, stop }
    }
    let laptop: Joined | undefined
    let desk: Joined | undefined
    try {
      // Asked first: the ask makes the folder live, its hold repairs, and the answer says so.
      await serve()
      desk = await join(pair.folderA, 'the desk')
      const asked = await desk.runtime.serve!.call('layout', 'snapshot', []) as Asked
      expect(asked.value).toMatchObject({ seq: 1, repaired: true })
      const nodes = asked.value.layout.canvases!.canvas.canvasNodes
      expect(nodes.a.origin).not.toStrictEqual(nodes.b.origin)
      // A later ask, by any screen, is not told of it again.
      expect(((await desk.runtime.serve!.call('layout', 'snapshot', [])) as Asked).value.repaired).toBeUndefined()
      await desk.close()
      desk = undefined
      // Listened first: listening makes the folder live, its hold repairs, and the change is a repair.
      await serve()
      laptop = await join(pair.folderA, 'the laptop')
      const onLaptop = listen(laptop)
      await onLaptop.stop
      await waitFor(() => onLaptop.seen.length === 1)
      expect(onLaptop.seen[0]).toMatchObject({ seq: 1, origin: REPAIR_ORIGIN })
      expect(((await laptop.runtime.serve!.call('layout', 'snapshot', [])) as Asked).value).toMatchObject({ seq: 1 })
      expect(((await laptop.runtime.serve!.call('layout', 'snapshot', [])) as Asked).value.repaired).toBeUndefined()
    } finally {
      servicesFor = undefined
      await laptop?.close()
      await desk?.close()
      await fs.rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('T-I-23.2.50 the Spawn workers dialog through the join pair: the hello offers `serve.spawn`; the request starts the server\'s workers in its own workspace; the screen not in control is refused', async () => {
    const control = createWorkspaceControl({ serverShows: () => false, serverName: () => 'home-mac' })
    const started: Array<{ workspaceId: string; request: unknown }> = []
    servicesFor = screen => createScreenServices(screen, { chats: { callerForPanel: () => undefined } as unknown as Parameters<typeof createScreenServices>[1]['chats'],
      workspaceFor: async () => ({ id: 'server-ws', rootPath: screen.folder }), control,
      spawn: {
        options: async () => ({ roles: [{ name: 'researcher', description: 'Reads' }], models: [] }),
        start: async (workspaceId, request) => { started.push({ workspaceId, request }); return { ok: true, workers: [{ actorId: 'agent:server-1', panelId: 'panel-w', displayName: 'researcher 1' }] } },
      } })
    const request = { workspaceId: 'laptop-ws', panelId: 'panel-1', count: 1, spec: { role: 'researcher', goal: 'Read the notes', task: 'Read them' } }
    let laptop: Joined | undefined
    let desk: Joined | undefined
    try {
      laptop = await join(pair.folderA, 'the laptop')
      expect(laptop.features).toContain(SERVE_SPAWN_FEATURE)
      await expect(laptop.runtime.serve!.call('spawn', 'options', [])).resolves.toStrictEqual({ ok: true, value: { roles: [{ name: 'researcher', description: 'Reads' }], models: [] } })
      await expect(laptop.runtime.serve!.call('spawn', 'start', [request])).resolves.toStrictEqual({ ok: true, value: { ok: true, workers: [{ actorId: 'agent:server-1', panelId: 'panel-w', displayName: 'researcher 1' }] } })
      expect(started).toStrictEqual([{ workspaceId: 'server-ws', request: { ...request, workspaceId: 'server-ws' } }])
      // The desk joins and takes control (rule 1): the laptop's request is refused, nothing starts.
      desk = await join(pair.folderA, 'the desk')
      await expect(laptop.runtime.serve!.call('spawn', 'start', [request])).resolves.toMatchObject({ ok: false, error: { code: 'not-in-control' } })
      expect(started).toHaveLength(1)
    } finally {
      servicesFor = undefined
      await laptop?.close()
      await desk?.close()
    }
  }, 60_000)

  it('a live client answering pings is not marked gone', async () => {
    const laptop = await join(pair.folderA)
    await new Promise(r => setTimeout(r, (MISSES + 3) * PING_MS))
    expect(pair.server.screens().map(s => s.screenId)).toContain(laptop.screenId)
    await laptop.close()
  }, 30_000)

  it('refusals: a folder that isn\'t there, and a contract that doesn\'t overlap; nothing is started', async () => {
    const missing = bridgeChannel(path.join(pair.serveRoot, 'bridge'))
    const refused = await joinOverChannel(missing.channel, { folder: path.join(pair.home, 'nope'), screen: { name: 'x', kind: 'computer' } }).catch(e => e)
    expect(refused).toBeInstanceOf(JoinFailure)
    expect((refused as JoinFailure).reason).toBe('folder')
    await missing.exit

    const old = bridgeChannel(path.join(pair.serveRoot, 'bridge'))
    const tooOld = await joinOverChannel(old.channel, { folder: pair.folderA, screen: { name: 'x', kind: 'computer' } }, {
      own: { range: { oldest: 5, newest: 6 }, required: ['backend'] },
    }).catch(e => e)
    expect((tooOld as JoinFailure).reason).toBe('contract')
    expect((tooOld as JoinFailure).fit).toStrictEqual({ kind: 'refuse', reason: 'server-older' })
    await old.exit
    expect(pair.launches()).toBe(1)
  }, 30_000)

  it('no server: the launcher\'s bridge says "not running" with its own exit code', async () => {
    const launcher = path.join(pair.base, 'dead-bridge')
    await fs.writeFile(launcher, bridgeLauncherScript(process.execPath, pair.bundle, path.join(pair.base, 'no-server.sock')), { mode: 0o700 })
    const dead = bridgeChannel(launcher)
    await expect(dead.exit).resolves.toBe(BRIDGE_EXIT.notRunning)
    expect(dead.stderr()).toBe(`${BRIDGE_NOT_RUNNING}\n`)
  }, 30_000)
})

describe.skipIf(posixOnly)('stopping the join server', () => {
  it('closes every channel and removes the socket, info file and launcher; the back end keeps running', async () => {
    const laptop = await join(pair.folderA)
    const info = JSON.parse(await fs.readFile(path.join(pair.serveRoot, SERVE_INFO_FILE), 'utf8')) as ServeInfo
    const pid = pair.backEndPid()
    await pair.server.stop()
    await expect(laptop.bridgeExit).resolves.toBe(BRIDGE_EXIT.ended)
    expect(existsSync(info.socket)).toBe(false)
    expect(existsSync(path.join(pair.serveRoot, SERVE_INFO_FILE))).toBe(false)
    expect(existsSync(path.join(pair.serveRoot, 'bridge'))).toBe(false)
    expect(pair.backEndPid()).toBe(pid)
    await expect(pair.manager.resolve('local').file.readDir(pair.folderA, { scopeId: 'local' })).resolves.toHaveLength(1)
    // Started again, it serves the same identity.
    await pair.server.start()
    const back = await join(pair.folderA)
    expect(back.hello.serverId).toBe(laptop.hello.serverId)
    await back.close()
  }, 30_000)

  it('a second server on the same socket never takes it from a live one; a dead one\'s socket is replaced', async () => {
    const serverId = ensureServerId(pair.serveRoot)
    const rival = () => createJoinServer({
      root: pair.serveRoot,
      serverId,
      release: '0.0.1-rival',
      socketPath: serveSocketPath(serverId),
      backEnd: () => pair.manager.resolve('local'),
      backEndScope: 'local',
      bridgeProgram: { node: process.execPath, program: pair.bundle },
      ensureWorkspace: async () => {},
      pid: 1,
    })
    await expect(rival().start()).rejects.toThrow()
    // The live server still answers, and its files are still its own.
    const still = await join(pair.folderA)
    await still.close()
    const info = JSON.parse(await fs.readFile(path.join(pair.serveRoot, SERVE_INFO_FILE), 'utf8')) as ServeInfo
    expect(info.pid).toBe(process.pid)

    // A rival's stop leaves another copy's files alone.
    const notOurs = rival()
    await notOurs.stop()
    expect(existsSync(info.socket)).toBe(true)
    expect(existsSync(path.join(pair.serveRoot, SERVE_INFO_FILE))).toBe(true)
  }, 30_000)

  it('a moved back end program rewrites the launcher', async () => {
    pair.server.setBridgeProgram({ node: process.execPath, program: path.join(pair.base, 'moved runtime.cjs') })
    await expect(fs.readFile(path.join(pair.serveRoot, 'bridge'), 'utf8')).resolves.toContain(`'${path.join(pair.base, 'moved runtime.cjs')}' --bridge`)
    pair.server.setBridgeProgram({ node: process.execPath, program: pair.bundle })
    const back = await join(pair.folderA)
    await back.close()
  }, 30_000)
})

// T-I-23.2.38 — the server switch through the real join pair (Always-On Server
// REQ-029 AC3, AC4, AC6; REQ-003 AC7).
describe.skipIf(posixOnly)('T-I-23.2.38 the server switch through the join pair', () => {
  it('off: every join is refused with serving-off, before the folder lock or the contract; nothing is opened and no screen counted', async () => {
    // An earlier test's screen may still be leaving (its close returns before the server sees it).
    await vi.waitFor(() => expect(pair.server.screens()).toStrictEqual([]))
    switchOn = false
    try {
      const opened = [...pair.openedHere]
      const counts = pair.screenCounts.length
      const offers = sleepOffer.joins.length
      const before = servingOffRefusals
      for (const [folder, own] of [
        [pair.folderB, undefined],
        // Another copy holds it: the switch is still what is said.
        [pair.lockedFolder, undefined],
        // A contract that doesn't fit asks for the work list instead of joining: still refused for the switch.
        [pair.folderA, { range: { oldest: 5, newest: 6 }, required: ['backend'] }],
      ] as const) {
        const bridge = bridgeChannel(path.join(pair.serveRoot, 'bridge'))
        const refused = await joinOverChannel(bridge.channel, { folder, screen: { name: 'the laptop', kind: 'computer' } }, own ? { own } : {}).catch(e => e)
        expect(refused).toBeInstanceOf(JoinFailure)
        expect((refused as JoinFailure).reason).toBe('serving-off')
        await bridge.exit
      }
      expect(servingOffRefusals - before).toBe(3)
      expect(pair.openedHere).toStrictEqual(opened)
      expect(pair.screenCounts).toHaveLength(counts)
      expect(sleepOffer.joins).toHaveLength(offers)
      expect(pair.server.screens()).toStrictEqual([])
    } finally {
      switchOn = true
    }
  }, 30_000)

  it('turned off while joined: the joined channel is told serving-off and closes, the joining app shows the serving-off card and doesn\'t retry; the server\'s terminal carries on; on again, a new join is accepted', async () => {
    // The joining app's own manager, over the raw joined channel (as JoinTransport hands it over).
    const bridge = bridgeChannel(path.join(pair.serveRoot, 'bridge'))
    const joined = await joinOverChannel(bridge.channel, { folder: pair.folderA, screen: { name: 'the laptop', kind: 'computer' }, runtimeId: 'srv_switch' }, { timeoutMs: 10_000 })
    const { servingOffError } = await import('./joinFailure')
    const joining = new RuntimeManager()
    const statuses: string[] = []
    joining.setStatusListener((_id, phase) => statuses.push(phase))
    await joining.connect('srv_switch', {
      kind: 'server',
      bootstrap: async () => {},
      launch: async () => joined.channel,
      closeError: () => (joined.endedBy() === 'serving-off' ? servingOffError('matt@home-mac') : null),
      dispose: async () => {},
    })
    // A terminal the joined screen started runs on the server.
    const term = await joining.resolve('srv_switch').process.create({ cols: 80, rows: 24, cwd: pair.folderA, shell: '/bin/sh', scopeId: 'srv_switch' }, () => {}, () => {})
    const screensBefore = pair.server.screens().length
    expect(screensBefore).toBeGreaterThan(0)

    switchOn = false
    try {
      pair.server.endJoinsServingOff()
      await bridge.exit
      await waitFor(() => joining.lastStatusOf('srv_switch')?.phase === 'servingOff')
      expect(joined.endedBy()).toBe('serving-off')
      expect(joining.isReconnecting('srv_switch')).toBe(false)
      expect(statuses).not.toContain('reconnecting')
      await waitFor(() => pair.server.screens().length === screensBefore - 1)
      // The server's own back end and its terminal are untouched.
      expect(pair.launches()).toBe(1)
    } finally {
      switchOn = true
      await joining.disposeAll()
    }
    // On again: the next join (the card's Retry) is accepted into the same folder.
    const again = await join(pair.folderA, 'the laptop', 'srv_switch')
    expect(again.folder).toBe(pair.folderA)
    // The terminal kept running on the server through it all.
    const marker = path.join(pair.base, 'switch-terminal-alive.txt')
    again.runtime.process.write(term.id, `echo alive > '${marker}'\n`)
    await waitFor(() => fileHas(marker, 'alive'))
    again.runtime.process.kill(term.id)
    await again.close()
  }, 30_000)
})

// Remote Works Like Local (phase 23, sub-phase 4), REQ-008, REQ-009, REQ-010: a server session
// asks about the server's workspaces and folders with no folder joined. Test Plan §4.2
// (T-I-23.4.03, T-I-23.4.04, T-I-23.4.05):
// remote-works-like-local
describe.skipIf(posixOnly)('a server session before joining (Remote Works Like Local)', () => {
  const sessions: ServerSession[] = []
  afterEach(() => { for (const session of sessions.splice(0)) session.close() })

  async function session(serveRoot = pair.serveRoot): Promise<{ session: ServerSession; exit: Promise<number | null> }> {
    const bridge = bridgeChannel(path.join(serveRoot, 'bridge'))
    const opened = await openServerSession(bridge.channel, { timeoutMs: 10_000 })
    sessions.push(opened)
    return { session: opened, exit: bridge.exit }
  }

  it('T-I-23.4.03 a computer with no folder joined gets the server\'s list, most recent first, and removes an entry for everyone; nothing is joined or opened', async () => {
    serverList.opened({ folder: path.join(pair.home, 'website-redesign'), name: 'Website redesign', canvases: ['Plan'] })
    serverList.opened({ folder: pair.folderB, name: 'Project B' })
    // An earlier test's screen may still be leaving (its close returns before the server sees it).
    await vi.waitFor(() => expect(pair.server.screens()).toStrictEqual([]))
    const screensBefore = pair.server.screens().length
    const opened = [...pair.openedHere]
    const { session: laptop } = await session()
    expect(laptop.supports('workspace-list')).toBe(true)
    const list = await laptop.workspaces()
    expect(list.slice(0, 2).map(entry => [entry.folder, entry.name])).toStrictEqual([[pair.folderB, 'Project B'], [path.join(pair.home, 'website-redesign'), 'Website redesign']])
    expect(list[1]!.canvases).toStrictEqual(['Plan'])
    // Removing needs no control and no joined workspace (AC7); another computer sees it gone (AC4).
    await expect(laptop.removeWorkspace(path.join(pair.home, 'website-redesign'))).resolves.toBe(true)
    const { session: desk } = await session()
    expect((await desk.workspaces()).map(entry => entry.folder)).not.toContain(path.join(pair.home, 'website-redesign'))
    // A second remove is a no-op.
    await expect(desk.removeWorkspace(path.join(pair.home, 'website-redesign'))).resolves.toBe(false)
    // Asking joined nothing and opened nothing.
    expect(pair.server.screens()).toHaveLength(screensBefore)
    expect(pair.openedHere).toStrictEqual(opened)
  }, 30_000)

  it('T-I-23.4.03 an older server offers no list: nothing is asked of it, and the session says "older"', async () => {
    const serveRoot = path.join(pair.base, 'older-serve')
    const serverId = ensureServerId(serveRoot)
    const older = createJoinServer({
      root: serveRoot, serverId, release: '9.8.0-older', socketPath: serveSocketPath(serverId, { root: serveRoot }),
      backEnd: () => pair.manager.resolve('local'), backEndScope: 'local',
      bridgeProgram: { node: process.execPath, program: pair.bundle },
      ensureWorkspace: async () => {},
      // What a server of the release before these features said in its hello.
      features: ['backend', 'liveness', 'work-list', 'update'],
    })
    await older.start()
    try {
      const { session: laptop } = await session(serveRoot)
      expect(laptop.supports('workspace-list')).toBe(false)
      expect(laptop.supports('folders')).toBe(false)
      await expect(laptop.workspaces()).rejects.toMatchObject({ reason: 'older' })
      await expect(laptop.home()).rejects.toMatchObject({ reason: 'older' })
    } finally {
      await older.stop()
    }
  }, 30_000)

  it('T-I-23.4.03 with the switch off, an ask is refused as serving-off before anything is answered', async () => {
    const { session: laptop } = await session()
    switchOn = false
    try {
      const refused = await laptop.workspaces().catch(error => error)
      expect(refused).toBeInstanceOf(ServerSessionError)
      expect((refused as ServerSessionError).reason).toBe('serving-off')
    } finally {
      switchOn = true
    }
  }, 30_000)

  it('T-I-23.4.04 before joining: the home folder, a folder\'s folders with their marks, making a folder, and the check', async () => {
    const { session: laptop } = await session()
    expect(laptop.supports('folders')).toBe(true)
    await expect(laptop.home()).resolves.toBe(homeFolderForTest())
    const made = await laptop.makeFolder(pair.home, 'quarterly-report')
    expect(made).toBe(path.join(pair.home, 'quarterly-report'))
    const listing = await laptop.folders(pair.home)
    expect(listing.truncated).toBe(false)
    expect(listing.folders.map(folder => folder.name)).toContain('quarterly-report')
    expect(listing.folders.find(folder => folder.name === 'quarterly-report')).toStrictEqual({ name: 'quarterly-report', path: made, hasWorkspace: false })
    await expect(laptop.checkFolder(made)).resolves.toStrictEqual({ hasWorkspace: false })
    // Refusals come back as reasons, and the session goes on.
    await expect(laptop.makeFolder(pair.home, 'quarterly-report')).rejects.toMatchObject({ reason: 'exists' })
    await expect(laptop.makeFolder(pair.home, '../escape')).rejects.toMatchObject({ reason: 'bad-name' })
    await expect(laptop.folders(path.join(pair.home, 'not-here'))).rejects.toMatchObject({ reason: 'not-found' })
    await expect(laptop.checkFolder(pair.folderA)).resolves.toStrictEqual({ hasWorkspace: false })
    expect(pair.server.screens().filter(screen => screen.folder === made)).toHaveLength(0)
  }, 30_000)

  it('T-I-23.4.05 a new folder is made into a workspace by the server, is in its list at once, and is joined by choosing the entry, with no path typed', async () => {
    const { session: laptop } = await session()
    const folder = await laptop.makeFolder(pair.home, 'website-launch')
    await expect(laptop.makeWorkspace(folder)).resolves.toStrictEqual({ made: true })
    // The server wrote the workspace's .cooperate folder when it was made (REQ-010 AC2, AC5).
    const saved = JSON.parse(await fs.readFile(path.join(folder, PROJECT_DIR, 'workspace.json'), 'utf8')) as ProjectWorkspaceFile
    expect(saved.name).toBe('website-launch')
    await expect(laptop.checkFolder(folder)).resolves.toStrictEqual({ hasWorkspace: true })
    // Made by the person, so trusted here; made again, it opens as saved and nothing more is trusted.
    expect(pair.trustedMade).toStrictEqual([folder])
    await expect(laptop.makeWorkspace(folder)).resolves.toStrictEqual({ made: false })
    expect(pair.trustedMade).toStrictEqual([folder])
    const entry = (await laptop.workspaces())[0]!
    expect(entry.folder).toBe(folder)
    // Choosing the entry joins its folder as listed (REQ-010 AC1).
    const joined = await join(entry.folder, 'the laptop', 'srv_chosen')
    expect(joined.folder).toBe(folder)
    expect(pair.openedHere).toContain(folder)
    await joined.close()
    await expect(laptop.makeWorkspace(path.join(pair.home, 'gone-since'))).rejects.toMatchObject({ reason: 'not-found' })
  }, 30_000)

  it('a session never joins: a join after an ask is refused and the connection closes', async () => {
    const bridge = bridgeChannel(path.join(pair.serveRoot, 'bridge'))
    let output = ''
    bridge.channel.onData(chunk => { output += String(chunk) })
    bridge.channel.write(`${JSON.stringify({ t: 'join-ask', id: 1, ask: 'home' })}\n`)
    await waitFor(() => output.includes('"join-answer"'))
    bridge.channel.write(`${JSON.stringify({ t: 'join', contract: { oldest: 1, newest: 1 }, folder: pair.folderA, screen: { name: 'x', kind: 'computer' } })}\n`)
    await waitFor(() => output.includes('"join-refused"'))
    expect(output).toContain('"reason":"malformed"')
    await bridge.exit
  }, 30_000)
})

function homeFolderForTest(): string {
  return os.homedir()
}
