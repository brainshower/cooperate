// Terminals shown on more than one screen (Always-On Server Test Plan §2.2): a
// server app's join server and its REAL back end (a bundled `runtime.cjs` child),
// joined by clients over a REAL Unix socket through the REAL bridge, as
// joinChannel.test.ts builds them, with the workspace's terminals
// (workspaceModel/terminals.ts) in this test process.
//
// Phase 23 sub-phase 2 (Always-On Server), REQ-008 AC2, AC3; INV-02. Test Plan
// §4.2.3 (T-I-23.2.12):
// always-on-server
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi, it } from 'vitest'
import { build } from 'esbuild'
import { RuntimeManager } from '../runtime/runtimeManager'
import { LocalSubprocessTransport } from '../runtime/transports/localTransport'
import { RuntimeRpcClient } from '../runtime/rpcClient'
import { RemoteRuntime } from '../runtime/RemoteRuntime'
import type { RuntimeChannel } from '../runtime/transports/transport'
import type { Runtime } from '../runtime/types'
import { serveSocketPath } from './serveRoot'
import { ensureServerId } from './serverIdentity'
import { createJoinServer, type JoinServer } from './joinServer'
import { joinOverChannel } from './joinClient'
import { createTerminalHub, type TerminalHub } from '../workspaceModel/terminals'

vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

// Unix-domain sockets, ptys and `sh`: the join channel is macOS and Linux only (INV-06, INV-12).
const posixOnly = process.platform === 'win32'

interface Screen {
  runtime: Runtime
  close(): Promise<void>
}

const made: { buildDir?: string; base?: string; manager?: RuntimeManager; server?: JoinServer } = {}
const screens: Screen[] = []
let serveRoot = ''
let folderA = ''
let folderB = ''
let manager: RuntimeManager
let hub: TerminalHub

async function rmTemp(dir: string): Promise<void> {
  for (let i = 0; i < 6; i++) {
    try { await fs.rm(dir, { recursive: true, force: true }); return } catch { await new Promise(r => setTimeout(r, 150)) }
  }
}

function bridgeChannel(launcher: string): { channel: RuntimeChannel; child: ChildProcess; exit: Promise<number | null> } {
  const child = spawn('sh', [launcher], { stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdin!.on('error', () => {})
  const exit = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  const channel: RuntimeChannel = {
    write: line => { if (child.stdin!.writable) child.stdin!.write(line) },
    onData: cb => { child.stdout!.on('data', cb) },
    onStderr: cb => { child.stderr!.on('data', cb) },
    onClose: cb => { child.once('close', code => cb({ code })) },
    kill: () => { child.stdin!.end(); child.kill('SIGTERM') },
  }
  return { channel, child, exit }
}

let joins = 0
/** A joining app's screen on `folder`, with its own runtime id as an app gives it. */
async function joinScreen(folder: string): Promise<Screen> {
  const runtimeId = `srv_screen${++joins}`
  const bridge = bridgeChannel(path.join(serveRoot, 'bridge'))
  const joined = await joinOverChannel(bridge.channel, { folder, screen: { name: `screen ${joins}`, kind: 'computer' }, runtimeId }, { timeoutMs: 10_000 })
  const rpc = new RuntimeRpcClient(line => joined.channel.write(line))
  joined.channel.onData(chunk => rpc.handleChunk(chunk))
  joined.channel.onClose(() => rpc.dispose())
  await rpc.ready
  const screen: Screen = {
    runtime: new RemoteRuntime(runtimeId, rpc),
    async close() { rpc.dispose(); joined.channel.kill(); await bridge.exit },
  }
  screens.push(screen)
  return screen
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const until = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > until) throw new Error('timed out waiting')
    await new Promise(r => setTimeout(r, 25))
  }
}

const count = (text: string, needle: string) => text.split(needle).length - 1
const fileText = (file: string) => fs.readFile(file, 'utf8').catch(() => '')

beforeAll(async () => {
  if (posixOnly) return
  const buildDir = await fs.mkdtemp(path.join(process.cwd(), 'terminals-build-'))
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
  const base = await fs.realpath(await fs.mkdtemp(path.join(process.cwd(), 'terminals-')))
  made.base = base
  const home = path.join(base, 'home')
  folderA = path.join(home, 'project-a')
  folderB = path.join(home, 'project-b')
  for (const dir of [folderA, folderB]) await fs.mkdir(dir, { recursive: true })
  // INV-13: the serve folder is a temporary one, set the way the app reads it.
  serveRoot = path.join(base, 'serve')
  vi.stubEnv('CATE_SERVE_ROOT', serveRoot)

  manager = new RuntimeManager()
  made.manager = manager
  await manager.connect('local', new LocalSubprocessTransport({ nodePath: process.execPath, bundlePath: bundle, root: home, id: 'local' }))
  hub = createTerminalHub()
  const serverId = ensureServerId(serveRoot)
  const server = createJoinServer({
    root: serveRoot,
    serverId,
    release: '9.9.9-test',
    socketPath: serveSocketPath(serverId),
    backEnd: () => manager.resolve('local'),
    backEndScope: 'local',
    backEndHello: () => manager.backEndHello('local'),
    bridgeProgram: { node: process.execPath, program: bundle },
    async ensureWorkspace(folder) { await manager.resolve('local').addAllowedRoot(folder, `server-ws:${folder}`) },
    terminals: hub,
  })
  made.server = server
  await server.start()
}, 120_000)

// Vitest undoes environment stubs before each test (unstubEnvs), so the temporary serve
// folder set in beforeAll is set again for every test.
beforeEach(() => { if (serveRoot) vi.stubEnv('CATE_SERVE_ROOT', serveRoot) })

afterAll(async () => {
  for (const screen of screens) await screen.close().catch(() => {})
  await made.server?.stop()
  await made.manager?.disposeAll()
  vi.unstubAllEnvs()
  if (made.base) await rmTemp(made.base)
  if (made.buildDir) await rmTemp(made.buildDir)
}, 30_000)

describe.skipIf(posixOnly)('T-I-23.2.12 terminals on more than one screen', () => {
  it('T-I-23.2.12 two clients on one terminal: the second sees what it missed, input typed once runs once, output reaches both', async () => {
    const laptop = await joinScreen(folderA)
    const desk = await joinScreen(folderA)
    let onLaptop = ''
    let onDesk = ''
    const ran = path.join(folderA, 'ran.txt')
    const pty = await laptop.runtime.process.create(
      { cols: 80, rows: 24, cwd: folderA, shell: '/bin/sh', scopeId: 'srv_screen1', panelId: 'panel-shared' },
      (_id, data) => { onLaptop += data },
      () => {},
    )
    laptop.runtime.process.write(pty.id, 'echo BEFORE-$((40+2))\n')
    await waitFor(() => onLaptop.includes('BEFORE-42'))

    const attached = await desk.runtime.process.attach!({ panelId: 'panel-shared' }, (_id, data) => { onDesk += data }, () => {})
    expect(attached?.id).toBe(pty.id)
    // What the second screen missed comes first.
    expect(attached!.replay).toContain('BEFORE-42')

    // Typed once on the second screen: runs once, shown on both.
    desk.runtime.process.write(pty.id, `echo TYPED-$((1+1)) >> '${ran}'; echo SHOWN-$((2+2))\n`)
    await waitFor(() => onLaptop.includes('SHOWN-4') && onDesk.includes('SHOWN-4'))
    await new Promise(r => setTimeout(r, 300))
    await expect(fileText(ran)).resolves.toBe('TYPED-2\n')
    expect(count(onLaptop, 'SHOWN-4')).toBe(1)
    expect(count(onDesk, 'SHOWN-4')).toBe(1)
    // The replay and the live output join with nothing missing or doubled.
    expect(count(attached!.replay + onDesk, 'BEFORE-42')).toBe(count(onLaptop, 'BEFORE-42'))
  })

  it('T-I-23.2.12 a screen that leaves leaves the terminal running; on its return it gets what happened meanwhile, then live, with no gap or doubled line', async () => {
    const first = await joinScreen(folderA)
    const watcher = await joinScreen(folderA)
    let seen = ''
    const pty = await first.runtime.process.create(
      { cols: 80, rows: 24, cwd: folderA, shell: '/bin/sh', scopeId: 'srv_screen3', panelId: 'panel-ticks' },
      () => {}, () => {},
    )
    await watcher.runtime.process.attach!({ panelId: 'panel-ticks' }, (_id, data) => { seen += data }, () => {})
    // Numbered lines, one every 50 ms.
    first.runtime.process.write(pty.id, 'i=0; while [ $i -lt 40 ]; do i=$((i+1)); echo "tick-$i-end"; sleep 0.05; done\n')
    await waitFor(() => seen.includes('tick-3-end'))
    await first.close()
    // It runs on with nobody who started it there (INV-02).
    await waitFor(() => seen.includes('tick-12-end'))

    const back = await joinScreen(folderA)
    let live = ''
    let ended = false
    const again = await back.runtime.process.attach!({ panelId: 'panel-ticks' }, (_id, data) => { live += data }, () => { ended = true })
    expect(again?.id).toBe(pty.id)
    expect(again!.replay).toContain('tick-12-end')
    await waitFor(() => (again!.replay + live).includes('tick-40-end'))
    const all = again!.replay + live
    const ticks = [...all.matchAll(/tick-(\d+)-end/g)].map(match => Number(match[1]))
    // Every tick once, in order.
    expect(ticks).toStrictEqual(Array.from({ length: 40 }, (_, i) => i + 1))
    // It is still a live shell: typing on the returned screen reaches it.
    back.runtime.process.write(pty.id, 'echo BACK-$((3*3))\n')
    await waitFor(() => live.includes('BACK-9'))
    back.runtime.process.kill(pty.id)
    await waitFor(() => ended)
   }, 30_000)

  it('T-I-23.2.12 a terminal the server app started for itself is shown on a joined screen', async () => {
    // As the server app's terminal session does (ipc/terminal.ts): output and exit
    // into the workspace's terminals, placed by folder and panel.
    const backEnd = manager.resolve('local')
    let onServer = ''
    const handle = await backEnd.process.create(
      { cols: 80, rows: 24, cwd: folderA, shell: '/bin/sh', scopeId: `server-ws:${folderA}` },
      (id, data) => { onServer += data; hub.output(id, data) },
      (id, code) => hub.exit(id, code),
    )
    hub.place(handle.id, { folder: folderA, panelId: 'panel-server' })
    backEnd.process.write(handle.id, 'echo FROM-SERVER-$((5+5))\n')
    await waitFor(() => onServer.includes('FROM-SERVER-10'))

    const laptop = await joinScreen(folderA)
    let onLaptop = ''
    const attached = await laptop.runtime.process.attach!({ panelId: 'panel-server' }, (_id, data) => { onLaptop += data }, () => {})
    expect(attached?.id).toBe(handle.id)
    expect(attached!.replay).toContain('FROM-SERVER-10')
    laptop.runtime.process.write(handle.id, 'echo FROM-LAPTOP-$((6+6))\n')
    await waitFor(() => onServer.includes('FROM-LAPTOP-12') && onLaptop.includes('FROM-LAPTOP-12'))
    expect(count(onLaptop, 'FROM-LAPTOP-12')).toBe(1)
    backEnd.process.kill(handle.id)
  })

  it('T-I-23.2.12 the same screen showing a terminal again (a rebuild of its layout) gets its output once, on the new showing only', async () => {
    const backEnd = manager.resolve('local')
    const handle = await backEnd.process.create(
      { cols: 80, rows: 24, cwd: folderA, shell: '/bin/sh', scopeId: `server-ws:${folderA}` },
      (id, data) => hub.output(id, data),
      (id, code) => hub.exit(id, code),
    )
    hub.place(handle.id, { folder: folderA, panelId: 'panel-again' })
    const laptop = await joinScreen(folderA)
    let first = ''
    let second = ''
    await laptop.runtime.process.attach!({ panelId: 'panel-again' }, (_id, data) => { first += data }, () => {})
    const again = await laptop.runtime.process.attach!({ panelId: 'panel-again' }, (_id, data) => { second += data }, () => {})
    expect(again?.id).toBe(handle.id)
    first = ''
    backEnd.process.write(handle.id, 'echo AGAIN-$((7+7))\n')
    await waitFor(() => second.includes('AGAIN-14'))
    await new Promise(r => setTimeout(r, 200))
    expect(count(second, 'AGAIN-14')).toBe(1)
    expect(first).toBe('')
    backEnd.process.kill(handle.id)
  })

  it('T-I-23.2.12 nothing to show: no terminal for the panel, another folder\'s panel, or one that has ended', async () => {
    const laptop = await joinScreen(folderA)
    await expect(laptop.runtime.process.attach!({ panelId: 'panel-none' }, () => {}, () => {})).resolves.toBeNull()

    let exited = false
    const pty = await laptop.runtime.process.create(
      { cols: 80, rows: 24, cwd: folderA, shell: '/bin/sh', scopeId: 'srv_screen7', panelId: 'panel-a-only' },
      () => {}, () => { exited = true },
    )
    // A screen on another folder never sees folder A's terminal.
    const other = await joinScreen(folderB)
    await expect(other.runtime.process.attach!({ panelId: 'panel-a-only' }, () => {}, () => {})).resolves.toBeNull()

    laptop.runtime.process.write(pty.id, 'exit 0\n')
    await waitFor(() => exited)
    await expect(laptop.runtime.process.attach!({ panelId: 'panel-a-only' }, () => {}, () => {})).resolves.toBeNull()
  })

  it('T-I-23.2.12 a back end reached on its own (no join) never offers it: the call is refused as needing an update, nothing is sent', async () => {
    const direct = manager.resolve('local')
    await expect(direct.process.attach!({ panelId: 'panel-shared' }, () => {}, () => {})).rejects.toMatchObject({ code: 'runtime-feature-missing:pty.attach' })
  })
})
