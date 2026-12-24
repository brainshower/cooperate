// Integration coverage for the `cooperate` CLI: the REAL esbuild-bundled binary run as
// a child process, talking to a REAL local http.Server over a real loopback
// socket — no injected fetch. This proves the whole wire path the unit test in
// workspaceCli.test.ts cannot: env → HTTP POST with Bearer auth → server parse → scripted
// response → formatted stdout + exit code.
//
// Boundary: most cases use a scripted server response to isolate the CLI wire
// contract. T-I-3.2.01 … 03 route that same real socket through the production
// reverse endpoint and dispatch core, faking only Electron's window/renderer edge.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import http from 'node:http'
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Actor } from '../shared/types'
import { ACCENT_COLORS } from '../shared/colors'
import { createActorCapabilityStore } from '../main/actorCapabilityStore'
import { createActorOperations } from '../main/actorOperations'
import { CATE_HOST_FORWARD, CATE_HOST_FORWARD_REPLY } from '../shared/ipc-channels'

const { ipcMain, onHandlers } = vi.hoisted(() => {
  const onHandlers = new Map<string, Array<(...args: unknown[]) => void>>()
  return {
    onHandlers,
    ipcMain: {
      handle: vi.fn(),
      on: (channel: string, handler: (...args: unknown[]) => void) => {
        const handlers = onHandlers.get(channel) ?? []
        handlers.push(handler)
        onHandlers.set(channel, handlers)
      },
    },
  }
})
vi.mock('electron', () => ({
  ipcMain,
  app: { on: vi.fn() },
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
}))

const { activeWindow, windowsById, windowPanelList } = vi.hoisted(() => ({
  activeWindow: { value: undefined as unknown },
  windowsById: new Map<number, unknown>(),
  windowPanelList: { value: [] as Array<{
    panelId: string
    type: string
    workspaceId: string
    ownerWindowId: number
    browserJar?: 'authenticated' | 'research'
    name?: string
  }> },
}))
const actors = vi.hoisted(() => ({
  actorForSession: vi.fn(),
  getActor: vi.fn(),
  whoami: vi.fn(),
  listActors: vi.fn(() => []),
  listActiveActors: vi.fn(() => []),
  sessionForCredential: vi.fn(),
  onSessionEnded: vi.fn(() => () => undefined),
}))
vi.mock('../main/windowRegistry', () => ({
  getActiveMainWindow: () => activeWindow.value,
  getWindow: (id: number) => windowsById.get(id),
}))
vi.mock('../main/windowPanels', () => ({
  getWindowPanels: () => windowPanelList.value,
  upsertWindowPanel: vi.fn(),
  revealWindowPanel: vi.fn(() => true),
  removeWindowPanel: vi.fn(),
  subscribeWindowPanels: vi.fn(() => () => undefined),
  subscribeWindowPanelRemoved: vi.fn(() => () => undefined),
}))
vi.mock('../main/actorStore', () => ({ actorStore: actors }))
vi.mock('../main/extensions/ExtensionManager', () => ({
  extensionManager: {
    isKnown: () => true,
    isEnabled: () => true,
    getManifest: () => ({ id: 'terminal', name: 'Terminal', cateApi: ['browser', 'panel'] }),
    init: vi.fn(),
    refresh: vi.fn(async () => {}),
    getCatalogSources: () => [],
    refreshCatalog: vi.fn(async () => {}),
  },
}))
vi.mock('../main/extensions/catalog', () => ({ getCachedCatalog: vi.fn(async () => []) }))
vi.mock('../main/extensions/proxyServer', () => ({
  getProxyUrlFor: vi.fn(),
  identityForGuestUrl: vi.fn(() => ({ extensionId: 'terminal', workspaceId: 'ws-1' })),
  guestOwnsPanel: vi.fn(() => true),
}))
vi.mock('../main/extensions/ExtensionServerManager', () => ({ extensionServerManager: { onChange: () => () => {} } }))
vi.mock('../agent/main/codingManager', () => ({ codingManager: {} }))
vi.mock('../main/extensions/storage', () => ({ getExtensionStorage: vi.fn() }))
vi.mock('../main/workspaceManager', () => ({ getWorkspaceInfo: vi.fn(() => ({ rootPath: '/ws/root' })) }))
vi.mock('../shared/runtimeLocator', () => ({
  LOCAL_RUNTIME_ID: 'local',
  parseLocator: (raw: string) => ({ runtimeId: 'local', path: raw }),
}))
vi.mock('../main/settingsFile', () => ({ getAllSettings: () => ({}), getSetting: () => true }))
vi.mock('../main/themeBootCache', () => ({
  resolveActiveTheme: () => ({ id: 'x', type: 'dark', app: {}, terminal: {} }),
}))
vi.mock('../main/ipc/notifications', () => ({ showOsNotification: vi.fn() }))
vi.mock('../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { createCateApiReverse } from '../main/extensions/extensionHostReverse'
import { registerExtensionHandlers } from '../main/extensions/extensionHostHandlers'
import type { Runtime } from '../main/runtime/types'
import { makeTestTemp } from '../test/testTempFolder'

// --- The scripted server -----------------------------------------------------

interface CapturedRequest {
  method: string
  args: unknown
  clientId: string | undefined
  callerPanelId: string | undefined
  originCwd: string | undefined
  authHeader: string | undefined
  actorTokenHeader: string | undefined
}

interface ScriptedResponse {
  status: number
  body: unknown
}

let server: http.Server
let baseUrl = ''
let lastRequest: CapturedRequest | undefined
let requests: CapturedRequest[] = []
// Each test sets the reply the server should give; defaults to a bland success.
let nextResponse: ScriptedResponse = { status: 200, body: { result: null } }
let responseQueue: ScriptedResponse[] = []
// `cate.panel.list` is answered from here (used by --panel resolution), so a
// scripted `nextResponse` for a targeted command isn't consumed by the lookup.
let panelsForList: unknown[] = []
let actorsForList: unknown[] = []
let actorState: { id: string; displayName: string; kind: 'agent'; color?: string; capabilities: unknown[] } | undefined
let requestResponder: ((request: CapturedRequest) => Promise<ScriptedResponse>) | undefined

function startServer(): Promise<void> {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', async () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let parsed: {
          method?: unknown
          args?: unknown
          clientId?: unknown
          callerPanelId?: unknown
          originCwd?: unknown
        } = {}
        try {
          parsed = raw ? JSON.parse(raw) : {}
        } catch {
          /* leave parsed empty; a test can still assert on the raw failure */
        }
        lastRequest = {
          method: typeof parsed.method === 'string' ? parsed.method : '',
          args: parsed.args,
          clientId: typeof parsed.clientId === 'string' ? parsed.clientId : undefined,
          callerPanelId: typeof parsed.callerPanelId === 'string' ? parsed.callerPanelId : undefined,
          originCwd: typeof parsed.originCwd === 'string' ? parsed.originCwd : undefined,
          authHeader: req.headers['authorization'],
          actorTokenHeader: typeof req.headers['x-cooperate-actor-token'] === 'string'
            ? req.headers['x-cooperate-actor-token']
            : undefined,
        }
        requests.push(lastRequest)
        // Answer a --panel resolution lookup from panelsForList; everything else
        // gets the test's scripted nextResponse.
        if (actorState && lastRequest.method === 'cate.actor.name') {
          const displayName = (lastRequest.args as { displayName?: unknown })?.displayName
          if (typeof displayName === 'string') actorState = { ...actorState, displayName }
        }
        const reply: ScriptedResponse = requestResponder
          ? await requestResponder(lastRequest)
          : actorState
          && (lastRequest.method === 'cate.actor.name' || lastRequest.method === 'cate.actor.whoami')
          ? { status: 200, body: { result: actorState } }
          : lastRequest.method === 'cate.panel.list' && panelsForList.length > 0
          ? { status: 200, body: { result: panelsForList } }
          : lastRequest.method === 'cate.actor.list' && actorsForList.length > 0
            ? { status: 200, body: { result: actorsForList } }
            : responseQueue.shift() ?? nextResponse
        const json = JSON.stringify(reply.body ?? null)
        res.writeHead(reply.status, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(json),
        })
        res.end(json)
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      baseUrl = `http://127.0.0.1:${port}`
      resolve()
    })
  })
}

// --- Build the real CLI once -------------------------------------------------

let tmpDir = ''
let cliPath = ''
let gatePath = ''
let reverseEndpoint: ReturnType<typeof createCateApiReverse> | undefined
let reverseConnection = 0

function makeReverseRuntime(): { runtime: Runtime; output: (connectionId: string) => Buffer } {
  const chunks = new Map<string, Buffer[]>()
  const runtime = {
    tunnel: {
      write: (connectionId: string, b64: string) => {
        const output = chunks.get(connectionId) ?? []
        output.push(Buffer.from(b64, 'base64'))
        chunks.set(connectionId, output)
      },
      close: vi.fn(),
      ack: vi.fn(),
    },
  } as unknown as Runtime
  return {
    runtime,
    output: (connectionId) => Buffer.concat(chunks.get(connectionId) ?? []),
  }
}

function invokeReverse(
  endpoint: ReturnType<typeof createCateApiReverse>,
  output: (connectionId: string) => Buffer,
  captured: CapturedRequest,
): Promise<ScriptedResponse> {
  const body = JSON.stringify({
    method: captured.method,
    args: captured.args,
    ...(captured.clientId ? { clientId: captured.clientId } : {}),
    ...(captured.callerPanelId ? { callerPanelId: captured.callerPanelId } : {}),
    ...(captured.originCwd ? { originCwd: captured.originCwd } : {}),
  })
  const connectionId = `cli-integration-${++reverseConnection}`
  const headers = [
    'POST / HTTP/1.1',
    'Host: 127.0.0.1',
    'Connection: close',
    'Content-Type: application/json',
    `Content-Length: ${Buffer.byteLength(body)}`,
    ...(captured.authHeader ? [`Authorization: ${captured.authHeader}`] : []),
    ...(captured.actorTokenHeader ? [`X-CoOperate-Actor-Token: ${captured.actorTokenHeader}`] : []),
  ]
  const duplex = endpoint.feedConnection(connectionId)
  duplex.push(Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}`, 'utf8'))

  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('reverse endpoint did not reply')), 2000)
    const poll = setInterval(() => {
      const text = output(connectionId).toString('utf8')
      const separator = text.indexOf('\r\n\r\n')
      if (separator === -1) return
      const head = text.slice(0, separator)
      const rest = text.slice(separator + 4)
      const length = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? -1)
      if (length < 0 || Buffer.byteLength(rest) < length) return
      clearInterval(poll)
      clearTimeout(deadline)
      resolve({
        status: Number(/HTTP\/1\.1 (\d+)/.exec(head)?.[1] ?? 500),
        body: rest ? JSON.parse(rest) : null,
      })
    }, 2)
  })
}

const realForwards: Array<Record<string, unknown>> = []

function useRealReverse(actor?: Record<string, unknown>): void {
  const reverse = makeReverseRuntime()
  reverseEndpoint = createCateApiReverse({
    extensionId: 'terminal', workspaceId: 'ws-1', token: 'tok123', runtime: reverse.runtime,
    caller: 'first-party', grantedScopes: ['browser', 'panel', 'coding-agent'],
  })
  requestResponder = (request) => invokeReverse(reverseEndpoint!, reverse.output, request)
  if (actor) {
    actors.sessionForCredential.mockReturnValue('terminal-session')
    actors.actorForSession.mockReturnValue(actor)
    actors.getActor.mockReturnValue(actor)
    actors.whoami.mockReturnValue(actor)
  }

  const send = (channel: string, payload: Record<string, unknown>) => {
    if (channel !== CATE_HOST_FORWARD) return
    realForwards.push(payload)
    const result = payload.method === 'cate.panel.list'
      ? [{ panelId: 'browser-1', type: 'browser', name: 'browser-one', browserJar: 'research' }]
      : { ok: true }
    queueMicrotask(() => {
      for (const handler of onHandlers.get(CATE_HOST_FORWARD_REPLY) ?? []) {
        handler({}, { requestId: payload.requestId, ok: true, result })
      }
    })
  }
  const win = { id: 91, isDestroyed: () => false, webContents: { send } }
  activeWindow.value = win
  windowsById.set(91, win)
  windowPanelList.value = [{
    panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', ownerWindowId: 91,
    browserJar: 'research', name: 'browser-one',
  }]
}

async function buildCli(): Promise<void> {
  tmpDir = makeTestTemp('cli-int-')
  cliPath = path.join(tmpDir, 'cli.cjs')
  gatePath = path.join(tmpDir, 'terminate-gate.cjs')
  const electronMockPath = path.join(tmpDir, 'electron-mock.mjs')
  const electronLogMockPath = path.join(tmpDir, 'electron-log-mock.mjs')
  writeFileSync(electronMockPath, "export const app = { getPath: () => '' }\n")
  writeFileSync(electronLogMockPath, `
    const transport = { level: false, maxSize: 0, format: '' }
    export default {
      initialize() {},
      transports: { file: { ...transport }, console: { ...transport } },
      errorHandler: { startCatching() {} },
      info() {}, warn() {}, error() {}, debug() {},
    }
  `)
  // Mirror scripts/build-runtime-tarball.mjs's CLI build exactly.
  await build({
    entryPoints: [path.join(__dirname, 'workspaceCli.ts')],
    outfile: cliPath,
    platform: 'node',
    format: 'cjs',
    bundle: true,
    target: `node${process.versions.node.split('.')[0]}`,
    logLevel: 'silent',
  })
  await build({
    stdin: {
      contents: `
        import { createActorCapabilityStore } from ${JSON.stringify(path.join(__dirname, '../main/actorCapabilityStore.ts'))}
        const store = createActorCapabilityStore({ dir: process.env.CATE_GATE_DIR })
        const caller = { id: 'agent:caller', displayName: 'Caller', kind: 'agent', createdAt: new Date().toISOString() }
        const target = { id: 'agent:target', displayName: 'Target', kind: 'agent', createdAt: new Date().toISOString() }
        store.grantCapability(caller.id, 'observe', target.id)
        if (process.env.CATE_GATE_ALLOW_TERMINATE === '1') {
          store.grantCapability(caller.id, 'terminate', target.id)
        }
        try {
          store.requireCapability(caller, 'terminate', target)
          process.stdout.write('authorized\\n')
        } catch (error) {
          process.stderr.write(String(error.code) + ': ' + String(error.message) + '\\n')
          process.exitCode = 1
        }
      `,
      resolveDir: __dirname,
      sourcefile: 'terminate-gate.ts',
      loader: 'ts',
    },
    outfile: gatePath,
    platform: 'node',
    format: 'cjs',
    bundle: true,
    target: `node${process.versions.node.split('.')[0]}`,
    alias: { electron: electronMockPath, 'electron-log/main': electronLogMockPath },
    logLevel: 'silent',
  })
}

// --- Spawn the real binary ---------------------------------------------------

interface RunResult {
  code: number
  stdout: string
  stderr: string
}

function runCli(args: string[], env: Record<string, string>): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [cliPath, ...args],
      { env, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        // execFile hands a non-zero exit as err.code (a number). A clean exit → null.
        const e = err as (Error & { code?: number | string }) | null
        const code = e ? (typeof e.code === 'number' ? e.code : 1) : 0
        resolve({ code, stdout, stderr })
      },
    )
  })
}

/** Base child env with the loopback endpoint + bearer token Cate would inject. */
function connectedEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    COOPERATE_API: baseUrl,
    COOPERATE_TOKEN: 'tok123',
  }
}

beforeAll(async () => {
  registerExtensionHandlers()
  await Promise.all([buildCli(), startServer()])
}, 60_000)

afterAll(() => {
  server?.close()
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true })
})

afterEach(() => {
  reverseEndpoint?.dispose()
  reverseEndpoint = undefined
  requestResponder = undefined
  reverseConnection = 0
  realForwards.length = 0
  activeWindow.value = undefined
  windowsById.clear()
  windowPanelList.value = []
  actors.actorForSession.mockReset()
  actors.getActor.mockReset()
  actors.whoami.mockReset()
  actors.sessionForCredential.mockReset()
  lastRequest = undefined
  requests = []
  panelsForList = []
  actorsForList = []
  actorState = undefined
  nextResponse = { status: 200, body: { result: null } }
  responseQueue = []
})

describe('cooperate CLI — real binary over a real socket', () => {
  it('AUX-2.3.22 capabilities serializes host grants over the CLI wire', async () => {
    const grants = [
      { holderActorId: 'agent:a', capability: 'observe', targetActorId: 'human:one' },
      { holderActorId: 'agent:a', capability: 'observe', targetActorId: 'agent:b' },
    ]
    nextResponse = { status: 200, body: { result: grants } }
    const result = await runCli(['agent', 'capabilities', '--json'], connectedEnv())
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toStrictEqual(grants)
    expect(lastRequest).toMatchObject({ method: 'cate.actor.capabilities', args: {} })
  }, 20_000)

  it('AUX-2.3.23 status resolves an actor name and serializes host status', async () => {
    actorsForList = [{ id: 'human:one', displayName: 'Matt', kind: 'human' }]
    nextResponse = { status: 200, body: { result: { lifecycle: 'running', activity: 'idle' } } }
    const result = await runCli(['agent', 'status', 'Matt', '--json'], connectedEnv())
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toStrictEqual({ lifecycle: 'running', activity: 'idle' })
    expect(requests.map((request) => request.method)).toStrictEqual(['cate.actor.list', 'cate.actor.status'])
    expect(lastRequest?.args).toStrictEqual({ actorId: 'human:one' })
  }, 20_000)

  it('AUX-2.3.24 actor history resolves a name and serializes host records', async () => {
    actorsForList = [{ id: 'agent:a', displayName: 'Agent A', kind: 'agent' }]
    const visible = {
      actorId: 'agent:a', delegatedFrom: null, action: 'browser.click',
      targetId: 'research-1', targetKind: 'panel', timestamp: '2026-08-28T12:00:00.000Z',
    }
    nextResponse = { status: 200, body: { result: [visible] } }
    const result = await runCli(['agent', 'history', 'Agent A', '--json'], connectedEnv())
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toStrictEqual([visible])
    expect(lastRequest).toMatchObject({ method: 'cate.actor.history', args: { actorId: 'agent:a' } })
  }, 20_000)

  it('T-I-2.3.04 a child-process terminate gate reads a real store', async () => {
    async function runGate(allowTerminate: boolean): Promise<RunResult> {
      const gateDir = makeTestTemp('gate-')
      const result = await new Promise<RunResult>((resolve) => {
        execFile(process.execPath, [gatePath], {
          env: {
            ...process.env,
            CATE_GATE_DIR: gateDir,
            CATE_GATE_ALLOW_TERMINATE: allowTerminate ? '1' : '0',
          },
          timeout: 15_000,
        }, (error, stdout, stderr) => {
          const caught = error as (Error & { code?: number | string }) | null
          resolve({ code: typeof caught?.code === 'number' ? caught.code : caught ? 1 : 0, stdout, stderr })
        })
      })
      rmSync(gateDir, { recursive: true, force: true })
      return result
    }

    const denied = await runGate(false)
    expect(denied.code).not.toBe(0)
    expect(denied.stderr).toContain("capability-missing: Actor Caller does not hold 'terminate' on Target")

    const allowed = await runGate(true)
    expect(allowed).toMatchObject({ code: 0, stdout: 'authorized\n', stderr: '' })
  }, 20_000)

  it('T-I-2.2.01 cooperate panel claim, release, claims run over the wire in sequence', async () => {
    panelsForList = [{ panelId: 'panel-research', type: 'browser', name: 'research' }]
    for (const argv of [
      ['panel', 'claim', 'research'],
      ['panel', 'claims'],
      ['panel', 'release', 'research'],
      ['panel', 'claims'],
    ]) {
      const result = await runCli(argv, connectedEnv())
      expect(result.code, result.stderr).toBe(0)
    }
    expect(requests.map((request) => request.method)).toStrictEqual([
      'cate.panel.list', 'cate.panel.claim',
      'cate.panel.claims',
      'cate.panel.list', 'cate.panel.release',
      'cate.panel.claims',
    ])
  }, 20_000)

  it('T-I-2.2.02 cooperate panel set, clear, current run over the wire', async () => {
    panelsForList = [{ panelId: 'panel-research', type: 'browser', name: 'research' }]
    for (const argv of [
      ['panel', 'set', 'research'],
      ['panel', 'current'],
      ['panel', 'clear'],
      ['panel', 'current'],
    ]) {
      const result = await runCli(argv, connectedEnv())
      expect(result.code, result.stderr).toBe(0)
    }
    expect(requests.map((request) => request.method)).toStrictEqual([
      'cate.panel.list', 'cate.panel.target.set',
      'cate.panel.target.current',
      'cate.panel.target.clear',
      'cate.panel.target.current',
    ])
  }, 20_000)

  it('T-I-2.2.03 cooperate panel rename runs over the wire and find returns the renamed panel', async () => {
    panelsForList = [{ panelId: 'panel-research', type: 'browser', name: 'draft' }]
    const renamed = await runCli(['panel', 'rename', 'draft', 'research'], connectedEnv())
    expect(renamed.code, renamed.stderr).toBe(0)
    const found = await runCli(['panel', 'find', 'research'], connectedEnv())
    expect(found.code, found.stderr).toBe(0)
    expect(requests.map((request) => request.method)).toStrictEqual([
      'cate.panel.list', 'cate.panel.rename', 'cate.panel.find',
    ])
    expect(requests[1].args).toStrictEqual({ panelId: 'panel-research', name: 'research' })
  }, 20_000)

  it('T-I-2.2.04 cooperate panel find returns the panel id and current owner', async () => {
    nextResponse = { status: 200, body: { result: {
      panelId: 'panel-research', panelName: 'research', owner: 'agent:codex:one',
    } } }
    const found = await runCli(['panel', 'find', 'research', '--json'], connectedEnv())
    expect(found.code, found.stderr).toBe(0)
    expect(JSON.parse(found.stdout)).toStrictEqual({
      panelId: 'panel-research', panelName: 'research', owner: 'agent:codex:one',
    })
    expect(lastRequest).toMatchObject({ method: 'cate.panel.find', args: { name: 'research' } })
  }, 20_000)

  it('T-I-2.2.05 cross-actor browser write rejection exits non-zero and names the owner', async () => {
    panelsForList = [{ panelId: 'panel-a', type: 'browser', name: 'agent-a-panel' }]
    nextResponse = { status: 200, body: { result: {
      ok: false,
      code: 'claim-held-by-other',
      message: 'Panel panel-a is claimed by Agent A (agent)',
    } } }
    const result = await runCli(['browser', 'click', '#go', '--panel', 'agent-a-panel'], connectedEnv())
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('claim-held-by-other')
    expect(result.stderr).toContain('Agent A (agent)')
    expect(lastRequest).toMatchObject({ method: 'cate.browser.command' })
  }, 20_000)

  it('T-I-2.2.06 cooperate panel history returns ordered REQ-026 records', async () => {
    panelsForList = [{ panelId: 'panel-a', type: 'browser', name: 'research' }]
    const records = [
      {
        actorId: 'agent:codex:a', delegatedFrom: null, action: 'click', targetId: 'panel-a',
        targetKind: 'panel', timestamp: '2026-08-27T12:00:00.000Z',
      },
      {
        actorId: 'agent:codex:a', delegatedFrom: null, action: 'type', targetId: 'panel-a',
        targetKind: 'panel', timestamp: '2026-08-27T12:00:01.000Z',
      },
    ]
    nextResponse = { status: 200, body: { result: records } }
    const result = await runCli(['panel', 'history', 'research', '--json'], connectedEnv())
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toStrictEqual(records)
    expect(lastRequest).toMatchObject({ method: 'cate.panel.history', args: { panelId: 'panel-a' } })
  }, 20_000)

  it('T-I-2.2.07 panel set succeeds without a claim, then browser write names the owner', async () => {
    panelsForList = [{ panelId: 'panel-a', type: 'browser', name: 'research' }]
    responseQueue = [
      { status: 200, body: { result: { panelId: 'panel-a', panelName: 'research' } } },
      { status: 200, body: { result: {
        ok: false, code: 'claim-held-by-other',
        message: 'Panel panel-a is claimed by Agent A (agent)',
      } } },
    ]
    const selected = await runCli(['panel', 'set', 'research'], connectedEnv())
    expect(selected.code, selected.stderr).toBe(0)
    expect(selected.stdout).not.toContain('rename')
    const write = await runCli(['browser', 'click', '#go'], connectedEnv())
    expect(write.code).not.toBe(0)
    expect(write.stderr).toContain('Agent A (agent)')
    expect(requests.map((request) => request.method)).toContain('cate.panel.target.set')
    expect(lastRequest?.method).toBe('cate.browser.command')
  }, 20_000)

  it('T-I-2.2.08 browser write without panel or current target lists current claims verbatim', async () => {
    nextResponse = { status: 200, body: { result: {
      ok: false, code: 'no-target-panel', message: 'No target panel. Current claims: panel-a, panel-b',
    } } }
    const result = await runCli(['browser', 'click', '#go'], connectedEnv())
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('no-target-panel')
    expect(result.stderr).toContain('Current claims: panel-a, panel-b')
    expect(lastRequest?.method).toBe('cate.browser.command')
  }, 20_000)

  it('T-I-2.2.09 Pi invokes every Phase 2.2 ownership and targeting verb', async () => {
    panelsForList = [{ panelId: 'panel-a', type: 'browser', name: 'research' }]
    const env = { ...connectedEnv(), CATE_API_CALLER: 'cate-agent' }
    for (const argv of [
      ['panel', 'claim', 'research'],
      ['panel', 'release', 'research'],
      ['panel', 'claims'],
      ['panel', 'set', 'research'],
      ['panel', 'clear'],
      ['panel', 'current'],
      ['panel', 'find', 'research'],
      ['panel', 'rename', 'research', 'review'],
    ]) {
      const result = await runCli(argv, env)
      expect(result.code, `${argv.join(' ')}: ${result.stderr}`).toBe(0)
    }
    expect(requests.map((request) => request.method)).toStrictEqual(expect.arrayContaining([
      'cate.panel.claim', 'cate.panel.release', 'cate.panel.claims',
      'cate.panel.target.set', 'cate.panel.target.clear', 'cate.panel.target.current',
      'cate.panel.find', 'cate.panel.rename',
    ]))
  }, 20_000)

  it('T-I-2.2.10 cooperate panel release --all releases every claim the caller holds', async () => {
    const result = await runCli(['panel', 'release', '--all'], connectedEnv())
    expect(result.code, result.stderr).toBe(0)
    expect(lastRequest).toMatchObject({ method: 'cate.panel.release', args: { all: true } })
  }, 20_000)

  it('T-I-2.1.01 whoami from a terminal agent returns its actor shape with exit 0', async () => {
    const actor = {
      id: 'agent:codex:cli-session-1',
      displayName: 'Codex',
      kind: 'agent',
      createdAt: '2026-08-26T12:00:00.000Z',
      capabilities: [],
    }
    nextResponse = { status: 200, body: { result: actor } }
    const result = await runCli(
      ['agent', 'whoami', '--json'],
      { ...connectedEnv(), COOPERATE_CLI_SESSION_ID: 'cli-session-1' },
    )
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toStrictEqual(actor)
    expect(lastRequest?.method).toBe('cate.actor.whoami')
  }, 20_000)

  it('T-I-2.1.02 whoami from pi returns its actor shape', async () => {
    nextResponse = { status: 200, body: { result: {
      id: 'cate-agent:workspace-1:panel-1',
      displayName: 'Cate Agent',
      kind: 'agent',
      createdAt: '2026-08-26T12:00:00.000Z',
      capabilities: [],
    } } }
    const result = await runCli(['agent', 'whoami'], {
      ...connectedEnv(),
      COOPERATE_PANEL_ID: 'panel-1',
    })
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('Cate Agent (agent)')
    expect(lastRequest?.method).toBe('cate.actor.whoami')
  }, 20_000)

  it('T-I-2.1.03 agent list renders human, terminal agent, and pi with kind indicators and ids', async () => {
    nextResponse = { status: 200, body: { result: [
      { id: 'human:one', displayName: 'Matt', kind: 'human' },
      { id: 'agent:claude-code:one', displayName: 'Claude Code', kind: 'agent' },
      { id: 'cate-agent:workspace:panel', displayName: 'Cate Agent', kind: 'agent' },
    ] } }
    const result = await runCli(['agent', 'list'], connectedEnv())
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout.trim().split('\n')).toStrictEqual([
      'Matt (human)\thuman:one',
      'Claude Code (agent)\tagent:claude-code:one',
      'Cate Agent (agent)\tcate-agent:workspace:panel',
    ])
  }, 20_000)

  it('T-I-2.1.04 self-name changes the actor and a subsequent whoami shows it', async () => {
    actorState = { id: 'agent:codex:one', displayName: 'Codex', kind: 'agent', capabilities: [] }
    const renamed = await runCli(['agent', 'name', 'researcher'], connectedEnv())
    expect(renamed.code, renamed.stderr).toBe(0)
    expect(lastRequest?.method).toBe('cate.actor.name')
    const whoami = await runCli(['agent', 'whoami'], connectedEnv())
    expect(whoami.code, whoami.stderr).toBe(0)
    expect(whoami.stdout).toContain('researcher (agent)')
  }, 20_000)

  it('T-I-2.1.05 self-name collision returns name-taken and exits non-zero', async () => {
    nextResponse = { status: 200, body: { result: {
      ok: false,
      code: 'name-taken',
      message: "Name 'Matt' is already taken",
    } } }
    const result = await runCli(['agent', 'name', 'Matt'], connectedEnv())
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('name-taken')
  }, 20_000)

  it('T-I-2.1.06 first-party rename resolves a human-entered name to id at the CLI boundary', async () => {
    actorsForList = [{ id: 'agent:codex:one', displayName: 'Codex', kind: 'agent' }]
    nextResponse = { status: 200, body: { result: {
      id: 'agent:codex:one', displayName: 'Scout', kind: 'agent', capabilities: [],
    } } }
    const result = await runCli(['agent', 'rename', 'Codex', 'Scout'], connectedEnv())
    expect(result.code, result.stderr).toBe(0)
    expect(requests.map((request) => request.method)).toStrictEqual(['cate.actor.list', 'cate.actor.rename'])
    expect(lastRequest?.args).toStrictEqual({ actorId: 'agent:codex:one', displayName: 'Scout' })
  }, 20_000)

  it('T-I-2.1.07 terminal caller cannot invoke human override rename', async () => {
    actorsForList = [{ id: 'agent:codex:one', displayName: 'Codex', kind: 'agent' }]
    nextResponse = { status: 200, body: { result: {
      ok: false,
      code: 'first-party-only',
      message: 'Only the human can rename another actor',
    } } }
    const result = await runCli(
      ['agent', 'rename', 'Codex', 'Scout'],
      { ...connectedEnv(), COOPERATE_CLI_SESSION_ID: 'terminal-agent' },
    )
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('first-party-only')
  }, 20_000)

  it('T-I-2.1.08 whoami resolves the renamed displayName on the next call', async () => {
    actorState = { id: 'agent:codex:one', displayName: 'Codex', kind: 'agent', capabilities: [] }
    const renamed = await runCli(['agent', 'name', 'Fresh Name'], connectedEnv())
    expect(renamed.code, renamed.stderr).toBe(0)
    const result = await runCli(['agent', 'whoami'], connectedEnv())
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('Fresh Name (agent)')
  }, 20_000)

  it('T-I-3.1.01 whoami JSON includes the stored actor colour', async () => {
    const actor = {
      id: 'agent:codex:colour', displayName: 'Codex', kind: 'agent',
      color: '#d05c5c', createdAt: '2026-09-07T00:00:00.000Z', capabilities: [],
    }
    nextResponse = { status: 200, body: { result: actor } }
    const result = await runCli(['agent', 'whoami', '--json'], connectedEnv())
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).color).toBe(actor.color)
  }, 20_000)

  it('T-I-3.1.02 list JSON includes colour on every returned actor', async () => {
    actorsForList = [
      { id: 'agent:a', displayName: 'A', kind: 'agent', color: '#d05c5c' },
      { id: 'agent:b', displayName: 'B', kind: 'agent', color: '#e09040' },
    ]
    const result = await runCli(['agent', 'list', '--json'], connectedEnv())
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).map((actor: { color: string }) => actor.color))
      .toStrictEqual(['#d05c5c', '#e09040'])
  }, 20_000)

  it('T-I-3.1.03 list colour does not widen server-filtered actor visibility', async () => {
    const visibilityDir = makeTestTemp('cli-visibility-')
    try {
      const caller: Actor = {
        id: 'agent:self', displayName: 'Self', kind: 'agent',
        color: ACCENT_COLORS[1], createdAt: '2026-09-07T00:00:00.000Z',
      }
      const hidden: Actor = {
        id: 'agent:hidden', displayName: 'Hidden', kind: 'agent',
        color: ACCENT_COLORS[2], createdAt: '2026-09-07T00:01:00.000Z',
      }
      const capabilityStore = createActorCapabilityStore({ dir: visibilityDir })
      const operations = createActorOperations({
        capabilityStore,
        listActiveActors: () => [caller, hidden],
      })
      actorsForList = operations.listActors(caller)

      const result = await runCli(['agent', 'list', '--json'], connectedEnv())
      expect(result.code, result.stderr).toBe(0)
      expect(JSON.parse(result.stdout)).toStrictEqual([{ ...caller, isSelf: true }])
      expect(result.stdout).not.toContain(hidden.id)
    } finally {
      rmSync(visibilityDir, { recursive: true, force: true })
    }
  }, 20_000)

  it('T-I-3.1.04 rejects both possible actor colour mutation CLI verbs', async () => {
    for (const command of ['color', 'set-color']) {
      const result = await runCli(['agent', command, '#d05c5c'], connectedEnv())
      expect(result.code).not.toBe(0)
      expect(result.stderr).toContain('unknown agent command')
    }
    expect(requests).toStrictEqual([])
  }, 20_000)

  it('T-I-3.1.05 reflects a human colour change on the next whoami call', async () => {
    actorState = {
      id: 'agent:codex:one', displayName: 'Codex', kind: 'agent', color: '#d05c5c', capabilities: [],
    }
    const before = await runCli(['agent', 'whoami', '--json'], connectedEnv())
    actorState = { ...actorState, color: '#6bbf5c' }
    const after = await runCli(['agent', 'whoami', '--json'], connectedEnv())
    expect(JSON.parse(before.stdout).color).toBe('#d05c5c')
    expect(JSON.parse(after.stdout).color).toBe('#6bbf5c')
  }, 20_000)

  it('T-I-3.2.01 authenticated terminal browser command forwards its actor id', async () => {
    const actor = {
      id: 'agent:codex:terminal-session', displayName: 'Researcher', kind: 'agent',
      color: '#d05c5c', createdAt: '2026-09-08T00:00:00.000Z',
    }
    useRealReverse(actor)
    const env = {
      ...connectedEnv(),
      COOPERATE_ACTOR_TOKEN: 'terminal-actor-token',
      COOPERATE_CLI_SESSION_ID: 'terminal-session',
    }
    const claimed = await runCli(['panel', 'claim', 'browser-one'], env)
    expect(claimed.code, claimed.stderr).toBe(0)
    realForwards.length = 0

    const clicked = await runCli(['browser', 'click', '#go', '--panel', 'browser-one'], env)

    expect(clicked.code, clicked.stderr).toBe(0)
    const forwarded = realForwards.find((payload) => payload.method === 'cate.browser.command')
    expect(forwarded?.actor).toStrictEqual({
      id: actor.id, displayName: actor.displayName, kind: actor.kind, color: actor.color,
    })
  }, 20_000)

  it('T-I-3.2.02 forwarded actor name and colour match real CLI whoami output', async () => {
    const actor = {
      id: 'agent:codex:terminal-session', displayName: 'Independent Researcher', kind: 'agent',
      color: '#6bbf5c', createdAt: '2026-09-08T00:00:00.000Z',
    }
    useRealReverse(actor)
    const env = {
      ...connectedEnv(),
      COOPERATE_ACTOR_TOKEN: 'terminal-actor-token',
      COOPERATE_CLI_SESSION_ID: 'terminal-session',
    }
    const whoami = await runCli(['agent', 'whoami', '--json'], env)
    expect(whoami.code, whoami.stderr).toBe(0)
    const reported = JSON.parse(whoami.stdout) as { displayName: string; color: string }
    const claimed = await runCli(['panel', 'claim', 'browser-one'], env)
    expect(claimed.code, claimed.stderr).toBe(0)
    realForwards.length = 0

    const clicked = await runCli(['browser', 'click', '#go', '--panel', 'browser-one'], env)

    expect(clicked.code, clicked.stderr).toBe(0)
    const forwarded = realForwards.find((payload) => payload.method === 'cate.browser.command')
    const forwardedActor = forwarded?.actor as { displayName: string; color: string }
    expect(forwardedActor.displayName).toBe(reported.displayName)
    expect(forwardedActor.color).toBe(reported.color)
  }, 20_000)

  it('T-I-3.2.03 legacy client-id caller drives a browser read without an actor', async () => {
    useRealReverse()
    const env = { ...connectedEnv(), COOPERATE_CLI_SESSION_ID: 'legacy-client' }

    const snapshot = await runCli(['browser', 'snapshot', '--panel', 'browser-one'], env)

    expect(snapshot.code, snapshot.stderr).toBe(0)
    const forwarded = realForwards.find((payload) => payload.method === 'cate.browser.readCommand')
    expect(forwarded).toBeDefined()
    expect(forwarded).not.toHaveProperty('actor')
  }, 20_000)

  it('1. version: POSTs method + bearer, prints the scalar; --json prints valid JSON', async () => {
    nextResponse = { status: 200, body: { result: 2 } }

    const human = await runCli(['version'], connectedEnv())
    expect(human.code).toBe(0)
    expect(human.stdout.trim()).toBe('2')
    expect(lastRequest?.method).toBe('cate.version')
    expect(lastRequest?.args).toStrictEqual({})
    expect(lastRequest?.authHeader).toBe('Bearer tok123')

    const asJson = await runCli(['version', '--json'], connectedEnv())
    expect(asJson.code).toBe(0)
    expect(asJson.stdout.trim()).toBe('2')
    expect(JSON.parse(asJson.stdout)).toBe(2)
  }, 20_000)

  it('2. browser open <url> --panel <short id>: resolves the id via list, sends the FULL panelId', async () => {
    // The user copies the short 8-char id that `list` prints; the CLI resolves it
    // to the full id (an extra cate.panel.list lookup) before dispatching.
    const fullId = 'a1b2c3d4e5f6g7h8'
    panelsForList = [{ panelId: fullId, type: 'browser', url: 'https://x.test', focused: true }]
    nextResponse = { status: 200, body: { result: { panelId: fullId, url: 'https://x.test' } } }

    const r = await runCli(['browser', 'open', 'https://x.test', '--panel', 'a1b2c3d4'], connectedEnv())
    expect(r.code).toBe(0)
    expect(r.stdout.trim()).toBe('https://x.test')
    // Two calls over the wire: the resolution lookup, then the real open.
    expect(requests.map((q) => q.method)).toStrictEqual(['cate.panel.list', 'cate.browser.open'])
    expect(lastRequest?.args).toStrictEqual({ url: 'https://x.test', newTab: true, panelId: fullId })
  }, 20_000)

  it('T-I-2.5.01 bare browser open returns the new panel and its claim becomes current', async () => {
    nextResponse = { status: 200, body: { result: {
      panelId: 'browser-new', url: 'https://example.test',
      owner: 'agent:codex:a', creatorActorId: 'agent:codex:a',
    } } }
    const opened = await runCli(['browser', 'open', 'https://example.test', '--json'], connectedEnv())
    expect(opened.code, opened.stderr).toBe(0)
    expect(JSON.parse(opened.stdout)).toMatchObject({ panelId: 'browser-new', owner: 'agent:codex:a' })
    expect(lastRequest).toMatchObject({
      method: 'cate.browser.open',
      args: { url: 'https://example.test', newPanel: true },
    })

    nextResponse = { status: 200, body: { result: [
      { panelId: 'browser-new', panelName: null, current: true },
    ] } }
    const claims = await runCli(['panel', 'claims', '--json'], connectedEnv())
    expect(JSON.parse(claims.stdout)).toStrictEqual([
      { panelId: 'browser-new', panelName: null, current: true },
    ])

    nextResponse = { status: 200, body: { result: { panelId: 'browser-new', panelName: null } } }
    const current = await runCli(['panel', 'current', '--json'], connectedEnv())
    expect(JSON.parse(current.stdout)).toStrictEqual({ panelId: 'browser-new', panelName: null })
  }, 20_000)

  it('T-I-2.5.02 browser open --no-claim creates a panel absent from caller claims', async () => {
    nextResponse = { status: 200, body: { result: {
      panelId: 'browser-free', url: 'https://example.test',
      owner: null, creatorActorId: 'agent:codex:a',
    } } }
    const opened = await runCli([
      'browser', 'open', 'https://example.test', '--no-claim', '--json',
    ], connectedEnv())
    expect(opened.code, opened.stderr).toBe(0)
    expect(JSON.parse(opened.stdout)).toMatchObject({ panelId: 'browser-free', owner: null })
    expect(lastRequest).toMatchObject({
      method: 'cate.browser.open',
      args: { url: 'https://example.test', newPanel: true, noClaim: true },
    })

    nextResponse = { status: 200, body: { result: [] } }
    const claims = await runCli(['panel', 'claims', '--json'], connectedEnv())
    expect(JSON.parse(claims.stdout)).toStrictEqual([])
  }, 20_000)

  it('T-I-2.5.03 claim-holder browser close reaches the shared lifecycle over the wire', async () => {
    panelsForList = [{ panelId: 'browser-close-me', type: 'browser', title: 'Research' }]
    nextResponse = { status: 200, body: { result: { ok: true } } }

    const closed = await runCli([
      'browser', 'close', '--panel', 'browser-c', '--json',
    ], connectedEnv())

    expect(closed.code, closed.stderr).toBe(0)
    expect(JSON.parse(closed.stdout)).toStrictEqual({ ok: true })
    expect(lastRequest).toMatchObject({
      method: 'cate.panel.close',
      args: { panelType: 'browser', panelId: 'browser-close-me' },
    })
  }, 20_000)

  it('T-I-2.5.06 terminal spawn and close carry panel and actor creation names', async () => {
    nextResponse = { status: 200, body: { result: {
      panelId: 'terminal-new', owner: 'agent:codex:a', creatorActorId: 'agent:codex:a',
    } } }
    const spawned = await runCli([
      'terminal', 'spawn', '--name', 'build-shell', '--agent-name', 'Builder', '--json',
    ], connectedEnv())
    expect(spawned.code, spawned.stderr).toBe(0)
    expect(lastRequest).toMatchObject({
      method: 'cate.terminal.spawn', args: { name: 'build-shell', agentName: 'Builder' },
    })

    panelsForList = [{ panelId: 'terminal-new', type: 'terminal', title: 'Terminal', name: 'build-shell' }]
    nextResponse = { status: 200, body: { result: { ok: true } } }
    const closed = await runCli([
      'terminal', 'close', '--panel', 'terminal', '--json',
    ], connectedEnv())
    expect(closed.code, closed.stderr).toBe(0)
    expect(lastRequest).toMatchObject({
      method: 'cate.panel.close', args: { panelType: 'terminal', panelId: 'terminal-new' },
    })
  }, 20_000)

  it('3. native browser snapshot: human output prints the tree; --json returns the raw object', async () => {
    const result = {
      url: 'https://x.test',
      title: 'Example',
      snapshotId: 's1',
      snapshot: '- link "Home" [ref=s1e1]',
    }
    nextResponse = { status: 200, body: { result } }

    const human = await runCli(['browser', 'snapshot'], connectedEnv())
    expect(human.code).toBe(0)
    expect(human.stdout).toContain('[ref=s1e1]')
    expect(human.stdout).toContain('Home')
    expect(lastRequest?.method).toBe('cate.browser.readCommand')
    expect(lastRequest?.args).toStrictEqual({ command: ['snapshot'] })

    const asJson = await runCli(['browser', 'snapshot', '--json'], connectedEnv())
    expect(asJson.code).toBe(0)
    expect(JSON.parse(asJson.stdout)).toStrictEqual(result)
  }, 20_000)

  it('4. in-band {result:{error}} (HTTP 200): exit 1, error on stderr, empty stdout', async () => {
    nextResponse = {
      status: 200,
      body: { result: { error: 'no-browser', method: 'cate.browser.command' } },
    }

    const r = await runCli(['browser', 'reload'], connectedEnv())
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('no-browser')
    expect(r.stdout.trim()).toBe('')
  }, 20_000)

  it('5. transport error (HTTP 401 {error}): exit 1', async () => {
    nextResponse = { status: 401, body: { error: 'unauthorized' } }

    const r = await runCli(['version'], connectedEnv())
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('unauthorized')
  }, 20_000)

  it('6. env unset: exit 3 with the how-to-enable message', async () => {
    const r = await runCli(['browser', 'reload'], { PATH: process.env.PATH ?? '' })
    expect(r.code).toBe(3)
    expect(r.stderr).toContain('COOPERATE_API/COOPERATE_TOKEN unset')
    expect(r.stderr).toContain('Global Settings → Terminal agents')
    // Never reached the server.
    expect(lastRequest).toBeUndefined()
  }, 20_000)

  it('T-I-001 read: posts the documented request shape and formats Markdown to stdout, exit 0', async () => {
    const markdown = '# Heading\n\nBody paragraph with _emphasis_.'
    nextResponse = {
      status: 200,
      body: { result: { empty: false, markdown, chars: markdown.length, estimatedTokens: 11 } },
    }

    const r = await runCli(['browser', 'read', '--selector', '#main'], connectedEnv())
    expect(r.code).toBe(0)
    expect(lastRequest?.method).toBe('cate.browser.readCommand')
    expect(lastRequest?.args).toStrictEqual({ command: ['read', '--selector', '#main'] })

    // Size report first, blank line, then the body — separable by a caller
    // parsing stdout, and never interleaved into the Markdown (REQ-006).
    const [head, ...body] = r.stdout.split('\n\n')
    expect(head.split('\n')).toStrictEqual([`chars: ${markdown.length}`, 'tokens: 11'])
    expect(body.join('\n\n').trim()).toBe(markdown)
  }, 20_000)

  it('T-I-002 read: an empty result yields its reason and an exit distinguishable from success', async () => {
    nextResponse = { status: 200, body: { result: { empty: true, reason: 'no-content' } } }

    const r = await runCli(['browser', 'read'], connectedEnv())
    expect(r.stdout.trim()).toBe('empty: no-content')
    // Not 0 (success), not 2 (usage), not 1/3 (transport) — an empty page is a
    // distinct outcome a caller can branch on without parsing stdout (REQ-005).
    expect(r.code).toBe(4)

    nextResponse = { status: 200, body: { result: { empty: true, reason: 'selector-no-match' } } }
    const scoped = await runCli(['browser', 'read', '--selector', '#nope'], connectedEnv())
    expect(scoped.stdout.trim()).toBe('empty: selector-no-match')
    expect(scoped.code).toBe(4)
  }, 20_000)

  it('T-I-003 read: large output survives the wire intact — length matches, no truncation', async () => {
    // Comfortably past any single socket chunk, so a partial read would show up.
    const markdown = Array.from({ length: 7_000 }, (_, i) => `Line ${i} of the extracted body.`).join('\n\n')
    expect(markdown.length).toBeGreaterThan(200 * 1024)
    nextResponse = {
      status: 200,
      body: { result: { empty: false, markdown, chars: markdown.length, estimatedTokens: 1 } },
    }

    const r = await runCli(['browser', 'read'], connectedEnv())
    expect(r.code).toBe(0)
    const body = r.stdout.split('\n\n').slice(1).join('\n\n').trim()
    expect(body).toHaveLength(markdown.length)
    expect(body).toBe(markdown)
    expect(r.stdout).toContain(`chars: ${markdown.length}`)
    expect(body).toContain('Line 0 of the extracted body.')
    expect(body).toContain('Line 6999 of the extracted body.')
  }, 30_000)

  // --- Permission denial over the wire (Test Plan §4.2) ----------------------
  //
  // The CLI does not enforce permissions; the main-process gate does, and
  // returns the cliPermissionDenied string in band. These assert the CLI
  // surfaces that verbatim with a non-zero exit, which is what an agent sees.

  it('T-I-004 with Control off, click returns the Browser → Control denial, non-zero exit', async () => {
    nextResponse = {
      status: 200,
      body: { result: { error: 'browser-control-disabled: enable Browser → Control in Cate Global Settings → Terminal agents' } },
    }

    const r = await runCli(['browser', 'click', '@s1e4'], connectedEnv())
    expect(r.code).not.toBe(0)
    expect(r.stderr).toContain('browser-control-disabled')
    expect(r.stderr).toContain('Browser → Control')
    expect(r.stdout.trim()).toBe('')
    // An acting verb travels in the acting envelope, not the read one.
    expect(lastRequest?.method).toBe('cate.browser.command')
  }, 20_000)

  it('T-I-005 with Control off, open / navigate / back / read all succeed', async () => {
    const cases: Array<{ argv: string[]; method: string }> = [
      { argv: ['browser', 'open', 'https://x.test'], method: 'cate.browser.open' },
      { argv: ['browser', 'navigate', 'https://x.test'], method: 'cate.browser.open' },
      { argv: ['browser', 'back'], method: 'cate.browser.readCommand' },
      { argv: ['browser', 'read'], method: 'cate.browser.readCommand' },
    ]
    for (const { argv, method } of cases) {
      nextResponse = argv.includes('read')
        ? { status: 200, body: { result: { empty: false, markdown: '# ok', chars: 4, estimatedTokens: 1 } } }
        : { status: 200, body: { result: { url: 'https://x.test' } } }
      const r = await runCli(argv, connectedEnv())
      expect(r.code, `${argv.join(' ')} → ${r.stderr}`).toBe(0)
      expect(lastRequest?.method).toBe(method)
    }
  }, 30_000)

  it('T-I-006 with Navigate off, open is denied naming Browser → Navigate', async () => {
    nextResponse = {
      status: 200,
      body: { result: { error: 'browser-navigate-disabled: enable Browser → Navigate in Cate Global Settings → Terminal agents' } },
    }

    const r = await runCli(['browser', 'open', 'https://x.test'], connectedEnv())
    expect(r.code).not.toBe(0)
    expect(r.stderr).toContain('browser-navigate-disabled')
    expect(r.stderr).toContain('Browser → Navigate')
    // Distinct from the Control denial, so an agent can tell which cell to ask for.
    expect(r.stderr).not.toContain('browser-control-disabled')
  }, 20_000)

  // --- Search over the wire (Test Plan §4.2 T-I-007, §4.4) -------------------

  it('T-I-007 with Search off, cooperate search is denied naming the Search surface', async () => {
    nextResponse = {
      status: 200,
      body: { result: { error: 'search-disabled: enable Search → Control in Cate Global Settings → Terminal agents' } },
    }

    const r = await runCli(['search', 'how rope is made'], connectedEnv())
    expect(r.code).not.toBe(0)
    expect(r.stderr).toContain('search-disabled')
    expect(r.stderr).toContain('Search →')
    expect(r.stdout.trim()).toBe('')
    // Search is its own surface: the denial must not implicate a Browser cell.
    expect(r.stderr).not.toContain('Browser')
    expect(lastRequest?.method).toBe('cate.search.query')
  }, 20_000)

  it('T-I-009 search formats results to stdout and reports the session query count', async () => {
    nextResponse = {
      status: 200,
      body: {
        result: {
          provider: 'p1',
          queryCount: 3,
          results: [
            { title: 'How rope is made', url: 'https://x.test/rope', snippet: 'Twisting.' },
            { title: 'Knots that hold', url: 'https://x.test/knots', snippet: 'Bowline.' },
          ],
        },
      },
    }

    const env = { ...connectedEnv(), COOPERATE_CLI_SESSION_ID: 'cli-session-1' }
    const r = await runCli(['search', 'how', 'rope', 'is', 'made', '--limit', '2'], env)
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain('queries: 3')
    expect(r.stdout).toContain('How rope is made')
    expect(r.stdout).toContain('https://x.test/rope')
    expect(r.stdout).toContain('Knots that hold')
    // The documented request shape reaches the wire, including the session id
    // the counter is scoped to (REQ-015).
    expect(lastRequest?.method).toBe('cate.search.query')
    expect(lastRequest?.args).toStrictEqual({ query: 'how rope is made', limit: 2 })

    // Zero results is a successful search over the wire too (REQ-016).
    nextResponse = { status: 200, body: { result: { provider: 'p1', queryCount: 4, results: [] } } }
    const empty = await runCli(['search', 'nothing at all'], env)
    expect(empty.code, empty.stderr).toBe(0)
    expect(empty.stdout).toContain('(no results)')
    expect(empty.stdout).toContain('queries: 4')
  }, 30_000)

  it('T-I-009 --json carries the full result including provider-returned content', async () => {
    nextResponse = {
      status: 200,
      body: {
        result: {
          provider: 'p1',
          queryCount: 1,
          results: [{ title: 'T', url: 'https://x.test', snippet: 's', content: '# page' }],
        },
      },
    }
    const r = await runCli(['search', 'rope', '--json'], connectedEnv())
    expect(r.code, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout)).toStrictEqual({
      provider: 'p1',
      queryCount: 1,
      results: [{ title: 'T', url: 'https://x.test', snippet: 's', content: '# page' }],
    })
  }, 20_000)

  it('T-I-010 a provider error surfaces as an actionable message with a non-zero exit', async () => {
    const cases = [
      ['missing-key', 'no API key is stored. Add one in Cate Settings → Cate Agent → Search.'],
      ['invalid-key', 'search provider returned HTTP 401'],
      ['quota', 'search provider returned HTTP 402'],
      ['rate-limited', 'search provider returned HTTP 429'],
      ['timeout', 'search request timed out after 15000ms'],
      ['network', 'search request failed: fetch failed'],
      ['provider-error', 'search provider returned HTTP 500'],
    ]
    for (const [code, message] of cases) {
      nextResponse = { status: 200, body: { result: { error: `${code}: ${message}` } } }
      const r = await runCli(['search', 'rope'], connectedEnv())
      expect(r.code, `${code} must exit non-zero`).not.toBe(0)
      expect(r.stderr, `${code} must be named`).toContain(code)
      expect(r.stderr, `${code} must say something actionable`).toContain(message)
      // An error is never rendered as a result set.
      expect(r.stdout.trim()).toBe('')
    }
  }, 60_000)

  it('T-I-012 --markdown reaches the wire, and is absent unless asked for (REQ-033)', async () => {
    // Deliberately a REQUEST-side assertion. Normalisation happens in main, and
    // this section's server is a scripted stub — asserting on normalised text in
    // the RESPONSE would only prove the stub echoed what this test wrote, which
    // is the vacuous shape that retired T-I-008 (amendment A-7). What the wire
    // layer can honestly prove is that the flag survives argv → HTTP body.
    const env = connectedEnv()
    nextResponse = { status: 200, body: { result: { provider: 'p1', queryCount: 1, results: [] } } }

    const plain = await runCli(['search', 'rope'], env)
    expect(plain.code, plain.stderr).toBe(0)
    expect(lastRequest?.args, 'the default body must not carry the flag')
      .toStrictEqual({ query: 'rope' })

    const md = await runCli(['search', 'rope', '--markdown'], env)
    expect(md.code, md.stderr).toBe(0)
    expect(lastRequest?.method).toBe('cate.search.query')
    expect(lastRequest?.args, '--markdown must reach the host as markdown: true')
      .toStrictEqual({ query: 'rope', markdown: true })
  })

  it('T-I-011 search leaves the panel set unchanged', async () => {
    // Two browser panels open before the search...
    panelsForList = [
      { panelId: 'panel-aaaaaaaa', type: 'browser', url: 'https://a.test' },
      { panelId: 'panel-bbbbbbbb', type: 'browser', url: 'https://b.test' },
    ]
    const before = await runCli(['panel', 'list'], connectedEnv())
    expect(before.code, before.stderr).toBe(0)

    requests = []
    nextResponse = { status: 200, body: { result: { provider: 'p1', queryCount: 1, results: [] } } }
    const search = await runCli(['search', 'rope'], connectedEnv())
    expect(search.code, search.stderr).toBe(0)

    // The whole proof: the ONLY method search put on the wire is the query. No
    // open, no navigate, no panel creation, no panel resolution (REQ-009).
    expect(requests.map((r) => r.method)).toStrictEqual(['cate.search.query'])

    requests = []
    const after = await runCli(['panel', 'list'], connectedEnv())
    expect(after.stdout).toBe(before.stdout)
  }, 30_000)

  it('7. screenshot: human stdout prints just the path', async () => {
    nextResponse = { status: 200, body: { result: { path: '/tmp/shot.png' } } }

    const r = await runCli(['browser', 'screenshot'], connectedEnv())
    expect(r.code).toBe(0)
    expect(r.stdout.trim()).toBe('/tmp/shot.png')
    expect(lastRequest?.method).toBe('cate.browser.readCommand')
    expect(lastRequest?.args).toStrictEqual({ command: ['screenshot'] })
  }, 20_000)
})
