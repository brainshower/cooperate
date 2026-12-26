// =============================================================================
// The reverse endpoint reads the actor from the header the brand registry names
// (Phase 20, Test Plan T-U-20.1.28). The module is loaded once with the swapped
// registry (src/test/brandSwap.ts), mocked here beside the endpoint's other mocks:
// importing it again mid-file (vi.resetModules) stalled on hosted macOS runners.
// The mocks and helpers are the ones extensionHostReverse.test.ts uses.
// =============================================================================
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SWAPPED_PINNED } from '../../test/brandSwap'

// The swapped registry's header names (SWAPPED_PINNED in src/test/brandSwap.ts), spelled here:
// importing brandSwap from this factory would wait on the module the factory is making.
vi.mock('../../shared/brand', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../shared/brand')>()
  return { ...real, BRAND: { ...real.BRAND, pinned: { ...real.BRAND.pinned, actorHeader: 'X-Zz-Actor-Token', cliMarkerHeader: 'X-Zz-Client', toolCallHeader: 'X-Zz-Tool-Call' } } }
})

// Dispatch core: an in-memory storage impl so the set->get round-trip is real.
const store = vi.hoisted(() => new Map<string, unknown>())
const dispatchCateInvoke = vi.hoisted(() => vi.fn())
const forwardToOwner = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ ok: true })))
const forwardToActiveWindow = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<{ ok: true } | { error: string }> => ({ error: 'no-host-window' })))
const authorizeCateInvoke = vi.hoisted(() => vi.fn((): unknown => null))
const windowPanels = vi.hoisted(() => [] as Array<{
  panelId: string
  type: string
  workspaceId: string
  ownerWindowId?: number
  filePath?: string
  name?: string
  owner?: string | null
  creatorActorId?: string
  title?: string
  workerIdentity?: { actorId: string; displayName: string }
  url?: string
  browserJar?: 'authenticated' | 'research'
  codingAgentRunId?: string
}>)
const windows = vi.hoisted(() => new Map<number, any>())
const sessionEndedListeners = vi.hoisted(() => new Set<(sessionKey: string) => void>())
const panelRemovedListeners = vi.hoisted(() => new Set<(panel: (typeof windowPanels)[number]) => void>())
const actors = vi.hoisted(() => ({
  actorForSession: vi.fn<(sessionKey: string) => { id: string; displayName: string; kind: 'agent' | 'human'; color?: string; endedAt?: string } | undefined>(),
  getActor: vi.fn<(actorId: string) => { id: string; displayName: string; kind: 'agent' | 'human'; color?: string; endedAt?: string } | undefined>(),
  listActors: vi.fn<() => Array<{ id: string; displayName: string; kind: 'agent' | 'human'; color?: string; endedAt?: string }>>(),
  listActiveActors: vi.fn<() => Array<{ id: string; displayName: string; kind: 'agent' | 'human'; color?: string; endedAt?: string }>>(),
  sessionForCredential: vi.fn<(credential: string) => string | undefined>(),
  onSessionEnded: vi.fn((listener: (sessionKey: string) => void) => {
    sessionEndedListeners.add(listener)
    return () => sessionEndedListeners.delete(listener)
  }),
  setColorAsHuman: vi.fn(),
}))
const actorOperations = vi.hoisted(() => ({
  requireTerminate: vi.fn(),
  destructiveConfirmation: vi.fn(),
}))
const authorizeTerminalSpawn = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../agents/spawnAuthorization', () => ({ authorizeTerminalSpawn }))
const disposeWorkersForHost = vi.hoisted(() => vi.fn(async (_workspace: string, _panel: string) => {}))
const journal = vi.hoisted(() => ({
  status: 'off' as 'off' | 'recording' | 'paused', record: vi.fn(), flag: vi.fn(), bash: vi.fn(), callerForPanel: vi.fn(),
}))
vi.mock('../journal/captureRuntime', () => ({
  optimizationCaptureActive: () => journal.status !== 'off',
  optimizationCaptureStatus: () => journal.status,
  recordJournalEvent: journal.record,
  saveJournalFlag: journal.flag,
}))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: {
  disposeWorkersForHost, journalBashContext: journal.bash, callerForPanel: journal.callerForPanel,
} }))
const approveJournalRun = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 'allow-once'))
vi.mock('./journalRunApproval', () => ({ approveJournalRun }))
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: () => ({}) }))
const terminateActorLifecycle = vi.hoisted(() => vi.fn())
vi.mock('./extensionHostHandlers', () => ({
  authorizeCateInvoke,
  dispatchCateInvoke,
  forwardToActiveWindow,
  forwardToOwner,
}))
vi.mock('../windowPanels', () => ({
  getWindowPanels: () => windowPanels,
  upsertWindowPanel: (_windowId: number, panel: (typeof windowPanels)[number]) => { const index = windowPanels.findIndex(candidate => candidate.panelId === panel.panelId); if (index >= 0) windowPanels[index] = panel },
  subscribeWindowPanelRemoved: (listener: (panel: (typeof windowPanels)[number]) => void) => {
    panelRemovedListeners.add(listener)
    return () => panelRemovedListeners.delete(listener)
  },
}))
vi.mock('../windowRegistry', () => ({
  getWindow: (id: number) => windows.get(id),
  getWindowType: () => 'main',
  onWindowClosed: vi.fn(),
  broadcastToAll: vi.fn(),
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../actorStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('../actorStore')>(),
  actorStore: actors,
}))
vi.mock('../actorOperations', () => ({ actorOperations }))
vi.mock('../actorLifecycle', () => ({ terminateActorLifecycle }))

import { createCateApiReverse } from './extensionHostReverse'
import type { Runtime } from '../runtime/types'
import { BRAND } from '../../shared/brand'

const TOKEN = 'secret-bearer-token'
const CONN = 'rev-conn-1'

function makeRuntime(): { runtime: Runtime; output: () => Buffer } {
  const chunks: Buffer[] = []
  const runtime = {
    tunnel: {
      write: (_id: string, b64: string) => { chunks.push(Buffer.from(b64, 'base64')) },
      close: vi.fn(),
      ack: vi.fn(),
    },
  } as unknown as Runtime
  return { runtime, output: () => Buffer.concat(chunks) }
}

interface HttpReply {
  status: number
  body: unknown
}

/** Feed a raw HTTP request into the endpoint and resolve with the parsed reply.
 *  Uses Content-Length on the response to know when the full reply has arrived. */
function request(
  endpoint: ReturnType<typeof createCateApiReverse>,
  output: () => Buffer,
  opts: { method?: string; path?: string; token?: string | null; actorToken?: string; actorHeader?: string; cli?: boolean; toolCall?: string; json?: unknown },
): Promise<HttpReply> {
  const body = opts.json === undefined ? '' : JSON.stringify(opts.json)
  const headers = [
    `${opts.method ?? 'POST'} ${opts.path ?? '/'} HTTP/1.1`,
    'Host: 127.0.0.1',
    'Connection: close',
    'Content-Type: application/json',
    ...(opts.actorToken ? [`${opts.actorHeader ?? BRAND.pinned.actorHeader}: ${opts.actorToken}`] : []),
    ...(opts.cli ? [`${BRAND.pinned.cliMarkerHeader}: cli`] : []),
    ...(opts.toolCall ? [`${BRAND.pinned.toolCallHeader}: ${opts.toolCall}`] : []),
    `Content-Length: ${Buffer.byteLength(body)}`,
  ]
  if (opts.token !== null) headers.push(`Authorization: Bearer ${opts.token ?? TOKEN}`)
  const raw = headers.join('\r\n') + '\r\n\r\n' + body

  const duplex = endpoint.feedConnection(CONN)
  duplex.push(Buffer.from(raw, 'utf8'))

  return new Promise<HttpReply>((resolve, reject) => {
    // Only names a hang: the first request loads modules, which takes seconds on a busy CI runner.
    const deadline = setTimeout(() => reject(new Error('endpoint did not reply')), 15_000)
    const poll = setInterval(() => {
      const text = output().toString('utf8')
      const sep = text.indexOf('\r\n\r\n')
      if (sep === -1) return
      const head = text.slice(0, sep)
      const rest = text.slice(sep + 4)
      const lenMatch = /content-length:\s*(\d+)/i.exec(head)
      if (!lenMatch) return
      if (Buffer.byteLength(rest) < Number(lenMatch[1])) return
      clearInterval(poll)
      clearTimeout(deadline)
      const status = Number(/HTTP\/1\.1 (\d+)/.exec(head)?.[1] ?? 0)
      let parsed: unknown = null
      try { parsed = rest ? JSON.parse(rest) : null } catch { parsed = rest }
      resolve({ status, body: parsed })
    }, 2)
  })
}

beforeEach(() => {
  dispatchCateInvoke.mockReset()
  actors.actorForSession.mockReset()
  actors.sessionForCredential.mockReset()
})

describe('createCateApiReverse with the swapped brand registry', () => {
  it('T-U-20.1.28 the actor is read from the configured header; the old header name gives no actor', async () => {
    actors.sessionForCredential.mockReturnValue('cli-session')
    actors.actorForSession.mockReturnValue({ id: 'agent:codex:cli-session', displayName: 'Codex', kind: 'agent' })
    const call = async (actorHeader: string) => {
      dispatchCateInvoke.mockClear()
      actors.sessionForCredential.mockClear()
      const host = makeRuntime()
      const endpoint = createCateApiReverse({
        extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: host.runtime,
        caller: 'first-party', grantedScopes: ['coding-agent'],
      })
      await request(endpoint, host.output, {
        actorToken: 'terminal-secret', actorHeader,
        json: { method: 'cate.actor.whoami', args: {}, clientId: 'cli-session' },
      })
      endpoint.dispose()
      return dispatchCateInvoke.mock.calls[0]?.[0] as { actorId?: string; actorSessionKey?: string } | undefined
    }

    const configured = await call(SWAPPED_PINNED.actorHeader)
    expect(actors.sessionForCredential).toHaveBeenCalledWith('terminal-secret')
    expect(configured).toMatchObject({ actorId: 'agent:codex:cli-session', actorSessionKey: 'cli-session' })

    const old = await call('X-CoOperate-Actor-Token')
    expect(actors.sessionForCredential).not.toHaveBeenCalled()
    expect(old).toBeDefined()
    expect(old?.actorId).toBeUndefined()
    expect(old?.actorSessionKey).toBeUndefined()
  })
})
