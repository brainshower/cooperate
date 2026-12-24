// T-I-23.2.05 — starting the server app from a joining app (Always-On Server
// REQ-002 AC1, AC5; REQ-003 AC1, AC3, AC5; run log Parked 4 A). The joining transport
// (joinTransport.ts) runs, through a local `sh` standing in for SSH: the REAL
// bridge launcher a REAL join server writes (the bridge program bundled from
// src/runtime/joinBridge.ts), the probe, and the start script. A server that
// isn't running is started (here the "app" is this process's join server,
// started when the start script asks), its socket appears, and the join
// succeeds; a copy quit there is started only when the person asked; nobody
// logged in, a start that fails and a start that never answers each end in
// their card's state, and nothing else is run. A server with no {{appName}} to
// start (no known app) is "not installed", not "couldn't start" (Matt,
// 2026-12-08).
//
// The platform's own start script is run too, with `uname`, `stat`, `id`,
// `open` and `loginctl` stubbed on PATH: the Mac path opens the app in the
// session with the windowless argument, the Linux path runs it detached on the
// session's display, each chosen by the server's own platform (AC5, INV-09).
// Nothing here starts a real app.
// Test Plans: always-on-server §4.1, always-on-server-fixes §4.5.3
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi, it } from 'vitest'
import { build } from 'esbuild'

vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

import { RuntimeRpcClient } from '../runtime/rpcClient'
import { JoinTransport, type RemoteShell, type StartPolicy } from '../runtime/transports/joinTransport'
import { AddressesTransport } from '../runtime/transports/addressesTransport'
import { execLikeSsh } from '../runtime/transports/e2eLoopbackTransport'
import type { ServerAddress, ServerWorkItem } from '../../shared/types'
import { MessageError } from '../../shared/i18n/messageError'
import { openSshFailure } from '../runtime/transports/sshTransport'
import type { RemoteExecResult, RuntimeChannel } from '../runtime/transports/transport'
import type { Runtime } from '../runtime/types'
import { RUNTIME_VERSION } from '../../runtime/version'
import { createJoinServer, type JoinServer } from './joinServer'
import { JoinStateError, START_NOT_INSTALLED, START_NOT_LOGGED_IN } from './joinFailure'
import { serveSocketPath } from './serveRoot'
import { ensureServerId } from './serverIdentity'
import { APP_POINTER_FILE, SERVE_HEADLESS_ARG, SERVE_WINDOWLESS_ARG, STOPPED_MARKER, parseProbe, probeCommand, recordServing, recordStopped, serveRootWord, startScript } from './startServer'
import { makeTestTemp, testTempFolder } from '../../test/testTempFolder'

// Unix sockets and `sh`: the join channel is macOS and Linux only (INV-06, INV-12).
const posixOnly = process.platform === 'win32'

const made: string[] = []
let bridgeProgram = ''

beforeAll(async () => {
  if (posixOnly) return
  const dir = realpathSync(makeTestTemp('start-build-'))
  made.push(dir)
  bridgeProgram = path.join(dir, 'bridge.cjs')
  // The bridge mode alone, as runtime.cjs --bridge runs it (src/runtime/index.ts).
  await build({
    stdin: {
      contents: `import { bridgeSocketArg, runBridge } from ${JSON.stringify(path.resolve(__dirname, '../../runtime/joinBridge.ts'))}
const socket = bridgeSocketArg(process.argv.slice(2))
runBridge(socket, { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, exit: code => process.exit(code) })`,
      resolveDir: dir,
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', target: 'node20', outfile: bridgeProgram, logLevel: 'silent',
  })
})

afterAll(async () => {
  for (const dir of made) await fs.rm(dir, { recursive: true, force: true })
})

/** A local `sh` in place of SSH; `env` adds stubs on PATH. */
class LocalShell implements RemoteShell {
  readonly label = 'matt@home-mac'
  readonly ran: string[] = []
  private readonly children = new Set<ChildProcessWithoutNullStreams>()
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  private sh(cmd: string): ChildProcessWithoutNullStreams {
    const child = spawn('sh', ['-c', cmd], { env: this.env, stdio: 'pipe' })
    this.children.add(child)
    child.once('close', () => this.children.delete(child))
    return child
  }

  exec(cmd: string): Promise<RemoteExecResult> {
    this.ran.push(cmd)
    return new Promise(resolve => {
      const child = this.sh(cmd)
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (c: Buffer) => { stdout += c.toString() })
      child.stderr.on('data', (c: Buffer) => { stderr += c.toString() })
      child.once('close', code => resolve({ code: code ?? 1, stdout, stderr }))
    })
  }

  async open(cmd: string): Promise<RuntimeChannel> {
    this.ran.push(cmd)
    const child = this.sh(execLikeSsh(cmd))
    let data: ((c: Buffer) => void) | null = null
    let err: ((c: Buffer) => void) | null = null
    let close: ((info: { code: number | null }) => void) | null = null
    let closed: { code: number | null } | null = null
    const early: Buffer[] = []
    const earlyErr: Buffer[] = []
    child.stdout.on('data', (c: Buffer) => data ? data(c) : early.push(c))
    child.stderr.on('data', (c: Buffer) => err ? err(c) : earlyErr.push(c))
    child.once('close', code => { closed = { code }; close?.(closed) })
    child.stdin.on('error', () => {})
    return {
      write: line => { if (!child.stdin.destroyed) child.stdin.write(line) },
      onData: cb => { data = cb; for (const c of early.splice(0)) cb(c) },
      onStderr: cb => { err = cb; for (const c of earlyErr.splice(0)) cb(c) },
      onClose: cb => { close = cb; if (closed) queueMicrotask(() => cb(closed!)) },
      kill: () => { try { child.kill() } catch { /* gone */ } },
    }
  }

  failure(stderr: string): Error {
    return openSshFailure('ssh', this.label, stderr)
  }

  async dispose(): Promise<void> {
    for (const child of this.children) { try { child.kill() } catch { /* gone */ } }
  }
}

interface Server {
  root: string
  folder: string
  /** The start script's request file: present once the "app" was asked to start. */
  requested: string
  server: JoinServer
  serverId: string
  /** Folders a join opened there. */
  opened: string[]
  /** Start serving, as the app does once its back end is up. */
  serve(): Promise<void>
}

const servers: Server[] = []
const transports: JoinTransport[] = []
const clients: RuntimeRpcClient[] = []

/** A server's folders and join server, not serving yet. Under the system temp
 *  folder so the socket path stays short. */
async function makeServer(extra: { contract?: { oldest: number; newest: number }; runningWork?: () => ServerWorkItem[] } = {}): Promise<Server> {
  const base = realpathSync(makeTestTemp('start-'))
  made.push(base)
  const root = path.join(base, 'serve')
  const folder = path.join(base, 'project')
  await fs.mkdir(folder, { recursive: true })
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  const serverId = ensureServerId(root)
  const server = createJoinServer({
    root,
    serverId,
    release: RUNTIME_VERSION,
    socketPath: serveSocketPath(serverId, { root }),
    // The back end's protocol isn't used past its hello here.
    backEnd: () => ({}) as Runtime,
    backEndScope: 'local',
    bridgeProgram: { node: process.execPath, program: bridgeProgram },
    ensureWorkspace: async opened => { openedFolders.push(opened) },
    ...extra,
  })
  const openedFolders: string[] = []
  const made2: Server = { root, folder, requested: path.join(base, 'start-requested'), server, serverId, opened: openedFolders, serve: () => server.start() }
  servers.push(made2)
  return made2
}

/** The start script the test injects: it asks for a start and exits 0 (the app
 *  is this process's join server, started by `startWhenAsked`). */
function requestStart(s: Server): string {
  return `touch '${s.requested}'`
}

/** Start serving once the start script has asked. */
function startWhenAsked(s: Server, delayMs = 200): Promise<void> {
  return vi.waitFor(() => { if (!existsSync(s.requested)) throw new Error('not asked yet') }, { timeout: 20_000, interval: 50 })
    .then(() => new Promise(resolve => setTimeout(resolve, delayMs)))
    .then(() => s.serve())
}

function joining(s: Server, shell: RemoteShell, startPolicy: StartPolicy, startOverride: string | null | undefined, extra: { startTimeoutMs?: number; serverId?: string; folder?: string; address?: ServerAddress } = {}): JoinTransport {
  const transport = new JoinTransport({
    shell, folder: extra.folder ?? s.folder, runtimeId: 'srv_test', serveRoot: serveRootWord(s.root), startPolicy, startOverride,
    startPollMs: 100, startTimeoutMs: extra.startTimeoutMs ?? 20_000, screenName: 'the laptop',
    ...(extra.serverId ? { serverId: extra.serverId } : {}), ...(extra.address ? { address: extra.address } : {}),
  })
  transports.push(transport)
  return transport
}

/** The back end's hello on a joined channel: the join reached the back end's protocol. */
async function helloOn(channel: RuntimeChannel): Promise<string> {
  const client = new RuntimeRpcClient(line => channel.write(line), { helloTimeoutMs: 10_000 })
  clients.push(client)
  channel.onData(chunk => client.handleChunk(chunk))
  return (await client.ready).runtimeVersion
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.dispose()
  for (const transport of transports.splice(0)) await transport.dispose()
  for (const s of servers.splice(0)) await s.server.stop()
})

describe.skipIf(posixOnly)('T-I-23.2.05 start command when not running', () => {
  it('nobody serves: Connect runs the start script, the socket appears and the join succeeds', async () => {
    const s = await makeServer()
    const shell = new LocalShell()
    const transport = joining(s, shell, 'always', requestStart(s))
    const started = startWhenAsked(s)
    const channel = await transport.launch()
    await started
    expect(existsSync(s.server.socketPath)).toBe(true)
    await expect(helloOn(channel)).resolves.toBe(RUNTIME_VERSION)
    // Only the launcher (twice: before and after the start), the probe and the start ran.
    expect(shell.ran.filter(cmd => cmd.includes('/bridge')).length).toBeGreaterThanOrEqual(2)
    expect(shell.ran.filter(cmd => cmd.includes('start-requested'))).toHaveLength(1)
    expect(shell.ran.every(cmd => !/runtime\.cjs|--root|--id/.test(cmd))).toBe(true)
    expect(transport.serverInfo()).toMatchObject({ joined: true, setUpCopy: false, serverRelease: RUNTIME_VERSION })
  })

  it('a server already serving is joined without a probe or a start', async () => {
    const s = await makeServer()
    await s.serve()
    const shell = new LocalShell()
    const channel = await joining(s, shell, 'always', requestStart(s)).launch()
    await expect(helloOn(channel)).resolves.toBe(RUNTIME_VERSION)
    expect(shell.ran).toHaveLength(1)
    expect(existsSync(s.requested)).toBe(false)
  })

  it('quit there: an automatic attempt doesn\'t start it and says so; the person\'s Start it there does', async () => {
    const s = await makeServer()
    await s.serve()
    await s.server.stop()
    recordStopped(s.root)
    const automatic = joining(s, new LocalShell(), 'unlessQuit', requestStart(s))
    await expect(automatic.launch()).rejects.toMatchObject({ state: { phase: 'notRunning', quit: true } })
    expect(existsSync(s.requested)).toBe(false)

    const asked = joining(s, new LocalShell(), 'always', requestStart(s))
    const started = startWhenAsked(s)
    const channel = await asked.launch()
    await started
    await expect(helloOn(channel)).resolves.toBe(RUNTIME_VERSION)
  })

  it('T-U-23.3.28 a look (never) joins a copy already serving, and with nobody serving runs nothing there, quit or not, keeping the quit card', async () => {
    const s = await makeServer()
    // Nobody serves and no stop mark: even so, nothing but the bridge is run.
    const shell = new LocalShell()
    await expect(joining(s, shell, 'never', requestStart(s)).launch()).rejects.toMatchObject({ state: { phase: 'notRunning', quit: true } })
    expect(shell.ran.filter(cmd => !cmd.includes('/bridge'))).toStrictEqual([])
    expect(existsSync(s.requested)).toBe(false)
    // Quit there: the same.
    recordStopped(s.root)
    await expect(joining(s, new LocalShell(), 'never', requestStart(s)).launch()).rejects.toMatchObject({ state: { phase: 'notRunning', quit: true } })
    expect(existsSync(s.requested)).toBe(false)
    // Serving again: the look joins it.
    await s.serve()
    const channel = await joining(s, new LocalShell(), 'never', requestStart(s)).launch()
    await expect(helloOn(channel)).resolves.toBe(RUNTIME_VERSION)
  })

  it('not quit there (never started, or it stopped by itself): an automatic attempt starts it', async () => {
    const s = await makeServer()
    const started = startWhenAsked(s)
    const channel = await joining(s, new LocalShell(), 'unlessQuit', requestStart(s)).launch()
    await started
    await expect(helloOn(channel)).resolves.toBe(RUNTIME_VERSION)
  })

  it('nobody logged in there: not running, "log in there", and nothing else runs (REQ-003 AC1)', async () => {
    const s = await makeServer()
    const shell = new LocalShell()
    const error = await joining(s, shell, 'always', `echo ${START_NOT_LOGGED_IN}`).launch().catch(e => e)
    expect(error).toBeInstanceOf(JoinStateError)
    expect((error as JoinStateError).state).toStrictEqual({ phase: 'notRunning', quit: false })
    // One bridge try, the probe and the start; no retry of the bridge.
    expect(shell.ran.filter(cmd => cmd.includes('/bridge'))).toHaveLength(1)
  })

  it('the start command fails: can\'t start (REQ-003 AC3)', async () => {
    const s = await makeServer()
    await expect(joining(s, new LocalShell(), 'always', 'exit 3').launch()).rejects.toMatchObject({ state: { phase: 'cantStart' } })
  })

  it('the start ran but the app never answers: can\'t start once the wait is over', async () => {
    const s = await makeServer()
    await expect(joining(s, new LocalShell(), 'always', requestStart(s), { startTimeoutMs: 800 }).launch())
      .rejects.toMatchObject({ state: { phase: 'cantStart' } })
    expect(existsSync(s.requested)).toBe(true)
  })

  it('with no start command known there (no known app), it is not installed and nothing is started (REQ-003 AC5)', async () => {
    const s = await makeServer()
    const shell = new LocalShell()
    await expect(joining(s, shell, 'always', null).launch()).rejects.toMatchObject({ state: { phase: 'notInstalled' } })
    // The launcher and the probe only.
    expect(shell.ran).toHaveLength(2)
  })

  it('the start finds no app there: not installed, never "couldn\'t start", and the bridge isn\'t tried again (REQ-003 AC5)', async () => {
    const s = await makeServer()
    const shell = new LocalShell()
    const error = await joining(s, shell, 'always', `echo ${START_NOT_INSTALLED}`).launch().catch(e => e)
    expect(error).toBeInstanceOf(JoinStateError)
    expect((error as JoinStateError).state).toStrictEqual({ phase: 'notInstalled' })
    expect(shell.ran.filter(cmd => cmd.includes('/bridge'))).toHaveLength(1)
  })

  it('the server app records how it starts, and a default quit; its next start clears the quit', async () => {
    const s = await makeServer()
    recordServing(s.root, '/Applications/Example.app')
    expect((await fs.readFile(path.join(s.root, APP_POINTER_FILE), 'utf8')).trim()).toBe('/Applications/Example.app')
    recordStopped(s.root)
    expect(existsSync(path.join(s.root, STOPPED_MARKER))).toBe(true)
    recordServing(s.root, '/Applications/Example.app')
    expect(existsSync(path.join(s.root, STOPPED_MARKER))).toBe(false)
  })
})

/** Stubs on PATH for the platform scripts: `uname` answers the platform; `stat`
 *  and `loginctl` say whether this user has a session; `open` and the Linux app
 *  record how they were called. */
/** `installed`: an app of the platform's name is found there (Launch Services'
 *  `open -R` on a Mac, `command -v` on Linux). */
/** `session`: what the logged-in desktop's systemd user environment holds (Linux). */
async function stubs(platform: 'Darwin' | 'Linux', loggedIn: boolean, installed = true, session = 'DISPLAY=:0\nXDG_RUNTIME_DIR=/run/user/1000', opts: { xvfb?: boolean } = {}): Promise<{ env: NodeJS.ProcessEnv; calls: string; app: string; displays: string }> {
  const dir = realpathSync(mkdtempSync(path.join(testTempFolder(), 'start-stubs-')))
  made.push(dir)
  const calls = path.join(dir, 'calls.txt')
  const app = path.join(dir, 'example-app')
  const script = (name: string, body: string) => fs.writeFile(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  await script('uname', `echo ${platform}`)
  await script('id', 'echo tester')
  await script('stat', `echo ${loggedIn ? 'tester' : 'root'}`)
  await script('loginctl', loggedIn ? 'echo :0' : 'exit 0')
  await script('open', `case "$1" in -R*) exit ${installed ? 0 : 1};; esac\necho "open $*" >> '${calls}'`)
  // The app records how it was started, and on which display.
  const displays = path.join(dir, 'displays.txt')
  await script('example-app', `echo "app $*" >> '${calls}'\necho "display=$DISPLAY wayland=$WAYLAND_DISPLAY runtime=$XDG_RUNTIME_DIR" >> '${displays}'`)
  await script('systemctl', `[ "$1 $2" = "--user show-environment" ] && printf '%s\\n' '${session.split('\n').join("' '")}'`)
  // Linux looks the app up by its name on PATH.
  if (installed) await script('cooperate', `echo "app $*" >> '${calls}'`)
  // Only the stubs' folder and the system's own: no real app found by name. An
  // SSH session: no display of its own.
  let PATH = `${dir}:/usr/bin:/bin:/usr/sbin:/sbin`
  if (opts.xvfb !== undefined) {
    // Whether `xvfb-run` is there is the test's choice, whatever this machine has:
    // only the stubs' folder, with the few system tools the scripts use linked in.
    for (const tool of ['sh', 'head', 'sed', 'nohup', 'cat']) {
      const found = ['/bin', '/usr/bin'].map(folder => path.join(folder, tool)).find(file => existsSync(file))
      if (found) await fs.symlink(found, path.join(dir, tool))
    }
    if (opts.xvfb) await script('xvfb-run', `echo "xvfb-run $*" >> '${calls}'`)
    PATH = dir
  }
  const env: NodeJS.ProcessEnv = { ...process.env, PATH }
  for (const name of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) delete env[name]
  return { env, calls, app, displays }
}

describe.skipIf(posixOnly)('T-U-23.2.06 the addresses of one workspace, through real join servers (REQ-004 AC3, AC4)', () => {
  const HOME: ServerAddress = { host: '192.168.1.20', user: 'matt' }
  const TAILNET: ServerAddress = { host: 'home-mac.tailnet', user: 'matt' }
  const OFFICE: ServerAddress = { host: '192.168.1.20', user: 'matt', port: 2222 }

  /** A shell that reaches nothing: OpenSSH's own "no answer". */
  class AsleepShell extends LocalShell {
    override async open(cmd: string): Promise<RuntimeChannel> {
      this.ran.push(cmd)
      throw openSshFailure('ssh', this.label, 'ssh: connect to host 192.168.1.20 port 22: Operation timed out')
    }
  }

  it('the first address gets no answer: the next is tried and joined, and reported as the one that worked', async () => {
    const home = await makeServer()
    await home.serve()
    const asleep = new AsleepShell()
    const reached = new LocalShell()
    const transport = new AddressesTransport([
      { address: HOME, transport: joining(home, asleep, 'always', null, { serverId: home.serverId, address: HOME }) },
      { address: TAILNET, transport: joining(home, reached, 'always', null, { serverId: home.serverId, address: TAILNET }) },
    ])
    await expect(helloOn(await transport.launch())).resolves.toBe(RUNTIME_VERSION)
    expect(asleep.ran).toHaveLength(1)
    expect(transport.serverInfo()).toMatchObject({ serverId: home.serverId, address: TAILNET })
  })

  it('an address that reaches another server is never sent the join; the workspace\'s server is joined at the next', async () => {
    const office = await makeServer()
    const home = await makeServer()
    await office.serve()
    await home.serve()
    const transport = new AddressesTransport([
      { address: OFFICE, transport: joining(office, new LocalShell(), 'always', null, { serverId: home.serverId, folder: home.folder, address: OFFICE }) },
      { address: TAILNET, transport: joining(home, new LocalShell(), 'always', null, { serverId: home.serverId, address: TAILNET }) },
    ])
    await helloOn(await transport.launch())
    expect(office.opened).toStrictEqual([])
    expect(home.opened).toStrictEqual([home.folder])
    expect(transport.serverInfo()?.serverId).toBe(home.serverId)
  })

  it('only another server answers: the join is refused with its own words, and it opened nothing', async () => {
    const office = await makeServer()
    const home = await makeServer()
    await office.serve()
    const only = joining(office, new LocalShell(), 'always', null, { serverId: home.serverId, folder: home.folder })
    const error = await only.launch().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MessageError)
    expect((error as MessageError).code).toBe('join-different-server')
    expect(office.opened).toStrictEqual([])
  })

  it('the server answers "not running" at the first address: that is its answer, the next isn\'t tried', async () => {
    const home = await makeServer()
    const second = new LocalShell()
    const transport = new AddressesTransport([
      { address: HOME, transport: joining(home, new LocalShell(), 'unlessQuit', null) },
      { address: TAILNET, transport: joining(home, second, 'unlessQuit', null) },
    ])
    await expect(transport.launch()).rejects.toMatchObject({ code: 'join-not-installed' })
    expect(second.ran).toStrictEqual([])
  })
})

describe.skipIf(posixOnly)('T-I-23.2.07 a joined server too old to join: its card gets the work running there (REQ-005 AC2)', () => {
  it('through the real bridge: the update card names the server\'s side and its work', async () => {
    const work: ServerWorkItem[] = [{ kind: 'chat', name: 'Fix the login page', state: 'answering' }]
    const s = await makeServer({ contract: { oldest: 1, newest: 1 }, runningWork: () => work })
    await s.serve()
    const transport = new JoinTransport({
      shell: new LocalShell(), folder: s.folder, runtimeId: 'srv_test', serveRoot: serveRootWord(s.root), startPolicy: 'unlessQuit',
      startPollMs: 100, startTimeoutMs: 5_000, screenName: 'the laptop',
      join: { own: { range: { oldest: 2, newest: 2 }, required: ['backend', 'liveness'] } },
    })
    transports.push(transport)
    const error = await transport.launch().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(JoinStateError)
    expect((error as JoinStateError).state).toMatchObject({ phase: 'updateNeeded', info: { side: 'server', joined: true, work } })
    expect(s.opened).toStrictEqual([])
  })
})

describe.skipIf(posixOnly)('T-I-23.2.05 the platform\'s start path, chosen by the server\'s platform (AC5)', () => {
  it('Mac: opens the app the server recorded, in the logged-in session, with no window', async () => {
    const s = await makeServer()
    const { env, calls, app } = await stubs('Darwin', true)
    recordServing(s.root, app)
    const transport = joining(s, new LocalShell(env), 'always', undefined, { startTimeoutMs: 300 })
    // Nothing really starts, so the wait ends in can't start; the call is what counts.
    await expect(transport.launch()).rejects.toMatchObject({ state: { phase: 'cantStart' } })
    expect((await fs.readFile(calls, 'utf8')).trim()).toBe(`open -g -a ${app} --args ${SERVE_WINDOWLESS_ARG}`)
  })

  it('Linux: runs the app the server recorded, detached, with no window, on the logged-in session\'s display though SSH has none (GAP-005)', async () => {
    const s = await makeServer()
    const { env, calls, app, displays } = await stubs('Linux', true)
    recordServing(s.root, app)
    await expect(joining(s, new LocalShell(env), 'always', undefined, { startTimeoutMs: 300 }).launch()).rejects.toMatchObject({ state: { phase: 'cantStart' } })
    await vi.waitFor(async () => expect((await fs.readFile(calls, 'utf8')).trim()).toBe(`app ${SERVE_WINDOWLESS_ARG}`))
    expect((await fs.readFile(displays, 'utf8')).trim()).toBe('display=:0 wayland= runtime=/run/user/1000')
  })

  it('Linux: a Wayland session\'s display is taken the same way (GAP-005)', async () => {
    const s = await makeServer()
    const { env, calls, app, displays } = await stubs('Linux', true, true, 'WAYLAND_DISPLAY=wayland-0\nXDG_RUNTIME_DIR=/run/user/1000\nDBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus')
    recordServing(s.root, app)
    await expect(joining(s, new LocalShell(env), 'always', undefined, { startTimeoutMs: 300 }).launch()).rejects.toMatchObject({ state: { phase: 'cantStart' } })
    await vi.waitFor(async () => expect((await fs.readFile(calls, 'utf8')).trim()).toBe(`app ${SERVE_WINDOWLESS_ARG}`))
    expect((await fs.readFile(displays, 'utf8')).trim()).toBe('display= wayland=wayland-0 runtime=/run/user/1000')
  })

  it('Linux: no display anywhere and xvfb-run there, so the app is started headless on its virtual display (GAP-005, REQ-027 AC2)', async () => {
    const s = await makeServer()
    const { env, calls, app, displays } = await stubs('Linux', true, true, 'LANG=C.UTF-8', { xvfb: true })
    recordServing(s.root, app)
    await expect(joining(s, new LocalShell(env), 'always', undefined, { startTimeoutMs: 300 }).launch()).rejects.toMatchObject({ state: { phase: 'cantStart' } })
    await vi.waitFor(async () => expect((await fs.readFile(calls, 'utf8')).trim()).toBe(`app ${SERVE_HEADLESS_ARG}`))
    expect((await fs.readFile(displays, 'utf8')).trim()).toBe('display= wayland= runtime=')
  })

  it('Darwin: nobody logged in there, so nothing is opened', async () => {
    const s = await makeServer()
    const { env, calls } = await stubs('Darwin', false)
    await expect(joining(s, new LocalShell(env), 'always', undefined).launch()).rejects.toMatchObject({ state: { phase: 'notRunning', quit: false } })
    expect(existsSync(calls)).toBe(false)
  })

  it('T-U-23.2.29 Linux: nobody logged in, no display and no xvfb-run: the needs-xvfb card, never "nobody logged in" or "couldn\'t start", and nothing is started (REQ-003 AC8, REQ-027 AC2)', async () => {
    const s = await makeServer()
    const { env, calls, app } = await stubs('Linux', false, true, 'LANG=C.UTF-8', { xvfb: false })
    recordServing(s.root, app)
    const error = await joining(s, new LocalShell(env), 'always', undefined, { startTimeoutMs: 300 }).launch().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(JoinStateError)
    expect((error as JoinStateError).state).toStrictEqual({ phase: 'noXvfb' })
    expect((error as JoinStateError).code).toBe('join-no-xvfb')
    expect(existsSync(calls)).toBe(false)
  })

  it('T-U-23.2.29 Linux: nobody logged in but xvfb-run there: started headless, not the nobody-logged-in card (REQ-003 AC8)', async () => {
    const s = await makeServer()
    const { env, calls, app } = await stubs('Linux', false, true, 'LANG=C.UTF-8', { xvfb: true })
    recordServing(s.root, app)
    await expect(joining(s, new LocalShell(env), 'always', undefined, { startTimeoutMs: 300 }).launch()).rejects.toMatchObject({ state: { phase: 'cantStart' } })
    await vi.waitFor(async () => expect((await fs.readFile(calls, 'utf8')).trim()).toBe(`app ${SERVE_HEADLESS_ARG}`))
  })

  for (const platform of ['Darwin', 'Linux'] as const) {
    it(`${platform}: with no record yet, the app is started by its name when it is installed`, async () => {
      const s = await makeServer()
      const { env, calls } = await stubs(platform, true, true)
      await expect(joining(s, new LocalShell(env), 'always', undefined, { startTimeoutMs: 300 }).launch()).rejects.toMatchObject({ state: { phase: 'cantStart' } })
      await vi.waitFor(async () => expect((await fs.readFile(calls, 'utf8')).trim())
        .toBe(platform === 'Darwin' ? `open -g -a CoOperate --args ${SERVE_WINDOWLESS_ARG}` : `app ${SERVE_WINDOWLESS_ARG}`))
    })

    it(`${platform}: no record and no app of its name there: not installed, and nothing is started (REQ-003 AC5)`, async () => {
      const s = await makeServer()
      const { env, calls } = await stubs(platform, true, false)
      await expect(joining(s, new LocalShell(env), 'always', undefined).launch()).rejects.toMatchObject({ state: { phase: 'notInstalled' } })
      expect(existsSync(calls)).toBe(false)
    })

    it(`${platform}: the app the server recorded is gone: not installed, and nothing is started (REQ-003 AC5)`, async () => {
      const s = await makeServer()
      const { env, calls } = await stubs(platform, true, true)
      recordServing(s.root, path.join(s.root, 'removed-app'))
      await expect(joining(s, new LocalShell(env), 'always', undefined).launch()).rejects.toMatchObject({ state: { phase: 'notInstalled' } })
      expect(existsSync(calls)).toBe(false)
    })
  }

  it('the start script checks the session before it looks for the app', () => {
    const script = startScript('darwin', serveRootWord('/srv/serve'))
    expect(script.indexOf(START_NOT_LOGGED_IN)).toBeLessThan(script.indexOf(START_NOT_INSTALLED))
  })

  it('the probe reads the platform and the quit', () => {
    expect(parseProbe('Darwin\n')).toStrictEqual({ platform: 'darwin', quit: false })
    expect(parseProbe('Linux\nstopped\n')).toStrictEqual({ platform: 'linux', quit: true })
    expect(probeCommand(serveRootWord('/srv/serve'))).toContain(`'/srv/serve'/${STOPPED_MARKER}`)
    // The default serve folder is under the server's own home.
    expect(serveRootWord()).toMatch(/^"\$HOME"\//)
  })
})
