import { getWorkspaceLockStore } from '../locks/lockStore'
// =============================================================================
// COOPERATE_API reverse endpoint (server -> Cate) — the channel the Kitchen Sink's
// POST /api/cate-roundtrip drives: the extension SERVER calls back into Cate
// over a loopback the daemon tunnels into this endpoint. This is a real http
// server parsing real HTTP bytes off a reverse-tunnel Duplex; only the dispatch
// core + runtime tunnel are faked (the dispatch contract has its own test in
// extensionHostHandlers.test.ts). We assert: bearer auth, JSON parsing, the storage
// set+get round-trip the Kitchen Sink performs, and the malformed-input guards.
// =============================================================================

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, afterEach, beforeEach, test } from 'vitest'
import { cliText } from '../../shared/i18n/cliText'
import { FLUSH_WINDOW_PANEL_REPORT } from '../../shared/ipc-channels'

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

import {
  actorPanelTarget,
  claimWorkerHost,
  claimPanelAsCateAgent,
  editorSaveJournalEvent,
  claimApprovedTerminalForActor,
  restoreWorkerHostAsHuman,
  transferEndedWorkerHosts,
  isAutomaticallyTransferredWorkerHost,
  markWorkerHostHumanInteraction,
  claimUnclaimedWorkerHostAsHuman,
  transferPanelClaim,
  claimPanelAsHuman,
  createCateApiReverse,
  discardActorPanelTarget,
  forceReleasePanelAsHuman,
  panelTargetKey,
  toActorTriple,
} from './extensionHostReverse'
import { cateAgentEndpointKey, HUMAN_PROCESS_SESSION_KEY } from '../../shared/actorIds'
import { encodePromptedText, type ContextEnvelope } from '../../shared/contextCapture'
import { VoiceSelectionDelivery } from '../voice/voiceSelection'
import { BRAND } from '../../shared/brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../../test/brandSwap'
import { panelWriteHistory, recordHumanPanelWrite } from '../panelWriteHistory'
import { actorWouldSeePanel } from '../panelVisibility'
import { unwrap, ApiError } from '../../cli/workspaceCli'
import type { Runtime } from '../runtime/types'
import { createAgentTools, dispatchExternalTools } from '../externalTools/agentTools'
import { createToolHost } from '../externalTools/toolHost'
import { createToolStore } from '../externalTools/toolStore'
import { createToolSecrets } from '../externalTools/toolSecrets'
import { createInterruptStore } from '../interrupts/interruptStore'
import { startFakeHttpMcp } from '../externalTools/testServers/http'
import { createActorStore } from '../actorStore'
import { createActorCapabilityStore } from '../actorCapabilityStore'
import { makeTestTemp } from '../../test/testTempFolder'

const TOKEN = 'secret-bearer-token'
const CONN = 'rev-conn-1'

// A fake runtime whose tunnel.write captures the endpoint's HTTP response bytes.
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
    const deadline = setTimeout(() => reject(new Error('endpoint did not reply')), 1000)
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

function bindTestActors(labels: Record<string, string>): void {
  actors.sessionForCredential.mockImplementation((credential) => credential)
  actors.actorForSession.mockImplementation((sessionKey) => labels[sessionKey] ? ({
    id: `agent:codex:${sessionKey}`, displayName: labels[sessionKey], kind: 'agent', color: '#d05c5c',
  }) : undefined)
  actors.getActor.mockImplementation((actorId) => {
    const sessionKey = actorId.slice('agent:codex:'.length)
    return labels[sessionKey] ? { id: actorId, displayName: labels[sessionKey], kind: 'agent', color: '#d05c5c' } : undefined
  })
}

async function actorRequest(
  actorToken: string,
  method: string,
  args: Record<string, unknown> = {},
): Promise<{ endpoint: ReturnType<typeof createCateApiReverse>; reply: HttpReply }> {
  const host = makeRuntime()
  const endpoint = createCateApiReverse({
    extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: host.runtime,
    caller: 'first-party', grantedScopes: ['browser', 'terminal', 'panel'],
  })
  const reply = await request(endpoint, host.output, { actorToken, json: { method, args } })
  return { endpoint, reply }
}

async function cateAgentRequest(
  panelId: string,
  method: string,
  args: Record<string, unknown> = {},
): Promise<{ endpoint: ReturnType<typeof createCateApiReverse>; reply: HttpReply }> {
  const host = makeRuntime()
  const endpoint = createCateApiReverse({
    extensionId: 'cate-agent', workspaceId: 'ws-1', panelId, token: TOKEN, runtime: host.runtime,
    caller: 'cate-agent', grantedScopes: ['browser', 'terminal', 'panel'],
  })
  const reply = await request(endpoint, host.output, { json: { method, args } })
  return { endpoint, reply }
}

beforeEach(() => {
  journal.status = 'off'
  journal.record.mockReset()
  journal.flag.mockReset()
  journal.bash.mockReset()
  journal.callerForPanel.mockReset()
  for (const panel of windowPanels) {
    for (const listener of panelRemovedListeners) listener(panel)
  }
  store.clear()
  windowPanels.length = 0
  windows.clear()
  dispatchCateInvoke.mockReset()
  authorizeCateInvoke.mockReset()
  authorizeCateInvoke.mockReturnValue(null)
  actors.actorForSession.mockReset()
  actors.getActor.mockReset()
  actors.listActors.mockReset().mockReturnValue([])
  actors.listActiveActors.mockReset().mockReturnValue([])
  actors.sessionForCredential.mockReset()
  actors.setColorAsHuman.mockReset()
  forwardToActiveWindow.mockClear()
  actorOperations.requireTerminate.mockReset().mockImplementation((caller) => {
    if (caller.kind !== 'human') throw Object.assign(new Error('missing terminate'), { code: 'capability-missing' })
  })
  actorOperations.destructiveConfirmation.mockReset().mockReturnValue(null)
  authorizeTerminalSpawn.mockReset().mockResolvedValue(undefined)
  terminateActorLifecycle.mockReset()
  disposeWorkersForHost.mockClear()
  sessionEndedListeners.clear()
  // Mirror the real dispatch for the two storage methods the round-trip uses.
  dispatchCateInvoke.mockImplementation(async (_scope, method: string, args: { key?: string; value?: unknown }) => {
    if (method === 'cate.storage.set') { store.set(String(args.key), args.value); return { ok: true } }
    if (method === 'cate.storage.get') return store.get(String(args.key))
    return { error: 'unsupported', method }
  })
})

// Two tests import the module again (vi.resetModules), rebuilding this file's whole mocked
// graph: a few hundred ms here, past 20 s on a busy CI runner.
const REIMPORT_TIMEOUT_MS = 60_000

describe('createCateApiReverse — server-side COOPERATE_API endpoint', () => {
  // A test that swaps the brand and times out never reaches its finally: the swap must not
  // reach the next test.
  afterEach(() => { vi.doUnmock('../../shared/brand') })

  it('claims a freshly listed editor after the owning renderer reports it', async () => {
    bindTestActors({ a: 'Agent A' })
    const editor = { panelId: 'fresh-editor', type: 'editor', workspaceId: 'ws-1' }
    dispatchCateInvoke.mockImplementation(async (_scope, method: string) => method === 'cate.panel.list' ? [editor] : { ok: true })
    forwardToActiveWindow.mockImplementationOnce(async () => {
      windowPanels.push(editor)
      return { ok: true }
    })

    const listed = await actorRequest('a', 'cate.panel.list')
    const claimed = await actorRequest('a', 'cate.panel.claim', { panelId: editor.panelId })
    const current = await actorRequest('a', 'cate.panel.target.current')
    try {
      expect(listed.reply.body).toStrictEqual({ result: [editor] })
      expect(claimed.reply.body).toStrictEqual({ result: {
        ok: true, panelId: editor.panelId, owner: 'agent:codex:a', current: true,
      } })
      expect(current.reply.body).toMatchObject({ result: { panelId: editor.panelId } })
      expect(forwardToActiveWindow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        method: FLUSH_WINDOW_PANEL_REPORT, workspaceId: 'ws-1',
      }))
    } finally { listed.endpoint.dispose(); claimed.endpoint.dispose(); current.endpoint.dispose() }
  })

  it('keeps missing and agent-invisible panels indistinguishable after refreshing discovery', async () => {
    bindTestActors({ a: 'Agent A' })
    windowPanels.push({ panelId: 'hidden', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated' })
    const hidden = await actorRequest('a', 'cate.panel.claim', { panelId: 'hidden' })
    const missing = await actorRequest('a', 'cate.panel.claim', { panelId: 'missing' })
    forwardToActiveWindow.mockImplementationOnce(async () => {
      windowPanels.push({ panelId: 'fresh-hidden', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated' })
      return { ok: true }
    })
    const freshHidden = await actorRequest('a', 'cate.panel.claim', { panelId: 'fresh-hidden' })
    try {
      expect(hidden.reply.body).toStrictEqual({ result: { ok: false, code: 'no-such-panel', message: 'Panel not found' } })
      expect(missing.reply.body).toStrictEqual(hidden.reply.body)
      expect(freshHidden.reply.body).toStrictEqual(hidden.reply.body)
      expect(forwardToActiveWindow).toHaveBeenCalledTimes(2)
      expect(dispatchCateInvoke).not.toHaveBeenCalled()
    } finally { hidden.endpoint.dispose(); missing.endpoint.dispose(); freshHidden.endpoint.dispose() }
  })

  it('rejects a claim if the calling actor session ends during discovery refresh', async () => {
    bindTestActors({ a: 'Agent A' })
    forwardToActiveWindow.mockImplementationOnce(async () => {
      windowPanels.push({ panelId: 'editor', type: 'editor', workspaceId: 'ws-1' })
      actors.actorForSession.mockReturnValue(undefined)
      return { ok: true }
    })
    const claimed = await actorRequest('a', 'cate.panel.claim', { panelId: 'editor' })
    try {
      expect(claimed.reply.body).toMatchObject({ result: { ok: false, code: 'no-actor-binding' } })
      expect(dispatchCateInvoke).not.toHaveBeenCalled()
      expect(getWorkspaceLockStore('ws-1').list()).toStrictEqual([])
    } finally { claimed.endpoint.dispose() }
  })

  it('preserves a competing claim acquired during discovery refresh', async () => {
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    let competing: Awaited<ReturnType<typeof actorRequest>> | undefined
    forwardToActiveWindow.mockImplementationOnce(async () => {
      windowPanels.push({ panelId: 'editor', type: 'editor', workspaceId: 'ws-1' })
      competing = await actorRequest('b', 'cate.panel.claim', { panelId: 'editor' })
      return { ok: true }
    })
    const claimed = await actorRequest('a', 'cate.panel.claim', { panelId: 'editor' })
    try {
      expect(competing?.reply.body).toMatchObject({ result: { ok: true, owner: 'agent:codex:b' } })
      expect(claimed.reply.body).toMatchObject({ result: { ok: false, code: 'claim-held-by-other' } })
    } finally { claimed.endpoint.dispose(); competing?.endpoint.dispose() }
  })

  it('T-U-3.2.12 projects exactly the redacted actor key set', () => {
    const source = {
      id: 'agent:codex:a', displayName: 'Codex', kind: 'agent', color: '#d05c5c',
      createdAt: '2026-09-07T00:00:00.000Z',
    } as const
    const triple = toActorTriple(source)
    expect(Object.keys(triple).sort()).toStrictEqual(['color', 'displayName', 'id', 'kind'])
  })

  it('T-U-3.2.13 drops lifecycle, session, credential, binding, and grant fields', () => {
    const triple = toActorTriple({
      id: 'agent:codex:a', displayName: 'Codex', kind: 'agent', color: '#d05c5c',
      createdAt: '2026-09-07T00:00:00.000Z', endedAt: '2026-09-07T01:00:00.000Z',
      sessionKey: 'secret-session', credential: 'secret-token',
      binding: { sessionKey: 'secret-session', actorId: 'agent:codex:a' },
      capabilities: ['observe'], currentTarget: 'browser-1',
    } as never)
    expect(triple).toStrictEqual({
      id: 'agent:codex:a', displayName: 'Codex', kind: 'agent', color: '#d05c5c',
    })
  })

  it('T-U-3.2.18 stamps all reverse forward branches with one projected actor triple', async () => {
    const actor = {
      id: 'agent:codex:terminal-secret', displayName: 'Codex', kind: 'agent' as const,
      color: '#d05c5c', createdAt: '2026-09-07T00:00:00.000Z',
      endedAt: '2026-09-07T01:00:00.000Z', sessionKey: 'terminal-secret',
      credential: 'secret-token', binding: { actorId: 'agent:codex:terminal-secret' },
      capabilities: ['observe'], currentTarget: 'browser-1',
    }
    actors.sessionForCredential.mockReturnValue('terminal-secret')
    actors.actorForSession.mockReturnValue(actor as never)
    const expectedActor = {
      id: actor.id, displayName: actor.displayName, kind: actor.kind, color: actor.color,
    }

    const callerOwner = { isDestroyed: () => false } as never
    windows.set(7, { isDestroyed: () => false, webContents: callerOwner })
    windowPanels.push({ panelId: 'terminal-parent', type: 'terminal', workspaceId: 'ws-1', ownerWindowId: 7 })
    const callerHost = makeRuntime()
    const callerEndpoint = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: callerHost.runtime,
      caller: 'first-party', grantedScopes: ['storage'],
    })
    await request(callerEndpoint, callerHost.output, {
      actorToken: 'terminal-secret',
      json: { method: 'cate.storage.get', args: { key: 'x' }, callerPanelId: 'terminal-parent' },
    })
    const callerScope = dispatchCateInvoke.mock.calls.at(-1)![0]
    expect(callerScope.ownerWebContents).toBe(callerOwner)
    await callerScope.forward({ extensionId: 'terminal', workspaceId: 'ws-1', panelId: '', method: 'cate.test', args: {} })
    const callerForward = forwardToOwner.mock.calls.at(-1)![1] as { actor: Record<string, unknown> }
    expect(callerForward.actor).toStrictEqual(expectedActor)
    expect(Object.keys(callerForward.actor).sort()).toStrictEqual(['color', 'displayName', 'id', 'kind'])
    callerEndpoint.dispose()

    dispatchCateInvoke.mockClear()
    const sessionOwner = { isDestroyed: () => false } as never
    const ownerHost = makeRuntime()
    const ownerEndpoint = createCateApiReverse({
      extensionId: 'cate-agent', workspaceId: 'ws-1', panelId: 'pi-panel', token: TOKEN,
      runtime: ownerHost.runtime, caller: 'cate-agent', grantedScopes: ['storage'],
      ownerWebContents: sessionOwner,
    })
    await request(ownerEndpoint, ownerHost.output, { json: { method: 'cate.storage.get', args: { key: 'x' } } })
    const ownerScope = dispatchCateInvoke.mock.calls.at(-1)![0]
    expect(ownerScope.ownerWebContents).toBe(sessionOwner)
    await ownerScope.forward({ extensionId: 'cate-agent', workspaceId: 'ws-1', panelId: '', method: 'cate.test', args: {} })
    const ownerForward = forwardToOwner.mock.calls.at(-1)![1] as { actor: Record<string, unknown> }
    expect(ownerForward.actor).toStrictEqual(expectedActor)
    expect(Object.keys(ownerForward.actor).sort()).toStrictEqual(['color', 'displayName', 'id', 'kind'])
    ownerEndpoint.dispose()

    dispatchCateInvoke.mockClear()
    const activeHost = makeRuntime()
    const activeEndpoint = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: activeHost.runtime,
      caller: 'first-party', grantedScopes: ['storage'],
    })
    await request(activeEndpoint, activeHost.output, {
      actorToken: 'terminal-secret', json: { method: 'cate.storage.get', args: { key: 'x' } },
    })
    const activeScope = dispatchCateInvoke.mock.calls.at(-1)![0]
    await activeScope.forward({ extensionId: 'terminal', workspaceId: 'ws-1', panelId: '', method: 'cate.test', args: {} })
    const activeForward = forwardToActiveWindow.mock.calls.at(-1)![0] as { actor: Record<string, unknown> }
    expect(activeForward.actor).toStrictEqual(expectedActor)
    expect(Object.keys(activeForward.actor).sort()).toStrictEqual(['color', 'displayName', 'id', 'kind'])
    activeEndpoint.dispose()
  })

  it('T-U-5.2.22 human force-release of its own claim needs no self terminate grant; panel removal lapses its claim', () => {
    const human = { id: 'human:self', kind: 'human' as const, displayName: 'Human' }
    actors.actorForSession.mockReturnValue(human); actors.getActor.mockReturnValue(human)
    windowPanels.push({ panelId: 'own-panel', type: 'browser', workspaceId: 'ws-1', ownerWindowId: 4 })
    expect(claimPanelAsHuman('ws-1', 'own-panel').ok).toBe(true)
    actorOperations.requireTerminate.mockImplementation(() => { throw new Error('No self grant') })
    expect(forceReleasePanelAsHuman('ws-1', 'own-panel').ok).toBe(true)
    expect(actorOperations.requireTerminate).not.toHaveBeenCalled()
    expect(claimPanelAsHuman('ws-1', 'own-panel').ok).toBe(true)
    for (const listener of panelRemovedListeners) listener(windowPanels[0])
    expect(forceReleasePanelAsHuman('ws-1', 'own-panel')).toMatchObject({ ok: false, code: 'no-claim' })
  })

  it('T-U-5.2.22 workspace panel-report teardown releases every human-held panel claim', async () => {
    const realPanels = await vi.importActual<typeof import('../windowPanels')>('../windowPanels')
    const unsubscribe = [...panelRemovedListeners].map(listener => realPanels.subscribeWindowPanelRemoved(listener))
    const human = { id: 'human:self', kind: 'human' as const, displayName: 'Human' }
    actors.actorForSession.mockReturnValue(human); actors.getActor.mockReturnValue(human)
    const reports = ['workspace-one', 'workspace-two'].map(panelId => ({ panelId, type: 'browser' as const, workspaceId: 'ws-1', title: panelId, focused: false }))
    windowPanels.push(...reports)
    try {
      realPanels.setWindowPanels(4, reports)
      for (const panel of reports) expect(claimPanelAsHuman('ws-1', panel.panelId).ok).toBe(true)
      expect(getWorkspaceLockStore('ws-1').list()).toHaveLength(2)
      realPanels.setWindowPanels(4, [])
      expect(getWorkspaceLockStore('ws-1').list()).toStrictEqual([])
    } finally {
      realPanels.setWindowPanels(4, [])
      unsubscribe.forEach(stop => stop())
    }
  })

  it('T-U-5.2.25 creator force cannot bypass claims and if-unshared reports the real sharing reason', async () => {
    const actor = { id: 'agent:codex:a', kind: 'agent' as const, displayName: 'Worker' }
    actors.sessionForCredential.mockReturnValue('a'); actors.actorForSession.mockReturnValue(actor); actors.getActor.mockReturnValue(actor); actors.listActors.mockReturnValue([actor])
    windowPanels.push({ panelId: 'creator-panel', type: 'browser', workspaceId: 'ws-1', creatorActorId: actor.id, name: 'Sources' })
    const forced = await actorRequest('a', 'cate.panel.close', { panelId: 'creator-panel', force: true })
    expect(forced.reply.body).toMatchObject({ result: { ok: false, code: 'no-claim' } })
    forced.endpoint.dispose()
    const safe = await actorRequest('a', 'cate.panel.close', { panelId: 'creator-panel', ifUnshared: true })
    expect(safe.reply.body).toStrictEqual({ result: { closed: false, reason: 'named' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    safe.endpoint.dispose()
  })

  it('T-U-004 T-U-028 successful claim retains agent evidence after release with no panel write; rejected claims add none', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', creatorActorId: 'human:matt', owner: null })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(claim.reply.body).toMatchObject({ result: { ok: true } })
    expect(panelWriteHistory('ws-1', 'browser-1')).toStrictEqual([expect.objectContaining({ kind: 'ownership-change', action: 'claimed', actorId: 'agent:codex:a', previousOwner: null, nextOwner: 'agent:codex:a' })])
    const rejected = await actorRequest('b', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(rejected.reply.body).toMatchObject({ result: { ok: false } })
    expect(panelWriteHistory('ws-1', 'browser-1')).toHaveLength(1)
    const release = await actorRequest('a', 'cate.panel.release', { panelId: 'browser-1' })
    expect(release.reply.body).toMatchObject({ result: { ok: true } })
    expect(panelWriteHistory('ws-1', 'browser-1').map(record => record.action)).toStrictEqual(['claimed'])
    claim.endpoint.dispose(); rejected.endpoint.dispose(); release.endpoint.dispose()
  })

  it('T-U-3.1.23 claim, release, and force-release never mutate actor colour', async () => {
    const actorDir = makeTestTemp('claim-color-')
    try {
      const realActors = createActorStore({
        dir: actorDir,
        now: () => '2026-09-07T00:00:00.000Z',
        uuid: () => 'human-one',
        capabilityStore: createActorCapabilityStore({ dir: actorDir }),
      })
      const human = realActors.initializeProcess('Matt')
      const agent = realActors.registerTerminalAgent('codex', 'claim-color')
      realActors.bind('agent-session', agent.id)
      const credential = realActors.issueCredential('agent-session')
      actors.actorForSession.mockImplementation(realActors.actorForSession)
      actors.getActor.mockImplementation(realActors.getActor)
      actors.listActors.mockImplementation(realActors.listActors)
      actors.listActiveActors.mockImplementation(realActors.listActiveActors)
      actors.sessionForCredential.mockImplementation(realActors.sessionForCredential)
      actors.setColorAsHuman.mockImplementation(realActors.setColorAsHuman)
      windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', name: 'research' })

      const claimed = await actorRequest(credential, 'cate.panel.claim', { panelId: 'browser-1' })
      expect(claimed.reply.body).toMatchObject({ result: { ok: true } })
      expect(realActors.getActor(agent.id)?.color).toBe(agent.color)
      const released = await actorRequest(credential, 'cate.panel.release', { panelId: 'browser-1' })
      expect(released.reply.body).toMatchObject({ result: { ok: true } })
      expect(realActors.getActor(agent.id)?.color).toBe(agent.color)
      claimed.endpoint.dispose()
      released.endpoint.dispose()

      expect(claimPanelAsHuman('ws-1', 'browser-1')).toMatchObject({ ok: true })
      expect(realActors.getActor(human.id)?.color).toBe(human.color)
      expect(forceReleasePanelAsHuman('ws-1', 'browser-1')).toMatchObject({ ok: true })
      expect(realActors.getActor(human.id)?.color).toBe(human.color)
    } finally {
      fs.rmSync(actorDir, { recursive: true, force: true })
    }
  })

  it('T-U-5.1.05 generic human lock release preserves the panel interruption code and projection', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    const claimed = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    getWorkspaceLockStore('ws-1').forceRelease('panel:browser-1')
    expect(dispatchCateInvoke).toHaveBeenCalledWith(expect.any(Object), 'cate.panel.updateOwner', { panelId: 'browser-1', owner: null })
    const write = await actorRequest('a', 'cate.panel.close', { panelId: 'browser-1', panelType: 'browser' })
    expect(write.reply.body).toMatchObject({ result: { code: 'claim-released-by-human' } })
    claimed.endpoint.dispose(); write.endpoint.dispose()
  })

  it('T-U-014 / T-U-015 / T-U-5.2.21 takeover preserves the target and both explicit claim and next write report human ownership', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', name: 'Sources', ownerWindowId: 7 })
    bindTestActors({ a: 'Agent A' })
    const original = actors.getActor.getMockImplementation()!
    actors.getActor.mockImplementation(id => id === 'human:matt' ? { id, displayName: 'Matt', kind: 'human' } : original(id))
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const lock = getWorkspaceLockStore('ws-1').list({ resource: 'panel:browser-1' })[0]
    transferPanelClaim('ws-1', 'browser-1', { actorId: lock.holderActorId, sessionKey: lock.sessionKey }, { actorId: 'human:matt', sessionKey: 'human:window:7' })
    expect(panelWriteHistory('ws-1', 'browser-1').at(-1)).toMatchObject({ kind: 'ownership-change', action: 'take-over', previousOwner: lock.holderActorId, nextOwner: 'human:matt' })
    expect(panelWriteHistory('ws-1', 'browser-1')).toHaveLength(2)
    const recorded = panelWriteHistory('ws-1', 'browser-1').length
    expect(actorPanelTarget('ws-1', lock.holderActorId)).toBe('browser-1')
    expect(windowPanels[0].owner).toBe('human:matt')
    const claims = await actorRequest('a', 'cate.panel.claims', {})
    expect(claims.reply.body).toStrictEqual({ result: [{ panelId: 'browser-1', panelName: 'Sources', current: true, owner: 'human:matt' }] })
    const reclaim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(reclaim.reply.body).toMatchObject({ result: { code: 'claim-held-by-human' } })
    const write = await actorRequest('a', 'cate.browser.command', { panelId: 'browser-1', argv: ['click', '#submit'] })
    expect(write.reply.body).toMatchObject({ result: { code: 'claim-held-by-human', message: 'The human took over panel Sources. Your model of it is stale; if you get it back, re-read its state before acting.' } })
    expect(panelWriteHistory('ws-1', 'browser-1')).toHaveLength(recorded)
    transferPanelClaim('ws-1', 'browser-1', { actorId: 'human:matt', sessionKey: 'human:window:7' }, { actorId: lock.holderActorId, sessionKey: lock.sessionKey })
    expect(panelWriteHistory('ws-1', 'browser-1').at(-1)).toMatchObject({ kind: 'ownership-change', action: 'returned', nextOwner: lock.holderActorId })
    expect(panelWriteHistory('ws-1', 'browser-1').map(row => row.action)).toStrictEqual(['claimed', 'take-over', 'returned'])
    claim.endpoint.dispose(); claims.endpoint.dispose(); reclaim.endpoint.dispose(); write.endpoint.dispose()
  })

  it('resolves visible close aliases before the ownership gate and rejects ambiguous or hidden matches', async () => {
    const panelId = '2e0b61bb-bee2-4ee0-8a65-9efe2ec4425a'
    windowPanels.push({ panelId, type: 'cateAgent', title: 'larry', name: 'Larry worker', workspaceId: 'ws-1', ownerWindowId: 7,
      workerIdentity: { actorId: 'larry-actor', displayName: 'Researcher Larry' } })
    bindTestActors({ a: 'Agent A' })
    const original = actors.getActor.getMockImplementation()!
    actors.getActor.mockImplementation(id => id === 'human:matt' ? { id, displayName: 'Matt', kind: 'human' } : original(id))
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId })
    const lock = getWorkspaceLockStore('ws-1').list({ resource: `panel:${panelId}` })[0]
    transferPanelClaim('ws-1', panelId, { actorId: lock.holderActorId, sessionKey: lock.sessionKey }, { actorId: 'human:matt', sessionKey: 'human:window:7' })
    dispatchCateInvoke.mockClear()
    const closeEndpoints: Array<ReturnType<typeof createCateApiReverse>> = []
    for (const target of [panelId, '2e0b61bb', 'larry', 'Larry worker', 'Researcher Larry']) {
      const close = await actorRequest('a', 'cate.panel.close', { panelId: target })
      expect(close.reply.body).toMatchObject({ result: { code: 'claim-held-by-human' } })
      closeEndpoints.push(close.endpoint)
    }
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    windowPanels.push({ panelId: 'other-larry', type: 'cateAgent', title: 'larry', workspaceId: 'ws-1', ownerWindowId: 7 })
    const ambiguous = await actorRequest('a', 'cate.panel.close', { panelId: 'larry' })
    expect(ambiguous.reply.body).toMatchObject({ result: { code: 'ambiguous-panel' } })
    windowPanels.push({ panelId: 'hidden', type: 'browser', title: 'Secret', browserJar: 'authenticated', workspaceId: 'ws-1', ownerWindowId: 7 })
    const hidden = await actorRequest('a', 'cate.panel.close', { panelId: 'Secret' })
    expect(hidden.reply.body).toMatchObject({ result: { code: 'no-such-panel' } })
    claim.endpoint.dispose(); ambiguous.endpoint.dispose(); hidden.endpoint.dispose()
    closeEndpoints.forEach(endpoint => endpoint.dispose())
  })

  it('AUX-2.6.06 stores a human UI claim in the authoritative claim gate', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', name: 'research' })
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    actors.actorForSession.mockReturnValue(human)

    expect(claimPanelAsHuman('ws-1', 'browser-1')).toStrictEqual({ ok: true, owner: human.id })

    bindTestActors({ 'agent-session': 'Agent A' })
    const held = await actorRequest('agent-session', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(held.reply.body).toMatchObject({ result: { ok: false, code: 'claim-held-by-other' } })
    held.endpoint.dispose()
  })

  it('accepts voice control on the attached human-owned panel and leaves its claim in place', async () => {
    const workspaceId = 'ws-1'
    const panelId = 'voice-browser'
    const sessionPanelId = 'voice-chat'
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    for (const id of [panelId, 'other-browser']) {
      windowPanels.push({ panelId: id, type: 'browser', workspaceId, browserJar: 'research' })
    }
    actors.actorForSession.mockReturnValue(human)
    expect(claimPanelAsHuman(workspaceId, panelId)).toMatchObject({ ok: true, owner: human.id })
    expect(claimPanelAsHuman(workspaceId, 'other-browser')).toMatchObject({ ok: true, owner: human.id })
    const key = cateAgentEndpointKey(workspaceId, sessionPanelId)
    bindTestActors({ [key]: 'Voice' })
    const getActor = actors.getActor.getMockImplementation()!
    actors.getActor.mockImplementation(id => id === human.id ? human : getActor(id))
    dispatchCateInvoke.mockResolvedValue({ ok: true })

    const capture: ContextEnvelope = {
      capturedAt: '2026-12-04T15:00:00Z',
      path: [{ kind: 'workspace', id: workspaceId, label: 'Workspace' }, { kind: 'page', id: null, label: 'Page' }],
      rendering: { windowId: 1, panel: { id: panelId, type: 'browser' }, location: null },
    }
    const text = encodePromptedText('Reload this panel', [capture])
    const delivery = new VoiceSelectionDelivery(workspaceId, key)
    await delivery.send(text, [capture], async () => {})
    delivery.onEvent({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }] } })
    const navigate = async (target: string) => {
      const { reply, endpoint } = await cateAgentRequest(sessionPanelId, 'cate.browser.open', { panelId: target, url: 'http://127.0.0.1/' })
      endpoint.dispose()
      return reply.body
    }
    try {
      await expect(navigate(panelId)).resolves.toStrictEqual({ result: { ok: true } })
      await expect(navigate('other-browser')).resolves.toMatchObject({ result: { code: 'claim-held-by-human' } })
    } finally {
      delivery.clear()
    }
    await expect(navigate(panelId)).resolves.toMatchObject({ result: { code: 'claim-held-by-human' } })
  })

  it('requires the voice agent to read the selected terminal before sending input', async () => {
    const workspaceId = 'ws-1'
    const panelId = 'voice-terminal'
    const sessionPanelId = 'voice-chat'
    windowPanels.push({ panelId, type: 'terminal', workspaceId })
    const key = cateAgentEndpointKey(workspaceId, sessionPanelId)
    bindTestActors({ [key]: 'Voice' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const capture: ContextEnvelope = {
      capturedAt: '2026-12-04T15:00:00Z',
      path: [{ kind: 'workspace', id: workspaceId, label: 'Workspace' }, { kind: 'terminal', id: panelId, label: 'Terminal' }],
      rendering: { windowId: 1, panel: { id: panelId, type: 'terminal' }, location: null },
    }
    const text = encodePromptedText('Run echo test', [capture])
    const delivery = new VoiceSelectionDelivery(workspaceId, key)
    await delivery.send(text, [capture], async () => {})
    delivery.onEvent({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }] } })
    const terminal = async (operation: 'type' | 'read') => {
      const args = operation === 'type' ? { panelId, text: 'echo test' } : { panelId }
      const { reply, endpoint } = await cateAgentRequest(sessionPanelId, `cate.terminal.${operation}`, args)
      endpoint.dispose()
      return reply.body
    }
    try {
      await expect(terminal('type')).resolves.toMatchObject({ result: { code: 'read-required' } })
      await expect(terminal('read')).resolves.toStrictEqual({ result: { ok: true } })
      await expect(terminal('type')).resolves.toStrictEqual({ result: { ok: true } })
    } finally {
      delivery.clear()
    }
    await expect(terminal('type')).resolves.toMatchObject({ result: { code: 'no-claim' } })
  })

  it('T-U-2.6.03 admits Cate Agent targeting and promoted claim verbs at the real endpoint', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', name: 'research' })
    bindTestActors({ 'cate-agent:ws-1:pi-panel': 'Cate Agent' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })

    const cases = [
      ['cate.panel.claim', { panelId: 'browser-1' }, { ok: true, panelId: 'browser-1', owner: 'agent:codex:cate-agent:ws-1:pi-panel', current: true }],
      ['cate.panel.target.set', { panelId: 'browser-1' }, { panelId: 'browser-1', panelName: 'research' }],
      ['cate.panel.target.current', {}, { panelId: 'browser-1', panelName: 'research' }],
      ['cate.panel.release', { panelId: 'browser-1' }, { ok: true, released: ['browser-1'] }],
    ] as const
    const endpoints: Array<ReturnType<typeof createCateApiReverse>> = []

    for (const [method, args, expected] of cases) {
      const attempt = await cateAgentRequest('pi-panel', method, args)
      endpoints.push(attempt.endpoint)
      expect(attempt.reply.body, method).toStrictEqual({ result: expected })
    }

    endpoints.forEach((endpoint) => endpoint.dispose())
  })

  it('T-U-2.6.04 does not admit any other caller value to the Cate Agent panel gate', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1' })

    for (const caller of [undefined, 'extension', 'terminal', 'unknown'] as const) {
      const clientId = `rejected-${String(caller)}`
      const host = makeRuntime()
      const endpoint = createCateApiReverse({
        extensionId: 'candidate', workspaceId: 'ws-1', panelId: 'pi-panel', token: TOKEN,
        runtime: host.runtime, caller: caller as never, grantedScopes: ['panel'],
      })
      const reply = await request(endpoint, host.output, {
        json: { method: 'cate.panel.target.set', args: { panelId: 'browser-1' }, clientId },
      })
      expect(actorPanelTarget('ws-1', clientId), String(caller)).toBeUndefined()
      expect(reply.body, String(caller)).toStrictEqual({
        result: { error: 'unsupported', method: 'cate.panel.target.set' },
      })
      endpoint.dispose()
    }
  })

  it('T-I-2.6.01 Pi claim, release, find, rename, set, clear, current, and claims succeed through the real gate', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', name: 'research' })
    bindTestActors({ 'cate-agent:ws-1:pi-panel': 'Cate Agent' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })

    const cases = [
      ['cate.panel.claim', { panelId: 'browser-1' }, { ok: true, panelId: 'browser-1', owner: 'agent:codex:cate-agent:ws-1:pi-panel', current: true }],
      ['cate.panel.claims', {}, [{ panelId: 'browser-1', panelName: 'research', current: true }]],
      ['cate.panel.target.set', { panelId: 'browser-1' }, { panelId: 'browser-1', panelName: 'research' }],
      ['cate.panel.target.current', {}, { panelId: 'browser-1', panelName: 'research' }],
      ['cate.panel.find', { name: 'research' }, { panelId: 'browser-1', panelName: 'research', owner: 'agent:codex:cate-agent:ws-1:pi-panel' }],
      ['cate.panel.rename', { panelId: 'browser-1', name: 'renamed' }, { ok: true }],
      ['cate.panel.target.clear', {}, { ok: true }],
      ['cate.panel.release', { panelId: 'browser-1' }, { ok: true, released: ['browser-1'] }],
    ] as const
    const endpoints: Array<ReturnType<typeof createCateApiReverse>> = []

    for (const [method, args, expected] of cases) {
      const attempt = await cateAgentRequest('pi-panel', method, args)
      endpoints.push(attempt.endpoint)
      expect(attempt.reply.body, method).toStrictEqual({ result: expected })
    }

    endpoints.forEach((endpoint) => endpoint.dispose())
  })

  it('binds Cate Agent forwarding to its owning renderer', async () => {
    const host = makeRuntime()
    const owner = { isDestroyed: () => false } as never
    const endpoint = createCateApiReverse({
      extensionId: 'cate-agent',
      workspaceId: 'ws-1',
      token: TOKEN,
      runtime: host.runtime,
      caller: 'cate-agent',
      ownerWebContents: owner,
    })
    await request(endpoint, host.output, {
      json: { method: 'cate.codingAgent.create', args: { prompt: 'Implement it' } },
    })

    const scope = dispatchCateInvoke.mock.calls[0][0]
    const payload = {
      extensionId: 'cate-agent',
      workspaceId: 'ws-1',
      panelId: '',
      method: 'cate.codingAgent.create',
      args: {},
    }
    await scope.forward(payload)
    expect(forwardToOwner).toHaveBeenCalledWith(owner, payload)
    endpoint.dispose()
  })

  it('round-trips storage.set then storage.get (the Kitchen Sink roundtrip)', async () => {
    // Two requests = two connections (HTTP/1.1 Connection: close). Each endpoint
    // gets its own runtime/output, but both dispatch into the shared store, so
    // the second read sees what the first write persisted.
    const set = makeRuntime()
    const setEp = createCateApiReverse({ extensionId: 'cate.kitchensink', workspaceId: 'ws-1', token: TOKEN, runtime: set.runtime })
    const setRes = await request(setEp, set.output, { json: { method: 'cate.storage.set', args: { key: 'kitchensink:roundtrip', value: 'stamp-42' } } })
    expect(setRes.status).toBe(200)
    expect(setRes.body).toStrictEqual({ result: { ok: true } })
    setEp.dispose()

    const get = makeRuntime()
    const getEp = createCateApiReverse({ extensionId: 'cate.kitchensink', workspaceId: 'ws-1', token: TOKEN, runtime: get.runtime })
    const getRes = await request(getEp, get.output, { json: { method: 'cate.storage.get', args: { key: 'kitchensink:roundtrip' } } })
    expect(getRes.status).toBe(200)
    expect(getRes.body).toStrictEqual({ result: 'stamp-42' })
    getEp.dispose()
  })

  it('rejects a request with no bearer token (401, no dispatch)', async () => {
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ extensionId: 'cate.kitchensink', workspaceId: 'ws-1', token: TOKEN, runtime })

    const res = await request(endpoint, output, { token: null, json: { method: 'cate.storage.get', args: { key: 'x' } } })
    expect(res.status).toBe(401)
    expect(res.body).toStrictEqual({ error: 'unauthorized' })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    endpoint.dispose()
  })

  it('rejects a wrong bearer token (401)', async () => {
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ extensionId: 'cate.kitchensink', workspaceId: 'ws-1', token: TOKEN, runtime })

    const res = await request(endpoint, output, { token: 'wrong', json: { method: 'cate.storage.get', args: {} } })
    expect(res.status).toBe(401)
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    endpoint.dispose()
  })

  it('400s a body that is not valid JSON', async () => {
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ extensionId: 'cate.kitchensink', workspaceId: 'ws-1', token: TOKEN, runtime })

    // Hand-roll a request with a non-JSON body but a correct Content-Length.
    const body = 'not json{'
    const raw = [
      'POST / HTTP/1.1',
      'Host: 127.0.0.1',
      'Connection: close',
      `Authorization: Bearer ${TOKEN}`,
      `Content-Length: ${Buffer.byteLength(body)}`,
      '', body,
    ].join('\r\n')
    const duplex = endpoint.feedConnection('rev-bad-json')
    duplex.push(Buffer.from(raw, 'utf8'))

    const res = await new Promise<HttpReply>((resolve) => {
      const poll = setInterval(() => {
        const text = output().toString('utf8')
        if (!text.includes('\r\n\r\n')) return
        clearInterval(poll)
        const status = Number(/HTTP\/1\.1 (\d+)/.exec(text)?.[1] ?? 0)
        const bodyText = text.slice(text.indexOf('\r\n\r\n') + 4)
        resolve({ status, body: JSON.parse(bodyText) })
      }, 2)
    })
    expect(res.status).toBe(400)
    expect(res.body).toStrictEqual({ error: 'bad-json' })
    endpoint.dispose()
  })

  it('threads first-party caller + grantedScopes into the dispatch scope', async () => {
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'first-party', workspaceId: 'ws-1', token: TOKEN, runtime,
      caller: 'first-party', grantedScopes: ['browser'],
    })
    await request(endpoint, output, { json: { method: 'cate.storage.get', args: { key: 'x' } } })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.objectContaining({ caller: 'first-party', grantedScopes: ['browser'] }),
      'cate.storage.get',
      { key: 'x' },
    )
    endpoint.dispose()
  })

  it('AUX-2.1.15 resolves a terminal-agent request through its authenticated session binding', async () => {
    actors.sessionForCredential.mockReturnValue('cli-session')
    actors.actorForSession.mockReturnValue({ id: 'agent:codex:cli-session', displayName: 'Codex', kind: 'agent' })
    const host = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: host.runtime,
      caller: 'first-party', grantedScopes: ['coding-agent'],
    })
    await request(endpoint, host.output, {
      actorToken: 'terminal-secret',
      json: { method: 'cate.actor.whoami', args: {}, clientId: 'cli-session' },
    })
    expect(actors.sessionForCredential).toHaveBeenCalledWith('terminal-secret')
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.objectContaining({
        caller: 'terminal',
        actorId: 'agent:codex:cli-session',
        actorSessionKey: 'cli-session',
      }),
      'cate.actor.whoami',
      {},
    )
    endpoint.dispose()
  })

  it('T-I-21b.1.05 closing a terminal reply removes only that command’s calls', async () => {
    const service = await startFakeHttpMcp()
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-tool-approval-'))
    const toolHost = createToolHost(createToolStore(directory), createToolSecrets(directory))
    const authority = createInterruptStore({ userData: directory })
    const tools = createAgentTools(toolHost, () => authority, undefined, () => [])
    bindTestActors({ 'cli-session': 'Codex' })
    const host = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: host.runtime,
      caller: 'first-party', grantedScopes: ['coding-agent'],
    })
    const actor = { id: 'agent:codex:cli-session', displayName: 'Codex', kind: 'agent', color: '#777' } as const
    dispatchCateInvoke.mockImplementation((scope, method, args) => dispatchExternalTools(tools, {
      actor, workspaceId: scope.workspaceId, panelId: 'terminal', callerKind: scope.caller,
      signal: scope.toolSignal, onApproval: scope.onToolApproval,
    }, method, args))
    function command(id: string, method: string, args: object) {
      const body = JSON.stringify({ method, args: { tool: 'sample', action: 'read_sample', ...args } })
      const duplex = endpoint.feedConnection(id)
      duplex.push(Buffer.from([
        'POST / HTTP/1.1', 'Host: 127.0.0.1', 'Connection: close', 'Content-Type: application/json',
        `Authorization: Bearer ${TOKEN}`, `${BRAND.pinned.actorHeader}: cli-session`,
        `Content-Length: ${Buffer.byteLength(body)}`, '', body,
      ].join('\r\n')))
      return duplex
    }
    const items = () => {
      const payload = authority.listPending()[0]?.payload
      return payload && 'toolApproval' in payload ? payload.toolApproval.items.map(item => item.args) : []
    }
    try {
      const tool = await toolHost.save({
        id: 'sample', kind: 'web', name: 'Sample', enabled: true, actions: {}, signIn: 'none', url: service.url,
      })
      await toolHost.test(tool, undefined, true)
      await toolHost.setAction(tool.id, 'read_sample', 'ask')
      const batch = command('batch', 'cate.tools.callMany', { items: [{ n: 1 }, { n: 2 }] })
      await vi.waitFor(() => expect(items()).toStrictEqual([{ n: 1 }, { n: 2 }]))
      command('live', 'cate.tools.call', { args: { n: 3 } })
      await vi.waitFor(() => expect(items()).toStrictEqual([{ n: 1 }, { n: 2 }, { n: 3 }]))
      batch.destroy()
      await vi.waitFor(() => expect(items()).toStrictEqual([{ n: 3 }]))
      expect(service.calls).toStrictEqual([])
      authority.resolve(authority.listPending()[0].id, 'accept', { answer: { toolApproval: { choice: 'allow-once' } } })
      await vi.waitFor(() => expect(service.calls).toStrictEqual([{ name: 'read_sample', args: { n: 3 } }]))

      const single = command('single', 'cate.tools.call', { args: { n: 4 } })
      await vi.waitFor(() => expect(items()).toStrictEqual([{ n: 4 }]))
      const review = authority.listPending()[0]
      single.destroy()
      await vi.waitFor(() => expect(authority.listPending()).toHaveLength(0))
      expect(authority.get(review.id)).toMatchObject({ state: 'cancelled', cancelledBy: 'asker-exit' })
      expect(service.calls).toHaveLength(1)
    } finally {
      endpoint.dispose()
      await toolHost.dispose()
      await service.close()
      authority.dispose()
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  it('T-U-20.1.28 the actor is read from the configured header; the old header name gives no actor', { timeout: REIMPORT_TIMEOUT_MS }, async () => {
    vi.resetModules()
    vi.doMock('../../shared/brand', () => swappedBrandModule())
    try {
      const { createCateApiReverse: create } = await import('./extensionHostReverse')
      actors.sessionForCredential.mockReturnValue('cli-session')
      actors.actorForSession.mockReturnValue({ id: 'agent:codex:cli-session', displayName: 'Codex', kind: 'agent' })
      const call = async (actorHeader: string) => {
        dispatchCateInvoke.mockClear()
        actors.sessionForCredential.mockClear()
        const host = makeRuntime()
        const endpoint = create({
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
    } finally {
      vi.doUnmock('../../shared/brand')
      vi.resetModules()
    }
  })

  it('AUX-2.1.18 classifies an authenticated PTY as terminal before agent detection', async () => {
    actors.sessionForCredential.mockReturnValue('plain-terminal-session')
    actors.actorForSession.mockReturnValue(undefined)
    const host = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: host.runtime,
      caller: 'first-party', grantedScopes: ['coding-agent'],
    })
    await request(endpoint, host.output, {
      actorToken: 'terminal-secret',
      json: { method: 'cate.actor.rename', args: { actorId: 'human:one', displayName: 'Nope' } },
    })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.objectContaining({
        caller: 'terminal',
        actorId: undefined,
        actorSessionKey: 'plain-terminal-session',
      }),
      'cate.actor.rename',
      { actorId: 'human:one', displayName: 'Nope' },
    )
    endpoint.dispose()
  })

  it('AUX-2.1.16 ignores a forged clientId when no authenticated actor credential is present', async () => {
    actors.actorForSession.mockReturnValue({ id: 'human:secret', displayName: 'Human', kind: 'human' })
    const host = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: host.runtime,
      caller: 'first-party', grantedScopes: ['coding-agent'],
    })
    await request(endpoint, host.output, {
      json: { method: 'cate.actor.whoami', args: {}, clientId: 'human:process' },
    })
    expect(actors.actorForSession).not.toHaveBeenCalledWith('human:process')
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.objectContaining({ caller: 'first-party', actorId: undefined, actorSessionKey: undefined }),
      'cate.actor.whoami',
      {},
    )
    endpoint.dispose()
  })

  it('AUX-2.1.17 resolves pi through its endpoint identifier without COOPERATE_CLI_SESSION_ID', async () => {
    actors.actorForSession.mockReturnValue({ id: 'cate-agent:ws-1:panel-1', displayName: 'Cate Agent', kind: 'agent' })
    const host = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'cate-agent', workspaceId: 'ws-1', panelId: 'panel-1', token: TOKEN,
      runtime: host.runtime, caller: 'cate-agent', grantedScopes: ['coding-agent'],
    })
    await request(endpoint, host.output, { json: { method: 'cate.actor.whoami', args: {} } })
    expect(actors.actorForSession).toHaveBeenCalledWith('cate-agent:ws-1:panel-1')
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.objectContaining({
        caller: 'cate-agent',
        actorId: 'cate-agent:ws-1:panel-1',
        actorSessionKey: 'cate-agent:ws-1:panel-1',
      }),
      'cate.actor.whoami',
      {},
    )
    endpoint.dispose()
  })

  it('binds first-party orchestration to the calling terminal and cwd', async () => {
    windowPanels.push({
      panelId: 'terminal-parent',
      type: 'terminal',
      workspaceId: 'ws-1',
      ownerWindowId: 7,
    })
    const owner = { isDestroyed: () => false } as never
    windows.set(7, { isDestroyed: () => false, webContents: owner })
    const host = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'terminal',
      workspaceId: 'ws-1',
      token: TOKEN,
      runtime: host.runtime,
      caller: 'first-party',
      grantedScopes: ['coding-agent'],
    })

    await request(endpoint, host.output, {
      json: {
        method: 'cate.codingAgent.create',
        args: { prompt: 'Implement it' },
        callerPanelId: 'terminal-parent',
        originCwd: '/ws/worktree',
      },
    })

    const scope = dispatchCateInvoke.mock.calls[0][0]
    expect(scope).toMatchObject({
      caller: 'first-party',
      panelId: 'terminal-parent',
      originCwd: '/ws/worktree',
    })
    await scope.forward({ method: 'cate.codingAgent.create' })
    expect(forwardToOwner).toHaveBeenCalledWith(owner, { method: 'cate.codingAgent.create' })
    endpoint.dispose()
  })

  it('leaves caller/grantedScopes undefined for an extension-server session', async () => {
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ extensionId: 'cate.kitchensink', workspaceId: 'ws-1', token: TOKEN, runtime })
    await request(endpoint, output, { json: { method: 'cate.storage.get', args: { key: 'x' } } })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.objectContaining({ caller: undefined, grantedScopes: undefined }),
      'cate.storage.get',
      { key: 'x' },
    )
    endpoint.dispose()
  })

  it('serializes a void (undefined) result so the CLI reads it as success', async () => {
    // Void-result host methods (cooperate browser back/click/type, cooperate panel set-title)
    // resolve `undefined`. The wire body must still carry a `result` key, otherwise
    // the CLI's unwrap sees neither `result` nor `error` and throws 'malformed
    // response' on a request that actually succeeded.
    dispatchCateInvoke.mockResolvedValue(undefined)
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ extensionId: 'first-party', workspaceId: 'ws-1', token: TOKEN, runtime, caller: 'first-party', grantedScopes: ['panel'] })

    const res = await request(endpoint, output, { json: { method: 'cate.panel.setTitle', args: { title: 'x' } } })
    expect(res.status).toBe(200)
    // (a) The body is valid and carries the result key.
    expect(res.body).toStrictEqual({ result: null })
    // (b) The CLI's unwrap treats it as SUCCESS (no throw), not 'malformed response'.
    let unwrapped: unknown
    expect(() => { unwrapped = unwrap('cate.panel.setTitle', res.status, res.body) }).not.toThrow(ApiError)
    expect(unwrapped).toBeNull()
    endpoint.dispose()
  })

  it('drops a stale selected panel instead of poisoning later browser calls', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1' })
    const first = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'first-party',
      workspaceId: 'ws-1',
      token: TOKEN,
      runtime: first.runtime,
      caller: 'first-party',
      grantedScopes: ['browser', 'panel'],
    })

    const selected = await request(endpoint, first.output, {
      json: {
        method: 'cate.panel.target.set',
        args: { panelId: 'browser-1' },
        clientId: 'cli-session',
      },
    })
    expect(selected.body).toStrictEqual({
      result: { panelId: 'browser-1', type: 'browser' },
    })

    windowPanels.length = 0
    dispatchCateInvoke.mockResolvedValue({ snapshot: '- document' })
    const second = makeRuntime()
    const secondEndpoint = createCateApiReverse({
      extensionId: 'first-party',
      workspaceId: 'ws-1',
      token: TOKEN,
      runtime: second.runtime,
      caller: 'first-party',
      grantedScopes: ['browser', 'panel'],
    })
    const snapshot = await request(secondEndpoint, second.output, {
      json: {
        method: 'cate.browser.snapshot',
        args: {},
        clientId: 'cli-session',
      },
    })

    expect(snapshot.body).toStrictEqual({ result: { error: 'no-such-panel' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalledWith(expect.any(Object), 'cate.browser.snapshot', expect.anything())
    endpoint.dispose()
    secondEndpoint.dispose()
  })

  it('checks panel-target authorization before reading or changing the target', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1' })
    authorizeCateInvoke.mockReturnValueOnce({
      error: 'Panels Read access is disabled in Global Settings → Terminal agents.',
      method: 'cate.panel.target.set',
    })
    const first = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'first-party',
      workspaceId: 'ws-1',
      token: TOKEN,
      runtime: first.runtime,
      caller: 'first-party',
      grantedScopes: ['panel'],
    })

    const denied = await request(endpoint, first.output, {
      json: {
        method: 'cate.panel.target.set',
        args: { panelId: 'browser-1' },
        clientId: 'cli-session',
      },
    })
    expect(denied.body).toStrictEqual({
      result: {
        error: 'Panels Read access is disabled in Global Settings → Terminal agents.',
        method: 'cate.panel.target.set',
      },
    })

    const second = makeRuntime()
    const secondEndpoint = createCateApiReverse({
      extensionId: 'first-party',
      workspaceId: 'ws-1',
      token: TOKEN,
      runtime: second.runtime,
      caller: 'first-party',
      grantedScopes: ['panel'],
    })
    const current = await request(secondEndpoint, second.output, {
      json: { method: 'cate.panel.target.current', args: {}, clientId: 'cli-session' },
    })
    expect(current.body).toStrictEqual({ result: { panelId: null } })
    expect(authorizeCateInvoke).toHaveBeenCalledWith(
      expect.objectContaining({ caller: 'first-party', grantedScopes: ['panel'] }),
      'cate.panel.target.set',
      { panelId: 'browser-1' },
    )
    endpoint.dispose()
    secondEndpoint.dispose()
  })

  it('T-U-2.2.01 Claim store: at most one actor holds a claim on any given panel at any time', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1' })
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => ({
      id: `agent:codex:${sessionKey}`,
      displayName: sessionKey,
      kind: 'agent',
    }))
    const first = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: first.runtime,
      caller: 'first-party', grantedScopes: ['panel'],
    })

    const claimed = await request(endpoint, first.output, {
      actorToken: 'actor-a',
      json: { method: 'cate.panel.claim', args: { panelId: 'browser-1' } },
    })

    expect(claimed.body).toStrictEqual({ result: {
      ok: true,
      panelId: 'browser-1',
      owner: 'agent:codex:actor-a',
      current: true,
    } })
    endpoint.dispose()
  })

  it('T-U-2.2.02 claim(actorB, panelP) when actorA already holds panelP is rejected', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1' })
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => ({
      id: `agent:codex:${sessionKey}`,
      displayName: sessionKey === 'actor-a' ? 'Researcher A' : 'Researcher B',
      kind: 'agent',
    }))
    actors.getActor.mockImplementation((actorId) => ({
      id: actorId,
      displayName: actorId.endsWith('actor-a') ? 'Researcher A' : 'Researcher B',
      kind: 'agent',
    }))
    const first = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: first.runtime,
      caller: 'first-party', grantedScopes: ['panel'],
    })
    await request(endpoint, first.output, {
      actorToken: 'actor-a',
      json: { method: 'cate.panel.claim', args: { panelId: 'browser-1' } },
    })

    const second = makeRuntime()
    const secondEndpoint = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: second.runtime,
      caller: 'first-party', grantedScopes: ['panel'],
    })
    const rejected = await request(secondEndpoint, second.output, {
      actorToken: 'actor-b',
      json: { method: 'cate.panel.claim', args: { panelId: 'browser-1' } },
    })

    expect(rejected.body).toStrictEqual({ result: {
      ok: false,
      code: 'claim-held-by-other',
      message: 'Panel browser-1 is claimed by Researcher A (agent)',
    } })
    endpoint.dispose()
    secondEndpoint.dispose()
  })

  it('AUX-2.2.10 rejects an unbound terminal browser write before dispatch', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    dispatchCateInvoke.mockClear()
    const write = await actorRequest('plain-pty', 'cate.browser.command', {
      panelId: 'browser-1', command: ['click', '#submit'],
    })

    expect(write.reply.body).toMatchObject({ result: { ok: false, code: 'no-actor-binding' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    claim.endpoint.dispose(); write.endpoint.dispose()
  })

  it('AUX-2.2.11 rejects an unbound terminal type before dispatch', async () => {
    windowPanels.push({ panelId: 'terminal-1', type: 'terminal', workspaceId: 'ws-1' })
    bindTestActors({ a: 'Agent A' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'terminal-1' })
    dispatchCateInvoke.mockClear()
    const write = await actorRequest('plain-pty', 'cate.terminal.type', {
      panelId: 'terminal-1', text: 'unsafe input',
    })

    expect(write.reply.body).toMatchObject({ result: { ok: false, code: 'no-actor-binding' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    claim.endpoint.dispose(); write.endpoint.dispose()
  })

  it('AUX-2.2.12 rejects an unbound terminal close and preserves the panel', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    dispatchCateInvoke.mockClear()
    const close = await actorRequest('plain-pty', 'cate.panel.close', { panelId: 'browser-1' })

    expect(close.reply.body).toMatchObject({ result: { ok: false, code: 'no-actor-binding' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    expect(windowPanels).toContainEqual(expect.objectContaining({ panelId: 'browser-1' }))
    claim.endpoint.dispose(); close.endpoint.dispose()
  })

  it('AUX-2.2.13 preserves unbound terminal target selection while writes remain gated', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    const set = await actorRequest('plain-pty', 'cate.panel.target.set', { panelId: 'browser-1' })

    expect(set.reply.body).toStrictEqual({ result: { panelId: 'browser-1', type: 'browser' } })
    set.endpoint.dispose()
  })

  it('AUX-2.2.02 an actor cannot claim an already-claimed panel a second time', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1' })
    bindTestActors({ a: 'Agent A' })
    const first = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const second = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(second.reply.body).toMatchObject({ result: { ok: false, code: 'claim-held-by-other' } })
    first.endpoint.dispose(); second.endpoint.dispose()
  })

  it('T-U-2.5.01 / T-I-2.5.01 browser open creates a claimed current panel owned and created by the caller', async () => {
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string, args: Record<string, unknown>) => {
      if (method === 'cate.browser.open') {
        windowPanels.push({
          panelId: 'browser-new', type: 'browser', workspaceId: 'ws-1', ownerWindowId: 1,
          owner: null, creatorActorId: args.creatorActorId as string, title: args.url as string,
          url: args.url as string, browserJar: 'research', name: args.name as string | undefined,
        })
        return { panelId: 'browser-new', url: args.url }
      }
      return { ok: true }
    })

    const opened = await actorRequest('a', 'cate.browser.open', {
      url: 'https://example.test', newPanel: true,
    })
    const claims = await actorRequest('a', 'cate.panel.claims')

    expect(opened.reply.body).toMatchObject({ result: {
      panelId: 'browser-new', owner: 'agent:codex:a', creatorActorId: 'agent:codex:a',
    } })
    expect(windowPanels).toContainEqual(expect.objectContaining({
      panelId: 'browser-new', creatorActorId: 'agent:codex:a',
    }))
    expect(claims.reply.body).toStrictEqual({ result: [
      { panelId: 'browser-new', panelName: null, current: true },
    ] })
    opened.endpoint.dispose(); claims.endpoint.dispose()
  })

  it('T-U-2.5.02 / T-I-2.5.02 browser open --no-claim preserves creator identity without a claim or current target', async () => {
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string, args: Record<string, unknown>) => {
      if (method === 'cate.browser.open') {
        windowPanels.push({
          panelId: 'browser-free', type: 'browser', workspaceId: 'ws-1', ownerWindowId: 1,
          owner: null, creatorActorId: args.creatorActorId as string, title: args.url as string,
          url: args.url as string, browserJar: 'research',
        })
        return { panelId: 'browser-free', url: args.url }
      }
      return { ok: true }
    })

    const opened = await actorRequest('a', 'cate.browser.open', {
      url: 'https://example.test', newPanel: true, noClaim: true,
    })
    const claims = await actorRequest('a', 'cate.panel.claims')

    expect(opened.reply.body).toMatchObject({ result: {
      panelId: 'browser-free', owner: null, creatorActorId: 'agent:codex:a',
    } })
    expect(claims.reply.body).toStrictEqual({ result: [] })
    const current = await actorRequest('a', 'cate.panel.target.current')
    expect(current.reply.body).toStrictEqual({ result: { panelId: null, panelName: null } })
    opened.endpoint.dispose(); claims.endpoint.dispose(); current.endpoint.dispose()
  })

  it('an agent that opens a file into a new panel claims it and becomes its owner', async () => {
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string) => method === 'cate.editor.openFile'
      ? { panelId: 'doc-new', filePath: '/ws/report.pdf', type: 'document', created: true }
      : { ok: true })

    const opened = await actorRequest('a', 'cate.editor.openFile', { path: 'report.pdf' })
    const claims = await actorRequest('a', 'cate.panel.claims')

    expect(opened.reply.body).toStrictEqual({ result: { panelId: 'doc-new', filePath: '/ws/report.pdf', type: 'document' } })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(expect.any(Object), 'cate.panel.updateOwner', { panelId: 'doc-new', owner: 'agent:codex:a' })
    expect(claims.reply.body).toStrictEqual({ result: [{ panelId: 'doc-new', panelName: null, current: false }] })
    opened.endpoint.dispose(); claims.endpoint.dispose()
  })

  it('an agent that opens a file already open only reveals it: no claim, owner unchanged', async () => {
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string) => method === 'cate.editor.openFile'
      ? { panelId: 'doc-user', filePath: '/ws/report.pdf', type: 'document' }
      : { ok: true })

    const opened = await actorRequest('a', 'cate.editor.openFile', { path: 'report.pdf' })
    const claims = await actorRequest('a', 'cate.panel.claims')

    expect(opened.reply.body).toStrictEqual({ result: { panelId: 'doc-user', filePath: '/ws/report.pdf', type: 'document' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalledWith(expect.any(Object), 'cate.panel.updateOwner', expect.anything())
    expect(claims.reply.body).toStrictEqual({ result: [] })
    opened.endpoint.dispose(); claims.endpoint.dispose()
  })

  it('a file open with no actor binding still opens the file and claims nothing', async () => {
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string) => method === 'cate.editor.openFile'
      ? { panelId: 'doc-new', filePath: '/ws/report.pdf', type: 'document', created: true }
      : { ok: true })

    const opened = await actorRequest('unbound', 'cate.editor.openFile', { path: 'report.pdf' })

    expect(opened.reply.body).toStrictEqual({ result: { panelId: 'doc-new', filePath: '/ws/report.pdf', type: 'document' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalledWith(expect.any(Object), 'cate.panel.updateOwner', expect.anything())
    const claims = await actorRequest('a', 'cate.panel.claims')
    expect(claims.reply.body).toStrictEqual({ result: [] })
    opened.endpoint.dispose(); claims.endpoint.dispose()
  })

  it.each(['cate.media.open', 'cate.media.control', 'cate.media.playRange'])('T-U-041 %s that opens a media panel claims it for the agent; one that reuses a panel claims nothing (Video Support REQ-017 AC4)', async (method) => {
    bindTestActors({ a: 'Agent A' })
    let created = true
    dispatchCateInvoke.mockImplementation(async (_scope, called: string) => called === method
      ? { panelId: created ? 'doc-new' : 'doc-user', created, state: { path: '/ws/rec/colors.mp4' } }
      : { ok: true })

    const opened = await actorRequest('a', method, { path: 'rec/colors.mp4' })
    expect(opened.reply.body).toMatchObject({ result: { panelId: 'doc-new', created: true } })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(expect.any(Object), 'cate.panel.updateOwner', { panelId: 'doc-new', owner: 'agent:codex:a' })
    dispatchCateInvoke.mockClear()
    created = false
    const reused = await actorRequest('a', method, { path: 'rec/colors.mp4' })
    expect(reused.reply.body).toMatchObject({ result: { panelId: 'doc-user', created: false } })
    expect(dispatchCateInvoke).not.toHaveBeenCalledWith(expect.any(Object), 'cate.panel.updateOwner', expect.anything())
    const claims = await actorRequest('a', 'cate.panel.claims')
    expect(claims.reply.body).toStrictEqual({ result: [{ panelId: 'doc-new', panelName: null, current: false }] })
    opened.endpoint.dispose(); reused.endpoint.dispose(); claims.endpoint.dispose()
  })

  it('T-U-2.5.03 browser open applies the persistent name during creation', async () => {
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string, args: Record<string, unknown>) => {
      if (method === 'cate.browser.open') {
        windowPanels.push({
          panelId: 'browser-named', type: 'browser', workspaceId: 'ws-1', ownerWindowId: 1,
          owner: null, creatorActorId: args.creatorActorId as string, title: args.url as string,
          url: args.url as string, browserJar: 'research', name: args.name as string,
        })
        return { panelId: 'browser-named', url: args.url }
      }
      return { ok: true }
    })

    const opened = await actorRequest('a', 'cate.browser.open', {
      url: 'https://example.test', newPanel: true, name: 'Research',
    })
    const claims = await actorRequest('a', 'cate.panel.claims')

    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.any(Object),
      'cate.browser.open',
      expect.objectContaining({ name: 'Research', creatorActorId: 'agent:codex:a' }),
    )
    expect(claims.reply.body).toStrictEqual({ result: [
      { panelId: 'browser-named', panelName: 'Research', current: true },
    ] })
    opened.endpoint.dispose(); claims.endpoint.dispose()
  })

  it('T-U-2.5.04 a browser name collision creates no panel or claim', async () => {
    windowPanels.push({
      panelId: 'browser-existing', type: 'browser', workspaceId: 'ws-1', ownerWindowId: 1,
      owner: null, creatorActorId: 'agent:codex:b', name: 'Research', browserJar: 'research',
    })
    bindTestActors({ a: 'Agent A' })

    const opened = await actorRequest('a', 'cate.browser.open', {
      url: 'https://example.test', newPanel: true, name: 'research',
    })
    const claims = await actorRequest('a', 'cate.panel.claims')

    expect(opened.reply.body).toStrictEqual({ result: {
      ok: false, code: 'name-taken', message: "Name 'research' is already taken by browser-existing",
    } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    expect(windowPanels.map((panel) => panel.panelId)).toStrictEqual(['browser-existing'])
    expect(claims.reply.body).toStrictEqual({ result: [] })
    opened.endpoint.dispose(); claims.endpoint.dispose()
  })

  it('panel create --name gives the new panel its registered name, held against a second create, and a taken name creates nothing', async () => {
    windowPanels.push({
      panelId: 'browser-existing', type: 'browser', workspaceId: 'ws-1', ownerWindowId: 1,
      owner: null, creatorActorId: 'agent:codex:b', name: 'Research', browserJar: 'research',
    })
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string) => method === 'cate.canvas.createPanel' ? { panelId: 'terminal-build' } : { ok: true })

    const taken = await actorRequest('a', 'cate.canvas.createPanel', { type: 'terminal', name: 'research' })
    expect(taken.reply.body).toStrictEqual({ result: { ok: false, code: 'name-taken', message: "Name 'research' is already taken by browser-existing" } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()

    const created = await actorRequest('a', 'cate.canvas.createPanel', { type: 'terminal', name: '  Build  ' })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(expect.any(Object), 'cate.canvas.createPanel', expect.objectContaining({ type: 'terminal', name: 'Build' }))
    expect(created.reply.body).toStrictEqual({ result: { panelId: 'terminal-build' } })
    // The name is the new panel's before any window reports it: another create can't take it.
    dispatchCateInvoke.mockClear()
    const again = await actorRequest('a', 'cate.canvas.createPanel', { type: 'canvas', name: 'build' })
    expect(again.reply.body).toMatchObject({ result: { code: 'name-taken', message: "Name 'build' is already taken by terminal-build" } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    taken.endpoint.dispose(); created.endpoint.dispose(); again.endpoint.dispose()
  })

  it('T-U-2.5.10 / T-U-2.5.11 terminal spawn auto-claims and names the new panel', async () => {
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string, args: Record<string, unknown>) => {
      if (method === 'cate.terminal.spawn') {
        windowPanels.push({
          panelId: 'terminal-new', type: 'terminal', workspaceId: 'ws-1', ownerWindowId: 1,
          owner: null, creatorActorId: args.creatorActorId as string, title: 'Terminal',
          name: args.name as string,
        })
        return { panelId: 'terminal-new' }
      }
      return { ok: true }
    })

    const spawned = await actorRequest('a', 'cate.terminal.spawn', {
      name: 'shell', agentName: 'Researcher',
    })
    const claims = await actorRequest('a', 'cate.panel.claims')

    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.any(Object),
      'cate.terminal.spawn',
      expect.objectContaining({
        name: 'shell', agentName: 'Researcher', creatorActorId: 'agent:codex:a',
      }),
    )
    expect(spawned.reply.body).toMatchObject({ result: {
      panelId: 'terminal-new', owner: 'agent:codex:a', creatorActorId: 'agent:codex:a',
    } })
    expect(claims.reply.body).toStrictEqual({ result: [
      { panelId: 'terminal-new', panelName: 'shell', current: true },
    ] })
    spawned.endpoint.dispose(); claims.endpoint.dispose()
  })

  it.each([
    ['cate.canvas.createPanel', { type: 'terminal' }],
    ['cate.terminal.spawn', {}],
  ] as const)('%s waits for spawn approval before creating a terminal', async (method, args) => {
    bindTestActors({ a: 'Agent A' })
    let approve!: () => void
    authorizeTerminalSpawn.mockReturnValueOnce(new Promise<void>(resolve => { approve = resolve }))
    dispatchCateInvoke.mockResolvedValue({ panelId: 'terminal-new' })
    const pending = actorRequest('a', method, args)
    await vi.waitFor(() => expect(authorizeTerminalSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'agent:codex:a' }), 'ws-1', undefined,
    ))
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    approve()
    const result = await pending
    expect(result.reply.body).toMatchObject({ result: { panelId: 'terminal-new' } })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(expect.any(Object), method, expect.any(Object))
    result.endpoint.dispose()
  })

  it.each([
    ['cate.canvas.createPanel', { type: 'terminal' }],
    ['cate.terminal.spawn', {}],
  ] as const)('%s declines spawn without creating a terminal panel', async (method, args) => {
    bindTestActors({ a: 'Agent A' })
    authorizeTerminalSpawn.mockRejectedValueOnce(Object.assign(new Error('The human declined'), { code: 'spawn-declined' }))
    const result = await actorRequest('a', method, args)
    expect(result.reply.body).toStrictEqual({ result: { ok: false, code: 'spawn-declined', message: 'The human declined' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    result.endpoint.dispose()
  })

  it('T-U-2.5.12 rejects a taken terminal agent name before creating a panel or PTY', async () => {
    bindTestActors({ a: 'Agent A' })
    actors.listActiveActors.mockReturnValue([
      { id: 'agent:codex:existing', displayName: 'Researcher', kind: 'agent' },
    ])

    const spawned = await actorRequest('a', 'cate.terminal.spawn', {
      agentName: 'researcher',
    })

    expect(spawned.reply.body).toStrictEqual({ result: {
      ok: false,
      code: 'name-taken',
      message: "Name 'researcher' is already taken by agent:codex:existing",
    } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    expect(windowPanels).toStrictEqual([])
    spawned.endpoint.dispose()
  })

  it('T-U-2.5.06 a non-holder browser close is rejected and preserves panel and claim', async () => {
    windowPanels.push({
      panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research',
    })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    dispatchCateInvoke.mockClear()

    const close = await actorRequest('b', 'cate.panel.close', {
      panelId: 'browser-1', panelType: 'browser',
    })
    const claims = await actorRequest('a', 'cate.panel.claims')

    expect(close.reply.body).toStrictEqual({ result: {
      ok: false,
      code: 'claim-held-by-other',
      message: 'Panel browser-1 is claimed by Agent A (agent)',
    } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    expect(windowPanels).toContainEqual(expect.objectContaining({ panelId: 'browser-1' }))
    expect(claims.reply.body).toStrictEqual({ result: [
      { panelId: 'browser-1', panelName: null, current: true },
    ] })
    claim.endpoint.dispose(); close.endpoint.dispose(); claims.endpoint.dispose()
  })

  it('T-U-2.5.07 human close override succeeds while an agent --force close is still refused', async () => {
    windowPanels.push({
      panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research',
    })
    const actorBySession = {
      a: { id: 'agent:codex:a', displayName: 'Agent A', kind: 'agent' as const },
      b: { id: 'agent:codex:b', displayName: 'Agent B', kind: 'agent' as const },
      h: { id: 'human:one', displayName: 'Matt', kind: 'human' as const },
    }
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => actorBySession[sessionKey as keyof typeof actorBySession])
    actors.getActor.mockImplementation((actorId) => Object.values(actorBySession).find((actor) => actor.id === actorId))
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    dispatchCateInvoke.mockClear()

    const rejected = await actorRequest('b', 'cate.panel.close', {
      panelId: 'browser-1', panelType: 'browser', force: true,
    })
    expect(rejected.reply.body).toMatchObject({ result: { ok: false, code: 'claim-held-by-other' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()

    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const closed = await actorRequest('h', 'cate.panel.close', {
      panelId: 'browser-1', panelType: 'browser', force: true,
    })
    expect(closed.reply.body).toStrictEqual({ result: { ok: true } })
    expect(actorOperations.requireTerminate).toHaveBeenCalledWith(actorBySession.h, actorBySession.a)
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.any(Object), 'cate.panel.close', expect.objectContaining({ panelId: 'browser-1' }),
    )
    claim.endpoint.dispose(); rejected.endpoint.dispose(); closed.endpoint.dispose()
  })

  it('T-U-2.5.18 / T-U-2.5.20 prompts an active human override unless --force is present', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    const holder = { id: 'agent:codex:a', displayName: 'Builder', kind: 'agent' as const }
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => sessionKey === 'h' ? human : holder)
    actors.getActor.mockImplementation((actorId) => actorId === holder.id ? holder : human)
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const confirmation = {
      actor: { id: holder.id, displayName: holder.displayName, kind: holder.kind },
      activity: 'active', panel: { id: 'browser-1', displayName: 'Research', kind: 'browser' },
    }
    actorOperations.destructiveConfirmation.mockReturnValue(confirmation)
    dispatchCateInvoke.mockClear()

    const prompted = await actorRequest('h', 'cate.panel.close', { panelId: 'browser-1' })
    expect(prompted.reply.body).toStrictEqual({ result: {
      ok: false, code: 'confirmation-required', message: 'Confirmation required', confirmation,
    } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()

    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const forced = await actorRequest('h', 'cate.panel.close', { panelId: 'browser-1', force: true })
    expect(forced.reply.body).toStrictEqual({ result: { ok: true } })
    expect(actorOperations.destructiveConfirmation).toHaveBeenCalledOnce()
    claim.endpoint.dispose(); prompted.endpoint.dispose(); forced.endpoint.dispose()
  })

  it('T-U-2.5.21 --force never bypasses the real claim gate', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    dispatchCateInvoke.mockClear()

    const close = await actorRequest('b', 'cate.panel.close', { panelId: 'browser-1', force: true })

    expect(close.reply.body).toMatchObject({ result: { ok: false, code: 'claim-held-by-other' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    claim.endpoint.dispose(); close.endpoint.dispose()
  })

  it('T-U-2.5.31 active actor termination returns the visibility-filtered confirmation before teardown', async () => {
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    const target = { id: 'agent:codex:a', displayName: 'Builder', kind: 'agent' as const }
    actors.sessionForCredential.mockReturnValue('h')
    actors.actorForSession.mockReturnValue(human)
    actors.getActor.mockImplementation((actorId) => actorId === target.id ? target : human)
    actors.listActors.mockReturnValue([human, target])
    const confirmation = {
      actor: { id: target.id, displayName: target.displayName, kind: target.kind }, activity: 'active',
    }
    actorOperations.destructiveConfirmation.mockReturnValue(confirmation)

    const response = await actorRequest('h', 'cate.actor.terminate', { actorId: target.id })

    expect(response.reply.body).toStrictEqual({ result: {
      ok: false, code: 'confirmation-required', message: 'Confirmation required', confirmation,
    } })
    expect(terminateActorLifecycle).not.toHaveBeenCalled()
    response.endpoint.dispose()
  })

  it('T-U-2.5.32 --force skips only the terminate prompt and preserves capability rejection', async () => {
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const target = { id: 'agent:codex:b', displayName: 'Agent B', kind: 'agent' as const }
    actors.listActors.mockReturnValue([target])

    const response = await actorRequest('a', 'cate.actor.terminate', {
      actorId: target.id, force: true,
    })

    expect(response.reply.body).toStrictEqual({ result: {
      ok: false, code: 'capability-missing', message: 'missing terminate',
    } })
    expect(actorOperations.destructiveConfirmation).not.toHaveBeenCalled()
    expect(terminateActorLifecycle).not.toHaveBeenCalled()
    response.endpoint.dispose()
  })

  it('T-I-2.5.10 terminate reaches lifecycle teardown and resolves an ended actor name idempotently', async () => {
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    const ended = {
      id: 'agent:codex:ended', displayName: 'Builder', kind: 'agent' as const,
      endedAt: '2026-09-01T00:00:00.000Z',
    }
    actors.sessionForCredential.mockReturnValue('h')
    actors.actorForSession.mockReturnValue(human)
    actors.getActor.mockImplementation((actorId) => actorId === ended.id ? ended : human)
    actors.listActors.mockReturnValue([human, ended])
    terminateActorLifecycle.mockResolvedValue({
      ok: true, actorId: ended.id, process: null, alreadyTerminated: true,
    })

    const response = await actorRequest('h', 'cate.actor.terminate', { actorId: 'Builder' })

    expect(response.reply.body).toStrictEqual({ result: {
      ok: true, actorId: ended.id, process: null, alreadyTerminated: true,
    } })
    expect(terminateActorLifecycle).toHaveBeenCalledWith(human, ended.id, 'ws-1')
    response.endpoint.dispose()
  })

  it('T-I-2.5.03 a claim holder closes their current browser panel', async () => {
    windowPanels.push({
      panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research',
    })
    bindTestActors({ a: 'Agent A' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string, args: Record<string, unknown>) => {
      if (method === 'cate.panel.close') {
        const index = windowPanels.findIndex((panel) => panel.panelId === args.panelId)
        const [removed] = windowPanels.splice(index, 1)
        for (const listener of panelRemovedListeners) listener(removed)
        return { ok: true }
      }
      return { ok: true }
    })

    const close = await actorRequest('a', 'cate.panel.close', { panelType: 'browser' })
    const current = await actorRequest('a', 'cate.panel.target.current')

    expect(close.reply.body).toStrictEqual({ result: { ok: true } })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.any(Object), 'cate.panel.close',
      expect.objectContaining({ panelId: 'browser-1', panelType: 'browser' }),
    )
    expect(windowPanels).toStrictEqual([])
    expect(current.reply.body).toStrictEqual({ result: { panelId: null, panelName: null } })
    claim.endpoint.dispose(); close.endpoint.dispose(); current.endpoint.dispose()
  })

  it('T-U-2.5.08 close frees claim, name, and write history', async () => {
    windowPanels.push({
      panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research',
    })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const claim = await actorRequest('a', 'cate.panel.claim', {
      panelId: 'browser-1', name: 'Research',
    })
    const navigate = await actorRequest('a', 'cate.browser.open', {
      panelId: 'browser-1', url: 'https://example.test',
    })
    expect(panelWriteHistory('ws-1', 'browser-1').map(row => row.action)).toStrictEqual(['claimed', 'navigate'])
    dispatchCateInvoke.mockImplementation(async (_scope, method: string, args: Record<string, unknown>) => {
      if (method === 'cate.panel.close') {
        const index = windowPanels.findIndex((panel) => panel.panelId === args.panelId)
        const [removed] = windowPanels.splice(index, 1)
        for (const listener of panelRemovedListeners) listener(removed)
      }
      return { ok: true }
    })

    const close = await actorRequest('a', 'cate.panel.close', { panelId: 'browser-1' })
    windowPanels.push({
      panelId: 'browser-2', type: 'browser', workspaceId: 'ws-1', browserJar: 'research',
    })
    const reclaimed = await actorRequest('b', 'cate.panel.claim', {
      panelId: 'browser-2', name: 'research',
    })

    expect(close.reply.body).toStrictEqual({ result: { ok: true } })
    expect(panelWriteHistory('ws-1', 'browser-1')).toStrictEqual([])
    expect(reclaimed.reply.body).toMatchObject({ result: {
      ok: true, panelId: 'browser-2', owner: 'agent:codex:b',
    } })
    claim.endpoint.dispose(); navigate.endpoint.dispose(); close.endpoint.dispose(); reclaimed.endpoint.dispose()
  })

  it('T-U-2.5.09 recreating a freed panel name assigns the new creator actor id', async () => {
    windowPanels.push({
      panelId: 'browser-old', type: 'browser', workspaceId: 'ws-1', browserJar: 'research',
      creatorActorId: 'agent:codex:a',
    })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const claim = await actorRequest('a', 'cate.panel.claim', {
      panelId: 'browser-old', name: 'Research',
    })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string, args: Record<string, unknown>) => {
      if (method === 'cate.panel.close') {
        const [removed] = windowPanels.splice(0, 1)
        for (const listener of panelRemovedListeners) listener(removed)
        return { ok: true }
      }
      if (method === 'cate.browser.open') {
        windowPanels.push({
          panelId: 'browser-new', type: 'browser', workspaceId: 'ws-1', browserJar: 'research',
          creatorActorId: args.creatorActorId as string, name: args.name as string,
        })
        return { panelId: 'browser-new', url: args.url }
      }
      return { ok: true }
    })

    const close = await actorRequest('a', 'cate.panel.close', { panelId: 'browser-old' })
    const opened = await actorRequest('b', 'cate.browser.open', {
      url: 'https://new.test', newPanel: true, name: 'research',
    })

    expect(opened.reply.body).toMatchObject({ result: {
      panelId: 'browser-new', creatorActorId: 'agent:codex:b', owner: 'agent:codex:b',
    } })
    expect(windowPanels).toContainEqual(expect.objectContaining({
      panelId: 'browser-new', creatorActorId: 'agent:codex:b',
    }))
    claim.endpoint.dispose(); close.endpoint.dispose(); opened.endpoint.dispose()
  })

  it('T-U-2.5.25 close clears every matching actor target and leaves unrelated targets intact', async () => {
    windowPanels.push(
      { panelId: 'browser-p', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
      { panelId: 'browser-q', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
    )
    bindTestActors({ a: 'Agent A', b: 'Agent B', c: 'Agent C' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-p' })
    const setB = await actorRequest('b', 'cate.panel.target.set', { panelId: 'browser-p' })
    const setC = await actorRequest('c', 'cate.panel.target.set', { panelId: 'browser-q' })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string, args: Record<string, unknown>) => {
      if (method === 'cate.panel.close') {
        const index = windowPanels.findIndex((panel) => panel.panelId === args.panelId)
        const [removed] = windowPanels.splice(index, 1)
        for (const listener of panelRemovedListeners) listener(removed)
      }
      return { ok: true }
    })

    const close = await actorRequest('a', 'cate.panel.close', { panelId: 'browser-p' })
    const currentA = await actorRequest('a', 'cate.panel.target.current')
    const currentB = await actorRequest('b', 'cate.panel.target.current')
    const currentC = await actorRequest('c', 'cate.panel.target.current')

    expect(currentA.reply.body).toStrictEqual({ result: { panelId: null, panelName: null } })
    expect(currentB.reply.body).toStrictEqual({ result: { panelId: null, panelName: null } })
    expect(currentC.reply.body).toStrictEqual({ result: { panelId: 'browser-q', panelName: null } })
    claim.endpoint.dispose(); setB.endpoint.dispose(); setC.endpoint.dispose(); close.endpoint.dispose()
    currentA.endpoint.dispose(); currentB.endpoint.dispose(); currentC.endpoint.dispose()
  })

  it('T-U-2.5.13 terminal close enforces the same claim-holder rule as browser close', async () => {
    windowPanels.push({ panelId: 'terminal-1', type: 'terminal', workspaceId: 'ws-1' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'terminal-1' })
    dispatchCateInvoke.mockClear()
    const rejected = await actorRequest('b', 'cate.panel.close', {
      panelId: 'terminal-1', panelType: 'terminal',
    })

    expect(rejected.reply.body).toMatchObject({ result: {
      ok: false, code: 'claim-held-by-other',
    } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()

    dispatchCateInvoke.mockImplementation(async (_scope, method: string) => {
      if (method === 'cate.panel.close') {
        const [removed] = windowPanels.splice(0, 1)
        for (const listener of panelRemovedListeners) listener(removed)
      }
      return { ok: true }
    })
    const closed = await actorRequest('a', 'cate.panel.close', {
      panelId: 'terminal-1', panelType: 'terminal',
    })
    expect(closed.reply.body).toStrictEqual({ result: { ok: true } })
    expect(windowPanels).toStrictEqual([])
    claim.endpoint.dispose(); rejected.endpoint.dispose(); closed.endpoint.dispose()
  })

  it('T-U-015 / T-U-2.5.14 agents cannot force-release another actor claim', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })

    const released = await actorRequest('b', 'cate.panel.forceRelease', { panelId: 'browser-1', force: true })

    expect(released.reply.body).toMatchObject({ result: { ok: false, code: 'first-party-only' } })
    expect(panelWriteHistory('ws-1', 'browser-1').map(record => record.action)).toStrictEqual(['claimed'])
    claim.endpoint.dispose(); released.endpoint.dispose()
  })

  it('AUX-2.5.05 hides authenticated panels from force-release exactly like missing panels', async () => {
    windowPanels.push({
      panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated',
    })
    bindTestActors({ a: 'Agent A' })

    const hidden = await actorRequest('a', 'cate.panel.forceRelease', {
      panelId: 'auth-1', force: true,
    })
    const missing = await actorRequest('a', 'cate.panel.forceRelease', {
      panelId: 'missing', force: true,
    })

    expect(hidden.reply.body).toStrictEqual({ result: {
      ok: false, code: 'no-such-panel', message: 'Panel not found',
    } })
    expect(hidden.reply.body).toStrictEqual(missing.reply.body)
    hidden.endpoint.dispose(); missing.endpoint.dispose()
  })

  it('T-U-014 / T-U-2.5.15 / T-U-2.5.16 force-release infers the holder and preserves panel state, name, and history', async () => {
    windowPanels.push({
      panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research',
      name: 'Research', url: 'https://example.test', owner: null,
    })
    const holder = { id: 'agent:codex:a', displayName: 'Builder', kind: 'agent' as const }
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => sessionKey === 'h' ? human : holder)
    actors.getActor.mockImplementation((actorId) => actorId === holder.id ? holder : human)
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1', name: 'Research' })
    const write = await actorRequest('a', 'cate.browser.open', {
      panelId: 'browser-1', url: 'https://example.test',
    })
    const before = panelWriteHistory('ws-1', 'browser-1')

    const released = await actorRequest('h', 'cate.panel.forceRelease', { panelId: 'browser-1', force: true })
    const holderClaims = await actorRequest('a', 'cate.panel.claims')

    expect(released.reply.body).toStrictEqual({ result: { ok: true, panelId: 'browser-1', actorId: holder.id } })
    expect(holderClaims.reply.body).toStrictEqual({ result: [] })
    expect(windowPanels[0]).toMatchObject({ name: 'Research', url: 'https://example.test' })
    expect(panelWriteHistory('ws-1', 'browser-1').slice(0, -1)).toStrictEqual(before)
    expect(panelWriteHistory('ws-1', 'browser-1').at(-1)).toMatchObject({ kind: 'ownership-change', action: 'force-released', previousOwner: 'agent:codex:a', nextOwner: null })
    claim.endpoint.dispose(); write.endpoint.dispose(); released.endpoint.dispose(); holderClaims.endpoint.dispose()
  })

  it('T-U-2.5.17 returns claim-released-by-human on the released actor next write only', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    const holder = { id: 'agent:codex:a', displayName: 'Builder', kind: 'agent' as const }
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => sessionKey === 'h' ? human : holder)
    actors.getActor.mockImplementation((actorId) => actorId === holder.id ? holder : human)
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const released = await actorRequest('h', 'cate.panel.forceRelease', { panelId: 'browser-1', force: true })

    const firstWrite = await actorRequest('a', 'cate.browser.open', {
      panelId: 'browser-1', url: 'https://example.test',
    })
    const secondWrite = await actorRequest('a', 'cate.browser.open', {
      panelId: 'browser-1', url: 'https://example.test',
    })
    expect(firstWrite.reply.body).toStrictEqual({ result: {
      ok: false, code: 'claim-released-by-human',
      message: 'Your claim on panel browser-1 was released by the human',
    } })
    expect(secondWrite.reply.body).toMatchObject({ result: { ok: false, code: 'no-claim' } })
    claim.endpoint.dispose(); released.endpoint.dispose(); firstWrite.endpoint.dispose(); secondWrite.endpoint.dispose()
  })

  it('AUX-3.5.02 preserves claim-released-by-human after a different actor reclaims the panel', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    const actorA = { id: 'agent:codex:a', displayName: 'Agent A', kind: 'agent' as const }
    const actorB = { id: 'agent:codex:b', displayName: 'Agent B', kind: 'agent' as const }
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    const bySession = { a: actorA, b: actorB, h: human }
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => bySession[sessionKey as keyof typeof bySession])
    actors.getActor.mockImplementation((actorId) => (
      [actorA, actorB, human].find((actor) => actor.id === actorId)
    ))

    const firstClaim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const released = await actorRequest('h', 'cate.panel.forceRelease', { panelId: 'browser-1', force: true })
    const secondClaim = await actorRequest('b', 'cate.panel.claim', { panelId: 'browser-1' })
    const displacedWrite = await actorRequest('a', 'cate.browser.open', {
      panelId: 'browser-1', url: 'https://example.test',
    })

    expect(secondClaim.reply.body).toMatchObject({ result: { ok: true, owner: actorB.id } })
    expect(displacedWrite.reply.body).toStrictEqual({ result: {
      ok: false,
      code: 'claim-released-by-human',
      message: 'Your claim on panel browser-1 was released by the human',
    } })
    firstClaim.endpoint.dispose(); released.endpoint.dispose(); secondClaim.endpoint.dispose(); displacedWrite.endpoint.dispose()
  })

  it('AUX-3.5.06 lets the released actor write after reclaiming the panel', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    const actorA = { id: 'agent:codex:a', displayName: 'Agent A', kind: 'agent' as const }
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => sessionKey === 'h' ? human : actorA)
    actors.getActor.mockImplementation((actorId) => actorId === actorA.id ? actorA : human)

    const firstClaim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const released = await actorRequest('h', 'cate.panel.forceRelease', { panelId: 'browser-1', force: true })
    const reclaimed = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(reclaimed.reply.body).toMatchObject({ result: { ok: true, owner: actorA.id } })

    const write = await actorRequest('a', 'cate.browser.open', {
      panelId: 'browser-1', url: 'https://example.test',
    })
    expect(write.reply.body).toStrictEqual({ result: {
      error: 'unsupported', method: 'cate.browser.open',
    } })
    firstClaim.endpoint.dispose(); released.endpoint.dispose(); reclaimed.endpoint.dispose(); write.endpoint.dispose()
  })

  it('T-I-2.5.07 first-party force-release removes the holder claim through the endpoint', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    const holder = { id: 'agent:codex:a', displayName: 'Builder', kind: 'agent' as const }
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => sessionKey === 'h' ? human : holder)
    actors.getActor.mockImplementation((id) => id === holder.id ? holder : human)
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const release = await actorRequest('h', 'cate.panel.forceRelease', { panelId: 'browser-1', force: true })
    const claims = await actorRequest('a', 'cate.panel.claims')
    expect(release.reply.body).toMatchObject({ result: { ok: true, actorId: holder.id } })
    expect(claims.reply.body).toStrictEqual({ result: [] })
    claim.endpoint.dispose(); release.endpoint.dispose(); claims.endpoint.dispose()
  })

  it('T-I-2.5.08 an authenticated spawned-agent class cannot use force-release', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const release = await actorRequest('b', 'cate.panel.forceRelease', { panelId: 'browser-1', force: true })
    expect(release.reply.body).toMatchObject({ result: { ok: false, code: 'first-party-only' } })
    claim.endpoint.dispose(); release.endpoint.dispose()
  })

  it('T-I-2.5.09 released holder receives claim-released-by-human on its next click', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    const holder = { id: 'agent:codex:a', displayName: 'Builder', kind: 'agent' as const }
    const human = { id: 'human:one', displayName: 'Matt', kind: 'human' as const }
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => sessionKey === 'h' ? human : holder)
    actors.getActor.mockImplementation((id) => id === holder.id ? holder : human)
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const release = await actorRequest('h', 'cate.panel.forceRelease', { panelId: 'browser-1', force: true })
    const click = await actorRequest('a', 'cate.browser.command', {
      panelId: 'browser-1', argv: ['click', '#go'],
    })
    expect(click.reply.body).toMatchObject({ result: { ok: false, code: 'claim-released-by-human' } })
    claim.endpoint.dispose(); release.endpoint.dispose(); click.endpoint.dispose()
  })

  it('T-U-2.2.06 cooperate panel release releases the named claim', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const release = await actorRequest('a', 'cate.panel.release', { panelId: 'browser-1' })
    const reclaimed = await actorRequest('b', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(release.reply.body).toStrictEqual({ result: { ok: true, released: ['browser-1'] } })
    expect(reclaimed.reply.body).toMatchObject({ result: { ok: true, owner: 'agent:codex:b' } })
    claim.endpoint.dispose(); release.endpoint.dispose(); reclaimed.endpoint.dispose()
  })

  it('AUX-2.2.03 releasing another actor claim is a no-op and preserves its owner', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    dispatchCateInvoke.mockClear()
    const release = await actorRequest('b', 'cate.panel.release', { panelId: 'browser-1' })
    expect(release.reply.body).toStrictEqual({ result: { ok: true, released: [] } })
    expect(dispatchCateInvoke).not.toHaveBeenCalledWith(
      expect.any(Object), 'cate.panel.updateOwner', { panelId: 'browser-1', owner: null },
    )
    claim.endpoint.dispose(); release.endpoint.dispose()
  })

  it('T-U-2.2.03 terminal session teardown releases only that session claims', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    for (const listener of sessionEndedListeners) listener('a')
    const reclaimed = await actorRequest('b', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(reclaimed.reply.body).toMatchObject({ result: { ok: true, owner: 'agent:codex:b' } })
    claim.endpoint.dispose(); reclaimed.endpoint.dispose()
  })

  it('T-U-2.2.04 Pi claims survive a process restart within the same coding-agent panel', async () => {
    windowPanels.push({ panelId: 'pi-browser', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    actors.actorForSession.mockReturnValue({ id: 'cate-agent:ws-1:pi-panel', displayName: 'Cate Agent', kind: 'agent' })
    const host = makeRuntime()
    const endpoint = createCateApiReverse({
      extensionId: 'cate-agent', workspaceId: 'ws-1', panelId: 'pi-panel', token: TOKEN,
      runtime: host.runtime, caller: 'cate-agent', grantedScopes: ['panel'],
    })
    const claimed = await request(endpoint, host.output, {
      json: { method: 'cate.panel.claim', args: { panelId: 'pi-browser' } },
    })
    expect(claimed.body).toMatchObject({ result: { ok: true, owner: 'cate-agent:ws-1:pi-panel' } })

    const restartedHost = makeRuntime()
    const restartedEndpoint = createCateApiReverse({
      extensionId: 'cate-agent', workspaceId: 'ws-1', panelId: 'pi-panel', token: TOKEN,
      runtime: restartedHost.runtime, caller: 'cate-agent', grantedScopes: ['panel'],
    })
    const claims = await request(restartedEndpoint, restartedHost.output, {
      json: { method: 'cate.panel.claims', args: {} },
    })
    expect(claims.body).toStrictEqual({ result: [{ panelId: 'pi-browser', panelName: null, current: true }] })
    const currentHost = makeRuntime()
    const currentEndpoint = createCateApiReverse({
      extensionId: 'cate-agent', workspaceId: 'ws-1', panelId: 'pi-panel', token: TOKEN,
      runtime: currentHost.runtime, caller: 'cate-agent', grantedScopes: ['panel'],
    })
    const current = await request(currentEndpoint, currentHost.output, {
      json: { method: 'cate.panel.target.current', args: {} },
    })
    expect(current.body).toStrictEqual({ result: { panelId: 'pi-browser', panelName: null } })
    endpoint.dispose(); restartedEndpoint.dispose(); currentEndpoint.dispose()
  })

  it('embedded Pi cannot directly claim an existing terminal before human approval', async () => {
    const actor = { id: 'cate-agent:ws-1:pi-panel', displayName: 'Cate Agent', kind: 'agent' as const }
    actors.actorForSession.mockReturnValue(actor)
    actors.getActor.mockReturnValue(actor)
    windowPanels.push({ panelId: 'terminal-1', type: 'terminal', workspaceId: 'ws-1', ownerWindowId: 1, name: 'Build' })
    windows.set(1, { isDestroyed: () => false, webContents: {} })
    const denied = await cateAgentRequest('pi-panel', 'cate.panel.claim', { panelId: 'terminal-1' })
    expect(denied.reply.body).toMatchObject({ result: { ok: false, code: 'terminal-claim-approval-required' } })
    expect(getWorkspaceLockStore('ws-1').list({ resource: 'panel:terminal-1' })).toHaveLength(0)
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    await expect(claimApprovedTerminalForActor('ws-1', 'terminal-1', actor.id, 'approved-session')).resolves.toStrictEqual({ ok: true })
    expect(getWorkspaceLockStore('ws-1').list({ resource: 'panel:terminal-1' })[0]).toMatchObject({ holderActorId: actor.id, sessionKey: 'approved-session' })
    denied.endpoint.dispose()
  })

  it('requires fresh ownership approval after Pi releases its own terminal', async () => {
    const actor = { id: 'cate-agent:ws-1:pi-panel', displayName: 'Cate Agent', kind: 'agent' as const }
    actors.actorForSession.mockReturnValue(actor)
    actors.getActor.mockReturnValue(actor)
    windowPanels.push({ panelId: 'terminal-own', type: 'terminal', workspaceId: 'ws-1', ownerWindowId: 1, creatorActorId: actor.id })
    windows.set(1, { isDestroyed: () => false, webContents: {} })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const first = await cateAgentRequest('pi-panel', 'cate.panel.claim', { panelId: 'terminal-own' })
    expect(first.reply.body).toMatchObject({ result: { ok: true } })
    const release = await cateAgentRequest('pi-panel', 'cate.panel.release', { panelId: 'terminal-own' })
    expect(release.reply.body).toMatchObject({ result: { released: ['terminal-own'] } })
    const denied = await cateAgentRequest('pi-panel', 'cate.panel.claim', { panelId: 'terminal-own' })
    expect(denied.reply.body).toMatchObject({ result: { code: 'terminal-claim-approval-required' } })
    await expect(claimApprovedTerminalForActor('ws-1', 'terminal-own', actor.id, 'approved-session')).resolves.toStrictEqual({ ok: true })
    first.endpoint.dispose(); release.endpoint.dispose(); denied.endpoint.dispose()
  })

  it('T-U-2.2.05 human claims release on Cate process restart', { timeout: REIMPORT_TIMEOUT_MS }, async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => {
      if (sessionKey === 'human') {
        return { id: 'human:123e4567-e89b-12d3-a456-426614174000', displayName: 'Matt', kind: 'human' }
      }
      if (sessionKey === 'b') {
        return { id: 'agent:codex:b', displayName: 'Agent B', kind: 'agent' }
      }
      return undefined
    })
    actors.getActor.mockImplementation((actorId) => {
      if (actorId === 'human:123e4567-e89b-12d3-a456-426614174000') {
        return { id: actorId, displayName: 'Matt', kind: 'human' }
      }
      if (actorId === 'agent:codex:b') {
        return { id: actorId, displayName: 'Agent B', kind: 'agent' }
      }
      return undefined
    })
    const human = await actorRequest('human', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(human.reply.body).toMatchObject({
      result: { ok: true, owner: 'human:123e4567-e89b-12d3-a456-426614174000' },
    })

    vi.resetModules()
    const restarted = await import('./extensionHostReverse')
    const restartedHost = makeRuntime()
    const restartedEndpoint = restarted.createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: restartedHost.runtime,
      caller: 'first-party', grantedScopes: ['browser', 'terminal', 'panel'],
    })
    const reclaimed = await request(restartedEndpoint, restartedHost.output, {
      actorToken: 'b',
      json: { method: 'cate.panel.claim', args: { panelId: 'browser-1' } },
    })
    expect(reclaimed.body).toMatchObject({ result: { ok: true, owner: 'agent:codex:b' } })
    restartedEndpoint.dispose()
  })

  it('T-U-2.2.07 a claim with no writes for a simulated week does not release itself', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 7 * 24 * 60 * 60 * 1000)
    const rejected = await actorRequest('b', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(rejected.reply.body).toMatchObject({ result: { code: 'claim-held-by-other' } })
    now.mockRestore()
    claim.endpoint.dispose(); rejected.endpoint.dispose()
  })

  it('T-U-2.2.08 targetType selection includes cate.codingAgent alongside browser and terminal', async () => {
    windowPanels.push({
      panelId: 'worker-1', type: 'terminal', workspaceId: 'ws-1', codingAgentRunId: 'run-1',
    })
    bindTestActors({ a: 'Agent A' })
    const set = await actorRequest('a', 'cate.panel.target.set', { panelId: 'worker-1' })
    dispatchCateInvoke.mockResolvedValueOnce([])
    const list = await actorRequest('a', 'cate.codingAgent.list')
    expect(dispatchCateInvoke).toHaveBeenLastCalledWith(expect.any(Object), 'cate.codingAgent.list', { panelId: 'worker-1' })
    set.endpoint.dispose(); list.endpoint.dispose()
  })

  it('T-U-2.2.09 cross-actor coding-agent worker writes reject like terminal-panel writes', async () => {
    windowPanels.push({
      panelId: 'worker-1', type: 'terminal', workspaceId: 'ws-1', codingAgentRunId: 'run-1',
    })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'worker-1' })
    const write = await actorRequest('b', 'cate.codingAgent.send', { runId: 'run-1', prompt: 'go' })
    expect(write.reply.body).toStrictEqual({ result: {
      ok: false, code: 'claim-held-by-other', message: 'Panel worker-1 is claimed by Agent A (agent)',
    } })
    claim.endpoint.dispose(); write.endpoint.dispose()
  })

  it('T-U-2.2.19 cooperate panel claim also auto-sets the newly claimed panel as the caller current target', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const current = await actorRequest('a', 'cate.panel.target.current')
    expect(current.reply.body).toStrictEqual({ result: { panelId: 'browser-1', panelName: null } })
    claim.endpoint.dispose(); current.endpoint.dispose()
  })

  it('T-U-2.2.20 panel set succeeds without a claim while a subsequent write still rejects with the owner', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const set = await actorRequest('b', 'cate.panel.target.set', { panelId: 'browser-1' })
    const write = await actorRequest('b', 'cate.browser.command', { panelId: 'browser-1', command: ['click', '#go'] })
    expect(set.reply.body).toStrictEqual({ result: { panelId: 'browser-1', panelName: null } })
    expect(write.reply.body).toStrictEqual({ result: {
      ok: false, code: 'claim-held-by-other', message: 'Panel browser-1 is claimed by Agent A (agent)',
    } })
    claim.endpoint.dispose(); set.endpoint.dispose(); write.endpoint.dispose()
  })

  it('T-U-2.2.21 releasing the claim on the actor current-target panel clears the current target', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const release = await actorRequest('a', 'cate.panel.release', { panelId: 'browser-1' })
    const current = await actorRequest('a', 'cate.panel.target.current')
    expect(current.reply.body).toStrictEqual({ result: { panelId: null, panelName: null } })
    claim.endpoint.dispose(); release.endpoint.dispose(); current.endpoint.dispose()
  })

  it('T-U-2.2.22 releasing the current-target claim does not auto-move to another held claim', async () => {
    windowPanels.push(
      { panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
      { panelId: 'browser-2', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
    )
    bindTestActors({ a: 'Agent A' })
    const first = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const second = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-2' })
    const release = await actorRequest('a', 'cate.panel.release', { panelId: 'browser-2' })
    const current = await actorRequest('a', 'cate.panel.target.current')
    expect(current.reply.body).toStrictEqual({ result: { panelId: null, panelName: null } })
    first.endpoint.dispose(); second.endpoint.dispose(); release.endpoint.dispose(); current.endpoint.dispose()
  })

  it('T-U-2.2.23 cooperate panel clear clears the caller current target', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    const set = await actorRequest('a', 'cate.panel.target.set', { panelId: 'browser-1' })
    const clear = await actorRequest('a', 'cate.panel.target.clear')
    const current = await actorRequest('a', 'cate.panel.target.current')
    expect(clear.reply.body).toStrictEqual({ result: { ok: true } })
    expect(current.reply.body).toStrictEqual({ result: { panelId: null, panelName: null } })
    set.endpoint.dispose(); clear.endpoint.dispose(); current.endpoint.dispose()
  })

  it('AUX-2.5.04 actor termination discards the actor current target', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    const set = await actorRequest('a', 'cate.panel.target.set', { panelId: 'browser-1' })

    discardActorPanelTarget('ws-1', 'agent:codex:a')

    const current = await actorRequest('a', 'cate.panel.target.current')
    expect(current.reply.body).toStrictEqual({ result: { panelId: null, panelName: null } })
    set.endpoint.dispose(); current.endpoint.dispose()
  })

  it('T-U-2.2.24 panel names are case-insensitively unique across the canvas', async () => {
    windowPanels.push(
      { panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research', name: 'Research' },
      { panelId: 'browser-2', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
    )
    bindTestActors({ a: 'Agent A' })
    const result = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-2', name: 'research' })
    expect(result.reply.body).toStrictEqual({ result: {
      ok: false, code: 'name-taken', message: "Name 'research' is already taken by browser-1",
    } })
    result.endpoint.dispose()
  })

  it('T-U-2.2.25 only the current claim holder can rename a panel', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const rename = await actorRequest('b', 'cate.panel.rename', { panelId: 'browser-1', name: 'research' })
    expect(rename.reply.body).toStrictEqual({ result: {
      ok: false, code: 'claim-held-by-other', message: 'Panel browser-1 is claimed by Agent A (agent)',
    } })
    claim.endpoint.dispose(); rename.endpoint.dispose()
  })

  it('T-U-2.2.17 owner updates in real time on claim, release, and forced session release', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', owner: null })
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })

    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.any(Object), 'cate.panel.updateOwner', { panelId: 'browser-1', owner: 'agent:codex:a' },
    )

    for (const listener of sessionEndedListeners) listener('a')
    expect(dispatchCateInvoke).toHaveBeenLastCalledWith(
      expect.any(Object), 'cate.panel.updateOwner', { panelId: 'browser-1', owner: null },
    )
    claim.endpoint.dispose()
  })

  it('T-U-2.2.18 owner becomes null on explicit claim release', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', owner: null })
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const release = await actorRequest('a', 'cate.panel.release', { panelId: 'browser-1' })

    expect(release.reply.body).toStrictEqual({ result: { ok: true, released: ['browser-1'] } })
    expect(dispatchCateInvoke).toHaveBeenLastCalledWith(
      expect.any(Object), 'cate.panel.updateOwner', { panelId: 'browser-1', owner: null },
    )
    claim.endpoint.dispose(); release.endpoint.dispose()
  })

  it('T-U-2.2.27 deleting a named panel immediately frees its name for another panel', async () => {
    windowPanels.push({
      panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', name: 'research',
    })
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const originalClaim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const [removed] = windowPanels.splice(0, 1)
    for (const listener of panelRemovedListeners) listener(removed)
    windowPanels.push({ panelId: 'browser-2', type: 'browser', workspaceId: 'ws-1' })

    const current = await actorRequest('a', 'cate.panel.target.current')
    const claimed = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-2', name: 'Research' })
    expect(current.reply.body).toStrictEqual({ result: { panelId: null, panelName: null } })
    expect(claimed.reply.body).toMatchObject({ result: { ok: true, panelId: 'browser-2' } })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.any(Object), 'cate.panel.rename', { panelId: 'browser-2', name: 'Research' },
    )
    originalClaim.endpoint.dispose(); current.endpoint.dispose(); claimed.endpoint.dispose()
  })

  it('AUX-2.2.04 concurrent renames reserve a case-insensitive name before renderer acknowledgement', async () => {
    windowPanels.push(
      { panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1' },
      { panelId: 'browser-2', type: 'browser', workspaceId: 'ws-1' },
    )
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    let finishRename!: (value: { ok: true }) => void
    const pendingRename = new Promise<{ ok: true }>((resolve) => { finishRename = resolve })
    dispatchCateInvoke.mockImplementation(async (_scope, method: string) =>
      method === 'cate.panel.rename' ? pendingRename : { ok: true })
    const firstPromise = actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1', name: 'Research' })
    await vi.waitFor(() => expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.any(Object), 'cate.panel.rename', { panelId: 'browser-1', name: 'Research' },
    ))
    const second = await actorRequest('b', 'cate.panel.claim', { panelId: 'browser-2', name: 'research' })
    expect(second.reply.body).toMatchObject({ result: { ok: false, code: 'name-taken' } })
    finishRename({ ok: true })
    const first = await firstPromise
    first.endpoint.dispose(); second.endpoint.dispose()
  })

  it('T-U-2.2.28 setting a name grants no claim and a later claim holder can rename again', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1' })
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const claimA = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const renameA = await actorRequest('a', 'cate.panel.rename', { panelId: 'browser-1', name: 'Research' })
    const releaseA = await actorRequest('a', 'cate.panel.release', { panelId: 'browser-1' })
    const claimB = await actorRequest('b', 'cate.panel.claim', { panelId: 'browser-1' })
    const renameB = await actorRequest('b', 'cate.panel.rename', { panelId: 'browser-1', name: 'Review' })

    expect(renameA.reply.body).toStrictEqual({ result: { ok: true } })
    expect(renameB.reply.body).toStrictEqual({ result: { ok: true } })
    expect(claimB.reply.body).toMatchObject({ result: { owner: 'agent:codex:b' } })
    claimA.endpoint.dispose(); renameA.endpoint.dispose(); releaseA.endpoint.dispose()
    claimB.endpoint.dispose(); renameB.endpoint.dispose()
  })

  it('T-U-2.2.34 explicit --panel targeting takes precedence over the actor current target', async () => {
    windowPanels.push(
      { panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
      { panelId: 'browser-2', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
    )
    bindTestActors({ a: 'Agent A' })
    const set = await actorRequest('a', 'cate.panel.target.set', { panelId: 'browser-1' })
    dispatchCateInvoke.mockResolvedValueOnce({ panelId: 'browser-2', text: 'ok' })
    const read = await actorRequest('a', 'cate.browser.readCommand', { panelId: 'browser-2', command: ['read'] })
    expect(dispatchCateInvoke).toHaveBeenLastCalledWith(expect.any(Object), 'cate.browser.readCommand', {
      panelId: 'browser-2', command: ['read'],
    })
    expect(read.reply.body).toMatchObject({ result: { panelId: 'browser-2' } })
    set.endpoint.dispose(); read.endpoint.dispose()
  })

  it('AUX-2.2.06 rejects direct owner projection changes outside the claim store', async () => {
    bindTestActors({ a: 'Agent A' })
    const changed = await actorRequest('a', 'cate.panel.updateOwner', {
      panelId: 'browser-1', owner: 'agent:codex:a',
    })
    expect(changed.reply.body).toStrictEqual({ result: {
      ok: false, code: 'bad-args', message: 'Panel owner is managed by the claim store',
    } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    changed.endpoint.dispose()
  })

  it('AUX-2.2.07 a wrong-kind current target uses the Phase 2 structured rejection envelope', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1' })
    bindTestActors({ a: 'Agent A' })
    const set = await actorRequest('a', 'cate.panel.target.set', { panelId: 'browser-1' })
    const read = await actorRequest('a', 'cate.terminal.read')
    expect(read.reply.body).toStrictEqual({ result: {
      ok: false, code: 'no-such-panel', message: 'Current target is not a terminal panel',
    } })
    set.endpoint.dispose(); read.endpoint.dispose()
  })

  it('T-U-2.2.35 no explicit panel or current target fails and lists the caller current claims', async () => {
    windowPanels.push({ panelId: 'terminal-1', type: 'terminal', workspaceId: 'ws-1' })
    bindTestActors({ a: 'Agent A' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'terminal-1' })
    const clear = await actorRequest('a', 'cate.panel.target.clear')
    const read = await actorRequest('a', 'cate.terminal.read')
    expect(read.reply.body).toStrictEqual({ result: {
      ok: false, code: 'no-target-panel', message: 'No target panel. Current claims: terminal-1',
    } })
    claim.endpoint.dispose(); clear.endpoint.dispose(); read.endpoint.dispose()
  })

  it('T-U-2.2.36 two held claims do not create an implicit first-claim target fallback', async () => {
    windowPanels.push(
      { panelId: 'terminal-1', type: 'terminal', workspaceId: 'ws-1' },
      { panelId: 'terminal-2', type: 'terminal', workspaceId: 'ws-1' },
    )
    bindTestActors({ a: 'Agent A' })
    const first = await actorRequest('a', 'cate.panel.claim', { panelId: 'terminal-1' })
    const second = await actorRequest('a', 'cate.panel.claim', { panelId: 'terminal-2' })
    const clear = await actorRequest('a', 'cate.panel.target.clear')
    const read = await actorRequest('a', 'cate.terminal.read')
    expect(read.reply.body).toMatchObject({ result: { code: 'no-target-panel' } })
    first.endpoint.dispose(); second.endpoint.dispose(); clear.endpoint.dispose(); read.endpoint.dispose()
  })

  it('T-U-2.2.37 endpoint target keys derive from actor id and preserve the exact format', async () => {
    expect(panelTargetKey('workspace-1', 'cate-agent:workspace-1:panel-1'))
      .toBe('workspace-1\0cate-agent:workspace-1:panel-1')
    expect(panelTargetKey('workspace-1', 'agent:codex:session-1'))
      .toBe('workspace-1\0agent:codex:session-1')

    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => {
      if (sessionKey === 'a' || sessionKey === 'a-restarted') {
        return { id: 'agent:codex:stable', displayName: 'Agent A', kind: 'agent' }
      }
      if (sessionKey === 'cate-agent:ws-1:pi-panel') {
        return { id: sessionKey, displayName: 'Cate Agent', kind: 'agent' }
      }
      return undefined
    })

    const setterHost = makeRuntime()
    const setter = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: setterHost.runtime,
      caller: 'first-party', grantedScopes: ['panel'],
    })
    const selected = await request(setter, setterHost.output, {
      actorToken: 'a',
      json: {
        method: 'cate.panel.target.set', args: { panelId: 'browser-1' }, clientId: 'forged-session',
      },
    })
    expect(selected.body).toStrictEqual({ result: { panelId: 'browser-1', panelName: null } })

    const restarted = await actorRequest('a-restarted', 'cate.panel.target.current')
    expect(restarted.reply.body).toStrictEqual({ result: { panelId: 'browser-1', panelName: null } })

    const sessionKeyHost = makeRuntime()
    const sessionKeyEndpoint = createCateApiReverse({
      extensionId: 'terminal', workspaceId: 'ws-1', token: TOKEN, runtime: sessionKeyHost.runtime,
      caller: 'first-party', grantedScopes: ['panel'],
    })
    const sessionKeyCurrent = await request(sessionKeyEndpoint, sessionKeyHost.output, {
      json: { method: 'cate.panel.target.current', args: {}, clientId: 'a' },
    })
    expect(sessionKeyCurrent.body).toStrictEqual({ result: { panelId: null } })

    const piSetterHost = makeRuntime()
    const piSetter = createCateApiReverse({
      extensionId: 'cate-agent', workspaceId: 'ws-1', panelId: 'pi-panel', token: TOKEN,
      runtime: piSetterHost.runtime, caller: 'cate-agent', grantedScopes: ['panel'],
    })
    const piSelected = await request(piSetter, piSetterHost.output, {
      json: { method: 'cate.panel.target.set', args: { panelId: 'browser-1' }, clientId: 'forged-pi' },
    })
    expect(piSelected.body).toStrictEqual({ result: { panelId: 'browser-1', panelName: null } })

    const piReaderHost = makeRuntime()
    const piReader = createCateApiReverse({
      extensionId: 'cate-agent', workspaceId: 'ws-1', panelId: 'pi-panel', token: TOKEN,
      runtime: piReaderHost.runtime, caller: 'cate-agent', grantedScopes: ['panel'],
    })
    const piCurrent = await request(piReader, piReaderHost.output, {
      json: { method: 'cate.panel.target.current', args: {} },
    })
    expect(piCurrent.body).toStrictEqual({ result: { panelId: 'browser-1', panelName: null } })

    setter.dispose(); restarted.endpoint.dispose(); sessionKeyEndpoint.dispose()
    piSetter.dispose(); piReader.dispose()
  })

  it('T-U-2.2.38 rejection errors name the owner displayName and kind', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Research Lead', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const write = await actorRequest('b', 'cate.browser.command', { panelId: 'browser-1', command: ['click', '#go'] })
    expect(write.reply.body).toMatchObject({ result: { message: expect.stringContaining('Research Lead (agent)') } })
    claim.endpoint.dispose(); write.endpoint.dispose()
  })

  it('T-U-2.2.39 claimed and unclaimed write rejections use distinct exact codes', async () => {
    windowPanels.push(
      { panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
      { panelId: 'browser-2', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
    )
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const held = await actorRequest('b', 'cate.browser.command', { panelId: 'browser-1', command: ['click', '#go'] })
    const free = await actorRequest('b', 'cate.browser.command', { panelId: 'browser-2', command: ['click', '#go'] })
    expect(held.reply.body).toMatchObject({ result: { code: 'claim-held-by-other' } })
    expect(free.reply.body).toMatchObject({ result: { code: 'no-claim' } })
    claim.endpoint.dispose(); held.endpoint.dispose(); free.endpoint.dispose()
  })

  it('AUX-2.2.22 rename distinguishes missing binding, no claim, and another holder', async () => {
    windowPanels.push(
      { panelId: 'claimed', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
      { panelId: 'unclaimed', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
    )
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'claimed' })
    const unbound = await actorRequest('plain-pty', 'cate.panel.rename', {
      panelId: 'claimed', name: 'Unbound',
    })
    const free = await actorRequest('b', 'cate.panel.rename', {
      panelId: 'unclaimed', name: 'Free',
    })
    const held = await actorRequest('b', 'cate.panel.rename', {
      panelId: 'claimed', name: 'Held',
    })

    expect(unbound.reply.body).toMatchObject({ result: { code: 'no-actor-binding' } })
    expect(free.reply.body).toMatchObject({ result: { code: 'no-claim' } })
    expect(held.reply.body).toMatchObject({ result: { code: 'claim-held-by-other' } })

    claim.endpoint.dispose(); unbound.endpoint.dispose(); free.endpoint.dispose(); held.endpoint.dispose()
  })

  it('AUX-2.3.19 rejects all panel metadata verbs for an unbound caller targeting an authenticated panel', async () => {
    windowPanels.push({
      panelId: 'private', type: 'browser', workspaceId: 'ws-1',
      browserJar: 'authenticated', name: 'account',
    })
    bindTestActors({})

    const attempts = [
      await actorRequest('plain-pty', 'cate.panel.find', { name: 'account' }),
      await actorRequest('plain-pty', 'cate.panel.history', { panelId: 'private' }),
      await actorRequest('plain-pty', 'cate.panel.rename', { panelId: 'private', name: 'renamed' }),
      await actorRequest('plain-pty', 'cate.panel.target.set', { panelId: 'private' }),
    ]

    for (const { reply } of attempts) {
      expect(reply.body).toStrictEqual({
        result: { ok: false, code: 'no-such-panel', message: 'Panel not found' },
      })
    }
    for (const { endpoint } of attempts) endpoint.dispose()
  })

  it('AUX-2.4.02 rejects a malformed panel report without workspace identity', async () => {
    windowPanels.push(
      {
        panelId: 'malformed', type: 'browser', workspaceId: undefined,
        browserJar: 'research', name: 'malformed',
      } as never,
      {
        panelId: 'research', type: 'browser', workspaceId: 'ws-1',
        browserJar: 'research', name: 'research',
      },
    )
    bindTestActors({ a: 'Agent A' })

    const malformed = await actorRequest('a', 'cate.browser.readCommand', {
      panelId: 'malformed', command: ['read'],
    })
    const control = await actorRequest('a', 'cate.browser.readCommand', {
      panelId: 'research', command: ['read'],
    })

    expect(malformed.reply.body).toStrictEqual({
      result: { ok: false, code: 'no-such-panel', message: 'Panel not found' },
    })
    expect(control.reply.body).toStrictEqual({
      result: { error: 'unsupported', method: 'cate.browser.readCommand' },
    })
    expect(dispatchCateInvoke).toHaveBeenCalledTimes(1)
    expect(dispatchCateInvoke).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'agent:codex:a' }),
      'cate.browser.readCommand',
      { panelId: 'research', command: ['read'] },
    )
    malformed.endpoint.dispose(); control.endpoint.dispose()
  })

  it('T-U-2.2.40 panel set runs visibility but not claim and prints no rename hint', async () => {
    windowPanels.push(
      { panelId: 'research', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
      { panelId: 'private', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated' },
    )
    bindTestActors({ a: 'Agent A' })
    const visible = await actorRequest('a', 'cate.panel.target.set', { panelId: 'research' })
    const hidden = await actorRequest('a', 'cate.panel.target.set', { panelId: 'private' })
    expect(visible.reply.body).toStrictEqual({ result: { panelId: 'research', panelName: null } })
    expect(JSON.stringify(visible.reply.body)).not.toContain('rename')
    expect(hidden.reply.body).toMatchObject({ result: { code: 'no-such-panel' } })
    visible.endpoint.dispose(); hidden.endpoint.dispose()
  })

  it('T-U-2.2.41 claim-time name collision applies neither claim nor name', async () => {
    windowPanels.push(
      { panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research', name: 'research' },
      { panelId: 'browser-2', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
    )
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    const collision = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-2', name: 'Research' })
    const claimed = await actorRequest('b', 'cate.panel.claim', { panelId: 'browser-2' })
    expect(collision.reply.body).toMatchObject({ result: { code: 'name-taken' } })
    expect(claimed.reply.body).toMatchObject({ result: { ok: true, owner: 'agent:codex:b' } })
    collision.endpoint.dispose(); claimed.endpoint.dispose()
  })

  it('T-U-2.2.29 write-history records have the exact Phase 2 shape', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const write = await actorRequest('a', 'cate.browser.command', { panelId: 'browser-1', command: ['click', '#go'] })
    const history = await actorRequest('a', 'cate.panel.history', { panelId: 'browser-1' })
    expect((history.reply.body as any).result.find((row: any) => row.action === 'click')).toStrictEqual({
      actorId: 'agent:codex:a', delegatedFrom: null, action: 'click', targetId: 'browser-1',
      targetKind: 'panel', timestamp: expect.any(String),
    })
    claim.endpoint.dispose(); write.endpoint.dispose(); history.endpoint.dispose()
  })

  it('T-U-2.2.30 write history resets on simulated Cate restart and is not panel passthrough state', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const write = await actorRequest('a', 'cate.browser.command', { panelId: 'browser-1', command: ['type', '#q', 'x'] })
    claim.endpoint.dispose()
    const history = await actorRequest('a', 'cate.panel.history', { panelId: 'browser-1' })
    expect(history.reply.body).toStrictEqual({ result: [] })
    write.endpoint.dispose(); history.endpoint.dispose()
  })

  it('T-U-2.2.31 click, type, navigate, close, and rename writes are recorded while set is not', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const endpoints: Array<ReturnType<typeof createCateApiReverse>> = []
    for (const [method, args] of [
      ['cate.panel.claim', { panelId: 'browser-1' }],
      ['cate.panel.target.set', { panelId: 'browser-1' }],
      ['cate.browser.command', { panelId: 'browser-1', command: ['click', '#go'] }],
      ['cate.browser.command', { panelId: 'browser-1', command: ['type', '#q', 'x'] }],
      ['cate.browser.readCommand', { panelId: 'browser-1', command: ['back'] }],
      ['cate.panel.rename', { panelId: 'browser-1', name: 'research' }],
      ['cate.panel.close', { panelId: 'browser-1' }],
    ] as const) endpoints.push((await actorRequest('a', method, args)).endpoint)
    const history = await actorRequest('a', 'cate.panel.history', { panelId: 'browser-1' })
    expect((history.reply.body as any).result.map((record: any) => record.action))
      .toStrictEqual(['claimed', 'click', 'type', 'navigate', 'rename', 'close'])
    endpoints.forEach((endpoint) => endpoint.dispose()); history.endpoint.dispose()
  })

  it('T-U-2.2.32 read, snapshot, get-text, find, list, and history reads are not recorded', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research', name: 'research' })
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const endpoints: Array<ReturnType<typeof createCateApiReverse>> = []
    for (const command of [['read'], ['snapshot'], ['get', 'text']]) {
      endpoints.push((await actorRequest('a', 'cate.browser.readCommand', { panelId: 'browser-1', command })).endpoint)
    }
    endpoints.push((await actorRequest('a', 'cate.panel.find', { name: 'research' })).endpoint)
    const history = await actorRequest('a', 'cate.panel.history', { panelId: 'browser-1' })
    expect(history.reply.body).toStrictEqual({ result: [] })
    endpoints.forEach((endpoint) => endpoint.dispose()); history.endpoint.dispose()
  })

  it('T-U-2.2.33 human writes appear in the same panel history as agent writes', async () => {
    windowPanels.push({ panelId: 'browser-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    bindTestActors({ a: 'Agent A' })
    actors.actorForSession.mockImplementation((sessionKey) => sessionKey === 'human:process'
      ? { id: 'human:one', displayName: 'Matt', kind: 'human' }
      : sessionKey === 'a'
        ? { id: 'agent:codex:a', displayName: 'Agent A', kind: 'agent' }
        : undefined)
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'browser-1' })
    const agentWrite = await actorRequest('a', 'cate.browser.command', {
      panelId: 'browser-1', command: ['click', '#go'],
    })
    recordHumanPanelWrite('ws-1', 'browser-1', 'navigate')
    const history = await actorRequest('a', 'cate.panel.history', { panelId: 'browser-1' })

    expect((history.reply.body as any).result.map((record: any) => ({
      actorId: record.actorId, action: record.action,
    }))).toStrictEqual([
      { actorId: 'agent:codex:a', action: 'claimed' },
      { actorId: 'agent:codex:a', action: 'click' },
      { actorId: 'human:one', action: 'navigate' },
    ])
    claim.endpoint.dispose(); agentWrite.endpoint.dispose(); history.endpoint.dispose()
  })

  it('T-U-2.4.05 an agent panel find cannot return an authenticated name match', async () => {
    windowPanels.push({
      panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1',
      browserJar: 'authenticated', name: 'account',
    })
    bindTestActors({ a: 'Agent A' })
    const found = await actorRequest('a', 'cate.panel.find', { name: 'account' })
    expect(found.reply.body).toStrictEqual({
      result: { ok: false, code: 'no-such-panel', message: 'Panel not found' },
    })
    found.endpoint.dispose()
  })

  it('T-U-2.4.10 authenticated panel history is hidden instead of returned', async () => {
    windowPanels.push({
      panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated',
    })
    bindTestActors({ a: 'Agent A' })
    recordHumanPanelWrite('ws-1', 'auth-1', 'navigate')
    const history = await actorRequest('a', 'cate.panel.history', { panelId: 'auth-1' })
    expect(history.reply.body).toStrictEqual({
      result: { ok: false, code: 'no-such-panel', message: 'Panel not found' },
    })
    history.endpoint.dispose()
  })

  it('T-I-2.4.01 agent browser read hides auth-1 without denied text', async () => {
    windowPanels.push({
      panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated',
    })
    bindTestActors({ a: 'Agent A' })
    const read = await actorRequest('a', 'cate.browser.readCommand', {
      panelId: 'auth-1', command: ['read'],
    })
    expect(read.reply.body).toStrictEqual({
      result: { ok: false, code: 'no-such-panel', message: 'Panel not found' },
    })
    expect(JSON.stringify(read.reply.body).toLowerCase()).not.toContain('denied')
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    read.endpoint.dispose()
  })

  it('T-I-2.4.02 agent browser click hides auth-1 without revealing existence', async () => {
    windowPanels.push({
      panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated',
    })
    bindTestActors({ a: 'Agent A' })
    const click = await actorRequest('a', 'cate.browser.command', {
      panelId: 'auth-1', command: ['click', '#secret'],
    })
    expect(click.reply.body).toStrictEqual({
      result: { ok: false, code: 'no-such-panel', message: 'Panel not found' },
    })
    expect(JSON.stringify(click.reply.body)).not.toContain('auth-1')
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    click.endpoint.dispose()
  })

  it('T-I-2.4.03 agent find hides auth-1 while the human UI visibility control remains true', async () => {
    const auth = {
      panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1',
      browserJar: 'authenticated' as const, name: 'account',
    }
    windowPanels.push(auth)
    bindTestActors({ agent: 'Agent A' })
    const hidden = await actorRequest('agent', 'cate.panel.find', { name: 'account' })
    expect(hidden.reply.body).toMatchObject({ result: { code: 'no-such-panel' } })
    // D-01 intentionally provides no human CLI session. The direct human-side
    // control is exercised through the renderer harness in T-E-2.4.01/.02.
    expect(actorWouldSeePanel(
      { id: 'human:one', displayName: 'Matt', kind: 'human', color: '#4a8ad0', createdAt: '2026-08-29T00:00:00.000Z' },
      auth as never,
    )).toBe(true)
    hidden.endpoint.dispose()
  })

  it('T-E-2.4.03 pi dispatch hides an authenticated name while finding a research panel', async () => {
    windowPanels.push(
      {
        panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1',
        browserJar: 'authenticated', name: 'account',
      },
      {
        panelId: 'research-1', type: 'browser', workspaceId: 'ws-1',
        browserJar: 'research', name: 'research',
      },
    )
    bindTestActors({ 'cate-agent:ws-1:pi-panel': 'Cate Agent' })

    const hidden = await cateAgentRequest('pi-panel', 'cate.panel.find', { name: 'account' })
    const visible = await cateAgentRequest('pi-panel', 'cate.panel.find', { name: 'research' })

    // 2026-12-16 (24c REQ-071 AC3): the refusal lists the panels the agent could have named,
    // never the hidden authenticated one.
    expect(hidden.reply.body).toStrictEqual({
      result: {
        ok: false, code: 'no-such-panel', message: 'Panel not found', method: 'cate.panel.find',
        next: expect.any(String),
        accepted: [{ panelId: 'research-1', type: 'browser', name: 'research' }],
      },
    })
    expect(visible.reply.body).toStrictEqual({
      result: { panelId: 'research-1', panelName: 'research', owner: null },
    })
    // The visibility results alone also fail closed for an unresolved actor, so
    // pin the Pi endpoint identity and the resolved actor carried into dispatch.
    expect(actors.actorForSession).toHaveBeenNthCalledWith(1, 'cate-agent:ws-1:pi-panel')
    expect(actors.actorForSession).toHaveBeenNthCalledWith(2, 'cate-agent:ws-1:pi-panel')
    expect(authorizeCateInvoke).toHaveBeenCalledWith(
      expect.objectContaining({
        caller: 'cate-agent',
        actorId: 'agent:codex:cate-agent:ws-1:pi-panel',
        actorSessionKey: 'cate-agent:ws-1:pi-panel',
      }),
      'cate.panel.find',
      expect.any(Object),
    )
    hidden.endpoint.dispose(); visible.endpoint.dispose()
  })

  it('T-I-2.4.04 every shipped Phase 2 panel verb preserves the authenticated jar', async () => {
    const auth = {
      panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1',
      browserJar: 'authenticated' as const, name: 'account',
    }
    windowPanels.push(auth)
    bindTestActors({ a: 'Agent A' })
    const attempts = [
      ['cate.panel.claim', { panelId: 'auth-1' }],
      ['cate.panel.target.set', { panelId: 'auth-1' }],
      ['cate.panel.rename', { panelId: 'auth-1', name: 'renamed' }],
      ['cate.panel.find', { name: 'account' }],
      ['cate.panel.history', { panelId: 'auth-1' }],
      ['cate.panel.close', { panelId: 'auth-1' }],
      ['cate.browser.readCommand', { panelId: 'auth-1', command: ['read'] }],
      ['cate.browser.command', { panelId: 'auth-1', command: ['click', '#secret'] }],
      ['cate.panel.release', { panelId: 'auth-1' }],
      ['cate.panel.claims', {}],
      ['cate.panel.target.current', {}],
      ['cate.panel.target.clear', {}],
    ] as const
    const endpoints: Array<ReturnType<typeof createCateApiReverse>> = []
    for (const [method, args] of attempts) {
      const attempt = await actorRequest('a', method, args)
      endpoints.push(attempt.endpoint)
      expect(auth.browserJar, `${method} changed the jar`).toBe('authenticated')
      if ('panelId' in args || method === 'cate.panel.find') {
        expect(attempt.reply.body).toMatchObject({ result: { code: 'no-such-panel' } })
      }
    }
    endpoints.forEach((endpoint) => endpoint.dispose())
  })

  it('T-I-2.4.05 agent panel history on auth-1 returns panel not found', async () => {
    windowPanels.push({
      panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated',
    })
    bindTestActors({ a: 'Agent A' })
    const history = await actorRequest('a', 'cate.panel.history', { panelId: 'auth-1' })
    expect(history.reply.body).toMatchObject({
      result: { ok: false, code: 'no-such-panel', message: 'Panel not found' },
    })
    history.endpoint.dispose()
  })

  it('AUX-2.4.01 unbound browser reads close the OBS-2.2-08 bypass', async () => {
    windowPanels.push(
      { panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated' },
      { panelId: 'research-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
    )
    bindTestActors({})
    const hidden = await actorRequest('plain-pty', 'cate.browser.readCommand', {
      panelId: 'auth-1', command: ['read'],
    })
    const control = await actorRequest('plain-pty', 'cate.browser.readCommand', {
      panelId: 'research-1', command: ['read'],
    })
    expect(hidden.reply.body).toMatchObject({ result: { code: 'no-such-panel' } })
    expect(control.reply.body).toStrictEqual({ result: { error: 'unsupported', method: 'cate.browser.readCommand' } })
    hidden.endpoint.dispose(); control.endpoint.dispose()
  })

  // REQ-038 criterion 2's "every panel-touching call"
  // reaches guest extension traffic. An extension session carries no `caller`
  // and no actor credential, so `actorWouldSeePanel` sees an undefined actor and
  // must treat it as non-human. The research half is the control: extensions
  // stay functional, they just cannot address the human's logged-in panels.
  function extensionSession(runtime: Runtime) {
    return createCateApiReverse({
      extensionId: 'cate.kitchensink', workspaceId: 'ws-1', token: TOKEN, runtime,
      grantedScopes: ['browser', 'panel'],
    })
  }

  it('AUX-2.4.02 an extension cannot read an authenticated panel but can read a research one', async () => {
    windowPanels.push(
      { panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated' },
      { panelId: 'research-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
    )
    dispatchCateInvoke.mockResolvedValue({ ok: true, text: 'page text' })

    const hiddenHost = makeRuntime()
    const hiddenEp = extensionSession(hiddenHost.runtime)
    const hidden = await request(hiddenEp, hiddenHost.output, {
      json: { method: 'cate.browser.readCommand', args: { panelId: 'auth-1', command: ['read'] } },
    })
    expect(hidden.body).toStrictEqual({
      result: { ok: false, code: 'no-such-panel', message: 'Panel not found' },
    })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()

    const openHost = makeRuntime()
    const openEp = extensionSession(openHost.runtime)
    const control = await request(openEp, openHost.output, {
      json: { method: 'cate.browser.readCommand', args: { panelId: 'research-1', command: ['read'] } },
    })
    expect(control.body).toStrictEqual({ result: { ok: true, text: 'page text' } })
    expect(dispatchCateInvoke).toHaveBeenCalledOnce()
    hiddenEp.dispose(); openEp.dispose()
  })

  it('AUX-2.4.03 an extension write to an authenticated panel is hidden, not claim-rejected', async () => {
    windowPanels.push({
      panelId: 'auth-1', type: 'browser', workspaceId: 'ws-1', browserJar: 'authenticated',
    })
    const host = makeRuntime()
    const ep = extensionSession(host.runtime)
    const write = await request(ep, host.output, {
      json: { method: 'cate.browser.command', args: { panelId: 'auth-1', command: ['click', '#secret'] } },
    })
    // Existence hiding: the same envelope a non-existent panel produces, and no
    // claim-shaped error that would confirm the panel is real.
    expect(write.body).toStrictEqual({
      result: { ok: false, code: 'no-such-panel', message: 'Panel not found' },
    })
    expect(JSON.stringify(write.body)).not.toContain('auth-1')
    expect(JSON.stringify(write.body).toLowerCase()).not.toContain('claim')
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    ep.dispose()
  })

  it('400s when no method is supplied', async () => {
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ extensionId: 'cate.kitchensink', workspaceId: 'ws-1', token: TOKEN, runtime })

    const res = await request(endpoint, output, { json: { args: { key: 'x' } } })
    expect(res.status).toBe(400)
    expect(res.body).toStrictEqual({ error: 'no-method' })
    endpoint.dispose()
  })
})


describe('parent-owned worker hosts', () => {
  const parent = { id: 'parent', displayName: 'Parent', kind: 'agent' as const }
  const child = { id: 'child', displayName: 'Child', kind: 'agent' as const }
  const human = { id: 'human', displayName: 'Human', kind: 'human' as const }
  function setup() {
    windowPanels.push({ panelId: 'worker-host', type: 'cateAgent', workspaceId: 'ws-worker', ownerWindowId: 1, creatorActorId: parent.id })
    actors.actorForSession.mockImplementation(key => key === 'parent-session' ? parent : key === HUMAN_PROCESS_SESSION_KEY ? human : undefined)
    actors.getActor.mockImplementation(id => [parent, child, human].find(actor => actor.id === id))
    claimWorkerHost('ws-worker', 'worker-host', { actorId: parent.id, sessionKey: 'parent-session' })
    return getWorkspaceLockStore('ws-worker')
  }
  it('holds the physical host for the parent and rejects child self-claim', async () => {
    const locks = setup()
    await expect(claimPanelAsCateAgent('ws-worker', 'worker-host', child.id, {} as any)).resolves.toMatchObject({ ok: false, code: 'claim-held-by-other' })
    expect(locks.list()[0]).toMatchObject({ holderActorId: parent.id, sessionKey: 'parent-session' })
    transferEndedWorkerHosts('child-session')
    expect(locks.list()[0].holderActorId).toBe(parent.id)
  })
  it('T-U-014 finish transfers have their own history action and keep the same lock id', () => {
    const locks = setup()
    const id = locks.list()[0].id
    const endpoint = createCateApiReverse({ extensionId: 'test', workspaceId: 'ws-worker', token: TOKEN, runtime: makeRuntime().runtime })
    for (const listener of sessionEndedListeners) listener('parent-session')
    for (const listener of sessionEndedListeners) listener('parent-session')
    expect(locks.list()[0]).toMatchObject({ id, holderActorId: human.id, sessionKey: HUMAN_PROCESS_SESSION_KEY })
    expect(windowPanels[0].owner).toBe(human.id)
    expect(panelWriteHistory('ws-worker', 'worker-host').at(-1)).toMatchObject({ action: 'transferred', actorId: human.id, previousOwner: parent.id, nextOwner: human.id })
    expect(isAutomaticallyTransferredWorkerHost('ws-worker', 'worker-host')).toBe(true)
    endpoint.dispose()
  })
  it('protects an automatically transferred host after human interaction', async () => {
    setup()
    transferEndedWorkerHosts('parent-session')
    expect(isAutomaticallyTransferredWorkerHost('ws-worker', 'worker-host')).toBe(true)
    markWorkerHostHumanInteraction('ws-worker', 'worker-host')
    expect(isAutomaticallyTransferredWorkerHost('ws-worker', 'worker-host')).toBe(false)
    expect(getWorkspaceLockStore('ws-worker').list()[0].holderActorId).toBe(human.id)
  })

  it('preserves human takeovers and explicit releases when the parent ends', () => {
    const locks = setup()
    transferPanelClaim('ws-worker', 'worker-host', { actorId: parent.id, sessionKey: 'parent-session' }, { actorId: human.id, sessionKey: HUMAN_PROCESS_SESSION_KEY })
    transferEndedWorkerHosts('parent-session')
    expect(locks.list()[0].holderActorId).toBe(human.id)
    expect(isAutomaticallyTransferredWorkerHost('ws-worker', 'worker-host')).toBe(false)
    expect(forceReleasePanelAsHuman('ws-worker', 'worker-host')).toMatchObject({ ok: true })
    transferEndedWorkerHosts('parent-session')
    expect(locks.list()).toStrictEqual([])
    actors.getActor.mockImplementation(id => id === parent.id ? { ...parent, endedAt: 'ended' } : id === human.id ? human : undefined)
    expect(restoreWorkerHostAsHuman('ws-worker', 'worker-host', parent.id)).toStrictEqual({ ok: true, changed: false })
    expect(locks.list()).toStrictEqual([])
  })
  it('does not reclaim an explicitly released worker host on restore', async () => {
    const locks = setup()
    actors.sessionForCredential.mockReturnValue('parent-session')
    const host = makeRuntime()
    const endpoint = createCateApiReverse({ extensionId: 'terminal', workspaceId: 'ws-worker', token: TOKEN, runtime: host.runtime, caller: 'first-party', grantedScopes: ['panel'] })
    const reply = await request(endpoint, host.output, { actorToken: 'parent-token', json: { method: 'cate.panel.release', args: { panelId: 'worker-host' } } })
    expect(reply.body).toMatchObject({ result: { released: ['worker-host'] } })
    actors.getActor.mockImplementation(id => id === parent.id ? { ...parent, endedAt: 'ended' } : id === human.id ? human : undefined)
    expect(restoreWorkerHostAsHuman('ws-worker', 'worker-host', parent.id)).toStrictEqual({ ok: true, changed: false })
    expect(locks.list()).toStrictEqual([])
    expect(claimUnclaimedWorkerHostAsHuman('ws-worker', 'worker-host')).toMatchObject({ ok: true, owner: human.id, changed: true })
    expect(locks.list()[0].holderActorId).toBe(human.id)
    endpoint.dispose()
  })

  it('restores only a real worker host with an absent or ended parent', () => {
    setup()
    expect(restoreWorkerHostAsHuman('ws-worker', 'worker-host', parent.id)).toStrictEqual({ ok: false })
    expect(restoreWorkerHostAsHuman('ws-worker', 'worker-host', 'forged-parent')).toStrictEqual({ ok: false })
    windowPanels.push({ panelId: 'restored-host', type: 'cateAgent', workspaceId: 'ws-worker', ownerWindowId: 1, creatorActorId: 'old-parent' })
    expect(restoreWorkerHostAsHuman('ws-worker', 'restored-host', 'old-parent')).toMatchObject({ ok: true, changed: true, owner: human.id })
    expect(restoreWorkerHostAsHuman('ws-worker', 'restored-host', 'old-parent')).toMatchObject({ ok: true, changed: false, owner: human.id })
  })
  it('restores a human-spawned host but leaves ordinary manual panels unclaimed on touch', () => {
    setup()
    windowPanels.push({ panelId: 'human-host', type: 'cateAgent', workspaceId: 'ws-worker', ownerWindowId: 1, creatorActorId: human.id })
    expect(claimUnclaimedWorkerHostAsHuman('ws-worker', 'human-host')).toStrictEqual({ ok: true, changed: false })
    expect(restoreWorkerHostAsHuman('ws-worker', 'human-host', human.id)).toMatchObject({ ok: true, owner: human.id, changed: true })
  })
  it('REQ-036 a human-made panel hosting a reopened worker chat is claimed on explicit interaction, so Continue can resume it', () => {
    const locks = setup()
    windowPanels.push({ panelId: 'reopened-host', type: 'cateAgent', workspaceId: 'ws-worker', ownerWindowId: 1, creatorActorId: human.id,
      workerIdentity: { actorId: 'cate-agent:ws-worker:cate-direct:w', displayName: 'Worker', parentActorId: parent.id } } as never)
    expect(claimUnclaimedWorkerHostAsHuman('ws-worker', 'reopened-host')).toMatchObject({ ok: true, owner: human.id, changed: true })
    expect(locks.list().find(lock => lock.resource === 'panel:reopened-host')?.holderActorId).toBe(human.id)
  })

  it('a successful parent close waits for worker cleanup, and actual removal also cleans up', async () => {
    setup()
    actors.sessionForCredential.mockReturnValue('parent-session')
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const host = makeRuntime()
    const endpoint = createCateApiReverse({ extensionId: 'terminal', workspaceId: 'ws-worker', token: TOKEN, runtime: host.runtime, caller: 'first-party', grantedScopes: ['panel'] })
    const reply = await request(endpoint, host.output, { actorToken: 'parent-token', json: { method: 'cate.panel.close', args: { panelId: 'worker-host' } } })
    expect(reply.body).toMatchObject({ result: { ok: true } })
    expect(disposeWorkersForHost).toHaveBeenCalledWith('ws-worker', 'worker-host')
    disposeWorkersForHost.mockClear()
    for (const listener of panelRemovedListeners) listener(windowPanels[0])
    await vi.waitFor(() => expect(disposeWorkersForHost).toHaveBeenCalledWith('ws-worker', 'worker-host'))
    endpoint.dispose()
  })

  it('refuses a stale parent session before claiming', () => {
    setup()
    actors.actorForSession.mockReturnValue(undefined)
    expect(() => claimWorkerHost('ws-worker', 'other-host', { actorId: parent.id, sessionKey: 'parent-session' })).toThrow('parent session ended')
    expect(getWorkspaceLockStore('ws-worker').list()).toHaveLength(1)
  })
})

describe('Phase 12 D4/D6 — browser_open reuses the caller\'s own browser', () => {
  const human = { id: 'human:self', kind: 'human' as const, displayName: 'Human' }
  function bindWithHuman() {
    actors.sessionForCredential.mockImplementation((credential) => credential)
    actors.actorForSession.mockImplementation((sessionKey) => sessionKey === HUMAN_PROCESS_SESSION_KEY ? human
      : sessionKey === 'a' ? { id: 'agent:codex:a', displayName: 'Agent A', kind: 'agent', color: '#d05c5c' } : undefined)
    actors.getActor.mockImplementation((actorId) => actorId === human.id ? human
      : actorId === 'agent:codex:a' ? { id: actorId, displayName: 'Agent A', kind: 'agent', color: '#d05c5c' } : undefined)
  }
  function recordBrowserCalls() {
    dispatchCateInvoke.mockImplementation(async (_scope, method: string, args: Record<string, unknown>) => {
      if (method === 'cate.browser.open' && args.newPanel === true) {
        const panelId = `browser-${windowPanels.length + 1}`
        windowPanels.push({ panelId, type: 'browser', workspaceId: 'ws-1', ownerWindowId: 1, owner: null,
          creatorActorId: args.creatorActorId as string, url: args.url as string, browserJar: 'research' })
        return { panelId, url: args.url }
      }
      if (method === 'cate.browser.open') return { panelId: args.panelId, url: args.url }
      return { ok: true }
    })
  }

  it('T-U-12.D4.02 opens a browser the first time, then navigates that same panel instead of opening another', async () => {
    bindWithHuman(); recordBrowserCalls()
    const size = { width: 1280, height: 800 }
    const first = await actorRequest('a', 'cate.browser.open', { url: 'https://one.test', newPanel: true, reuseOwn: true, size })
    expect(first.reply.body).toMatchObject({ result: { panelId: 'browser-1', owner: 'agent:codex:a' } })
    // The reuse flag never reaches the renderer.
    expect(dispatchCateInvoke.mock.calls[0][2]).not.toHaveProperty('reuseOwn')
    expect(dispatchCateInvoke.mock.calls[0][2]).toMatchObject({ size })
    const second = await actorRequest('a', 'cate.browser.open', { url: 'https://two.test', newPanel: true, reuseOwn: true, size: { width: 940, height: 620 } })
    expect(second.reply.body).toMatchObject({ result: { panelId: 'browser-1', url: 'https://two.test', reused: true, owner: 'agent:codex:a' } })
    expect(dispatchCateInvoke).toHaveBeenLastCalledWith(expect.any(Object), 'cate.browser.open', { url: 'https://two.test', panelId: 'browser-1' })
    expect(windowPanels.filter(panel => panel.type === 'browser')).toHaveLength(1)
    first.endpoint.dispose(); second.endpoint.dispose()
  })

  it('T-U-12.D4.03 an explicit new panel opens a second browser for parallel work', async () => {
    bindWithHuman(); recordBrowserCalls()
    const first = await actorRequest('a', 'cate.browser.open', { url: 'https://one.test', newPanel: true, reuseOwn: true })
    const parallel = await actorRequest('a', 'cate.browser.open', { url: 'https://two.test', newPanel: true })
    expect(parallel.reply.body).toMatchObject({ result: { panelId: 'browser-2', owner: 'agent:codex:a' } })
    expect(windowPanels.filter(panel => panel.type === 'browser')).toHaveLength(2)
    first.endpoint.dispose(); parallel.endpoint.dispose()
  })

  it('T-U-12.D6.02 a browser the human took over comes back as claim-held-by-human with the reclaim path, never a replacement', async () => {
    bindWithHuman(); recordBrowserCalls()
    windowPanels.push({ panelId: 'browser-mine', type: 'browser', workspaceId: 'ws-1', ownerWindowId: 1, creatorActorId: 'agent:codex:a', name: 'Research', browserJar: 'research' })
    expect(claimPanelAsHuman('ws-1', 'browser-mine').ok).toBe(true)
    dispatchCateInvoke.mockClear()
    const held = await actorRequest('a', 'cate.browser.open', { url: 'https://two.test', newPanel: true, reuseOwn: true })
    expect(held.reply.body).toMatchObject({ result: { ok: false, code: 'claim-held-by-human', panelId: 'browser-mine' } })
    const message = (held.reply.body as { result: { message: string } }).result.message
    expect(message).toContain("ask_user({ reason: 'claim-return-request', panelId: 'browser-mine', narrative })")
    expect(message).toContain('Do not open another.')
    expect(dispatchCateInvoke).not.toHaveBeenCalledWith(expect.any(Object), 'cate.browser.open', expect.anything())
    expect(windowPanels.filter(panel => panel.type === 'browser')).toHaveLength(1)
    held.endpoint.dispose()
  })

  it('T-U-12.D4.04 an unclaimed browser the agent created is reclaimed and navigated', async () => {
    bindWithHuman(); recordBrowserCalls()
    windowPanels.push({ panelId: 'browser-old', type: 'browser', workspaceId: 'ws-1', ownerWindowId: 1, creatorActorId: 'agent:codex:a', browserJar: 'research' })
    const reused = await actorRequest('a', 'cate.browser.open', { url: 'https://two.test', newPanel: true, reuseOwn: true })
    expect(reused.reply.body).toMatchObject({ result: { panelId: 'browser-old', reused: true, owner: 'agent:codex:a' } })
    const claims = await actorRequest('a', 'cate.panel.claims')
    expect(claims.reply.body).toStrictEqual({ result: [{ panelId: 'browser-old', panelName: null, current: true }] })
    reused.endpoint.dispose(); claims.endpoint.dispose()
  })
})

describe('browser tools default to the caller’s own browser', () => {
  const browserCalls: Array<[string, Record<string, unknown>]> = [
    ['cate.browser.readCommand', { command: ['snapshot', '-i'] }],
    ['cate.browser.readCommand', { command: ['read'] }],
    ['cate.browser.search', { query: 'pricing' }],
    ['cate.browser.command', { command: ['click', '@e1'] }],
  ]

  it.each(browserCalls)('%s uses the opened browser after targeting a terminal (%j)', async (method, args) => {
    bindTestActors({ a: 'Agent A' })
    dispatchCateInvoke.mockImplementation(async (_scope, invokedMethod, invokedArgs) => {
      if (invokedMethod === 'cate.browser.open') {
        windowPanels.push({ panelId: 'mine', type: 'browser', workspaceId: 'ws-1',
          creatorActorId: invokedArgs.creatorActorId, browserJar: 'research' })
        return { panelId: 'mine' }
      }
      return { ok: true }
    })
    const opened = await actorRequest('a', 'cate.browser.open', { url: 'https://example.test', newPanel: true, reuseOwn: true })
    windowPanels.push({ panelId: 'terminal', type: 'terminal', workspaceId: 'ws-1' })
    const target = await actorRequest('a', 'cate.panel.target.set', { panelId: 'terminal' })
    const call = await actorRequest('a', method, args)
    expect(call.reply.body).toStrictEqual({ result: { ok: true } })
    expect(dispatchCateInvoke).toHaveBeenLastCalledWith(expect.any(Object), method, { ...args, panelId: 'mine' })
    expect(actorPanelTarget('ws-1', 'agent:codex:a')).toBe('terminal')
    opened.endpoint.dispose(); target.endpoint.dispose(); call.endpoint.dispose()
  })

  it.each(['cleared', 'stale'])('uses a claimed browser with a %s target', async (state) => {
    bindTestActors({ a: 'Agent A' })
    windowPanels.push({ panelId: 'mine', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' })
    const claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'mine' })
    let targetChange: Awaited<ReturnType<typeof actorRequest>>
    if (state === 'cleared') {
      targetChange = await actorRequest('a', 'cate.panel.target.clear')
    } else {
      windowPanels.push({ panelId: 'stale', type: 'terminal', workspaceId: 'ws-1' })
      targetChange = await actorRequest('a', 'cate.panel.target.set', { panelId: 'stale' })
      windowPanels.pop()
    }
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const read = await actorRequest('a', 'cate.browser.readCommand', { command: ['read'] })
    expect(read.reply.body).toStrictEqual({ result: { ok: true } })
    expect(dispatchCateInvoke).toHaveBeenLastCalledWith(expect.any(Object), 'cate.browser.readCommand', {
      panelId: 'mine', command: ['read'],
    })
    expect(actorPanelTarget('ws-1', 'agent:codex:a')).toBe(state === 'cleared' ? undefined : 'stale')
    claim.endpoint.dispose(); targetChange.endpoint.dispose(); read.endpoint.dispose()
  })

  it.each([
    ['own-target', 'target-owned', 'target-owned'],
    ['claimed', 'other', 'claimed'],
    ['created', 'other', 'newest'],
    ['explicit', 'target-owned', 'other'],
    ['fallback', 'other', 'other'],
  ])('%s follows the existing ownership precedence', async (scenario, targetId, expectedId) => {
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    windowPanels.push({ panelId: 'other', type: 'browser', workspaceId: 'ws-1', creatorActorId: 'agent:codex:b', browserJar: 'research' })
    let claim: Awaited<ReturnType<typeof actorRequest>> | undefined
    if (scenario !== 'fallback') {
      for (const panelId of ['oldest', 'target-owned', 'claimed', 'newest']) {
        windowPanels.push({ panelId, type: 'browser', workspaceId: 'ws-1', browserJar: 'research',
          creatorActorId: panelId === 'claimed' ? 'agent:codex:b' : 'agent:codex:a' })
      }
      if (scenario !== 'created') {
        claim = await actorRequest('a', 'cate.panel.claim', { panelId: 'claimed' })
      }
    }
    windowPanels.push({ panelId: 'foreign-workspace', type: 'browser', workspaceId: 'ws-2',
      creatorActorId: 'agent:codex:a', browserJar: 'research' })
    const target = await actorRequest('a', 'cate.panel.target.set', { panelId: targetId })
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const args = { command: ['read'], ...(scenario === 'explicit' ? { panelId: 'other' } : {}) }
    const read = await actorRequest('a', 'cate.browser.readCommand', args)
    expect(read.reply.body).toStrictEqual({ result: { ok: true } })
    expect(dispatchCateInvoke).toHaveBeenLastCalledWith(expect.any(Object), 'cate.browser.readCommand', {
      ...args, panelId: expectedId,
    })
    claim?.endpoint.dispose(); target.endpoint.dispose(); read.endpoint.dispose()
  })

  it.each(['missing', 'terminal'])('retains the %s target error when no owned browser exists', async (state) => {
    bindTestActors({ a: 'Agent A', b: 'Agent B' })
    windowPanels.push(
      { panelId: 'theirs', type: 'browser', workspaceId: 'ws-1', creatorActorId: 'agent:codex:b', browserJar: 'research' },
      { panelId: 'foreign', type: 'browser', workspaceId: 'ws-2', creatorActorId: 'agent:codex:a', browserJar: 'research' },
    )
    let target: Awaited<ReturnType<typeof actorRequest>> | undefined
    if (state === 'terminal') {
      windowPanels.push({ panelId: 'terminal', type: 'terminal', workspaceId: 'ws-1' })
      target = await actorRequest('a', 'cate.panel.target.set', { panelId: 'terminal' })
    }
    dispatchCateInvoke.mockClear()
    const read = await actorRequest('a', 'cate.browser.readCommand', { command: ['read'] })
    expect(read.reply.body).toMatchObject({ result: {
      ok: false, code: state === 'missing' ? 'no-target-panel' : 'no-such-panel',
    } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    target?.endpoint.dispose(); read.endpoint.dispose()
  })

  it.each(['unclaimed', 'human', 'hidden'])('preserves the %s access gate without redirecting or claiming', async (state) => {
    bindTestActors({ a: 'Agent A' })
    const human = { id: 'human:self', kind: 'human' as const, displayName: 'Human' }
    const originalActorForSession = actors.actorForSession.getMockImplementation()!
    const originalGetActor = actors.getActor.getMockImplementation()!
    actors.actorForSession.mockImplementation(key => key === HUMAN_PROCESS_SESSION_KEY ? human : originalActorForSession(key))
    actors.getActor.mockImplementation(id => id === human.id ? human : originalGetActor(id))
    windowPanels.push(
      { panelId: 'mine', type: 'browser', workspaceId: 'ws-1', creatorActorId: 'agent:codex:a',
        browserJar: state === 'hidden' ? 'authenticated' : 'research' },
      { panelId: 'fallback', type: 'browser', workspaceId: 'ws-1', browserJar: 'research' },
    )
    if (state === 'human') expect(claimPanelAsHuman('ws-1', 'mine').ok).toBe(true)
    const target = await actorRequest('a', 'cate.panel.target.set', { panelId: 'fallback' })
    dispatchCateInvoke.mockClear()
    const call = await actorRequest('a', state === 'hidden' ? 'cate.browser.readCommand' : 'cate.browser.command', {
      command: state === 'hidden' ? ['read'] : ['click', '@e1'],
    })
    expect(call.reply.body).toMatchObject({ result: { ok: false,
      code: state === 'hidden' ? 'no-such-panel' : state === 'human' ? 'claim-held-by-human' : 'no-claim',
    } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    expect(actorPanelTarget('ws-1', 'agent:codex:a')).toBe('fallback')
    target.endpoint.dispose(); call.endpoint.dispose()
  })
})


describe('an agent\u2019s own browser is claimed for it again (24c)', () => {
  const PI = 'agent:codex:cate-agent:ws-1:pi-panel'
  const human = { id: 'human:one', displayName: 'Person', kind: 'human' as const }
  function bindAgentsAndHuman() {
    bindTestActors({ 'cate-agent:ws-1:pi-panel': 'Agent', a: 'Agent A', b: 'Agent B' })
    const originalActorForSession = actors.actorForSession.getMockImplementation()!
    const originalGetActor = actors.getActor.getMockImplementation()!
    actors.actorForSession.mockImplementation(key => key === HUMAN_PROCESS_SESSION_KEY || key === 'h' ? human : originalActorForSession(key))
    actors.getActor.mockImplementation(id => id === human.id ? human : originalGetActor(id))
  }
  const click = (panelId: string) => cateAgentRequest('pi-panel', 'cate.browser.command', { panelId, command: ['click', '@e1'] })
  const ownBrowser = (creatorActorId = PI) => windowPanels.push({ panelId: 'own-browser', type: 'browser', workspaceId: 'ws-1', creatorActorId, browserJar: 'research' })

  it('a click in an unclaimed browser the agent opened claims it and runs', async () => {
    bindAgentsAndHuman(); ownBrowser()
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const call = await click('own-browser')
    expect(call.reply.body).toStrictEqual({ result: { ok: true } })
    expect(dispatchCateInvoke).toHaveBeenCalledWith(expect.any(Object), 'cate.browser.command', expect.objectContaining({ panelId: 'own-browser' }))
    expect(dispatchCateInvoke).toHaveBeenCalledWith(expect.any(Object), 'cate.panel.updateOwner', { panelId: 'own-browser', owner: PI })
    expect(panelWriteHistory('ws-1', 'own-browser')[0]).toStrictEqual(expect.objectContaining({ action: 'claimed', actorId: PI, nextOwner: PI }))
    call.endpoint.dispose()
  })

  it('a browser the person holds still answers claim-held-by-human', async () => {
    bindAgentsAndHuman(); ownBrowser()
    expect(claimPanelAsHuman('ws-1', 'own-browser').ok).toBe(true)
    dispatchCateInvoke.mockClear()
    const call = await click('own-browser')
    expect(call.reply.body).toMatchObject({ result: { ok: false, code: 'claim-held-by-human' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    call.endpoint.dispose()
  })

  it.each([
    ['in the panel', () => { expect(forceReleasePanelAsHuman('ws-1', 'own-browser')).toMatchObject({ ok: true }) }],
    ['through the endpoint', async () => {
      const released = await actorRequest('h', 'cate.panel.forceRelease', { panelId: 'own-browser', force: true })
      expect(released.reply.body).toMatchObject({ result: { ok: true } })
      released.endpoint.dispose()
    }],
  ] as const)('after the person takes its browser back %s, the agent is refused until it claims again', async (_where, takeBack) => {
    bindAgentsAndHuman(); ownBrowser()
    dispatchCateInvoke.mockResolvedValue({ ok: true })
    const first = await click('own-browser')
    expect(first.reply.body).toStrictEqual({ result: { ok: true } })
    await takeBack()
    dispatchCateInvoke.mockClear()
    const notice = await click('own-browser')
    expect(notice.reply.body).toMatchObject({ result: { ok: false, code: 'claim-released-by-human' } })
    // The one-time notice is spent; the take-back still holds.
    const after = await click('own-browser')
    expect(after.reply.body).toMatchObject({ result: { ok: false, code: 'no-claim' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalledWith(expect.any(Object), 'cate.browser.command', expect.anything())
    const reclaimed = await cateAgentRequest('pi-panel', 'cate.panel.claim', { panelId: 'own-browser' })
    expect(reclaimed.reply.body).toMatchObject({ result: { ok: true } })
    const resumed = await click('own-browser')
    expect(resumed.reply.body).toStrictEqual({ result: { ok: true } })
    for (const call of [first, notice, after, reclaimed, resumed]) call.endpoint.dispose()
  })

  it('another agent\u2019s unclaimed browser still answers no-claim', async () => {
    bindAgentsAndHuman(); ownBrowser('agent:codex:b')
    dispatchCateInvoke.mockClear()
    const call = await click('own-browser')
    expect(call.reply.body).toMatchObject({ result: { ok: false, code: 'no-claim' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    call.endpoint.dispose()
  })

  it('only a browser tool claims it again: closing its own browser by force is still refused', async () => {
    bindAgentsAndHuman(); ownBrowser()
    dispatchCateInvoke.mockClear()
    const call = await cateAgentRequest('pi-panel', 'cate.panel.close', { panelId: 'own-browser', force: true })
    expect(call.reply.body).toMatchObject({ result: { ok: false, code: 'no-claim' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    call.endpoint.dispose()
  })

  it('a CLI agent\u2019s browser opened without a claim stays unclaimed', async () => {
    bindAgentsAndHuman(); ownBrowser('agent:codex:a')
    dispatchCateInvoke.mockClear()
    const call = await actorRequest('a', 'cate.browser.command', { panelId: 'own-browser', command: ['click', '@e1'] })
    expect(call.reply.body).toMatchObject({ result: { ok: false, code: 'no-claim' } })
    expect(dispatchCateInvoke).not.toHaveBeenCalled()
    call.endpoint.dispose()
  })

  it('a creator named on the wire is ignored: the panel is opened as the caller\u2019s', async () => {
    bindAgentsAndHuman()
    dispatchCateInvoke.mockResolvedValue({ panelId: 'opened' })
    const call = await actorRequest('b', 'cate.browser.open', { url: 'https://example.test', newPanel: true, creatorActorId: PI })
    const open = dispatchCateInvoke.mock.calls.find(([, method]) => method === 'cate.browser.open')
    expect(open?.[2]).toMatchObject({ creatorActorId: 'agent:codex:b' })
    call.endpoint.dispose()
  })
})

test('T-I-24.1.10 identifies a human save of an agent-held editor file exactly', async () => {
  const workspace = 'synthetic-editor-scope'
  const filePath = '/synthetic/fixture.md'
  const panel = 'synthetic-editor'
  const human = { id: 'human-fixture', displayName: 'Human', kind: 'human' as const }
  const agent = { id: 'agent-fixture', displayName: 'Agent', kind: 'agent' as const }
  actors.actorForSession.mockImplementation(key => key === HUMAN_PROCESS_SESSION_KEY ? human : undefined)
  actors.getActor.mockImplementation(id => id === agent.id ? agent : undefined)
  windowPanels.push({ workspaceId: workspace, panelId: panel, type: 'editor', ownerWindowId: 5, filePath })
  const store = getWorkspaceLockStore(workspace)
  const holder = { actorId: agent.id, sessionKey: 'agent-fixture-session', kind: 'agent' as const }
  const claim = await store.acquire('panel:' + panel, holder)
  try {
    expect(editorSaveJournalEvent(workspace, panel, 5, filePath)).toStrictEqual({
      kind: 'user.edit', actor: 'agent-fixture', ws: workspace, panel, data: { item: 'file' },
    })
    expect(editorSaveJournalEvent(workspace, panel, 6, filePath)).toBeUndefined()
    expect(editorSaveJournalEvent(workspace, panel, 5, '/synthetic/another.md')).toBeUndefined()
    expect(editorSaveJournalEvent('different-workspace', panel, 5, filePath)).toBeUndefined()
  } finally { store.release(claim.id, holder) }
  expect(editorSaveJournalEvent(workspace, panel, 5, filePath)).toBeUndefined()
})


test('T-U-24.1.24 and T-I-24.1.09 record the marked endpoint request with its verified tool, actor and host panel only', async () => {
  journal.status = 'recording'
  const actor = { id: 'agent-fixture', displayName: 'Fixture agent', kind: 'agent' as const }
  actors.actorForSession.mockReturnValue(actor)
  journal.bash.mockImplementation((id, call) => id === actor.id && call === 'tool-fixture'
    ? { ref: { session: 'ses_fixture', toolCall: call }, parent: 'spn_tool-fixture' } : undefined)
  journal.callerForPanel.mockReturnValue({ physicalPanelId: 'panel-fixture' })
  async function storage(caller: 'cate-agent' | undefined, cli: boolean, toolCall?: string) {
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ workspaceId: 'ws-1', extensionId: 'fixture', token: TOKEN, runtime,
      ...(caller && { panelId: 'internal-chat-key', caller, grantedScopes: ['panel'] }),
    })
    try { return await request(endpoint, output, { cli, toolCall, json: { method: 'cate.storage.get', args: { key: 'fixture' } } }) }
    finally { endpoint.dispose() }
  }
  expect((await storage('cate-agent', true, 'tool-fixture')).status).toBe(200)
  expect(journal.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    kind: 'cli.call', ws: 'ws-1', actor: actor.id, panel: 'panel-fixture',
    ref: { session: 'ses_fixture', toolCall: 'tool-fixture' }, parent: 'spn_tool-fixture',
    data: { method: 'cate.storage.get', code: 'ok', ms: expect.any(Number) },
  }))
  await storage('cate-agent', true, 'unverified')
  expect(journal.record).toHaveBeenLastCalledWith(expect.objectContaining({ tags: ['unverified-tool-call'] }))
  expect(journal.record.mock.lastCall?.[0].ref).toBeUndefined()
  await storage('cate-agent', false)
  await storage(undefined, true)
  expect(journal.record).toHaveBeenCalledTimes(2)
})

test('T-U-24.1.24 a forged CLI marker changes no permission or result: an extension and an agent get the same reply with or without it', async () => {
  journal.status = 'recording'
  actors.actorForSession.mockReturnValue({ id: 'agent-fixture', displayName: 'Fixture agent', kind: 'agent' as const })
  journal.callerForPanel.mockReturnValue({ physicalPanelId: 'panel-fixture' })
  dispatchCateInvoke.mockImplementation(async () => ({ ok: true, result: { value: 'synthetic' } }))
  // The scope the call was dispatched with (what it may do), without functions.
  const dispatched = () => {
    const call = dispatchCateInvoke.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined
    return call && Object.fromEntries(Object.entries(call).filter(([, value]) => typeof value !== 'function'))
  }
  async function send(caller: 'cate-agent' | undefined, cli: boolean, method: string, args: Record<string, unknown>) {
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ workspaceId: 'ws-1', extensionId: 'fixture', token: TOKEN, runtime,
      ...(caller ? { panelId: 'internal-chat-key', caller, grantedScopes: ['panel'] } : { grantedScopes: [] }),
    })
    dispatchCateInvoke.mockClear()
    try {
      const reply = await request(endpoint, output, { cli, json: { method, args } })
      return { status: reply.status, body: reply.body, dispatched: dispatched() }
    } finally { endpoint.dispose() }
  }
  const methods: Array<[string, Record<string, unknown>]> = [
    ['cate.storage.get', { key: 'fixture' }],
    ['cate.panel.list', {}],
    ['journal.flag', { note: 'Synthetic forged flag' }],
    ['journal.location', {}],
  ]
  journal.flag.mockResolvedValue('written')
  for (const caller of [undefined, 'cate-agent'] as const) {
    for (const [method, args] of methods) {
      const plain = await send(caller, false, method, args)
      const forged = await send(caller, true, method, args)
      expect(forged, `${caller ?? 'extension'} ${method}`).toStrictEqual(plain)
    }
    // An extension's forged marker neither journals a CLI call nor reaches the journal's flag.
    if (!caller) {
      expect(journal.record).not.toHaveBeenCalled()
      expect(journal.flag).not.toHaveBeenCalled()
    }
  }
  expect(journal.flag).toHaveBeenCalledTimes(2)
})

test('T-U-24.1.44 attributes a Bash flag and a terminal flag and returns the off and paused errors', async () => {
  const actor = { id: 'actor-fixture', displayName: 'Fixture actor', kind: 'agent' as const }
  actors.sessionForCredential.mockReturnValue('terminal-fixture')
  actors.actorForSession.mockReturnValue(actor)
  journal.callerForPanel.mockReturnValue({ physicalPanelId: 'panel-fixture' })
  journal.bash.mockReturnValue({ ref: { session: 'ses_fixture', toolCall: 'tool-fixture' }, parent: 'spn_tool-fixture' })
  windowPanels.push({ panelId: 'terminal-panel', type: 'terminal', workspaceId: 'ws-1' })
  async function flag(caller: 'cate-agent' | 'first-party', toolCall?: string) {
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ workspaceId: 'ws-1', extensionId: 'fixture', token: TOKEN, runtime,
      caller, ...(caller === 'cate-agent' && { panelId: 'chat-key' }), grantedScopes: ['panel'],
    })
    try {
      return await request(endpoint, output, { actorToken: 'fixture-auth', cli: true, toolCall,
        json: { method: 'journal.flag', callerPanelId: 'terminal-panel', args: { note: 'Synthetic flag' } },
      })
    } finally { endpoint.dispose() }
  }
  await expect(flag('first-party')).resolves.toMatchObject({ body: { result: { ok: false, code: 'capture-off', message: cliText('errors.flagOff') } } })
  expect(journal.flag).not.toHaveBeenCalled()
  journal.status = 'recording'
  journal.flag.mockResolvedValue('written')
  await expect(flag('cate-agent', 'tool-fixture')).resolves.toMatchObject({ body: { result: { ok: true } } })
  expect(journal.flag).toHaveBeenLastCalledWith('Synthetic flag', 'cli', undefined, {
    ws: 'ws-1', actor: actor.id, panel: 'panel-fixture', flagSource: 'agent',
    ref: { session: 'ses_fixture', toolCall: 'tool-fixture' }, parent: 'spn_tool-fixture',
  })
  await expect(flag('first-party')).resolves.toMatchObject({ body: { result: { ok: true } } })
  expect(journal.flag).toHaveBeenLastCalledWith('Synthetic flag', 'cli', undefined, {
    ws: 'ws-1', actor: actor.id, panel: 'terminal-panel', tags: ['session-level'],
  })
  journal.status = 'paused'
  journal.flag.mockResolvedValue('unavailable')
  await expect(flag('first-party')).resolves.toMatchObject({ body: { result: { ok: false, code: 'unavailable', message: cliText('errors.flagUnavailable') } } })
})

test('T-I-24.2.06 T-I-24.2.07 passes a human journal run without a card and audits only while recording', async () => {
  const actor = { id: 'synthetic-person', displayName: 'Synthetic person', kind: 'human' as const }
  actors.sessionForCredential.mockReturnValue('terminal-fixture')
  actors.actorForSession.mockReturnValue(actor)
  const args = { command: 'summary', folders: ['Synthetic Journal'], filters: { workspace: ['Synthetic workspace'] } }
  async function run(status: 'recording' | 'paused' | 'off') {
    journal.status = status
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ workspaceId: 'ws-1', extensionId: 'fixture', token: TOKEN, runtime, caller: 'first-party' })
    try {
      return await request(endpoint, output, { actorToken: 'fixture-auth', cli: true, json: { method: 'journal.run', args } })
    } finally { endpoint.dispose() }
  }
  await expect(run('recording')).resolves.toMatchObject({ body: { result: { allowed: true, approval: 'not-asked', code: 'ok' } } })
  expect(journal.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    kind: 'cli.call', actor: actor.id, data: { method: 'journal.run', ms: expect.any(Number), code: 'ok',
      journalRun: { ...args, approval: 'not-asked' } }
  }))
  journal.record.mockClear()
  for (const status of ['off', 'paused'] as const) {
    await expect(run(status)).resolves.toMatchObject({ body: { result: { allowed: true, approval: 'not-asked' } } })
  }
  expect(journal.record).not.toHaveBeenCalled()
})

test('T-I-24.2.07 an agent\'s journal run without the CLI marker is asked and recorded like a marked one', async () => {
  actors.sessionForCredential.mockReturnValue('terminal-agent-fixture')
  actors.actorForSession.mockReturnValue({ id: 'synthetic-agent', displayName: 'Synthetic agent', kind: 'agent' })
  journal.status = 'recording'
  const args = { command: 'summary', folders: ['/synthetic home/Synthetic Journal'], filters: { last: '2d' } }
  const recorded: unknown[] = []
  for (const cli of [true, false]) {
    approveJournalRun.mockClear()
    approveJournalRun.mockResolvedValueOnce('allow-once')
    journal.record.mockClear()
    const { runtime, output } = makeRuntime()
    const endpoint = createCateApiReverse({ workspaceId: 'ws-1', extensionId: 'fixture', token: TOKEN, runtime, caller: 'first-party' })
    try {
      void request(endpoint, output, { actorToken: 'fixture-auth', cli, json: { method: 'journal.run', args } }).catch(() => {})
      const result = await vi.waitFor(() => {
        const text = output().toString('utf8')
        let rest = text.slice(text.indexOf('\r\n\r\n') + 4), body = ''
        for (let size = 0; (size = parseInt(rest, 16)) > 0;) { const start = rest.indexOf('\r\n') + 2; body += rest.slice(start, start + size); rest = rest.slice(start + size + 2) }
        expect(rest.startsWith('0\r\n')).toBe(true)
        return JSON.parse(body) as { result: Record<string, unknown> }
      })
      expect(approveJournalRun, `marker ${cli}`).toHaveBeenCalledOnce()
      expect(result).toMatchObject({ result: { allowed: true, approval: 'allow-once', code: 'ok' } })
      const calls = journal.record.mock.calls.map(([event]) => event).filter(event => event.kind === 'cli.call')
      expect(calls, `marker ${cli}`).toHaveLength(1)
      recorded.push({ ...calls[0], data: { ...calls[0].data, ms: 0 }, ts: undefined, id: undefined })
    } finally { endpoint.dispose() }
  }
  expect(recorded[1]).toStrictEqual(recorded[0])
  expect(recorded[1]).toMatchObject({ kind: 'cli.call', actor: 'synthetic-agent', data: { method: 'journal.run', code: 'ok', journalRun: { ...args, approval: 'allow-once' } } })
})

test.each(['off', 'paused'] as const)('T-I-24.2.07 with capture %s, an agent is still asked before a journal run and nothing is written', async (status) => {
  actors.sessionForCredential.mockReturnValue('terminal-agent-fixture')
  actors.actorForSession.mockReturnValue({ id: 'synthetic-agent', displayName: 'Synthetic agent', kind: 'agent' })
  journal.status = status
  approveJournalRun.mockClear()
  approveJournalRun.mockResolvedValueOnce('declined')
  const args = { command: 'summary', folders: ['/synthetic home/Synthetic Journal'], filters: {} }
  const { runtime, output } = makeRuntime()
  const endpoint = createCateApiReverse({ workspaceId: 'ws-1', extensionId: 'fixture', token: TOKEN, runtime, caller: 'first-party' })
  try {
    void request(endpoint, output, { actorToken: 'fixture-auth', cli: true, json: { method: 'journal.run', args } }).catch(() => {})
    const result = await vi.waitFor(() => {
      const text = output().toString('utf8')
      let rest = text.slice(text.indexOf('\r\n\r\n') + 4), body = ''
      for (let size = 0; (size = parseInt(rest, 16)) > 0;) { const start = rest.indexOf('\r\n') + 2; body += rest.slice(start, start + size); rest = rest.slice(start + size + 2) }
      expect(rest.startsWith('0\r\n')).toBe(true)
      return JSON.parse(body) as { result: Record<string, unknown> }
    })
    expect(approveJournalRun).toHaveBeenCalledOnce()
    expect(result).toMatchObject({ result: { allowed: false, approval: 'declined', code: 'approval-refused' } })
    expect(journal.record).not.toHaveBeenCalled()
  } finally { endpoint.dispose() }
})

test.each([
  ['out', 'allow-once', true], ['sinceMark', 'allow-once', true], ['out', 'declined', false],
] as const)('T-I-24.2.06 T-I-24.2.07 asks an agent before a journal run with %s, like any other run, and records %s', async (option, decision, allowed) => {
  actors.sessionForCredential.mockReturnValue('terminal-agent-fixture')
  actors.actorForSession.mockReturnValue({ id: 'synthetic-agent', displayName: 'Synthetic agent', kind: 'agent' })
  journal.status = 'recording'
  approveJournalRun.mockClear()
  approveJournalRun.mockResolvedValueOnce(decision)
  const target = '/synthetic home/review output'
  const args = { command: 'findings', folders: ['/synthetic home/Synthetic Journal'], filters: { [option]: target } }
  const commandLine = ['findings', '/synthetic home/Synthetic Journal', option === 'out' ? '--out' : '--since-mark', target]
  const { runtime, output } = makeRuntime()
  const endpoint = createCateApiReverse({ workspaceId: 'ws-1', extensionId: 'fixture', token: TOKEN, runtime, caller: 'first-party' })
  try {
    // An agent's reply is held open while the card waits, so it comes chunked: read it whole.
    void request(endpoint, output, { actorToken: 'fixture-auth', cli: true, json: { method: 'journal.run', args: { ...args, commandLine } } }).catch(() => {})
    const result = await vi.waitFor(() => {
      const text = output().toString('utf8')
      let rest = text.slice(text.indexOf('\r\n\r\n') + 4), body = ''
      for (let size = 0; (size = parseInt(rest, 16)) > 0;) { const start = rest.indexOf('\r\n') + 2; body += rest.slice(start, start + size); rest = rest.slice(start + size + 2) }
      expect(rest.startsWith('0\r\n')).toBe(true)
      return { status: Number(/HTTP\/1\.1 (\d+)/.exec(text)?.[1]), body: JSON.parse(body) as { result: Record<string, unknown> } }
    })
    // The card is raised with the request and the command line, the output path or mark file in both.
    expect(approveJournalRun).toHaveBeenCalledOnce()
    // The terminal's session carries the agent's actor, so whoever types there is asked on the terminal.
    expect(approveJournalRun.mock.calls[0]?.[2]).toMatchObject({ callerKind: 'terminal', actor: expect.objectContaining({ id: 'synthetic-agent' }) })
    expect(approveJournalRun.mock.calls[0]?.[3]).toStrictEqual(args)
    expect(approveJournalRun.mock.calls[0]?.[4]).toStrictEqual(commandLine)
    expect(result).toMatchObject({ status: 200, body: { result: { allowed, approval: decision, code: allowed ? 'ok' : 'approval-refused' } } })
    expect(result.body.result).not.toHaveProperty('outputRequiresHuman')
    expect(result.body.result).not.toHaveProperty('message', expect.stringContaining('as a person'))
    expect(journal.record).toHaveBeenNthCalledWith(1, expect.objectContaining({
      kind: 'cli.call', actor: 'synthetic-agent', data: expect.objectContaining({
        code: allowed ? 'ok' : 'approval-refused', journalRun: { ...args, approval: decision }
      })
    }))
    if (!allowed) expect(journal.record).toHaveBeenNthCalledWith(2, expect.objectContaining({ kind: 'cli.error', data: expect.objectContaining({ code: 'approval-refused' }) }))
  } finally { endpoint.dispose() }
})
